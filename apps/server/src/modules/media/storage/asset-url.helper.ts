import {
  AssetUrlDescriptor,
  CloudinaryDriver,
  MEDIA_PRESETS,
  MediaPreset,
  normalizeRelativeMediaPath,
  resolveAssetRelativePath,
} from '@olx/shared';
import { MediaSettingsSnapshot } from '../media-settings.service';

const cloudinaryUrlBuilder = new CloudinaryDriver({
  getConfig: async () => {
    throw new Error('URL builder only');
  },
});

export interface AssetWithUrlHelper extends AssetUrlDescriptor {
  url: (preset?: MediaPreset) => string;
}

/**
 * Resolves either a stable public /media/<relative-path> URL (disk / auto default)
 * or direct versioned Cloudinary preset URL when serving from Cloudinary.
 */
export function resolveMediaAssetUrl(
  asset: AssetUrlDescriptor | string,
  options?: {
    preset?: MediaPreset;
    settings?: Pick<
      MediaSettingsSnapshot,
      'cloudName' | 'servingMode' | 'cloudinaryHealthy' | 'optimizationFormat' | 'optimizationQuality'
    > & { proxyThroughWebsite?: boolean };
    preferCloud?: boolean;
  }
): string {
  const descriptor: AssetUrlDescriptor = typeof asset === 'string' ? { path: asset } : asset;
  const relPath = resolveAssetRelativePath(descriptor);
  if (!relPath) return '';

  const cleanRel = normalizeRelativeMediaPath(relPath);
  const preset = options?.preset;
  const settings = options?.settings;
  const isStoredInCloud = descriptor.storage === 'cloudinary' || descriptor.storage === 'both';

  const allowDirectCloud = settings?.proxyThroughWebsite === false;
  const shouldUseCloud = Boolean(
    allowDirectCloud &&
      settings?.cloudName &&
      settings?.cloudinaryHealthy !== false &&
      isStoredInCloud &&
      (options?.preferCloud || settings?.servingMode === 'cloudinary')
  );

  if (shouldUseCloud && settings?.cloudName) {
    const formatOverride =
      settings.optimizationFormat === 'webp' || settings.optimizationFormat === 'avif'
        ? settings.optimizationFormat
        : 'auto';

    return cloudinaryUrlBuilder.formatDeliveryUrl({
      cloudName: settings.cloudName,
      relativePath: cleanRel,
      preset,
      version: descriptor.cloudVersion ?? null,
      formatOverride,
      qualityOverride: settings.optimizationQuality,
    });
  }

  // Disk serving preserves public /media/<relative-path> stability and optional preset cache file path
  if (!preset) {
    return `/media/${cleanRel}`;
  }

  // Cloud/website-proxied assets route preset transforms through the first-party website /media handler
  if (isStoredInCloud && settings?.servingMode !== 'disk' && settings?.proxyThroughWebsite !== false) {
    return preset in MEDIA_PRESETS ? `/media/${cleanRel}?preset=${preset}` : `/media/${cleanRel}`;
  }

  // Named presets (thumb, card, hero, avatar) map deterministically without raw transform params
  const presetKey = preset in MEDIA_PRESETS ? `${preset}.webp` : null;
  if (!presetKey) return `/media/${cleanRel}`;

  const lastSlash = cleanRel.lastIndexOf('/');
  const dir = lastSlash >= 0 ? cleanRel.slice(0, lastSlash) : '';
  return dir ? `/media/${dir}/presets/${presetKey}` : `/media/${cleanRel}`;
}

/**
 * Wraps an asset record with `.url(preset?)` helper per Core Design / Step 6 specification.
 */
export function withAssetUrlHelper<T extends AssetUrlDescriptor>(
  asset: T,
  settings?: Pick<
    MediaSettingsSnapshot,
    'cloudName' | 'servingMode' | 'cloudinaryHealthy' | 'optimizationFormat' | 'optimizationQuality'
  > & { proxyThroughWebsite?: boolean }
): T & AssetWithUrlHelper {
  return {
    ...asset,
    url: (preset?: MediaPreset) => resolveMediaAssetUrl(asset, { preset, settings }),
  };
}
