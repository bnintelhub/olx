import { FastifyReply, FastifyRequest } from 'fastify';
import { MediaService } from './media.service';
import { mediaIdParamSchema } from './media.schema';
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
      return {
        mediaId: item.mediaId,
        status: item.status || 'processing',
        originalName: item.originalName,
        mimeType: item.mimeType,
        fileSize: item.fileSize,
        width: item.width ?? null,
        height: item.height ?? null,
        focalPoint: { x: 0.5, y: 0.5 },
        variants: { url: singleUrl },
        url: singleUrl,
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
}

