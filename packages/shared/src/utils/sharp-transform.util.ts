import { MEDIA_PRESETS, type MediaPreset } from '../storage/storage.driver';
import {
  type MediaTransformationConfig,
  type TransformationGravity,
  type TransformationOverlayGravity,
  resolveNumericQuality,
} from './media-transformation.util';

export interface SharpTransformResult {
  buffer: Buffer;
  format: 'webp' | 'avif' | 'jpeg' | 'png';
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
}

const OVERLAY_GRAVITY_MAP: Record<TransformationOverlayGravity, string> = {
  south_east: 'southeast',
  south_west: 'southwest',
  north_east: 'northeast',
  north_west: 'northwest',
  center: 'center',
};

function mapGravity(gravity: TransformationGravity, sharpFactory: any): string {
  if (gravity === 'auto') {
    return sharpFactory?.strategy?.attention || 'attention';
  }
  switch (gravity) {
    case 'south_east':
      return 'southeast';
    case 'south_west':
      return 'southwest';
    case 'north_east':
      return 'northeast';
    case 'north_west':
      return 'northwest';
    default:
      return gravity;
  }
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildTextOverlaySvg(params: {
  text: string;
  fontSize: number;
  color: string;
  opacity: number;
  canvasWidth: number;
}): Buffer {
  const safeText = escapeXml(params.text || 'BLX Orbit');
  const maxWidth = Math.max(
    140,
    Math.min(Math.round(params.canvasWidth * 0.45), Math.round(safeText.length * params.fontSize * 0.72 + 28))
  );
  const height = Math.max(36, Math.round(params.fontSize * 1.6));
  const fillOpacity = Math.max(0.1, Math.min(1, params.opacity / 100));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${maxWidth}" height="${height}" viewBox="0 0 ${maxWidth} ${height}">
    <text x="50%" y="56%" text-anchor="middle" dominant-baseline="middle"
      font-family="Arial, Helvetica, sans-serif" font-weight="700"
      font-size="${params.fontSize}" fill="${params.color}" fill-opacity="${fillOpacity}"
      stroke="rgba(0,0,0,0.45)" stroke-width="1.2" paint-order="stroke">${safeText}</text>
  </svg>`;

  return Buffer.from(svg, 'utf8');
}

function defaultBrandWatermarkSvg(w: number, h: number): string {
  const fontSize = Math.max(12, Math.round(h * 0.42));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <text x="50%" y="56%" text-anchor="middle" dominant-baseline="middle"
      font-family="Arial, Helvetica, sans-serif" font-weight="800"
      font-size="${fontSize}" fill="rgba(255,255,255,0.82)" stroke="rgba(0,0,0,0.5)" stroke-width="1.5" paint-order="stroke">BLX Orbit</text>
  </svg>`;
}

/**
 * Decoupled Sharp pipeline adapter consuming the shared MediaTransformationConfig.
 * Accepts sharpFactory via DI so @olx/shared stays browser-safe for Vite frontends.
 */
export async function applyUnifiedSharpTransformations(
  sharpFactory: any,
  inputBuffer: Buffer,
  config: MediaTransformationConfig,
  options?: {
    preset?: MediaPreset;
    overlayImageBuffer?: Buffer | null;
    brandSvgBuilder?: (w: number, h: number) => string;
  }
): Promise<SharpTransformResult> {
  let pipeline = sharpFactory(inputBuffer, { failOnError: false }).rotate();

  if (config.optimization.enabled && !config.optimization.stripMetadata) {
    pipeline = pipeline.keepMetadata();
  }

  if (config.effects.enabled && config.effects.angle !== 0) {
    pipeline = pipeline.rotate(config.effects.angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } });
  }

  if (options?.preset && MEDIA_PRESETS[options.preset]) {
    const spec = MEDIA_PRESETS[options.preset];
    pipeline = pipeline.resize({
      width: spec.maxWidth,
      height: spec.maxHeight,
      fit: spec.fit === 'cover' ? 'cover' : 'inside',
      position: spec.fit === 'cover' ? mapGravity('auto', sharpFactory) : undefined,
      withoutEnlargement: spec.fit !== 'cover',
    });
  } else if (config.resizing.enabled && (config.resizing.width || config.resizing.height)) {
    const crop = config.resizing.crop;
    const fit =
      crop === 'fill' || crop === 'thumb' || crop === 'crop'
        ? 'cover'
        : crop === 'scale'
          ? 'fill'
          : 'inside';
    const position = fit === 'cover' ? mapGravity(config.resizing.gravity, sharpFactory) : undefined;

    pipeline = pipeline.resize({
      width: config.resizing.width ?? undefined,
      height: config.resizing.height ?? undefined,
      fit,
      position,
      withoutEnlargement: crop === 'limit' || crop === 'fit',
    });
  }

  if (config.effects.enabled) {
    if (config.effects.grayscale) {
      pipeline = pipeline.grayscale();
    }
    if (config.effects.blur > 0) {
      const sigma = Math.max(0.3, Math.min(80, Number((config.effects.blur / 25).toFixed(2))));
      pipeline = pipeline.blur(sigma);
    }
    if (config.effects.sharpen > 0) {
      const sigma = Math.max(0.5, Math.min(8, Number((0.5 + config.effects.sharpen / 100).toFixed(2))));
      pipeline = pipeline.sharpen({ sigma });
    }
    if (config.effects.brightness !== 0) {
      const factor = Math.max(0.15, Math.min(2.5, 1 + config.effects.brightness / 100));
      pipeline = pipeline.modulate({ brightness: factor });
    }
    if (config.effects.contrast !== 0) {
      const alpha = Math.max(0.25, Math.min(2.5, 1 + config.effects.contrast / 100));
      const beta = Math.round(128 * (1 - alpha));
      pipeline = pipeline.linear(alpha, beta);
    }
    if (config.effects.outline.enabled && config.effects.outline.width > 0) {
      const borderWidth = config.effects.outline.width;
      pipeline = pipeline.extend({
        top: borderWidth,
        bottom: borderWidth,
        left: borderWidth,
        right: borderWidth,
        background: config.effects.outline.color || '#8B4513',
      });
    }
  }

  const intermediateBuffer = await pipeline.toBuffer({ resolveWithObject: true });
  const canvasW = intermediateBuffer.info.width || 800;
  const canvasH = intermediateBuffer.info.height || 600;
  let compositePipeline = sharpFactory(intermediateBuffer.data);

  if (config.overlay.enabled) {
    const gravity = OVERLAY_GRAVITY_MAP[config.overlay.gravity] || 'southeast';

    if (config.overlay.mode === 'image' && options?.overlayImageBuffer) {
      const targetWidth = Math.max(48, Math.round(canvasW * 0.18));
      const wmPng = await sharpFactory(options.overlayImageBuffer)
        .resize({ width: targetWidth, withoutEnlargement: true })
        .png()
        .toBuffer();
      compositePipeline = compositePipeline.composite([
        {
          input: wmPng,
          gravity,
          blend: 'over',
        },
      ]);
    } else if (config.overlay.mode === 'text') {
      const svgBuf = buildTextOverlaySvg({
        text: config.overlay.text,
        fontSize: config.overlay.fontSize,
        color: config.overlay.color,
        opacity: config.overlay.opacity,
        canvasWidth: canvasW,
      });
      compositePipeline = compositePipeline.composite([
        {
          input: svgBuf,
          gravity,
          blend: 'over',
        },
      ]);
    } else {
      const minDim = Math.min(canvasW, canvasH);
      const scaleW = Math.max(96, Math.round(minDim * 0.22));
      const scaleH = Math.round(scaleW * 0.36);
      const svgText = options?.brandSvgBuilder
        ? options.brandSvgBuilder(scaleW, scaleH)
        : defaultBrandWatermarkSvg(scaleW, scaleH);
      compositePipeline = compositePipeline.composite([
        {
          input: Buffer.from(svgText, 'utf8'),
          gravity,
          blend: 'over',
        },
      ]);
    }
  }

  const quality = config.optimization.enabled ? resolveNumericQuality(config.optimization.quality, 80) : 85;
  const requestedFormat = config.formatConversion.enabled ? config.formatConversion.format : 'webp';
  const targetFormat: 'webp' | 'avif' | 'jpeg' | 'png' =
    requestedFormat === 'auto' ? 'webp' : requestedFormat;

  const progressive = config.optimization.enabled ? config.optimization.progressive : true;
  const effort = config.optimization.enabled && config.optimization.smartCompression ? 4 : 2;

  switch (targetFormat) {
    case 'avif':
      compositePipeline = compositePipeline.avif({ quality: Math.max(30, quality - 12), effort });
      break;
    case 'jpeg':
      compositePipeline = compositePipeline.jpeg({ quality, progressive, mozjpeg: true });
      break;
    case 'png':
      compositePipeline = compositePipeline.png({ compressionLevel: 9, progressive });
      break;
    case 'webp':
    default:
      compositePipeline = compositePipeline.webp({ quality, effort, smartSubsample: true });
      break;
  }

  const out = await compositePipeline.toBuffer({ resolveWithObject: true });
  return {
    buffer: out.data,
    format: targetFormat,
    mimeType: `image/${targetFormat}`,
    width: out.info.width || canvasW,
    height: out.info.height || canvasH,
    sizeBytes: out.info.size || out.data.length,
  };
}
