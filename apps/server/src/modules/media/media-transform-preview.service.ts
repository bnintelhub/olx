import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import {
  applyUnifiedSharpTransformations,
  DiskDriver,
  normalizeMediaTransformationConfig,
  normalizeRelativeMediaPath,
  resolveAssetRelativePath,
  toCloudinaryTransformations,
  type CloudinaryTransformationStep,
  type MediaPreset,
  type MediaTransformationConfig,
} from '@olx/shared';
import { prisma } from '../../config/prisma';
import { AppError } from '../../shared/errors/app-error';
import { MediaSettingsService } from './media-settings.service';
import { OffloadedPathsCacheService } from './offloaded-paths-cache.service';

export interface TransformPreviewResult {
  mediaId: string | null;
  relativePath: string;
  originalBytes: number;
  transformedBytes: number;
  savingsPercent: number;
  width: number;
  height: number;
  format: string;
  mimeType: string;
  previewDataUrl: string;
  cloudinaryTransformations: CloudinaryTransformationStep[];
  transformationConfig: MediaTransformationConfig;
}

/**
 * Generates a real-time Sharp preview + Cloudinary transformation array for Admin UI testing
 * without modifying the stored asset or exposing external Cloudinary CDN URLs.
 */
export async function generateMediaTransformPreview(input: {
  mediaId?: string;
  preset?: MediaPreset;
  transformationConfig?: unknown;
}): Promise<TransformPreviewResult> {
  const settings = await MediaSettingsService.getSettings();
  const normalizedConfig = input.transformationConfig
    ? normalizeMediaTransformationConfig(input.transformationConfig)
    : settings.transformationConfig;

  let asset = input.mediaId
    ? await prisma.mediaAsset.findUnique({
        where: { id: input.mediaId },
        select: { id: true, path: true, storageKey: true, storage: true, cloudDeliveryType: true },
      })
    : null;

  if (!asset) {
    asset = await prisma.mediaAsset.findFirst({
      where: {
        status: 'READY',
        deletedAt: null,
        mimeType: { startsWith: 'image/' },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, path: true, storageKey: true, storage: true, cloudDeliveryType: true },
    });
  }

  let sourceBuffer: Buffer | null = null;
  let relativePath = 'sample-preview.png';

  if (asset) {
    const rawRel = resolveAssetRelativePath({ path: asset.path, storageKey: asset.storageKey });
    if (rawRel) {
      relativePath = normalizeRelativeMediaPath(rawRel);
      const localPath = path.join(new DiskDriver().getRootDir(), relativePath);
      if (fs.existsSync(localPath)) {
        sourceBuffer = await fs.promises.readFile(localPath).catch(() => null);
      }

      if (!sourceBuffer && (asset.storage === 'cloudinary' || asset.storage === 'both') && settings.credentialsConfigured) {
        const fetched = await OffloadedPathsCacheService.fetchProxiedCloudAsset({
          relativePath,
          deliveryTypeHint:
            asset.cloudDeliveryType === 'authenticated' || asset.cloudDeliveryType === 'private'
              ? asset.cloudDeliveryType
              : undefined,
        }).catch(() => null);

        if (fetched) {
          const chunks: Buffer[] = [];
          for await (const chunk of fetched.stream) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          sourceBuffer = Buffer.concat(chunks);
        }
      }
    }
  }

  if (!sourceBuffer || sourceBuffer.length === 0) {
    // Generate a clean deterministic 800x520 synthetic marketplace product sample if disk/cloud is empty
    const svgSample = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="520" viewBox="0 0 800 520">
      <rect width="800" height="520" fill="#182230"/>
      <rect x="44" y="44" width="712" height="432" rx="20" fill="#233143" stroke="#3b82f6" stroke-width="3"/>
      <circle cx="240" cy="240" r="95" fill="#0f766e"/>
      <rect x="380" y="150" width="320" height="44" rx="10" fill="#e2e8f0"/>
      <rect x="380" y="218" width="240" height="28" rx="8" fill="#94a3b8"/>
      <rect x="380" y="274" width="180" height="36" rx="10" fill="#3b82f6"/>
      <text x="400" y="425" text-anchor="middle" font-family="Arial, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">BLX ORBIT TRANSFORMATION STUDIO SAMPLE</text>
    </svg>`;
    sourceBuffer = await sharp(Buffer.from(svgSample, 'utf8')).png().toBuffer();
  }

  if (sourceBuffer.length === 0) {
    throw new AppError(404, 'PREVIEW_SOURCE_EMPTY', 'Unable to read source image bytes for transformation preview.');
  }

  const transformed = await applyUnifiedSharpTransformations(sharp, sourceBuffer, normalizedConfig, {
    preset: input.preset,
  });

  const cloudinaryTransformations = toCloudinaryTransformations(normalizedConfig, input.preset);
  const originalBytes = sourceBuffer.length;
  const transformedBytes = transformed.sizeBytes;
  const savingsPercent =
    originalBytes > 0 ? Number((((originalBytes - transformedBytes) / originalBytes) * 100).toFixed(1)) : 0;

  return {
    mediaId: asset?.id ?? null,
    relativePath,
    originalBytes,
    transformedBytes,
    savingsPercent,
    width: transformed.width,
    height: transformed.height,
    format: transformed.format,
    mimeType: transformed.mimeType,
    previewDataUrl: `data:${transformed.mimeType};base64,${transformed.buffer.toString('base64')}`,
    cloudinaryTransformations,
    transformationConfig: normalizedConfig,
  };
}
