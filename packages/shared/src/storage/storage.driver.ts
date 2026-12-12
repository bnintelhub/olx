export type MediaStorageMode = 'disk' | 'cloudinary' | 'both';
export type MediaServingMode = 'disk' | 'cloudinary' | 'auto';
export type MediaPreset = 'thumb' | 'card' | 'hero' | 'avatar';

export interface MediaPresetSpec {
  maxWidth: number;
  maxHeight: number;
  fit: 'inside' | 'cover';
}

export const MEDIA_PRESETS: Record<MediaPreset, MediaPresetSpec> = {
  thumb: { maxWidth: 480, maxHeight: 480, fit: 'inside' },
  card: { maxWidth: 640, maxHeight: 480, fit: 'inside' },
  hero: { maxWidth: 1600, maxHeight: 900, fit: 'inside' },
  avatar: { maxWidth: 320, maxHeight: 320, fit: 'cover' },
};

export interface StoragePutOptions {
  contentType?: string;
}

export interface StoragePutResult {
  path: string;
  size: number;
  checksum: string;
  contentType?: string;
}

export interface StorageObjectStat {
  path: string;
  size: number;
  mtime: Date;
  checksum: string;
  contentType?: string;
}

export interface StorageDriver {
  readonly name: 'disk' | 'cloudinary';
  put(relativePath: string, data: Buffer | NodeJS.ReadableStream, options?: StoragePutOptions): Promise<StoragePutResult>;
  get(relativePath: string): Promise<NodeJS.ReadableStream>;
  delete(relativePath: string): Promise<void>;
  move(fromPath: string, toPath: string): Promise<void>;
  exists(relativePath: string): Promise<boolean>;
  stat(relativePath: string): Promise<StorageObjectStat | null>;
  url(relativePath: string, preset?: MediaPreset): string;
}

/**
 * Enforces relative-only storage paths (rejects full URLs, drive letters, null bytes, and path traversal).
 */
export function normalizeRelativeMediaPath(input: string): string {
  if (typeof input !== 'string') {
    throw new Error('Security Exception: Media path must be a string');
  }

  const trimmed = input.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Security Exception: Empty or malformed media path');
  }

  if (/^(?:https?:|data:|blob:|\/\/)/i.test(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`Security Exception: Relative path required, got URL/absolute drive path: "${trimmed}"`);
  }

  const posix = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = posix.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Security Exception: Invalid path segment detected in "${input}"`);
  }

  return segments.join('/');
}
