import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import {
  buildMediaPath,
  buildMediaDirectory,
  MediaResource,
  sanitizeSvgBuffer,
  sanitizeUploadFilename,
  sniffUploadMediaBytes,
} from '@olx/shared';
import {
  toPublicMediaVariants,
  toPublicMediaUrl,
  normalizeMediaVariants,
} from '../../shared/utils/media-url.util';
import { prisma } from '../../config/prisma';
import { AppError } from '../../shared/errors/app-error';
import { defaultStorage } from '../../integrations/storage/storage.adapter';
import { validateImageMagicBytes, getImageDimensions } from '../../shared/utils/image-validator.util';
import { queueMediaProcessingJob, waitForMediaJob } from '../../jobs/media.job';

export class MediaService {
  // Generates a strict, collision-free, server-controlled Media ID
  private static generateMediaId(): string {
    const timestamp = Date.now().toString(36);
    const randomHex = crypto.randomBytes(6).toString('hex');
    return `med_${timestamp}${randomHex}`;
  }

  // Validates uploaded buffers via magic-byte sniffing, extension bounds, filename & SVG sanitization
  static validateUploadedAssetBuffer(
    rawBuffer: Buffer,
    originalFilename: string,
    options?: { maxBytes?: number; allowSvg?: boolean }
  ) {
    if (!rawBuffer || rawBuffer.length === 0) {
      throw new AppError(400, 'EMPTY_FILE', 'Uploaded file is empty (0 bytes).');
    }
    const maxBytes = options?.maxBytes ?? 10 * 1024 * 1024;
    if (rawBuffer.length > maxBytes) {
      throw new AppError(400, 'FILE_TOO_LARGE', `File exceeds maximum allowed size of ${maxBytes} bytes.`);
    }

    const safeFilename = sanitizeUploadFilename(originalFilename);
    const sniffed = sniffUploadMediaBytes(rawBuffer);
    if (!sniffed) {
      throw new AppError(400, 'INVALID_FILE_CONTENT', 'File magic bytes do not match a permitted media format.');
    }

    if (sniffed.mime === 'image/svg+xml') {
      if (!options?.allowSvg) {
        throw new AppError(400, 'INVALID_FILE_TYPE', 'SVG uploads are disabled for this endpoint.');
      }
      const sanitizedSvg = sanitizeSvgBuffer(rawBuffer);
      return { safeFilename, sniffed, sanitizedBuffer: sanitizedSvg };
    }

    return { safeFilename, sniffed, sanitizedBuffer: rawBuffer };
  }

  // Prepares file, saves stream, creates DB record, and queues BullMQ job immediately (non-blocking)
  static async prepareAndQueueImage(
    userId: string,
    part: any,
    baseUrl?: string,
    context?: {
      resource?: MediaResource;
      resourceId?: string;
      mediaType?: string;
    }
  ) {
    if (!part || !part.file) {
      throw new AppError(400, 'NO_FILE_PROVIDED', 'An image file is required');
    }

    const rawMime = part.mimetype || '';
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/jpg', 'image/heic', 'image/heif'].includes(rawMime)) {
      throw new AppError(400, 'INVALID_FILE_TYPE', 'Only JPEG, PNG, WebP, and HEIC images are permitted');
    }

    const mediaId = this.generateMediaId();
    const tempFileName = `temp_${mediaId}.tmp`;

    // Save temporary stream while capturing the first bytes for content validation
    const { tempPath, size, initialBuffer } = await defaultStorage.saveTemporaryFile(
      part.file,
      tempFileName
    );

    // Reject 0-byte or empty files immediately (0-byte files are not true image files)
    if (size <= 0 || !initialBuffer || initialBuffer.length === 0) {
      await defaultStorage.deleteFile(tempPath);
      throw new AppError(
        400,
        'EMPTY_FILE',
        `Image "${part.filename || 'file'}" is empty (0 bytes). True image files must contain valid data.`
      );
    }

    // Max 10MB limit per image
    if (size > 10 * 1024 * 1024) {
      await defaultStorage.deleteFile(tempPath);
      throw new AppError(
        400,
        'FILE_TOO_LARGE',
        `Image "${part.filename || 'file'}" exceeds the maximum allowed size of 10MB`
      );
    }

