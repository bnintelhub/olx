import path from 'path';

export interface SniffedMediaType {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'image/avif' | 'image/heic' | 'image/svg+xml' | 'video/mp4' | 'video/webm';
  extension: string;
  isImage: boolean;
  isVideo: boolean;
}

const ALLOWED_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.avif',
  '.heic',
  '.svg',
  '.mp4',
  '.webm',
]);

/**
 * Sanitizes untrusted user upload filenames against traversal, null bytes, control chars, and double-dot tricks.
 */
export function sanitizeUploadFilename(originalName: string): string {
  const base = path.posix
    .basename(String(originalName || 'upload.bin').replace(/\\/g, '/'))
    .replace(/\0/g, '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim();

  const ext = path.posix.extname(base).toLowerCase();
  const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '';
  const stem = base
    .slice(0, safeExt ? base.length - ext.length : base.length)
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  return `${stem || 'asset'}${safeExt}`;
}

/**
 * Strips executable SVG vectors (<script>, foreignObject, event handlers, javascript:/data: hrefs).
 */
export function sanitizeSvgBuffer(input: Buffer): Buffer {
  let svg = input.toString('utf8');
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<(?:iframe|object|embed|applet|meta)[^>]*>(?:[\s\S]*?<\/(?:iframe|object|embed|applet|meta)>)?/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:href|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '');

  if (!/<svg[\s>]/i.test(svg)) {
    throw new Error('Invalid or unsafe SVG payload');
  }
  return Buffer.from(svg, 'utf8');
}

/**
 * Sniffs file magic bytes to verify true image/video content rather than trusting client Content-Type.
 */
export function sniffUploadMediaBytes(buffer: Buffer): SniffedMediaType | null {
  if (!buffer || buffer.length < 12) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', extension: '.jpg', isImage: true, isVideo: false };
  }

  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mime: 'image/png', extension: '.png', isImage: true, isVideo: false };
  }

  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', extension: '.webp', isImage: true, isVideo: false };
  }

  if (buffer.toString('ascii', 0, 4) === 'GIF8') {
    return { mime: 'image/gif', extension: '.gif', isImage: true, isVideo: false };
  }

  if (buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12).toLowerCase();
    if (brand === 'avif' || brand === 'avis') {
      return { mime: 'image/avif', extension: '.avif', isImage: true, isVideo: false };
    }
    if (['heic', 'heix', 'hevc', 'heim', 'heis', 'heif', 'mif1', 'msf1'].includes(brand)) {
      return { mime: 'image/heic', extension: '.heic', isImage: true, isVideo: false };
    }
    if (['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V '].map((b) => b.toLowerCase()).includes(brand)) {
      return { mime: 'video/mp4', extension: '.mp4', isImage: false, isVideo: true };
    }
  }

  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return { mime: 'video/webm', extension: '.webm', isImage: false, isVideo: true };
  }

  const headUtf8 = buffer.subarray(0, Math.min(512, buffer.length)).toString('utf8').trimStart();
  if (/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(headUtf8)) {
    return { mime: 'image/svg+xml', extension: '.svg', isImage: true, isVideo: false };
  }

  return null;
}
