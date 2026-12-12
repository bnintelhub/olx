import { MEDIA_PRESETS, type MediaPreset } from '../storage/storage.driver';

export type TransformationCropMode = 'limit' | 'fill' | 'fit' | 'scale' | 'crop' | 'thumb';
export type TransformationGravity =
  | 'auto'
  | 'center'
  | 'north'
  | 'south'
  | 'east'
  | 'west'
  | 'south_east'
  | 'south_west'
  | 'north_east'
  | 'north_west';
export type TransformationTargetFormat = 'auto' | 'webp' | 'avif' | 'jpeg' | 'png';
export type TransformationQualityPreset = 'auto' | 'auto:best' | 'auto:good' | 'auto:eco' | 'auto:low';
export type TransformationOverlayMode = 'brand_svg' | 'text' | 'image';
export type TransformationOverlayGravity =
  | 'south_east'
  | 'south_west'
  | 'north_east'
  | 'north_west'
  | 'center';

export interface MediaTransformationConfig {
  resizing: {
    enabled: boolean;
    width: number | null;
    height: number | null;
    crop: TransformationCropMode;
    gravity: TransformationGravity;
  };
  formatConversion: {
    enabled: boolean;
    format: TransformationTargetFormat;
  };
  effects: {
    enabled: boolean;
    angle: number;
    grayscale: boolean;
    blur: number;
    sharpen: number;
    brightness: number;
    contrast: number;
    outline: {
      enabled: boolean;
      width: number;
      color: string;
    };
  };
  overlay: {
    enabled: boolean;
    mode: TransformationOverlayMode;
    text: string;
    imagePublicId: string;
    gravity: TransformationOverlayGravity;
    opacity: number;
    fontSize: number;
    color: string;
  };
  optimization: {
    enabled: boolean;
    quality: TransformationQualityPreset | number;
    stripMetadata: boolean;
    progressive: boolean;
    smartCompression: boolean;
  };
  responsive: {
    enabled: boolean;
    breakpoints: number[];
    dprAuto: boolean;
    generatePresets: MediaPreset[];
  };
}

export type CloudinaryTransformationStep = Record<string, string | number | boolean | Record<string, unknown>>;

export interface LegacyTransformationFallback {
  quality?: number;
  format?: string;
  maxDimension?: number;
  watermarkEnabled?: boolean;
  stripMetadata?: boolean;
}

export const DEFAULT_MEDIA_TRANSFORMATION_CONFIG: MediaTransformationConfig = {
  resizing: {
    enabled: false,
    width: 1600,
    height: 1200,
    crop: 'limit',
    gravity: 'auto',
  },
  formatConversion: {
    enabled: true,
    format: 'webp',
  },
  effects: {
    enabled: false,
    angle: 0,
    grayscale: false,
    blur: 0,
    sharpen: 0,
    brightness: 0,
    contrast: 0,
    outline: {
      enabled: false,
      width: 6,
      color: '#8B4513',
    },
  },
  overlay: {
    enabled: false,
    mode: 'brand_svg',
    text: 'BLX Orbit',
    imagePublicId: '',
    gravity: 'south_east',
    opacity: 75,
    fontSize: 24,
    color: '#FFFFFF',
  },
  optimization: {
    enabled: true,
    quality: 80,
    stripMetadata: true,
    progressive: true,
    smartCompression: true,
  },
  responsive: {
    enabled: true,
    breakpoints: [320, 640, 960, 1280],
    dprAuto: true,
    generatePresets: ['thumb', 'card', 'hero', 'avatar'],
  },
};