    // Inspect actual magic bytes to reject spoofed files
    const validated = validateImageMagicBytes(initialBuffer);
    if (!validated) {
      await defaultStorage.deleteFile(tempPath);
      throw new AppError(400, 'INVALID_FILE_CONTENT', 'File content is not a valid JPEG, PNG, WebP, or HEIC image');
    }

    // Inspect image dimensions: reject resolutions exceeding 5000x5000px with HTTP 400
    const dimensions = await getImageDimensions(initialBuffer, tempPath);
    if (dimensions) {
      const { width, height } = dimensions;
      if (width > 5000 || height > 5000) {
        await defaultStorage.deleteFile(tempPath);
        throw new AppError(
          400,
          'IMAGE_DIMENSIONS_EXCEEDED',
          `Image "${part.filename || 'file'}" resolution (${width}x${height}) exceeds the maximum allowable limit of 5000x5000px.`
        );
      }
    }

    // Human-readable, domain-driven storage paths (e.g. ads/{adId}/images/{mediaId}/large.webp)
    const resource: MediaResource = context?.resource || 'ads';
    const resourceId = context?.resourceId || 'drafts';
    const mediaType = context?.mediaType || 'images';

    const imagePath = buildMediaPath({ resource, resourceId, mediaType, mediaId, variant: 'image', format: 'webp' });

    // When updating profile avatar: delete previous avatar file and record to keep storage clean
    if ((resource === 'users' || (resource as string) === 'profile') && (mediaType === 'avatar' || mediaType === 'cover')) {
      try {
        // 1. Find existing avatar media assets belonging to this user
        const oldAvatars = await prisma.mediaAsset.findMany({
          where: {
            ownerId: userId,
            entityType: 'USER',
          },
        });

        // 2. Also check if the user profile has an avatarUrl pointing to a media asset
        const userProfile = await prisma.profile.findUnique({
          where: { userId },
          select: { avatarUrl: true },
        });

        const extraIds: string[] = [];
        if (userProfile?.avatarUrl) {
          const match = userProfile.avatarUrl.match(/med_[a-zA-Z0-9]+/);
          if (match) extraIds.push(match[0]);
        }

        const allOld = [
          ...oldAvatars,
          ...(extraIds.length > 0
            ? await prisma.mediaAsset.findMany({ where: { id: { in: extraIds } } })
            : []),
        ];

        // Deduplicate by ID
        const uniqueOld = Array.from(new Map(allOld.map((a) => [a.id, a])).values());

        for (const old of uniqueOld) {
          if (old.storageKey) {
            await defaultStorage.deleteMediaDirectory(path.dirname(old.storageKey)).catch(() => {});
            const fullFile = path.join(defaultStorage.getUploadDir(), ...old.storageKey.split('/'));
            await defaultStorage.deleteFile(fullFile).catch(() => {});
          }
          await defaultStorage.deleteMediaFiles(old.id).catch(() => {});
          await prisma.mediaAsset.delete({ where: { id: old.id } }).catch(() => {});
        }

        // Also clean the user avatar directory on disk directly
        const userAvatarDir = path.join(defaultStorage.getUploadDir(), 'users', userId, 'avatar');
        if (fs.existsSync(userAvatarDir)) {
          await fs.promises.rm(userAvatarDir, { recursive: true, force: true }).catch(() => {});
        }
      } catch (cleanErr) {
        console.warn('[MediaService] Purging previous avatar warning:', cleanErr);
      }
    }

    // Ensure no colliding record exists with identical storageKey before insertion
    await prisma.mediaAsset.deleteMany({
      where: { storageKey: imagePath },
    }).catch(() => {});

    const host = baseUrl || process.env.MEDIA_PUBLIC_BASE_URL || '';
    const cleanHost = host.endsWith('/') ? host.slice(0, -1) : host;

    const relativeVariants = {
      url: imagePath,
    };

    const entityType =
      resource === 'chats'
        ? 'CHAT'
        : resource === 'categories'
        ? 'CATEGORY'
        : resource === 'users' || (resource as string) === 'profile' || (resource as string) === 'user'
        ? 'USER'
        : 'LISTING';

    const safeOriginalName = sanitizeUploadFilename(part.filename || 'image.jpg');

