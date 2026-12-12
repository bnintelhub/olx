import fs from 'fs';
import path from 'path';
import {
  DEFAULT_MEDIA_TRANSFORMATION_CONFIG,
  DiskDriver,
  MEDIA_PRESETS,
  MediaPreset,
  type MediaTransformationConfig,
  normalizeMediaTransformationConfig,
  normalizeRelativeMediaPath,
} from '@olx/shared';
import { applySharpTransformations } from './sharp-transform.util';

export interface PresetVariantResult {
  preset: MediaPreset;
  relativePath: string;
  sizeBytes: number;
}

/**
 * Generates cached Sharp disk preset files under `<assetDir>/presets/<preset>.<ext>`
 * using ONLY named preset bounds (`thumb`, `card`, `hero`, `avatar`) and unified transformations.
 */
export async function generateDiskPresetVariants(params: {
  sourceBuffer: Buffer;
  assetRelativePath: string;
  diskDriver: DiskDriver;
  presets?: MediaPreset[];
  format?: 'auto' | 'webp' | 'avif';
  quality?: number;
  transformationConfig?: MediaTransformationConfig;
}): Promise<PresetVariantResult[]> {
  const cleanRel = normalizeRelativeMediaPath(params.assetRelativePath);
  const dir = path.posix.dirname(cleanRel);
  const targetConfig =
    params.transformationConfig ??
    normalizeMediaTransformationConfig(undefined, {
      quality: params.quality ?? 80,
      format: params.format ?? 'webp',
    }) ??
    DEFAULT_MEDIA_TRANSFORMATION_CONFIG;

  const targetPresets =
    params.presets ??
    (targetConfig.responsive.enabled && targetConfig.responsive.generatePresets.length > 0
      ? targetConfig.responsive.generatePresets
      : (['thumb', 'card', 'hero', 'avatar'] as MediaPreset[]));

  const results: PresetVariantResult[] = [];
  for (const preset of targetPresets) {
    if (!MEDIA_PRESETS[preset]) continue;
    const out = await applySharpTransformations(params.sourceBuffer, targetConfig, { preset });
    const destRel =
      dir && dir !== '.'
        ? `${dir}/presets/${preset}.${out.format}`
        : `presets/${preset}.${out.format}`;

    await params.diskDriver.put(destRel, out.buffer, {
      contentType: out.mimeType,
    });

    results.push({
      preset,
      relativePath: destRel,
      sizeBytes: out.sizeBytes,
    });
  }

  return results;
}

/**
 * Invalidates cached disk preset variants when an original asset is replaced or deleted.
 */
export async function invalidateDiskPresetVariants(
  assetRelativePath: string,
  diskDriver: DiskDriver
): Promise<void> {
  const cleanRel = normalizeRelativeMediaPath(assetRelativePath);
  const dir = path.posix.dirname(cleanRel);
  const presetsDir =
    dir && dir !== '.'
      ? path.join(diskDriver.getRootDir(), dir, 'presets')
      : path.join(diskDriver.getRootDir(), 'presets');

  if (fs.existsSync(presetsDir)) {
    await fs.promises.rm(presetsDir, { recursive: true, force: true }).catch(() => {});
  }
}
