import sharp from 'sharp';
import {
  MediaImageProfile,
  resolveMediaImageProfile,
} from '@olx/shared';

const WATERMARK_VIEWBOX_WIDTH = 226;
const WATERMARK_VIEWBOX_HEIGHT = 64;
const WATERMARK_ASPECT = WATERMARK_VIEWBOX_WIDTH / WATERMARK_VIEWBOX_HEIGHT;

const TARGET_WIDTH_RATIO = 0.18;
const MAX_HEIGHT_RATIO = 0.12;
const MIN_MARGIN_PX = 10;
const MAX_MARGIN_PX = 15;
const MIN_IMAGE_DIM_PX = 40;
const MIN_WATERMARK_WIDTH_PX = 24;

export interface WatermarkPlacement {
  watermarkWidth: number;
  watermarkHeight: number;
  margin: number;
  left: number;
  top: number;
}

export interface ProcessedImageResult {
  webpBuffer: Buffer;
  thumbBuffer?: Buffer;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// Calculates resolution-proportional watermark size and bottom-right placement
export function calculateWatermarkPlacement(
  imageWidth: number,
  imageHeight: number
): WatermarkPlacement | null {
  if (!Number.isFinite(imageWidth) || !Number.isFinite(imageHeight)) {
    return null;
  }
  if (imageWidth < MIN_IMAGE_DIM_PX || imageHeight < MIN_IMAGE_DIM_PX) {
    return null;
  }

  const minSide = Math.min(imageWidth, imageHeight);
  // Keep 10-15px margin on standard images; scale safely below 80px so composite stays in bounds
  const margin =
    minSide >= 80
      ? clamp(Math.round(minSide * 0.015), MIN_MARGIN_PX, MAX_MARGIN_PX)
      : Math.max(2, Math.floor(minSide * 0.08));

  const maxAvailableWidth = Math.max(1, imageWidth - margin * 2);
  const maxAvailableHeight = Math.max(1, imageHeight - margin * 2);

  const rawWidth = Math.min(
    imageWidth * TARGET_WIDTH_RATIO,
    imageHeight * MAX_HEIGHT_RATIO * WATERMARK_ASPECT,
    maxAvailableWidth,
    maxAvailableHeight * WATERMARK_ASPECT
  );

  const watermarkWidth = Math.round(rawWidth);
  const watermarkHeight = Math.max(1, Math.round(watermarkWidth / WATERMARK_ASPECT));

  if (watermarkWidth < MIN_WATERMARK_WIDTH_PX || watermarkHeight < 6) {
    return null;
  }

  const left = Math.max(0, imageWidth - watermarkWidth - margin);
  const top = Math.max(0, imageHeight - watermarkHeight - margin);

  return { watermarkWidth, watermarkHeight, margin, left, top };
}

// Pure vector transparent BLX Orbit signature SVG (no external fonts required in Linux/Docker)
export function buildBlxOrbitWatermarkSvg(width: number, height: number): string {
  // Bold geometric BLX paths matching brand display weight (y: 18..48)
  const letterB =
    'M10 18H24.2C29.8 18 33.4 20.9 33.4 25.5C33.4 28.6 31.6 31 28.8 32.1C32.4 33.2 34.6 36.1 34.6 40C34.6 45.2 30.4 48 24.4 48H10V18ZM16 22.8V30.1H23.6C26.2 30.1 27.6 28.8 27.6 26.4C27.6 24.1 26.2 22.8 23.6 22.8H16ZM16 34.6V43.2H24.2C27.1 43.2 28.7 41.6 28.7 38.9C28.7 36.1 27.1 34.6 24.2 34.6H16Z';
  const letterL = 'M39 18H45.2V42.7H57.6V48H39V18Z';
  const letterX =
    'M59.2 18H66L72.2 28.5L78.4 18H85L75.7 32.8L85.4 48H78.6L72 37.1L65.4 48H58.8L68.5 32.8L59.2 18Z';

  // Bold title-case Orbit paths aligned to baseline y=48
  const letterO =
    'M108.5 17.6C117.4 17.6 123 24 123 33C123 42 117.4 48.4 108.5 48.4C99.6 48.4 94 42 94 33C94 24 99.6 17.6 108.5 17.6ZM108.5 22.8C103.3 22.8 100.1 27.1 100.1 33C100.1 38.9 103.3 43.2 108.5 43.2C113.7 43.2 116.9 38.9 116.9 33C116.9 27.1 113.7 22.8 108.5 22.8Z';
  const letterR =
    'M127.5 25.5H133V29.1C134.4 26.5 136.8 25.1 140 25.1C140.9 25.1 141.7 25.2 142.4 25.4V30.8C141.5 30.5 140.6 30.4 139.6 30.4C135.7 30.4 133.4 33 133.4 37.3V48H127.5V25.5Z';
  const letterLowerB =
    'M145 17.5H150.8V28.4C152.5 26.3 155.1 25.1 158.3 25.1C164.4 25.1 168.7 29.8 168.7 36.7C168.7 43.7 164.4 48.4 158.3 48.4C155.1 48.4 152.4 47.1 150.7 44.8V48H145V17.5ZM156.8 29.9C152.9 29.9 150.7 32.7 150.7 36.7C150.7 40.8 152.9 43.6 156.8 43.6C160.7 43.6 162.8 40.8 162.8 36.7C162.8 32.7 160.7 29.9 156.8 29.9Z';
  const letterI = 'M173.4 25.5H179.2V48H173.4V25.5Z';
  const letterT =
    'M186.2 19.8H191.9V25.5H197.2V30.1H191.9V41.1C191.9 43 192.9 43.8 194.8 43.8C195.6 43.8 196.4 43.7 197.2 43.4V47.8C196 48.2 194.6 48.4 193.2 48.4C188.6 48.4 186.2 46.1 186.2 41.6V30.1H182.6V25.5H186.2V19.8Z';

  // Full dynamic 3D purple-magenta orbit ring wrapping diagonally around "Orbit"
  const backOrbitArc = 'M 95 35 A 60 20 0 0 1 215 35';
  const frontOrbitCrescent =
    'M 96 36 C 118 59.5, 194 58.5, 217 34.5 C 194 51.5, 120 51.5, 96 36 Z';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${WATERMARK_VIEWBOX_WIDTH} ${WATERMARK_VIEWBOX_HEIGHT}" fill="none">`,
    '<defs>',
    '<linearGradient id="orbitBackGrad" x1="0%" y1="0%" x2="100%" y2="0%">',
    '<stop offset="0%" stop-color="#6B21A8" stop-opacity="0.72" />',
    '<stop offset="50%" stop-color="#9333EA" stop-opacity="0.92" />',
    '<stop offset="100%" stop-color="#C026D3" stop-opacity="0.96" />',
    '</linearGradient>',
    '<linearGradient id="orbitFrontGrad" x1="0%" y1="0%" x2="100%" y2="0%">',
    '<stop offset="0%" stop-color="#7E22CE" stop-opacity="0.88" />',
    '<stop offset="55%" stop-color="#A855F7" stop-opacity="0.98" />',
    '<stop offset="100%" stop-color="#D946EF" stop-opacity="0.96" />',
    '</linearGradient>',
    '</defs>',
    '<g opacity="0.96">',
    // Back upper arc passing behind "Orbit"
    '<g transform="rotate(-22 155 34)">',
    `<path d="${backOrbitArc}" stroke="url(#orbitBackGrad)" stroke-width="4.4" stroke-linecap="round" fill="none" />`,
    '</g>',
    // Soft halo + drop offset keeps white letters sharp over both bright and dark images
    '<g transform="translate(0, 1)" opacity="0.42">',
    `<path fill-rule="evenodd" clip-rule="evenodd" d="${letterB}" fill="#0F172A" stroke="#0F172A" stroke-width="2.4" stroke-linejoin="round" />`,
    `<path d="${letterL}" fill="#0F172A" stroke="#0F172A" stroke-width="2.4" stroke-linejoin="round" />`,
    `<path d="${letterX}" fill="#0F172A" stroke="#0F172A" stroke-width="2.4" stroke-linejoin="round" />`,
    `<path fill-rule="evenodd" clip-rule="evenodd" d="${letterO}" fill="#0F172A" stroke="#0F172A" stroke-width="2.4" stroke-linejoin="round" />`,
    `<path d="${letterR}" fill="#0F172A" stroke="#0F172A" stroke-width="2.4" stroke-linejoin="round" />`,
    `<path fill-rule="evenodd" clip-rule="evenodd" d="${letterLowerB}" fill="#0F172A" stroke="#0F172A" stroke-width="2.4" stroke-linejoin="round" />`,
    '<circle cx="176.3" cy="19.9" r="3" fill="#0F172A" stroke="#0F172A" stroke-width="2" />',
    `<path d="${letterI}" fill="#0F172A" stroke="#0F172A" stroke-width="2.4" stroke-linejoin="round" />`,
    `<path d="${letterT}" fill="#0F172A" stroke="#0F172A" stroke-width="2.4" stroke-linejoin="round" />`,
    '</g>',
    // Pure bright white "BLX Orbit" wordmark
    `<path fill-rule="evenodd" clip-rule="evenodd" d="${letterB}" fill="#FFFFFF" />`,
    `<path d="${letterL}" fill="#FFFFFF" />`,
    `<path d="${letterX}" fill="#FFFFFF" />`,
    `<path fill-rule="evenodd" clip-rule="evenodd" d="${letterO}" fill="#FFFFFF" />`,
    `<path d="${letterR}" fill="#FFFFFF" />`,
    `<path fill-rule="evenodd" clip-rule="evenodd" d="${letterLowerB}" fill="#FFFFFF" />`,
    '<circle cx="176.3" cy="19.9" r="3" fill="#FFFFFF" />',
    `<path d="${letterI}" fill="#FFFFFF" />`,
    `<path d="${letterT}" fill="#FFFFFF" />`,
    // Front bottom-right luminous purple crescent curving smoothly around "Orbit"
    '<g transform="rotate(-22 155 34)">',
    `<path d="${frontOrbitCrescent}" fill="url(#orbitFrontGrad)" />`,
    '</g>',
    '</g>',
    '</svg>',
  ].join('');
}

