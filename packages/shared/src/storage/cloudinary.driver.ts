import crypto from 'crypto';
import path from 'path';
import { Readable } from 'stream';
import { v2 as cloudinary } from 'cloudinary';
import { redactStringSecrets } from '../utils/log-redaction.util';
import type { CloudinaryTransformationStep } from '../utils/media-transformation.util';
import {
  MediaPreset,
  StorageDriver,
  StorageObjectStat,
  StoragePutOptions,
  StoragePutResult,
  normalizeRelativeMediaPath,
} from './storage.driver';

export type CloudinaryDeliveryType = 'upload' | 'authenticated' | 'private';

/**
 * Returns true when a relative media path belongs to private user chat attachments (`chats/`).
 */
export function isPrivateChatMediaPath(relativePath: string): boolean {
  if (typeof relativePath !== 'string') return false;
  try {
    const clean = normalizeRelativeMediaPath(relativePath);
    return clean === 'chats' || clean.startsWith('chats/');
  } catch {
    return /(?:^|[/\\])chats(?:[/\\]|$)/i.test(relativePath.trim());
  }
}

/**
 * Enforces strict 'authenticated' Cloudinary delivery for private chat attachments while leaving
 * public SEO media (`ads/`, `categories/`, `banners/`, `users/`) configurable.
 */
export function resolveEffectiveCloudDeliveryType(
  relativePath: string,
  configuredType: CloudinaryDeliveryType = 'authenticated'
): CloudinaryDeliveryType {
  return isPrivateChatMediaPath(relativePath) ? 'authenticated' : configuredType;
}

export interface CloudinaryDriverConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

export interface CloudinaryPutOptions extends StoragePutOptions {
  overwrite?: boolean;
  invalidate?: boolean;
  deliveryType?: CloudinaryDeliveryType;
  expectedChecksum?: string;
}

export interface CloudinaryPutResult extends StoragePutResult {
  cloudPublicId: string;
  cloudVersion: string;
  deliveryType?: CloudinaryDeliveryType;
  etag?: string;
}

export interface CloudinaryStatResult extends StorageObjectStat {
  cloudPublicId: string;
  cloudVersion: string;
  deliveryType?: CloudinaryDeliveryType;
  etag?: string;
  secureUrl?: string;
}

export interface CloudinaryDownloadResult {
  stream: NodeJS.ReadableStream;
  expectedSize: number | null;
  cloudPublicId: string;
  cloudVersion: string;
  contentType?: string;
  deliveryType?: CloudinaryDeliveryType;
}

export type CloudinaryFetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<any>;
  body?: any;
  arrayBuffer?(): Promise<ArrayBuffer>;
}>;

const CLOUDINARY_PRESET_TRANSFORMS: Record<MediaPreset, string> = {
  thumb: 'w_480,h_480,c_limit,f_auto,q_auto',
  card: 'w_640,h_480,c_limit,f_auto,q_auto',
  hero: 'w_1600,h_900,c_limit,f_auto,q_auto',
  avatar: 'w_320,h_320,c_fill,g_auto,f_auto,q_auto',
};

/**
 * Rule 4: public_id must preserve the full relative path without extension (Dynamic Folder mode).
 */
export function toCloudinaryPublicId(relativePath: string): string {
  const clean = normalizeRelativeMediaPath(relativePath);
  const parsed = path.posix.parse(clean);
  return parsed.dir ? `${parsed.dir}/${parsed.name}` : parsed.name;
}

/**
 * Generates a Cloudinary SHA-1 signature over sorted non-empty parameters.
 */
export function buildCloudinarySignature(
  params: Record<string, string | number | boolean | undefined>,
  apiSecret: string
): string {
  const payload = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');

  return crypto.createHash('sha1').update(`${payload}${apiSecret}`).digest('hex');
}

