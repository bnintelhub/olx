import crypto from 'crypto';
import { prisma } from '../../config/prisma';
import { MediaCredentialsService } from './media-credentials.service';
import { MediaSettingsService } from './media-settings.service';
import { OffloadedPathsCacheService } from './offloaded-paths-cache.service';
import { AppError } from '../../shared/errors/app-error';

const MAX_WEBHOOK_AGE_SECONDS = 2 * 60 * 60; // 2 hours replay window

export interface VerifyWebhookSignatureInput {
  rawBody: string;
  timestamp: string;
  signature: string;
  apiSecret: string;
  nowSec?: number;
}

export interface HandleCloudinaryWebhookInput {
  rawBody: string;
  timestamp?: string;
  signature?: string;
  payload: Record<string, any>;
  ipAddress?: string;
}

export class MediaWebhookService {
  /**
   * Verifies Cloudinary webhook X-Cld-Signature using SHA1(rawBody + timestamp + apiSecret)
   * with timing-safe comparison and timestamp replay window enforcement.
   */
  static verifyCloudinarySignature(input: VerifyWebhookSignatureInput): boolean {
    if (!input.signature || !input.timestamp || !input.apiSecret) {
      return false;
    }

    const ts = Number(input.timestamp);
    if (!Number.isFinite(ts) || ts <= 0) {
      return false;
    }

    const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - ts) > MAX_WEBHOOK_AGE_SECONDS) {
      return false;
    }

    const expectedHex = crypto
      .createHash('sha1')
      .update(`${input.rawBody}${input.timestamp}${input.apiSecret}`)
      .digest('hex');

    const providedBuf = Buffer.from(input.signature.trim().toLowerCase(), 'utf8');
    const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');

    if (providedBuf.length !== expectedBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(providedBuf, expectedBuf);
  }

  /**
   * Processes verified Cloudinary webhook notifications (upload updates, deletions)
   * and updates Postgres + offloaded path cache cleanly without exposing secrets.
   */
  static async handleCloudinaryWebhook(input: HandleCloudinaryWebhookInput) {
    let creds;
    try {
      creds = await MediaCredentialsService.getDecryptedCredentialsForDriver();
    } catch {
      throw new AppError(503, 'CLOUDINARY_NOT_CONFIGURED', 'Cloudinary credentials are not configured');
    }

    const verified = this.verifyCloudinarySignature({
      rawBody: input.rawBody,
      timestamp: input.timestamp || '',
      signature: input.signature || '',
      apiSecret: creds.apiSecret,
    });

    if (!verified) {
      throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid or expired Cloudinary webhook signature');
    }

    const notificationType = String(input.payload?.notification_type || 'unknown');
    let affected = 0;

    if (notificationType === 'upload' && typeof input.payload.public_id === 'string') {
      const publicId = input.payload.public_id;
      const versionStr = input.payload.version != null ? `v${input.payload.version}` : undefined;
      const assets = await prisma.mediaAsset.findMany({
        where: { cloudPublicId: publicId },
        select: { id: true, path: true, storageKey: true, storage: true },
      });

      for (const asset of assets) {
        await prisma.mediaAsset.update({
          where: { id: asset.id },
          data: {
            ...(versionStr ? { cloudVersion: versionStr } : {}),
            ...(typeof input.payload.width === 'number' ? { width: input.payload.width } : {}),
            ...(typeof input.payload.height === 'number' ? { height: input.payload.height } : {}),
            ...(typeof input.payload.bytes === 'number' ? { sizeBytes: input.payload.bytes } : {}),
          },
        });
        const rel = asset.path || asset.storageKey;
        if (rel && (asset.storage === 'cloudinary' || asset.storage === 'both')) {
          await OffloadedPathsCacheService.markOffloaded(rel, versionStr || null);
        }
        affected++;
      }
    } else if (notificationType === 'delete' && Array.isArray(input.payload.resources)) {
      const publicIds = input.payload.resources
        .map((r: any) => (typeof r?.public_id === 'string' ? r.public_id : null))
        .filter((id: string | null): id is string => Boolean(id));

      if (publicIds.length > 0) {
        const assets = await prisma.mediaAsset.findMany({
          where: { cloudPublicId: { in: publicIds } },
          select: { id: true, path: true, storageKey: true, localDeletedAt: true },
        });

        for (const asset of assets) {
          await prisma.mediaAsset.update({
            where: { id: asset.id },
            data: {
              cloudPublicId: null,
              cloudVersion: null,
              storage: asset.localDeletedAt ? 'disk' : 'disk',
            },
          });
          const rel = asset.path || asset.storageKey;
          if (rel) {
            await OffloadedPathsCacheService.removeOffloaded(rel);
          }
          affected++;
        }
      }
    }

    await MediaSettingsService.recordAuditLog({
      action: 'CLOUDINARY_WEBHOOK_PROCESSED',
      targetType: 'MEDIA_WEBHOOK',
      targetId: String(input.payload?.notification_type || 'cloudinary'),
      details: {
        notificationType,
        affectedAssets: affected,
        publicId: typeof input.payload?.public_id === 'string' ? input.payload.public_id : undefined,
      },
      ipAddress: input.ipAddress,
    });

    return { accepted: true, notificationType, affected };
  }
}
