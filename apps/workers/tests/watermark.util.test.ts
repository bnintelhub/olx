import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  buildBlxOrbitWatermarkSvg,
  calculateWatermarkPlacement,
  processImageBuffer,
} from '../src/workers/media/watermark.util';

test('scales signature dynamically across small, medium, portrait, HD, and 4K resolutions', () => {
  const small = calculateWatermarkPlacement(320, 240);
  const medium = calculateWatermarkPlacement(800, 600);
  const hd = calculateWatermarkPlacement(1920, 1080);
  const portrait = calculateWatermarkPlacement(1080, 1920);
  const ultraHigh = calculateWatermarkPlacement(4000, 3000);
  const ultraWide = calculateWatermarkPlacement(1600, 300);

  assert.ok(small && medium && hd && portrait && ultraHigh && ultraWide);

  // Width strictly increases with image width — never a fixed pixel size
  assert.ok(small.watermarkWidth < medium.watermarkWidth);
  assert.ok(medium.watermarkWidth < hd.watermarkWidth);
  assert.ok(hd.watermarkWidth < ultraHigh.watermarkWidth);

  // Margins stay within 10-15px and align cleanly to bottom-right edge
  for (const [placement, width, height] of [
    [small, 320, 240],
    [medium, 800, 600],
    [hd, 1920, 1080],
    [portrait, 1080, 1920],
    [ultraHigh, 4000, 3000],
    [ultraWide, 1600, 300],
  ] as const) {
    assert.ok(placement.margin >= 10 && placement.margin <= 15);
    assert.equal(placement.left + placement.watermarkWidth + placement.margin, width);
    assert.equal(placement.top + placement.watermarkHeight + placement.margin, height);
  }

  // Height cap prevents watermark from overpowering short ultra-wide images
  assert.ok(ultraWide.watermarkHeight <= Math.round(300 * 0.12));
});

test('returns null safely for tiny or invalid dimensions', () => {
  assert.equal(calculateWatermarkPlacement(30, 30), null);
  assert.equal(calculateWatermarkPlacement(0, 600), null);
  assert.equal(calculateWatermarkPlacement(Number.NaN, 500), null);
});

test('generates pure vector transparent BLX Orbit SVG at target dimensions', () => {
  const svg = buildBlxOrbitWatermarkSvg(220, 46);
  assert.match(svg, /width="220" height="46"/);
  assert.match(svg, /fill="none"/);
  assert.doesNotMatch(svg, /<text\b/);
});

test('overlays watermark strictly on bottom-right for listing images and skips when disabled', async () => {
  const width = 800;
  const height = 600;
  const blankPng = await sharp({
    create: { width, height, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const placement = calculateWatermarkPlacement(width, height)!;
  assert.ok(placement);

  // Listing image: watermark enabled
  const watermarked = await processImageBuffer(blankPng, { applyWatermark: true });
  assert.equal(watermarked.width, width);
  assert.equal(watermarked.height, height);

  const { data: wmPixels, info } = await sharp(watermarked.webpBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Top-left corner stays untouched white
  const topLeftIdx = 0;
  assert.ok(wmPixels[topLeftIdx] >= 250 && wmPixels[topLeftIdx + 1] >= 250 && wmPixels[topLeftIdx + 2] >= 250);

  // Outer bottom-right margin strip stays untouched white
  const marginEdgeIdx = ((height - 2) * info.width + (width - 2)) * info.channels;
  assert.ok(wmPixels[marginEdgeIdx] >= 250 && wmPixels[marginEdgeIdx + 1] >= 250 && wmPixels[marginEdgeIdx + 2] >= 250);

  // Watermark bounding box contains non-white overlay pixels
  let tintedPixelCount = 0;
  for (let y = placement.top; y < placement.top + placement.watermarkHeight; y++) {
    for (let x = placement.left; x < placement.left + placement.watermarkWidth; x++) {
      const idx = (y * info.width + x) * info.channels;
      if (wmPixels[idx] < 235 || wmPixels[idx + 1] < 235 || wmPixels[idx + 2] < 235) {
        tintedPixelCount++;
      }
    }
  }
  assert.ok(tintedPixelCount > 100, `Expected watermark pixels in bottom-right region, got ${tintedPixelCount}`);

  // Non-listing image (watermark disabled): entire image remains clean white
  const plain = await processImageBuffer(blankPng, { applyWatermark: false });
  const { data: plainPixels } = await sharp(plain.webpBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let nonWhiteCount = 0;
  for (let y = placement.top; y < placement.top + placement.watermarkHeight; y++) {
    for (let x = placement.left; x < placement.left + placement.watermarkWidth; x++) {
      const idx = (y * width + x) * 4;
      if (plainPixels[idx] < 245 || plainPixels[idx + 1] < 245 || plainPixels[idx + 2] < 245) {
        nonWhiteCount++;
      }
    }
  }
  assert.equal(nonWhiteCount, 0);
});
