import sharp from 'sharp';
import {
  applyUnifiedSharpTransformations,
  type MediaPreset,
  type MediaTransformationConfig,
  type SharpTransformResult,
} from '@olx/shared';
import { buildBlxOrbitWatermarkSvg } from './watermark.util';

export type { SharpTransformResult };

/**
 * Applies the unified MediaTransformationConfig on disk buffers inside background workers.
 */
export async function applySharpTransformations(
  inputBuffer: Buffer,
  config: MediaTransformationConfig,
  options?: {
    preset?: MediaPreset;
    overlayImageBuffer?: Buffer | null;
  }
): Promise<SharpTransformResult> {
  return applyUnifiedSharpTransformations(sharp, inputBuffer, config, {
    ...options,
    brandSvgBuilder: buildBlxOrbitWatermarkSvg,
  });
}