    // Create database record with clean relative paths (NEVER store hardcoded protocol/host URLs in DB)
    await prisma.mediaAsset.create({
      data: {
        id: mediaId,
        ownerId: userId,
        entityType: entityType as any,
        entityId: resourceId || null,
        path: imagePath,
        storageKey: imagePath,
        storage: 'disk',
        originalName: safeOriginalName,
        mimeType: validated.mimeType,
        extension: 'webp',
        sizeBytes: BigInt(size),
        status: 'PROCESSING',
        variants: relativeVariants,
      },
    });

    // Only chat attachments copy raw bytes immediately so realtime socket sends stay instant;
    // listings, categories, and avatars wait briefly for worker WebP optimization before caching.
    if (resource === 'chats') {
      try {
        const fileBuffer = await fs.promises.readFile(tempPath);
        await defaultStorage.writeVariantFile(imagePath, fileBuffer);
      } catch (writeErr) {
        console.warn('[MediaService] Instant storage sync warning:', writeErr);
      }
    }

    // Add job to BullMQ queue without blocking
    const job = await queueMediaProcessingJob({
      mediaId,
      tempPath,
      userId,
      originalName: safeOriginalName,
      mimeType: validated.mimeType,
      fileSize: size,
      baseUrl: cleanHost,
      resource,
      resourceId,
      mediaType,
    });

    const publicVariants = toPublicMediaVariants(relativeVariants, cleanHost);

