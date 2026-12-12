import { Worker, Job, Queue } from 'bullmq';
import sharp from 'sharp';
import fs from 'fs';
import os from 'os';
import { getStorageProvider, buildMediaPath, resolveMediaImageProfile } from '@olx/shared';
import { prisma } from '@olx/database';
import { getRedisBullConnection } from '../config/env';
import { MediaProcessingJobData, MediaProcessJobData } from './media/media.types';
import { detectFocalPoint } from './media/focal-point.util';
import { applySharpTransformations } from './media/sharp-transform.util';
import {
  computeSha256,
  createWorkerCloudinaryDriver,
  readWorkerMediaSettings,
  resolveEffectiveUploadMode,
  updateOffloadedRedisSet,
} from '../tasks/worker-storage.helper';
import { generateDiskPresetVariants, invalidateDiskPresetVariants } from './media/preset-variants.util';
import { DiskDriver, resolveEffectiveCloudDeliveryType } from '@olx/shared';

// Re-export types for consumer compatibility
export { MediaProcessingJobData, MediaProcessJobData };

export function startMediaWorker() {
  const connection = getRedisBullConnection();
  const storage = getStorageProvider();
  const diskDriver = new DiskDriver(storage.getRootDir());
  const concurrency = Math.min(4, Math.max(2, os.cpus().length));

  async function persistProcessedImage(params: {
    assetId: string;
    imageKey: string;
    webpBuffer: Buffer;
    thumbKey?: string;
    thumbBuffer?: Buffer | null;
    width: number;
    height: number;
    variants: Record<string, string>;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const settings = await readWorkerMediaSettings();
    const effectiveMode = resolveEffectiveUploadMode(settings);
    const checksum = computeSha256(params.webpBuffer);
    let storedSizeBytes = params.webpBuffer.length + (params.thumbBuffer?.length ?? 0);

    // Clear stale disk preset variants before writing updated image bytes
    await invalidateDiskPresetVariants(params.imageKey, diskDriver).catch(() => {});

    const targetDeliveryType = resolveEffectiveCloudDeliveryType(params.imageKey, settings.cloudinaryAccessType);
    let storageState: 'disk' | 'cloudinary' | 'both' = 'disk';
    let cloudPublicId: string | null = null;
    let cloudVersion: string | null = null;
    let cloudDeliveryType: 'upload' | 'authenticated' | 'private' = targetDeliveryType;
    let localDeletedAt: Date | null = null;
    const contentType = `image/${params.imageKey.split('.').pop() || 'webp'}`;

    if (effectiveMode === 'disk' || effectiveMode === 'both' || !settings.credentialsConfigured) {
      await storage.save({ destinationKey: params.imageKey, streamOrBuffer: params.webpBuffer });
      if (params.thumbBuffer && params.thumbBuffer.length > 0 && params.thumbKey) {
        await storage.save({ destinationKey: params.thumbKey, streamOrBuffer: params.thumbBuffer });
      }
      if (settings.transformationConfig.responsive.enabled) {
        await generateDiskPresetVariants({
          sourceBuffer: params.webpBuffer,
          assetRelativePath: params.imageKey,
          diskDriver,
          transformationConfig: settings.transformationConfig,
        }).catch(() => {});
      }
    }

    if ((effectiveMode === 'both' || effectiveMode === 'cloudinary') && settings.credentialsConfigured) {
      try {
        const cloud = createWorkerCloudinaryDriver(undefined, targetDeliveryType);
        const cloudRes = await cloud.put(params.imageKey, params.webpBuffer, {
          contentType,
          overwrite: true,
          invalidate: true,
          deliveryType: targetDeliveryType,
        });
        cloudPublicId = cloudRes.cloudPublicId;
        cloudVersion = cloudRes.cloudVersion;
        cloudDeliveryType = resolveEffectiveCloudDeliveryType(
          params.imageKey,
          cloudRes.deliveryType || targetDeliveryType
        );

        if (params.thumbBuffer && params.thumbBuffer.length > 0 && params.thumbKey) {
          const thumbDeliveryType = resolveEffectiveCloudDeliveryType(params.thumbKey, cloudDeliveryType);
          await cloud.put(params.thumbKey, params.thumbBuffer, {
            contentType,
            overwrite: true,
            invalidate: true,
            deliveryType: thumbDeliveryType,
          });
          await updateOffloadedRedisSet(params.thumbKey, 'add', cloudVersion, thumbDeliveryType);
        }

        await updateOffloadedRedisSet(params.imageKey, 'add', cloudVersion, cloudDeliveryType);
        storageState = effectiveMode;
        if (effectiveMode === 'cloudinary') {
          localDeletedAt = new Date();
        }
      } catch (cloudErr) {
        // Fallback safely onto disk if cloud mirror upload fails during live user traffic
        if (effectiveMode === 'cloudinary') {
          await storage.save({ destinationKey: params.imageKey, streamOrBuffer: params.webpBuffer });
          if (params.thumbBuffer && params.thumbBuffer.length > 0 && params.thumbKey) {
            await storage.save({ destinationKey: params.thumbKey, streamOrBuffer: params.thumbBuffer });
          }
        }
        storageState = 'disk';
        console.warn(`[Worker - media] Cloud write fell back to disk for ${params.imageKey}:`, (cloudErr as Error).message);
      }
    }

    await prisma.mediaAsset.update({
      where: { id: params.assetId },
      data: {
        status: 'READY',
        path: params.imageKey,
        storageKey: params.imageKey,
        storage: storageState,
        cloudPublicId,
        cloudVersion,
        cloudDeliveryType,
        localDeletedAt,
        checksum,
        width: params.width,
        height: params.height,
        sizeBytes: BigInt(storedSizeBytes),
        variants: params.variants,
        ...(params.metadata ? { metadata: params.metadata as any } : {}),
      },
    }).catch(() => {});
  }

  // Dead Letter Queue for poison jobs (bounded so Core Redis never fills unboundedly)
  const mediaDeadLetterQueue = new Queue('media-dead-letter', {
    connection,
    skipVersionCheck: true,
    defaultJobOptions: {
      removeOnComplete: { count: 2000, age: 30 * 24 * 3600 },
      removeOnFail: { count: 2000, age: 30 * 24 * 3600 },
    },
  });

  mediaDeadLetterQueue.on('error', (err) => {
    console.warn('[Queue - media-dead-letter] Redis connection warning:', err.message);
  });

  // ---------------------------------------------------------------------------
  // Worker 1: Modern MediaAsset Processor ('media-processing' queue)
  // ---------------------------------------------------------------------------
  const assetWorker = new Worker<MediaProcessingJobData>(
    'media-processing',
    async (job: Job<MediaProcessingJobData>) => {
      const {
        assetId,
        ownerId,
        tempStorageKey,
        originalName,
        mimeType,
        extension,
        entityType,
      } = job.data;

      console.log(`[Worker - media-processing] Processing Asset ${assetId} (${originalName})`);

      const tempFullPath = storage.getPath(tempStorageKey);
      if (!fs.existsSync(tempFullPath)) {
        throw new Error(`Temp file not found at ${tempStorageKey}`);
      }

      // Edge case: Reject 0-byte corrupt files immediately
      const tempStat = fs.statSync(tempFullPath);
      if (tempStat.size === 0) {
        if (await storage.exists(tempStorageKey)) {
          await storage.delete(tempStorageKey).catch(() => {});
        }
        await prisma.mediaAsset.update({
          where: { id: assetId },
          data: {
            status: 'FAILED',
            failureReason: 'Uploaded file is 0 bytes (corrupt or empty image)',
          },
        }).catch(() => {});

        throw new Error(`Asset ${assetId} failed: 0 bytes empty file`);
      }

      // Mark status as PROCESSING
      await prisma.mediaAsset.update({
        where: { id: assetId },
        data: { status: 'PROCESSING' },
      });

      const date = new Date();
      const year = date.getUTCFullYear();
      const month = String(date.getUTCMonth() + 1).padStart(2, '0');
      const day = String(date.getUTCDate()).padStart(2, '0');

      const isImage = mimeType.startsWith('image/');
      const isVideo = mimeType.startsWith('video/');

      try {
        if (isImage) {
          const fileBuffer = await fs.promises.readFile(tempFullPath);
          const image = sharp(fileBuffer, { failOn: 'error', limitInputPixels: 64000000 });
          const metadata = await image.metadata();

          const isRotated = metadata.orientation && [5, 6, 7, 8].includes(metadata.orientation);
          const rawWidth = isRotated ? (metadata.height || 0) : (metadata.width || 0);
          const rawHeight = isRotated ? (metadata.width || 0) : (metadata.height || 0);

          if (rawWidth > 6000 || rawHeight > 6000) {
            throw new Error(`Image dimensions ${rawWidth}x${rawHeight} exceed the allowable limit of 6000x6000px.`);
          }

          const profile = resolveMediaImageProfile(entityType);
          const workerSettings = await readWorkerMediaSettings();
          const effectiveConfig = workerSettings.transformationConfig;

          const mainResult = await applySharpTransformations(fileBuffer, effectiveConfig);
          const thumbResult =
            profile.generateThumb !== false
              ? await applySharpTransformations(fileBuffer, effectiveConfig, { preset: 'thumb' })
              : null;
          const width = mainResult.width;
          const height = mainResult.height;

          const focalPoint = await detectFocalPoint(tempFullPath, width, height);

          const baseDir = `images/${year}/${month}/${day}/${assetId}`;
          const imageKey = `${baseDir}/image.${mainResult.format}`;
          const variants: Record<string, string> = { url: imageKey };
          let thumbKey: string | undefined;

          if (thumbResult && thumbResult.buffer.length > 0) {
            thumbKey = `${baseDir}/thumb.${thumbResult.format}`;
            variants.thumb = thumbKey;
          }

          await persistProcessedImage({
            assetId,
            imageKey,
            webpBuffer: mainResult.buffer,
            thumbKey,
            thumbBuffer: thumbResult?.buffer ?? null,
            width,
            height,
            variants,
            metadata: { focalPoint },
          });
        } else if (isVideo) {
          const baseDir = `videos/${year}/${month}/${day}/${assetId}`;
          const destinationKey = `${baseDir}/original.${extension || 'mp4'}`;
          await storage.move(tempStorageKey, destinationKey);

          await prisma.mediaAsset.update({
            where: { id: assetId },
            data: {
              status: 'READY',
              storageKey: destinationKey,
            },
          });
        } else {
          // Documents / other
          const baseDir = `documents/${year}/${month}/${day}/${assetId}`;
          const destinationKey = `${baseDir}/original.${extension || 'pdf'}`;
          await storage.move(tempStorageKey, destinationKey);

          await prisma.mediaAsset.update({
            where: { id: assetId },
            data: {
              status: 'READY',
              storageKey: destinationKey,
            },
          });
        }

        // Clean temp file
        if (await storage.exists(tempStorageKey)) {
          await storage.delete(tempStorageKey).catch(() => {});
        }

        const watermarkTag = isImage && entityType === 'LISTING' ? ' [BLX Orbit Watermarked]' : '';
        console.log(`[Worker - media-processing] Successfully processed Asset ${assetId}${watermarkTag}`);
      } catch (err: any) {
        console.error(`[Worker - media-processing] Failed processing Asset ${assetId}:`, err);
        const attemptsMade = job.attemptsMade;
        const maxAttempts = job.opts.attempts || 3;

        // Clean up partial destination file if any exists
        const baseDir = `images/${year}/${month}/${day}/${assetId}`;
        const imageKey = `${baseDir}/image.webp`;
        try {
          if (await storage.exists(imageKey)) {
            await storage.delete(imageKey).catch(() => {});
          }
        } catch {}

        if (attemptsMade >= maxAttempts) {
          await prisma.mediaAsset.update({
            where: { id: assetId },
            data: {
              status: 'FAILED',
              failureReason: err.message?.substring(0, 250) || 'Processing failed after max retries',
            },
          }).catch(() => {});

          await mediaDeadLetterQueue.add('failed-asset-job', {
            assetId,
            ownerId,
            tempStorageKey,
            originalName,
            error: err.message,
            stack: err.stack,
            failedAt: new Date().toISOString(),
          }).catch(() => {});

          if (await storage.exists(tempStorageKey)) {
            await storage.delete(tempStorageKey).catch(() => {});
          }
        }
        throw err;
      }
    },
    { connection, concurrency, skipVersionCheck: true }
  );

  assetWorker.on('error', (err) => {
    console.warn('[Worker - media-processing] Redis connection warning:', err.message);
  });

  // ---------------------------------------------------------------------------
  // Worker 2: Legacy Media Processor ('media-process' queue)
  // ---------------------------------------------------------------------------
  const legacyWorker = new Worker<MediaProcessJobData>(
    'media-process',
    async (job: Job<MediaProcessJobData>) => {
      const {
        mediaId,
        tempPath,
        userId,
        originalName,
        resource = 'ads',
        resourceId = 'drafts',
        mediaType = 'images',
      } = job.data;

      console.log(`[Worker - media-process (legacy)] Processing Media ID: ${mediaId}`);

      if (!fs.existsSync(tempPath)) {
        throw new Error(`Temporary file not found at: ${tempPath}`);
      }

      const tempStat = fs.statSync(tempPath);
      if (tempStat.size === 0) {
        await fs.promises.unlink(tempPath).catch(() => {});
        await prisma.mediaAsset.update({
          where: { id: mediaId },
          data: {
            status: 'FAILED',
            failureReason: 'Temporary file is 0 bytes (corrupt or empty image)',
          },
        }).catch(() => {});

        throw new Error(`Media ID ${mediaId} failed: 0 bytes empty file`);
      }

      try {
        const fileBuffer = await fs.promises.readFile(tempPath);
        const profile = resolveMediaImageProfile(resource);
        const workerSettings = await readWorkerMediaSettings();
        const effectiveConfig = workerSettings.transformationConfig;

        const mainResult = await applySharpTransformations(fileBuffer, effectiveConfig);
        const thumbResult =
          profile.generateThumb !== false
            ? await applySharpTransformations(fileBuffer, effectiveConfig, { preset: 'thumb' })
            : null;
        const width = mainResult.width;
        const height = mainResult.height;

        const imagePath = buildMediaPath({
          resource,
          resourceId,
          mediaType,
          mediaId,
          variant: 'image',
          format: mainResult.format,
        });
        const variants: Record<string, string> = { url: imagePath };
        let thumbPath: string | undefined;

        if (thumbResult && thumbResult.buffer.length > 0) {
          thumbPath = buildMediaPath({
            resource,
            resourceId,
            mediaType,
            mediaId,
            variant: 'thumb',
            format: thumbResult.format,
          });
          variants.thumb = thumbPath;
        }

        await persistProcessedImage({
          assetId: mediaId,
          imageKey: imagePath,
          webpBuffer: mainResult.buffer,
          thumbKey: thumbPath,
          thumbBuffer: thumbResult?.buffer ?? null,
          width,
          height,
          variants,
        });

        await fs.promises.unlink(tempPath).catch(() => {});
        const watermarkTag = resource === 'ads' ? ' [BLX Orbit Watermarked]' : '';
        console.log(`[Worker - media-process (legacy)] Successfully processed Media ID: ${mediaId}${watermarkTag}`);
        return {
          status: 'READY',
          width,
          height,
          storageKey: imagePath,
          ...(thumbPath ? { thumbKey: thumbPath } : {}),
        };
      } catch (err: any) {
        console.error(`[Worker - media-process (legacy)] Failed processing Media ID: ${mediaId}:`, err);
        const attemptsMade = job.attemptsMade;
        const maxAttempts = job.opts.attempts || 3;

        const imagePath = buildMediaPath({ resource, resourceId, mediaType, mediaId, variant: 'image', format: 'webp' });
        try {
          if (await storage.exists(imagePath)) {
            await storage.delete(imagePath).catch(() => {});
          }
        } catch {}

        if (attemptsMade >= maxAttempts) {
          await prisma.mediaAsset.update({
            where: { id: mediaId },
            data: {
              status: 'FAILED',
              failureReason: err.message?.substring(0, 250) || 'Processing failed after max retries',
            },
          }).catch(() => {});

          await mediaDeadLetterQueue.add('failed-legacy-media-job', {
            mediaId,
            userId,
            originalName,
            error: err.message,
            stack: err.stack,
            failedAt: new Date().toISOString(),
          }).catch(() => {});

          if (fs.existsSync(tempPath)) {
            await fs.promises.unlink(tempPath).catch(() => {});
          }
        }
        throw err;
      }
    },
    { connection, concurrency, skipVersionCheck: true }
  );

  legacyWorker.on('error', (err) => {
    console.warn('[Worker - media-process (legacy)] Redis connection warning:', err.message);
  });

  return {
    assetWorker,
    legacyWorker,
    mediaDeadLetterQueue,
    close: async () => {
      await Promise.all([
        assetWorker.close(),
        legacyWorker.close(),
        mediaDeadLetterQueue.close(),
      ]);
    },
  };
}