const VALID_CROPS = new Set<TransformationCropMode>(['limit', 'fill', 'fit', 'scale', 'crop', 'thumb']);
const VALID_GRAVITIES = new Set<TransformationGravity>([
  'auto',
  'center',
  'north',
  'south',
  'east',
  'west',
  'south_east',
  'south_west',
  'north_east',
  'north_west',
]);
const VALID_FORMATS = new Set<TransformationTargetFormat>(['auto', 'webp', 'avif', 'jpeg', 'png']);
const VALID_OVERLAY_GRAVITIES = new Set<TransformationOverlayGravity>([
  'south_east',
  'south_west',
  'north_east',
  'north_west',
  'center',
]);
const VALID_PRESETS = new Set<MediaPreset>(['thumb', 'card', 'hero', 'avatar']);
const VALID_QUALITY_PRESETS = new Set<TransformationQualityPreset>([
  'auto',
  'auto:best',
  'auto:good',
  'auto:eco',
  'auto:low',
]);

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeColor(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed) || /^[a-zA-Z]{3,20}$/.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}

function toCloudinaryColor(color: string): string {
  const clean = color.trim();
  if (clean.startsWith('#')) {
    return `rgb:${clean.slice(1)}`;
  }
  return clean;
}

/**
 * Normalizes persisted or admin-submitted transformation settings alongside legacy defaults.
 */
