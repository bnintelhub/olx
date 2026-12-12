import crypto from 'crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import { MediaService } from './media.service';
import { MediaCanaryService } from './media-canary.service';
import { MediaWebhookService } from './media-webhook.service';
import {
  clientErrorBeaconSchema,
  internalRollbackSchema,
  mediaIdParamSchema,
} from './media.schema';
import { AppError } from '../../shared/errors/app-error';
import { toPublicMediaUrl, toPublicMediaVariants } from '../../shared/utils/media-url.util';

export class MediaController {
  // POST /v1/media/images - Uploads up to 10 images, generates WebP variants via worker, and records metadata
  static async uploadImages(request: FastifyRequest, reply: FastifyReply) {
    if (!request.isMultipart()) {
      throw new AppError(400, 'INVALID_MULTIPART', 'Request content type must be multipart/form-data');
    }

    const userId = request.user?.id;
    if (!userId) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required to upload media');
    }

    const rawHost = request.headers['x-forwarded-host'] || request.headers.host || 'localhost:5000';
    const cleanHost = String(rawHost).replace(/^(?:https?:\/*)+/i, '').split(',')[0].trim();
    const rawProto = request.headers['x-forwarded-proto'] || request.protocol || 'http';
    const protocol = String(rawProto).includes('https') ? 'https' : 'http';
    const baseUrl = `${protocol}://${cleanHost}`;

    const query = (request.query as any) || {};
    const defaultResource =
      request.url.includes('/ads') || request.url.includes('/listings') || request.url.includes('/upload-images')
        ? 'ads'
        : undefined;
    const rawResource = query.resource || defaultResource;
    // Map profile / user aliases to 'users'
    const resource = rawResource === 'profile' || rawResource === 'user' ? 'users' : rawResource;

    if (!resource) {
      throw new AppError(
        400,
        'RESOURCE_REQUIRED',
        'The "resource" query parameter is required (e.g. ?resource=ads, users, categories, brands, chats, verification, system)'
      );
    }

    const validResources = ['ads', 'users', 'categories', 'brands', 'chats', 'verification', 'system', 'profile', 'user'];
    if (!validResources.includes(resource)) {
      throw new AppError(
        400,
        'INVALID_RESOURCE',
        `Invalid resource "${resource}". Allowed: ${validResources.join(', ')}`
      );
    }

    const resourceId = query.resourceId || (resource === 'users' ? userId : (query.adId || 'drafts'));
    const defaultMediaType = resource === 'users' ? 'avatar' : resource === 'categories' ? 'icon' : resource === 'brands' ? 'logo' : resource === 'chats' ? 'attachments' : 'images';
    const mediaType = query.mediaType || defaultMediaType;

    const parts = request.files();
    const stagedUploads: any[] = [];
    let fileCount = 0;

    // Phase 1: Fast multipart ingestion without blocking the incoming network stream
    for await (const part of parts) {
      fileCount++;
      if (fileCount > 8) {
        throw new AppError(400, 'MAX_FILES_EXCEEDED', 'You can upload a maximum of 8 images per request');
      }

      const staged = await MediaService.prepareAndQueueImage(userId, part, baseUrl, {
        resource,
        resourceId,
        mediaType,
      });
      stagedUploads.push(staged);
    }

    if (stagedUploads.length === 0) {
      throw new AppError(400, 'NO_FILES_UPLOADED', 'Please select at least one image file to upload');
    }

    // Ensure newly uploaded listing images finish BLX Orbit watermarking before URLs are returned
    await MediaService.finalizeQueuedImages(stagedUploads, resource);

    const results = stagedUploads.map((item) => {
      const singleUrl = toPublicMediaUrl(item.storageKey || item.variants.url, baseUrl);
      const rawThumb = item.thumbKey || item.variants?.thumb;
      const thumbUrl = rawThumb ? toPublicMediaUrl(rawThumb, baseUrl) : undefined;
      return {
        mediaId: item.mediaId,
        status: item.status || 'processing',
        originalName: item.originalName,
        mimeType: item.mimeType,
        fileSize: item.fileSize,
        width: item.width ?? null,
        height: item.height ?? null,
        focalPoint: { x: 0.5, y: 0.5 },
        variants: {
          url: singleUrl,
          ...(thumbUrl ? { thumb: thumbUrl } : {}),
        },
        url: singleUrl,
        ...(thumbUrl ? { thumbnailUrl: thumbUrl } : {}),
      };
    });

    return reply.status(201).send({
      success: true,
      data: results,
      count: results.length,
    });
  }

  // Backward-compatible alias
  static readonly uploadImage = MediaController.uploadImages;

  // GET /v1/media/:mediaId - Retrieves media metadata, status, and published variant URLs
  static async getMedia(request: FastifyRequest, reply: FastifyReply) {
    const { mediaId } = mediaIdParamSchema.parse(request.params);
    const data = await MediaService.getMedia(mediaId);

    return reply.status(200).send({
      success: true,
      data,
    });
  }

  // DELETE /v1/media/:mediaId - Deletes an unattached image and removes its files from disk
  static async deleteMedia(request: FastifyRequest, reply: FastifyReply) {
    const { mediaId } = mediaIdParamSchema.parse(request.params);
    const userId = request.user?.id;

    if (!userId) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required');
    }

    const isSuperAdmin = request.user?.role === 'SUPER_ADMIN';
    await MediaService.deleteUnattachedMedia(mediaId, userId, isSuperAdmin);

    return reply.status(200).send({
      success: true,
      message: 'Media deleted successfully',
    });
  }

  // POST /v1/media/client-error - Browser-side failure beacon for Cloudinary-redirected assets
  static async reportClientError(request: FastifyRequest, reply: FastifyReply) {
    const parsed = clientErrorBeaconSchema.parse(request.body || {});
    const result = await MediaCanaryService.recordBrowserErrorBeacon({
      path: parsed.path,
      status: parsed.status,
      error: parsed.error,
      ipAddress: request.ip,
    });

    return reply.status(202).send({
      success: true,
      data: result,
    });
  }

  // POST /v1/media/internal/rollback - Internal webhook called by external health check daemon
  static async internalRollback(request: FastifyRequest, reply: FastifyReply) {
    const expectedToken = process.env.MEDIA_INTERNAL_HEALTH_TOKEN;
    const providedToken = String(request.headers['x-internal-health-token'] || '');

    if (!expectedToken || !providedToken) {
      throw new AppError(403, 'FORBIDDEN', 'Invalid internal rollback token');
    }

    const expectedBuf = Buffer.from(expectedToken, 'utf8');
    const providedBuf = Buffer.from(providedToken, 'utf8');
    if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      throw new AppError(403, 'FORBIDDEN', 'Invalid internal rollback token');
    }

    const body = internalRollbackSchema.parse(request.body || {});
    const result = await MediaCanaryService.triggerKillSwitch({
      reason: body.reason,
      ipAddress: request.ip,
      markUnhealthy: true,
    });

    return reply.status(200).send({
      success: true,
      data: result,
    });
  }

  // POST /v1/webhooks/cloudinary - Signed Cloudinary webhook handler
  static async handleCloudinaryWebhook(request: FastifyRequest, reply: FastifyReply) {
    const rawBody =
      typeof (request as any).rawBody === 'string'
        ? (request as any).rawBody
        : JSON.stringify(request.body || {});

    const timestamp = request.headers['x-cld-timestamp'] ? String(request.headers['x-cld-timestamp']) : undefined;
    const signature = request.headers['x-cld-signature'] ? String(request.headers['x-cld-signature']) : undefined;

    const result = await MediaWebhookService.handleCloudinaryWebhook({
      rawBody,
      timestamp,
      signature,
      payload: (request.body as Record<string, any>) || {},
      ipAddress: request.ip,
    });

    return reply.status(200).send({
      success: true,
      data: result,
    });
  }
}