// Resizes by profile, normalizes EXIF/colorspace, optionally applies BLX Orbit watermark, and encodes compact WebP
export async function processImageBuffer(
  fileBuffer: Buffer,
  options: {
    applyWatermark?: boolean;
    profile?: MediaImageProfile;
    generateThumb?: boolean;
  } = {}
): Promise<ProcessedImageResult> {
  const profile =
    options.profile ||
    resolveMediaImageProfile(options.applyWatermark ? 'LISTING' : undefined);

  const source = sharp(fileBuffer, { failOn: 'error', limitInputPixels: 64000000 }).rotate();
  const sourceMeta = await source.metadata();

  const { data, info } = await source
    .resize({
      width: profile.maxWidth,
      height: profile.maxHeight,
      fit: profile.fit,
      withoutEnlargement: true,
      position: 'centre',
    })
    .toColorspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;

  const basePipeline = sharp(data, {
    raw: { width, height, channels: info.channels },
  });

  // Only keep/add alpha channel when compositing watermark or preserving PNG/WebP transparency
  if (options.applyWatermark) {
    basePipeline.ensureAlpha();
    const placement = calculateWatermarkPlacement(width, height);
    if (placement) {
      const svgMarkup = buildBlxOrbitWatermarkSvg(
        placement.watermarkWidth,
        placement.watermarkHeight
      );
      const watermarkOverlay = await sharp(Buffer.from(svgMarkup))
        .png()
        .toBuffer();

      basePipeline.composite([
        {
          input: watermarkOverlay,
          left: placement.left,
          top: placement.top,
          blend: 'over',
        },
      ]);
    }
  } else if (profile.preserveTransparency && sourceMeta.hasAlpha && info.channels < 4) {
    basePipeline.ensureAlpha();
  }

  const webpBuffer = await basePipeline
    .webp({ quality: profile.quality, effort: 4, smartSubsample: true })
    .toBuffer();

  if (!webpBuffer || webpBuffer.length === 0) {
    throw new Error('Image optimization resulted in empty (0 bytes) file');
  }

  let thumbBuffer: Buffer | undefined;
  const shouldGenerateThumb = options.generateThumb ?? Boolean(profile.generateThumb);
  if (shouldGenerateThumb) {
    thumbBuffer = await sharp(webpBuffer)
      .resize({
        width: profile.thumbMaxWidth || 480,
        withoutEnlargement: true,
      })
      .webp({
        quality: profile.thumbQuality || 75,
        effort: 4,
        smartSubsample: true,
      })
      .toBuffer();
  }

  return { webpBuffer, thumbBuffer, width, height };
}