export function normalizeMediaTransformationConfig(
  raw?: unknown,
  legacy?: LegacyTransformationFallback
): MediaTransformationConfig {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, any>) : {};

  const legacyFormat =
    legacy?.format && VALID_FORMATS.has(legacy.format.toLowerCase() as TransformationTargetFormat)
      ? (legacy.format.toLowerCase() as TransformationTargetFormat)
      : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.formatConversion.format;

  const resizingRaw = obj.resizing && typeof obj.resizing === 'object' ? obj.resizing : {};
  const formatRaw = obj.formatConversion && typeof obj.formatConversion === 'object' ? obj.formatConversion : {};
  const effectsRaw = obj.effects && typeof obj.effects === 'object' ? obj.effects : {};
  const outlineRaw = effectsRaw.outline && typeof effectsRaw.outline === 'object' ? effectsRaw.outline : {};
  const overlayRaw = obj.overlay && typeof obj.overlay === 'object' ? obj.overlay : {};
  const optimizationRaw = obj.optimization && typeof obj.optimization === 'object' ? obj.optimization : {};
  const responsiveRaw = obj.responsive && typeof obj.responsive === 'object' ? obj.responsive : {};

  let quality: TransformationQualityPreset | number =
    legacy?.quality !== undefined
      ? clampInt(legacy.quality, 1, 100, 80)
      : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.optimization.quality;

  if (typeof optimizationRaw.quality === 'string' && VALID_QUALITY_PRESETS.has(optimizationRaw.quality as TransformationQualityPreset)) {
    quality = optimizationRaw.quality as TransformationQualityPreset;
  } else if (optimizationRaw.quality !== undefined) {
    quality = clampInt(optimizationRaw.quality, 1, 100, 80);
  }

  const breakpoints = Array.isArray(responsiveRaw.breakpoints)
    ? Array.from(
        new Set<number>(
          responsiveRaw.breakpoints
            .map((n: unknown) => clampInt(n, 100, 3840, 0))
            .filter((n: number) => n >= 100)
        )
      ).sort((a, b) => a - b)
    : [...DEFAULT_MEDIA_TRANSFORMATION_CONFIG.responsive.breakpoints];

  const generatePresets = Array.isArray(responsiveRaw.generatePresets)
    ? (responsiveRaw.generatePresets.filter((p: unknown) => VALID_PRESETS.has(p as MediaPreset)) as MediaPreset[])
    : [...DEFAULT_MEDIA_TRANSFORMATION_CONFIG.responsive.generatePresets];

  const fallbackDim = legacy?.maxDimension ? clampInt(legacy.maxDimension, 64, 4096, 1600) : 1600;

  return {
    resizing: {
      enabled:
        typeof resizingRaw.enabled === 'boolean'
          ? resizingRaw.enabled
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.resizing.enabled,
      width:
        resizingRaw.width === null
          ? null
          : clampInt(resizingRaw.width ?? fallbackDim, 16, 4096, fallbackDim),
      height:
        resizingRaw.height === null
          ? null
          : clampInt(resizingRaw.height ?? 1200, 16, 4096, 1200),
      crop: VALID_CROPS.has(resizingRaw.crop) ? resizingRaw.crop : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.resizing.crop,
      gravity: VALID_GRAVITIES.has(resizingRaw.gravity)
        ? resizingRaw.gravity
        : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.resizing.gravity,
    },
    formatConversion: {
      enabled:
        typeof formatRaw.enabled === 'boolean'
          ? formatRaw.enabled
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.formatConversion.enabled,
      format: VALID_FORMATS.has(formatRaw.format) ? formatRaw.format : legacyFormat,
    },
    effects: {
      enabled:
        typeof effectsRaw.enabled === 'boolean'
          ? effectsRaw.enabled
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.enabled,
      angle: clampInt(effectsRaw.angle, -360, 360, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.angle),
      grayscale:
        typeof effectsRaw.grayscale === 'boolean'
          ? effectsRaw.grayscale
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.grayscale,
      blur: clampInt(effectsRaw.blur, 0, 2000, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.blur),
      sharpen: clampInt(effectsRaw.sharpen, 0, 400, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.sharpen),
      brightness: clampInt(effectsRaw.brightness, -99, 100, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.brightness),
      contrast: clampInt(effectsRaw.contrast, -100, 100, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.contrast),
      outline: {
        enabled:
          typeof outlineRaw.enabled === 'boolean'
            ? outlineRaw.enabled
            : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.outline.enabled,
        width: clampInt(outlineRaw.width, 1, 50, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.outline.width),
        color: sanitizeColor(outlineRaw.color, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.effects.outline.color),
      },
    },
    overlay: {
      enabled:
        typeof overlayRaw.enabled === 'boolean'
          ? overlayRaw.enabled
          : Boolean(legacy?.watermarkEnabled),
      mode:
        overlayRaw.mode === 'text' || overlayRaw.mode === 'image' || overlayRaw.mode === 'brand_svg'
          ? overlayRaw.mode
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.overlay.mode,
      text:
        typeof overlayRaw.text === 'string' && overlayRaw.text.trim()
          ? overlayRaw.text.trim().slice(0, 60)
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.overlay.text,
      imagePublicId:
        typeof overlayRaw.imagePublicId === 'string'
          ? overlayRaw.imagePublicId.trim().slice(0, 180)
          : '',
      gravity: VALID_OVERLAY_GRAVITIES.has(overlayRaw.gravity)
        ? overlayRaw.gravity
        : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.overlay.gravity,
      opacity: clampInt(overlayRaw.opacity, 10, 100, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.overlay.opacity),
      fontSize: clampInt(overlayRaw.fontSize, 12, 120, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.overlay.fontSize),
      color: sanitizeColor(overlayRaw.color, DEFAULT_MEDIA_TRANSFORMATION_CONFIG.overlay.color),
    },
    optimization: {
      enabled:
        typeof optimizationRaw.enabled === 'boolean'
          ? optimizationRaw.enabled
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.optimization.enabled,
      quality,
      stripMetadata:
        typeof optimizationRaw.stripMetadata === 'boolean'
          ? optimizationRaw.stripMetadata
          : legacy?.stripMetadata ?? DEFAULT_MEDIA_TRANSFORMATION_CONFIG.optimization.stripMetadata,
      progressive:
        typeof optimizationRaw.progressive === 'boolean'
          ? optimizationRaw.progressive
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.optimization.progressive,
      smartCompression:
        typeof optimizationRaw.smartCompression === 'boolean'
          ? optimizationRaw.smartCompression
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.optimization.smartCompression,
    },
    responsive: {
      enabled:
        typeof responsiveRaw.enabled === 'boolean'
          ? responsiveRaw.enabled
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.responsive.enabled,
      breakpoints:
        breakpoints.length > 0 ? breakpoints : [...DEFAULT_MEDIA_TRANSFORMATION_CONFIG.responsive.breakpoints],
      dprAuto:
        typeof responsiveRaw.dprAuto === 'boolean'
          ? responsiveRaw.dprAuto
          : DEFAULT_MEDIA_TRANSFORMATION_CONFIG.responsive.dprAuto,
      generatePresets:
        generatePresets.length > 0
          ? generatePresets
          : [...DEFAULT_MEDIA_TRANSFORMATION_CONFIG.responsive.generatePresets],
    },
  };
}