    return {
      mediaId,
      job,
      tempPath,
      resource,
      status: 'processing',
      width: null as number | null,
      height: null as number | null,
      originalName: safeOriginalName,
      mimeType: validated.mimeType,
      fileSize: size,
      storageKey: imagePath,
      variants: publicVariants,
    };
  }

  // Waits briefly for image optimization/watermarking so saved URLs serve compact WebP assets immediately
  static async finalizeQueuedImages(stagedUploads: any[], resource: string): Promise<void> {
    const normalizedResource = resource === 'profile' || resource === 'user' ? 'users' : resource;
    if (
      (normalizedResource !== 'ads' &&
        normalizedResource !== 'categories' &&
        normalizedResource !== 'users') ||
      stagedUploads.length === 0
    ) {
      return;
    }

    const waitTimeoutMs = normalizedResource === 'ads' ? 8000 : 4000;
    const jobResults = await Promise.all(
      stagedUploads.map((item) => waitForMediaJob(item.job, waitTimeoutMs))
    );

    const mediaIds = stagedUploads.map((item) => item.mediaId);
    const dbAssets = await prisma.mediaAsset.findMany({
      where: { id: { in: mediaIds } },
      select: { id: true, status: true, width: true, height: true, variants: true, failureReason: true },
    });
    const assetMap = new Map(dbAssets.map((asset) => [asset.id, asset]));

    for (let i = 0; i < stagedUploads.length; i++) {
      const item = stagedUploads[i];
      const jobResult = jobResults[i];
      const dbAsset = assetMap.get(item.mediaId);

      if (jobResult?.status === 'FAILED' || dbAsset?.status === 'FAILED') {
        throw new AppError(
          400,
          'IMAGE_PROCESSING_FAILED',
          dbAsset?.failureReason || `Failed to process image "${item.originalName}"`
        );
      }

      if (jobResult?.status === 'READY' || dbAsset?.status === 'READY') {
        item.status = 'ready';
        item.width = jobResult?.width ?? dbAsset?.width ?? null;
        item.height = jobResult?.height ?? dbAsset?.height ?? null;
        const dbVariants = (dbAsset?.variants as Record<string, unknown> | null) || {};
        const thumbKey =
          jobResult?.thumbKey || (typeof dbVariants.thumb === 'string' ? dbVariants.thumb : undefined);
        if (thumbKey) {
          item.thumbKey = thumbKey;
          item.variants = {
            ...(item.variants || {}),
            thumb: toPublicMediaUrl(thumbKey),
          };
        }
        continue;
      }

      // Fallback only if worker didn't complete within wait window, leaving tempPath queued for worker catch-up
      try {
        const destPath = path.join(defaultStorage.getUploadDir(), ...item.storageKey.split('/'));
        if (!fs.existsSync(destPath) && item.tempPath && fs.existsSync(item.tempPath)) {
          const fileBuffer = await fs.promises.readFile(item.tempPath);
          await defaultStorage.writeVariantFile(item.storageKey, fileBuffer);
        }
      } catch (fallbackErr) {
        console.warn('[MediaService] Image fallback sync warning:', fallbackErr);
      }
    }
  }

  // Uploads single image, persists temporary file, and queues job asynchronously (non-blocking)
  static async uploadImage(
    userId: string,
    part: any,
    baseUrl?: string,
    context?: {
      resource?: MediaResource;
      resourceId?: string;
      mediaType?: string;
    }
  ) {
    const staged = await this.prepareAndQueueImage(userId, part, baseUrl, context);
    const publicVariants = toPublicMediaVariants(staged.variants, baseUrl);

    const singleUrl = publicVariants.url || publicVariants.image || publicVariants.large || '';

    return {
      mediaId: staged.mediaId,
      status: 'processing',
      originalName: staged.originalName,
      mimeType: staged.mimeType,
      fileSize: staged.fileSize,
      width: null,
      height: null,
      focalPoint: { x: 0.5, y: 0.5 },
      variants: { url: singleUrl },
      url: singleUrl,
    };
  }

  // Retrieves media metadata by ID
  static async getMedia(mediaId: string, baseUrl?: string) {
    const media = await prisma.mediaAsset.findUnique({
      where: { id: mediaId },
    });

    if (!media) {
      throw new AppError(404, 'MEDIA_NOT_FOUND', 'Media file not found');
    }

    const publicVariants = toPublicMediaVariants(media.variants, baseUrl);
    const singleUrl = publicVariants.url || publicVariants.image || (media.storageKey ? toPublicMediaUrl(media.storageKey, baseUrl) : '');
    const thumbUrl = publicVariants.thumb || publicVariants.thumbnail || publicVariants.card || undefined;

    return {
      mediaId: media.id,
      userId: media.ownerId,
      status: media.status.toLowerCase(),
      mimeType: media.mimeType,
      fileSize: Number(media.sizeBytes),
      width: media.width,
      height: media.height,
      focalPoint: (media.metadata as any)?.focalPoint || { x: 0.5, y: 0.5 },
      variants: {
        url: singleUrl,
        ...(thumbUrl ? { thumb: thumbUrl } : {}),
      },
      url: singleUrl,
      ...(thumbUrl ? { thumbnailUrl: thumbUrl } : {}),
      isAttached: Boolean(media.entityId),
      attachedToId: media.entityId,
      createdAt: media.createdAt,
    };
  }

  // Deletes an unattached image and removes its variants from disk
  static async deleteUnattachedMedia(mediaId: string, userId: string, isSuperAdmin: boolean = false) {
    const media = await prisma.mediaAsset.findUnique({
      where: { id: mediaId },
    });

    if (!media) {
      throw new AppError(404, 'MEDIA_NOT_FOUND', 'Media file not found');
    }

    if (media.ownerId !== userId && !isSuperAdmin) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to delete this media');
    }

    // Delete variants folder on disk
    await defaultStorage.deleteMediaFiles(mediaId);

    // Delete record from database
    await prisma.mediaAsset.delete({
      where: { id: mediaId },
    });

    return { success: true };
  }

  // Background routine: deletes unattached orphan media files older than grace period
  static async cleanupOrphans(gracePeriodHours = 24) {
    const cutoffDate = new Date(Date.now() - gracePeriodHours * 3600 * 1000);

    const orphans = await prisma.mediaAsset.findMany({
      where: {
        categories: { none: {} },
        adImages: { none: {} },
        banners: { none: {} },
        messages: { none: {} },
        NOT: [
          { entityType: 'CHAT', entityId: { not: null } },
          { entityType: 'USER', entityId: { not: null } },
        ],
        createdAt: { lt: cutoffDate },
      },
      take: 100,
    });

    for (const orphan of orphans) {
      const { deletePhysicalMedia } = await import('../admin/admin.media.service');
      await deletePhysicalMedia(orphan);
      await prisma.mediaAsset.delete({ where: { id: orphan.id } }).catch(() => {});
    }

    return orphans.length;
  }
}