async function toBuffer(data: Buffer | NodeJS.ReadableStream): Promise<Buffer> {
  if (Buffer.isBuffer(data)) return data;
  const chunks: Buffer[] = [];
  for await (const chunk of data) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractSdkHttpCode(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const candidate = err as Record<string, unknown>;
  const code = Number(candidate.http_code ?? candidate.status ?? candidate.statusCode);
  return Number.isFinite(code) && code > 0 ? code : null;
}

function isRetryableStatus(status: number | null): boolean {
  return status === 420 || status === 429 || (status !== null && status >= 500);
}

export class CloudinaryDriver implements StorageDriver {
  readonly name = 'cloudinary' as const;
  private readonly getConfig: () => Promise<CloudinaryDriverConfig>;
  private readonly getSyncCloudName?: () => string | null;
  private readonly fetchImpl: CloudinaryFetchLike;
  private readonly customFetchProvided: boolean;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly defaultDeliveryType: CloudinaryDeliveryType;
  private cachedCloudName: string | null = null;

  constructor(options: {
    getConfig: () => Promise<CloudinaryDriverConfig>;
    getSyncCloudName?: () => string | null;
    fetchImpl?: CloudinaryFetchLike;
    maxRetries?: number;
    baseDelayMs?: number;
    defaultDeliveryType?: CloudinaryDeliveryType;
  }) {
    this.getConfig = options.getConfig;
    this.getSyncCloudName = options.getSyncCloudName;
    this.customFetchProvided = typeof options.fetchImpl === 'function';
    this.fetchImpl = options.fetchImpl ?? (fetch as unknown as CloudinaryFetchLike);
    this.maxRetries = options.maxRetries ?? 4;
    this.baseDelayMs = options.baseDelayMs ?? 300;
    this.defaultDeliveryType = options.defaultDeliveryType ?? 'upload';
  }

  private async resolveConfig(): Promise<CloudinaryDriverConfig> {
    const cfg = await this.getConfig();
    if (!cfg.cloudName || !cfg.apiKey || !cfg.apiSecret) {
      throw new Error('CloudinaryDriver: missing cloudName, apiKey, or apiSecret');
    }
    this.cachedCloudName = cfg.cloudName;
    return cfg;
  }

  private async withRetry<T>(operation: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await operation();
      } catch (err) {
        lastError = err;
        const code = extractSdkHttpCode(err);
        if (attempt < this.maxRetries && (isRetryableStatus(code) || code === null)) {
          await sleep(this.baseDelayMs * Math.pow(2, attempt));
          continue;
        }
        throw err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('CloudinaryDriver: SDK operation failed after retries');
  }

  private async fetchWithRetry(
    url: string,
    buildInit: () => RequestInit
  ): Promise<Awaited<ReturnType<CloudinaryFetchLike>>> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.fetchImpl(url, buildInit());
        if (res.status === 429 || res.status >= 500) {
          if (attempt < this.maxRetries) {
            const retryAfter = Number(res.headers?.get('retry-after') || '0');
            const delay = retryAfter > 0 ? retryAfter * 1000 : this.baseDelayMs * Math.pow(2, attempt);
            await sleep(delay);
            continue;
          }
        }
        return res;
      } catch (err) {
        lastError = err;
        if (attempt < this.maxRetries) {
          await sleep(this.baseDelayMs * Math.pow(2, attempt));
          continue;
        }
      }
    }

    throw lastError || new Error('CloudinaryDriver: request failed after retries');
  }

  async put(
    relativePath: string,
    data: Buffer | NodeJS.ReadableStream,
    options?: CloudinaryPutOptions
  ): Promise<CloudinaryPutResult> {
    const cleanPath = normalizeRelativeMediaPath(relativePath);
    const publicId = toCloudinaryPublicId(cleanPath);
    const buffer = await toBuffer(data);
    const cfg = await this.resolveConfig();

    const localSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const localMd5 = crypto.createHash('md5').update(buffer).digest('hex');
    const overwrite = options?.overwrite ?? true;
    const invalidate = options?.invalidate ?? true;
    const deliveryType = options?.deliveryType ?? this.defaultDeliveryType;

    let body: Record<string, any>;

    if (this.customFetchProvided) {
      const timestamp = Math.floor(Date.now() / 1000);
      const signParams: Record<string, string | number | boolean> = {
        invalidate: String(invalidate),
        overwrite: String(overwrite),
        public_id: publicId,
        timestamp,
        unique_filename: 'false',
        ...(deliveryType !== 'upload' ? { type: deliveryType } : {}),
      };
      const signature = buildCloudinarySignature(signParams, cfg.apiSecret);
      const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/upload`;

      const res = await this.fetchWithRetry(endpoint, () => {
        const form = new FormData();
        form.set('file', new Blob([new Uint8Array(buffer)], { type: options?.contentType || 'application/octet-stream' }), path.posix.basename(cleanPath));
        form.set('public_id', publicId);
        form.set('unique_filename', 'false');
        form.set('overwrite', String(overwrite));
        form.set('invalidate', String(invalidate));
        if (deliveryType !== 'upload') {
          form.set('type', deliveryType);
        }
        form.set('api_key', cfg.apiKey);
        form.set('timestamp', String(timestamp));
        form.set('signature', signature);
        return { method: 'POST', body: form };
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Cloudinary upload failed (HTTP ${res.status}): ${redactStringSecrets(text)}`);
      }
      body = await res.json();
    } else {
      body = await this.withRetry(
        () =>
          new Promise<Record<string, any>>((resolve, reject) => {
            const stream = cloudinary.uploader.upload_stream(
              {
                cloud_name: cfg.cloudName,
                api_key: cfg.apiKey,
                api_secret: cfg.apiSecret,
                public_id: publicId,
                resource_type: 'image',
                type: deliveryType,
                unique_filename: false,
                overwrite,
                invalidate,
              },
              (err, result) => {
                if (err || !result) {
                  const message = err?.message || 'Unknown Cloudinary SDK upload failure';
                  reject(new Error(`Cloudinary upload failed: ${redactStringSecrets(message)}`));
                  return;
                }
                resolve(result as Record<string, any>);
              }
            );
            stream.end(buffer);
          })
      );
    }

    const remoteSize = Number(body?.bytes ?? 0);
    if (remoteSize !== buffer.length) {
      throw new Error(
        `Cloudinary verification size mismatch for ${cleanPath}: local=${buffer.length} remote=${remoteSize}`
      );
    }

    const remoteEtag = typeof body?.etag === 'string' ? body.etag.replace(/"/g, '').toLowerCase() : '';
    if (remoteEtag && remoteEtag !== localMd5.toLowerCase()) {
      throw new Error(`Cloudinary verification checksum mismatch for ${cleanPath}`);
    }

    return {
      path: cleanPath,
      size: remoteSize,
      checksum: options?.expectedChecksum || localSha256,
      contentType: options?.contentType || (body?.format ? `image/${body.format}` : undefined),
      cloudPublicId: String(body?.public_id || publicId),
      cloudVersion: String(body?.version || ''),
      deliveryType: (body?.type as CloudinaryDeliveryType) || deliveryType,
      etag: remoteEtag || localMd5,
    };
  }

  async get(relativePath: string): Promise<NodeJS.ReadableStream> {
    const res = await this.getWithMetadata(relativePath);
    return res.stream;
  }

  async getWithMetadata(
    relativePath: string,
    options?: {
      publicId?: string | null;
      version?: string | null;
      preset?: MediaPreset;
      deliveryType?: CloudinaryDeliveryType | null;
      strictDeliveryType?: boolean;
      transformations?: CloudinaryTransformationStep[] | null;
      format?: string | null;
    }
  ): Promise<CloudinaryDownloadResult> {
    const cleanPath = normalizeRelativeMediaPath(relativePath);
    const publicId = options?.publicId?.trim() ? options.publicId.trim() : toCloudinaryPublicId(cleanPath);
    const ext = options?.format?.trim() || path.posix.extname(cleanPath).replace(/^\./, '') || 'webp';
    const cfg = await this.resolveConfig();

    const primaryType: CloudinaryDeliveryType = options?.deliveryType ?? this.defaultDeliveryType;
    const candidateTypes: CloudinaryDeliveryType[] = [primaryType];
    if (!options?.strictDeliveryType) {
      if (primaryType !== 'upload') {
        candidateTypes.push('upload');
      } else if (!options?.deliveryType && !this.customFetchProvided) {
        candidateTypes.push('authenticated');
      }
    }

    let stat: CloudinaryStatResult | null = null;
    let resolvedType: CloudinaryDeliveryType = primaryType;

    if (this.customFetchProvided) {
      stat = await this.stat(cleanPath, publicId, primaryType).catch(() => null);
    } else {
      for (const candidate of candidateTypes) {
        stat = await this.stat(cleanPath, publicId, candidate).catch(() => null);
        if (stat) {
          resolvedType = stat.deliveryType || candidate;
          break;
        }
      }
    }

    const version = options?.version ?? stat?.cloudVersion ?? null;
    const hasCustomTransforms = Boolean(options?.transformations && options.transformations.length > 0);
    const tryOrder = stat ? [resolvedType] : candidateTypes;

    for (const candidateType of tryOrder) {
      const targetUrl =
        hasCustomTransforms || candidateType !== 'upload' || !this.customFetchProvided
          ? this.buildSignedDeliveryUrl({
              cloudName: cfg.cloudName,
              apiSecret: cfg.apiSecret,
              relativePath: cleanPath,
              publicIdOverride: stat?.cloudPublicId || publicId,
              version,
              deliveryType: candidateType,
              preset: options?.preset,
              transformations: options?.transformations,
              format: ext,
            })
          : `https://res.cloudinary.com/${encodeURIComponent(cfg.cloudName)}/image/upload/${
              version ? `v${String(version).replace(/^v/, '')}/` : ''
            }${stat?.cloudPublicId || publicId}.${ext}`;

      const res = await this.fetchWithRetry(targetUrl, () => ({ method: 'GET' }));
      if (res.ok) {
        let stream: NodeJS.ReadableStream;
        if (res.body && typeof res.body.getReader === 'function') {
          stream = Readable.fromWeb(res.body);
        } else if (res.body && Symbol.asyncIterator in Object(res.body)) {
          stream = Readable.from(res.body);
        } else if (res.arrayBuffer) {
          const buf = Buffer.from(await res.arrayBuffer());
          stream = Readable.from(buf);
        } else {
          const txt = await res.text();
          stream = Readable.from(Buffer.from(txt, 'utf8'));
        }

        const contentType = res.headers?.get('content-type') || stat?.contentType || `image/${ext}`;
        return {
          stream,
          expectedSize: stat && !hasCustomTransforms && !options?.preset ? stat.size : null,
          cloudPublicId: stat?.cloudPublicId || publicId,
          cloudVersion: version ? String(version) : '',
          contentType,
          deliveryType: candidateType,
        };
      }

      if (res.status !== 404 && res.status !== 401 && res.status !== 403) {
        throw new Error(`Cloudinary download failed for "${publicId}" (HTTP ${res.status})`);
      }
    }

    throw new Error(`Cloudinary asset not found for "${publicId}" (HTTP 404)`);
  }

  async delete(relativePath: string, deliveryType?: CloudinaryDeliveryType): Promise<void> {
    const publicId = toCloudinaryPublicId(relativePath);
    const cfg = await this.resolveConfig();
    const targetType = deliveryType ?? this.defaultDeliveryType;

    if (this.customFetchProvided) {
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = buildCloudinarySignature(
        {
          invalidate: 'true',
          public_id: publicId,
          timestamp,
          ...(targetType !== 'upload' ? { type: targetType } : {}),
        },
        cfg.apiSecret
      );

      const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/destroy`;
      const res = await this.fetchWithRetry(endpoint, () => {
        const form = new URLSearchParams();
        form.set('public_id', publicId);
        form.set('invalidate', 'true');
        if (targetType !== 'upload') {
          form.set('type', targetType);
        }
        form.set('api_key', cfg.apiKey);
        form.set('timestamp', String(timestamp));
        form.set('signature', signature);
        return { method: 'POST', body: form };
      });

      if (!res.ok && res.status !== 404) {
        const msg = await res.text().catch(() => '');
        throw new Error(`Cloudinary delete failed (HTTP ${res.status}): ${redactStringSecrets(msg)}`);
      }
      return;
    }

    const typesToDelete: CloudinaryDeliveryType[] = deliveryType
      ? [deliveryType]
      : ['upload', 'authenticated'];

    for (const typeCandidate of typesToDelete) {
      const res = await this.withRetry(() =>
        cloudinary.uploader.destroy(publicId, {
          cloud_name: cfg.cloudName,
          api_key: cfg.apiKey,
          api_secret: cfg.apiSecret,
          resource_type: 'image',
          type: typeCandidate,
          invalidate: true,
        } as Record<string, any>)
      );
      if (res?.result === 'ok' || res?.result === 'not found') {
        continue;
      }
    }
  }

  async move(fromPath: string, toPath: string, deliveryType?: CloudinaryDeliveryType): Promise<void> {
    const fromPublicId = toCloudinaryPublicId(fromPath);
    const toPublicId = toCloudinaryPublicId(toPath);
    if (fromPublicId === toPublicId) return;

    const cfg = await this.resolveConfig();
    const targetType = deliveryType ?? this.defaultDeliveryType;

    if (this.customFetchProvided) {
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = buildCloudinarySignature(
        {
          from_public_id: fromPublicId,
          invalidate: 'true',
          overwrite: 'true',
          timestamp,
          to_public_id: toPublicId,
        },
        cfg.apiSecret
      );

      const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/rename`;
      const res = await this.fetchWithRetry(endpoint, () => {
        const form = new URLSearchParams();
        form.set('from_public_id', fromPublicId);
        form.set('to_public_id', toPublicId);
        form.set('overwrite', 'true');
        form.set('invalidate', 'true');
        form.set('api_key', cfg.apiKey);
        form.set('timestamp', String(timestamp));
        form.set('signature', signature);
        return { method: 'POST', body: form };
      });

      if (!res.ok) {
        const msg = await res.text().catch(() => '');
        throw new Error(`Cloudinary move failed (HTTP ${res.status}): ${redactStringSecrets(msg)}`);
      }
      return;
    }

    await this.withRetry(() =>
      cloudinary.uploader.rename(fromPublicId, toPublicId, {
        cloud_name: cfg.cloudName,
        api_key: cfg.apiKey,
        api_secret: cfg.apiSecret,
        resource_type: 'image',
        type: targetType,
        to_type: targetType,
        overwrite: true,
        invalidate: true,
      } as Record<string, any>)
    );
  }

  /**
   * Transitions an existing Cloudinary resource between public ('upload') and 'authenticated' delivery.
   */
  async setAccessType(
    relativePath: string,
    targetType: CloudinaryDeliveryType,
    options?: { publicId?: string | null; currentType?: CloudinaryDeliveryType | null }
  ): Promise<{ cloudPublicId: string; cloudVersion: string; deliveryType: CloudinaryDeliveryType }> {
    const cleanPath = normalizeRelativeMediaPath(relativePath);
    const publicId = options?.publicId?.trim() ? options.publicId.trim() : toCloudinaryPublicId(cleanPath);
    const currentType = options?.currentType || 'upload';

    if (currentType === targetType) {
      const existing = await this.stat(cleanPath, publicId, targetType);
      if (existing) {
        return {
          cloudPublicId: existing.cloudPublicId,
          cloudVersion: existing.cloudVersion,
          deliveryType: existing.deliveryType || targetType,
        };
      }
    }

    const cfg = await this.resolveConfig();
    const renamed = await this.withRetry(() =>
      cloudinary.uploader.rename(publicId, publicId, {
        cloud_name: cfg.cloudName,
        api_key: cfg.apiKey,
        api_secret: cfg.apiSecret,
        resource_type: 'image',
        type: currentType,
        to_type: targetType,
        overwrite: true,
        invalidate: true,
      } as Record<string, any>)
    );

    return {
      cloudPublicId: String(renamed?.public_id || publicId),
      cloudVersion: String(renamed?.version || ''),
      deliveryType: (renamed?.type as CloudinaryDeliveryType) || targetType,
    };
  }

  async exists(relativePath: string): Promise<boolean> {
    const info = await this.stat(relativePath);
    return info !== null;
  }

  async stat(
    relativePath: string,
    publicIdOverride?: string | null,
    deliveryTypeHint?: CloudinaryDeliveryType | null
  ): Promise<CloudinaryStatResult | null> {
    const cleanPath = normalizeRelativeMediaPath(relativePath);
    const publicId = publicIdOverride?.trim()
      ? publicIdOverride.trim().replace(/^\/+/, '')
      : toCloudinaryPublicId(cleanPath);
    const cfg = await this.resolveConfig();
    const deliveryType = deliveryTypeHint ?? this.defaultDeliveryType;

    if (this.customFetchProvided) {
      const encodedPublicId = publicId.split('/').map(encodeURIComponent).join('/');
      const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(
        cfg.cloudName
      )}/resources/image/${deliveryType}/${encodedPublicId}`;
      const authHeader = `Basic ${Buffer.from(`${cfg.apiKey}:${cfg.apiSecret}`).toString('base64')}`;

      const res = await this.fetchWithRetry(endpoint, () => ({
        method: 'GET',
        headers: { Authorization: authHeader },
      }));

      if (res.status === 404) return null;
      if (!res.ok) {
        const msg = await res.text().catch(() => '');
        throw new Error(`Cloudinary stat failed (HTTP ${res.status}): ${redactStringSecrets(msg)}`);
      }

      const body = await res.json();
      return {
        path: cleanPath,
        size: Number(body?.bytes || 0),
        mtime: body?.created_at ? new Date(body.created_at) : new Date(),
        checksum: typeof body?.etag === 'string' ? body.etag : '',
        contentType: body?.format ? `image/${body.format}` : undefined,
        cloudPublicId: String(body?.public_id || publicId),
        cloudVersion: String(body?.version || ''),
        deliveryType: (body?.type as CloudinaryDeliveryType) || deliveryType,
        etag: typeof body?.etag === 'string' ? body.etag : undefined,
        secureUrl: typeof body?.secure_url === 'string' ? body.secure_url : undefined,
      };
    }

    try {
      const body = await this.withRetry(() =>
        cloudinary.api.resource(publicId, {
          cloud_name: cfg.cloudName,
          api_key: cfg.apiKey,
          api_secret: cfg.apiSecret,
          resource_type: 'image',
          type: deliveryType,
        })
      );
      return {
        path: cleanPath,
        size: Number(body?.bytes || 0),
        mtime: body?.created_at ? new Date(body.created_at) : new Date(),
        checksum: typeof body?.etag === 'string' ? body.etag : '',
        contentType: body?.format ? `image/${body.format}` : undefined,
        cloudPublicId: String(body?.public_id || publicId),
        cloudVersion: String(body?.version || ''),
        deliveryType: (body?.type as CloudinaryDeliveryType) || deliveryType,
        etag: typeof body?.etag === 'string' ? body.etag : undefined,
        secureUrl: typeof body?.secure_url === 'string' ? body.secure_url : undefined,
      };
    } catch (err) {
      if (extractSdkHttpCode(err) === 404) {
        return null;
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Cloudinary stat failed: ${redactStringSecrets(message)}`);
    }
  }

  url(relativePath: string, preset?: MediaPreset): string {
    const cleanPath = normalizeRelativeMediaPath(relativePath);
    const cloudName = this.getSyncCloudName?.() || this.cachedCloudName;
    if (!cloudName) {
      return `/media/${cleanPath}`;
    }

    return this.formatDeliveryUrl({
      cloudName,
      relativePath: cleanPath,
      preset,
    });
  }

  formatDeliveryUrl(params: {
    cloudName: string;
    relativePath: string;
    preset?: MediaPreset;
    version?: string | null;
    formatOverride?: 'auto' | 'webp' | 'avif';
    qualityOverride?: number;
    publicIdOverride?: string | null;
  }): string {
    const cleanPath = normalizeRelativeMediaPath(params.relativePath);
    const publicId = params.publicIdOverride?.trim()
      ? params.publicIdOverride.trim().replace(/^\/+/, '')
      : toCloudinaryPublicId(cleanPath);
    const ext = path.posix.extname(cleanPath).replace(/^\./, '') || 'webp';
    const ver = params.version ? `v${String(params.version).replace(/^v/, '')}/` : '';

    if (!params.preset) {
      return `https://res.cloudinary.com/${encodeURIComponent(params.cloudName)}/image/upload/${ver}${publicId}.${ext}`;
    }

    let transform = CLOUDINARY_PRESET_TRANSFORMS[params.preset];
    if (params.formatOverride) {
      transform = transform.replace(/f_[^,]+/, `f_${params.formatOverride}`);
    }
    if (params.qualityOverride) {
      transform = transform.replace(/q_[^,]+/, `q_${params.qualityOverride}`);
    }

    return `https://res.cloudinary.com/${encodeURIComponent(
      params.cloudName
    )}/image/upload/${transform}/${ver}${publicId}.${ext}`;
  }

  buildSignedDeliveryUrl(params: {
    cloudName: string;
    apiSecret: string;
    relativePath: string;
    publicIdOverride?: string | null;
    version?: string | null;
    deliveryType?: CloudinaryDeliveryType;
    preset?: MediaPreset;
    transformations?: CloudinaryTransformationStep[] | null;
    format?: string | null;
  }): string {
    const cleanPath = normalizeRelativeMediaPath(params.relativePath);
    const publicId = params.publicIdOverride?.trim()
      ? params.publicIdOverride.trim().replace(/^\/+/, '')
      : toCloudinaryPublicId(cleanPath);
    const format = params.format?.trim() || path.posix.extname(cleanPath).replace(/^\./, '') || 'webp';
    const type = params.deliveryType ?? 'authenticated';
    const ver = params.version ? String(params.version).replace(/^v/, '') : undefined;

    const transformation: CloudinaryTransformationStep[] =
      params.transformations && params.transformations.length > 0
        ? params.transformations
        : params.preset
          ? [{ raw_transformation: CLOUDINARY_PRESET_TRANSFORMS[params.preset] }]
          : [];

    return cloudinary.url(publicId, {
      cloud_name: params.cloudName,
      api_secret: params.apiSecret,
      resource_type: 'image',
      type,
      secure: true,
      analytics: false,
      sign_url: type !== 'upload' || transformation.length > 0,
      format,
      ...(ver ? { version: ver } : {}),
      ...(transformation.length > 0 ? { transformation } : {}),
    });
  }

  /**
   * Generates a time/signature-bound URL via the official Cloudinary SDK for authenticated or private assets.
   */
  async signedUrl(
    relativePath: string,
    options?: {
      preset?: MediaPreset;
      version?: string | null;
      deliveryType?: 'authenticated' | 'private';
      transformations?: CloudinaryTransformationStep[] | null;
    }
  ): Promise<string> {
    const cfg = await this.resolveConfig();
    const cleanPath = normalizeRelativeMediaPath(relativePath);
    return this.buildSignedDeliveryUrl({
      cloudName: cfg.cloudName,
      apiSecret: cfg.apiSecret,
      relativePath: cleanPath,
      version: options?.version,
      deliveryType: options?.deliveryType ?? 'authenticated',
      preset: options?.preset,
      transformations: options?.transformations,
    });
  }

  async fetchUsageStats(): Promise<{
    creditsUsed: number | null;
    creditsLimit: number | null;
    creditsUsagePercent: number | null;
    storageBytes: number | null;
    bandwidthBytes: number | null;
  }> {
    const cfg = await this.resolveConfig();
    let data: Record<string, any>;

    if (this.customFetchProvided) {
      const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/usage`;
      const authHeader = `Basic ${Buffer.from(`${cfg.apiKey}:${cfg.apiSecret}`).toString('base64')}`;

      const res = await this.fetchWithRetry(endpoint, () => ({
        method: 'GET',
        headers: { Authorization: authHeader },
      }));
      if (!res.ok) {
        const msg = await res.text().catch(() => '');
        throw new Error(`Cloudinary usage check failed (HTTP ${res.status}): ${redactStringSecrets(msg)}`);
      }
      data = await res.json();
    } else {
      try {
        data = await this.withRetry(() =>
          cloudinary.api.usage({
            cloud_name: cfg.cloudName,
            api_key: cfg.apiKey,
            api_secret: cfg.apiSecret,
          })
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`Cloudinary usage check failed: ${redactStringSecrets(message)}`);
      }
    }

    const creditsUsed = data?.credits?.usage !== undefined ? Number(data.credits.usage) : null;
    const creditsLimit = data?.credits?.limit !== undefined ? Number(data.credits.limit) : null;
    const creditsUsagePercent =
      data?.credits?.used_percent !== undefined
        ? Number(data.credits.used_percent)
        : creditsUsed !== null && creditsLimit && creditsLimit > 0
          ? Number(((creditsUsed / creditsLimit) * 100).toFixed(2))
          : null;

    return {
      creditsUsed,
      creditsLimit,
      creditsUsagePercent,
      storageBytes: data?.storage?.usage !== undefined ? Number(data.storage.usage) : null,
      bandwidthBytes: data?.bandwidth?.usage !== undefined ? Number(data.bandwidth.usage) : null,
    };
  }
}