/**
 * Resolves numeric quality (1-100) for encoders like Sharp that do not support symbolic strings like "auto".
 */
export function resolveNumericQuality(quality: TransformationQualityPreset | number, fallback = 80): number {
  if (typeof quality === 'number' && Number.isFinite(quality)) {
    return clampInt(quality, 1, 100, fallback);
  }
  switch (quality) {
    case 'auto:best':
      return 92;
    case 'auto:good':
      return 82;
    case 'auto:eco':
      return 68;
    case 'auto:low':
      return 52;
    case 'auto':
    default:
      return 80;
  }
}

/**
 * Converts the vendor-agnostic transformation config into a Cloudinary SDK transformation array.
 */
export function toCloudinaryTransformations(
  config: MediaTransformationConfig,
  preset?: MediaPreset
): CloudinaryTransformationStep[] {
  const steps: CloudinaryTransformationStep[] = [];

  if (preset && MEDIA_PRESETS[preset]) {
    const spec = MEDIA_PRESETS[preset];
    steps.push({
      width: spec.maxWidth,
      height: spec.maxHeight,
      crop: spec.fit === 'cover' ? 'fill' : 'limit',
      ...(spec.fit === 'cover' ? { gravity: 'auto' } : {}),
    });
  } else if (config.resizing.enabled) {
    const resizeStep: CloudinaryTransformationStep = {
      crop: config.resizing.crop,
    };
    if (config.resizing.width) resizeStep.width = config.resizing.width;
    if (config.resizing.height) resizeStep.height = config.resizing.height;
    if (['fill', 'crop', 'thumb'].includes(config.resizing.crop)) {
      resizeStep.gravity = config.resizing.gravity;
    }
    steps.push(resizeStep);
  }

  if (config.effects.enabled) {
    if (config.effects.angle !== 0) {
      steps.push({ angle: config.effects.angle });
    }
    if (config.effects.grayscale) {
      steps.push({ effect: 'grayscale' });
    }
    if (config.effects.blur > 0) {
      steps.push({ effect: `blur:${config.effects.blur}` });
    }
    if (config.effects.sharpen > 0) {
      steps.push({ effect: `sharpen:${config.effects.sharpen}` });
    }
    if (config.effects.brightness !== 0) {
      steps.push({ effect: `brightness:${config.effects.brightness}` });
    }
    if (config.effects.contrast !== 0) {
      steps.push({ effect: `contrast:${config.effects.contrast}` });
    }
    if (config.effects.outline.enabled) {
      steps.push({
        effect: `outline:${config.effects.outline.width}`,
        color: config.effects.outline.color,
      });
    }
  }

  if (config.overlay.enabled) {
    if (config.overlay.mode === 'image' && config.overlay.imagePublicId) {
      steps.push({
        overlay: config.overlay.imagePublicId.replace(/\//g, ':'),
        gravity: config.overlay.gravity,
        opacity: config.overlay.opacity,
        x: 16,
        y: 16,
      });
    } else {
      const label = config.overlay.text || 'BLX Orbit';
      steps.push({
        overlay: {
          font_family: 'Arial',
          font_size: config.overlay.fontSize,
          font_weight: 'bold',
          text: label,
        },
        color: toCloudinaryColor(config.overlay.color),
        gravity: config.overlay.gravity,
        opacity: config.overlay.opacity,
        x: 18,
        y: 16,
      });
    }
  }

  if (config.optimization.enabled) {
    steps.push({
      quality: config.optimization.smartCompression ? config.optimization.quality : resolveNumericQuality(config.optimization.quality),
      ...(config.optimization.stripMetadata ? { flags: 'strip_profile' } : {}),
    });
  }

  if (config.formatConversion.enabled) {
    steps.push({
      fetch_format: config.formatConversion.format,
    });
  }

  if (config.responsive.enabled && config.responsive.dprAuto) {
    steps.push({ dpr: 'auto' });
  }

  return steps;
}
