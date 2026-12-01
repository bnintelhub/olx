import { apiClient } from '@/lib/api-client';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

const COMPRESSIBLE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const ALLOWED_EXT_RE = /\.(jpe?g|png|webp|heic|heif)$/i;
const MAX_RAW_SELECT_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const COMPRESS_THRESHOLD_BYTES = 350 * 1024;
const MAX_DIMENSION_PX = 1600;
const UPLOAD_TIMEOUT_MS = 45_000;

export interface MappedUploadError {
  message: string;
  retryable: boolean;
  cancelled?: boolean;
}

export class ChatUploadValidationError extends Error {
  code: string;
  retryable: boolean;

  constructor(code: string, message: string, retryable = false) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

export function validateSelectedImageFile(file: File): string | null {
  if (!file || file.size <= 0) {
    return 'Selected image is empty. Please choose a valid photo.';
  }
  const mime = (file.type || '').toLowerCase();
  const hasValidMime = mime ? ALLOWED_MIME_TYPES.has(mime) : false;
  const hasValidExt = ALLOWED_EXT_RE.test(file.name || '');
  if (!hasValidMime && !hasValidExt) {
    return 'Only JPG, PNG, WebP, or HEIC images are supported.';
  }
  if (file.size > MAX_RAW_SELECT_BYTES) {
    return 'Image is too large. Please select a photo under 25MB.';
  }
  return null;
}

async function decodeImageSource(file: File): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
      cleanup: () => bitmap.close(),
    };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export async function compressChatImage(file: File): Promise<File> {
  const mime = (file.type || '').toLowerCase();
  if (file.size <= COMPRESS_THRESHOLD_BYTES || !COMPRESSIBLE_MIME_TYPES.has(mime)) {
    return file;
  }
  if (typeof document === 'undefined') return file;

  let decoded: Awaited<ReturnType<typeof decodeImageSource>> | null = null;
  try {
    decoded = await decodeImageSource(file);
    const { width, height } = decoded;
    if (!width || !height) return file;

    const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;

    decoded.draw(ctx, targetW, targetH);

    // Keep JPEG for photos and WebP for PNG/WebP to preserve alpha while shrinking payload
    const preferredMime = mime === 'image/png' || mime === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((res) => resolve(res), preferredMime, 0.82);
    });

    if (!blob || blob.size <= 0 || blob.size >= file.size) {
      return file;
    }

    const baseName = (file.name || 'photo').replace(/\.[^.]+$/, '');
    const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
    return new File([blob], `${baseName}.${ext}`, { type: blob.type || preferredMime });
  } catch {
    return file;
  } finally {
    decoded?.cleanup();
  }
}

export function mapUploadError(err: any): MappedUploadError {
  if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || err?.name === 'AbortError') {
    return { message: 'Upload cancelled', retryable: true, cancelled: true };
  }

  if (err instanceof ChatUploadValidationError) {
    return { message: err.message, retryable: err.retryable };
  }

  const status = err?.response?.status;
  const code = err?.response?.data?.code || err?.code;
  const serverMessage = err?.response?.data?.message || err?.message;

  if (code === 'FILE_TOO_LARGE' || status === 413) {
    return { message: 'Image is too large (max 10MB).', retryable: false };
  }
  if (code === 'IMAGE_DIMENSIONS_EXCEEDED') {
    return { message: 'Image resolution is too large (max 5000px).', retryable: false };
  }
  if (code === 'INVALID_FILE_TYPE' || code === 'INVALID_FILE_CONTENT' || code === 'EMPTY_FILE') {
    return { message: serverMessage || 'Invalid or unsupported image file.', retryable: false };
  }
  if (code === 'USER_BLOCKED' || code === 'CONVERSATION_BLOCKED' || code === 'FORBIDDEN' || status === 403) {
    return { message: serverMessage || 'Messaging is restricted in this chat.', retryable: false };
  }
  if (code === 'MESSAGE_REJECTED') {
    return { message: serverMessage || 'Message blocked by safety guidelines.', retryable: false };
  }
  if (code === 'RATE_LIMIT_EXCEEDED' || status === 429) {
    return { message: serverMessage || 'Too many messages. Wait a moment and retry.', retryable: true };
  }
  if (code === 'ECONNABORTED' || String(serverMessage || '').toLowerCase().includes('timeout')) {
    return { message: 'Upload timed out. Tap Retry.', retryable: true };
  }
  if (status === 401) {
    return { message: 'Session expired. Refresh and tap Retry.', retryable: true };
  }
  if ((typeof navigator !== 'undefined' && !navigator.onLine) || !err?.response) {
    return { message: 'No internet connection. Tap Retry.', retryable: true };
  }

  return {
    message: typeof serverMessage === 'string' && serverMessage.length < 120
      ? serverMessage
      : 'Failed to send image. Tap Retry.',
    retryable: true,
  };
}

export interface UploadChatImageParams {
  file: File;
  conversationId?: string;
  signal?: AbortSignal;
  onProgress?: (percent: number, stage: 'UPLOADING' | 'PROCESSING') => void;
}

export async function uploadChatImageFile({
  file,
  conversationId,
  signal,
  onProgress,
}: UploadChatImageParams): Promise<string> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  onProgress?.(3, 'UPLOADING');
  const preparedFile = await compressChatImage(file);

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  if (preparedFile.size > MAX_UPLOAD_BYTES) {
    throw new ChatUploadValidationError('FILE_TOO_LARGE', 'Image exceeds the 10MB upload limit.', false);
  }

  const formData = new FormData();
  formData.append('file', preparedFile);

  const uploadUrl = conversationId
    ? `/uploads?resource=chats&resourceId=${encodeURIComponent(conversationId)}`
    : '/uploads?resource=chats';

  const res = await apiClient.post(uploadUrl, formData, {
    timeout: UPLOAD_TIMEOUT_MS,
    signal,
    onUploadProgress: (progressEvent) => {
      if (!progressEvent.total || progressEvent.total <= 0) return;
      const ratio = progressEvent.loaded / progressEvent.total;
      if (ratio >= 1) {
        // Transfer finished; backend is validating & saving before responding
        onProgress?.(95, 'PROCESSING');
      } else {
        const pct = Math.max(5, Math.min(94, Math.round(ratio * 94)));
        onProgress?.(pct, 'UPLOADING');
      }
    },
  });

  const uploadedUrl =
    res.data?.data?.[0]?.url ||
    res.data?.data?.[0]?.displayUrl ||
    res.data?.data?.[0]?.variants?.large ||
    res.data?.url ||
    res.data?.data?.url;

  if (!uploadedUrl) {
    throw new Error('Server did not return an uploaded image URL.');
  }

  return uploadedUrl;
}
