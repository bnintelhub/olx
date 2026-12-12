export const MEDIA_OFFLOADED_SET_KEY = 'media:offloaded:paths';
export const MEDIA_OFFLOAD_QUEUE_NAME = 'media-offload';
export const MEDIA_OFFLOAD_CONTROL_PREFIX = 'media:offload:control:';
export const MEDIA_CIRCUIT_STATE_KEY = 'media:cloudinary:healthy';

export type MediaMigrationJobType =
  | 'BACKFILL'
  | 'COPY_TO_CLOUD'
  | 'RESTORE_TO_DISK'
  | 'PURGE_LOCAL'
  | 'EXPORT_ALL'
  | 'SECURE_CLOUD_ACCESS';

export interface MediaOffloadJobPayload {
  migrationJobId: string;
  jobType: MediaMigrationJobType;
  dryRun?: boolean;
  batchSize?: number;
  delayMs?: number;
  actorUserId?: string;
}

export interface AssetUrlDescriptor {
  path?: string | null;
  storageKey?: string | null;
  storage?: string | null;
  cloudPublicId?: string | null;
  cloudVersion?: string | null;
  variants?: Record<string, unknown> | null;
}

/**
 * Normalizes an asset relative path consistently without hardcoding hostnames.
 */
export function resolveAssetRelativePath(asset: AssetUrlDescriptor): string {
  const raw = (asset.path || asset.storageKey || '').trim();
  if (!raw) return '';
  return raw
    .replace(/^https?:\/\/[^/]+/i, '')
    .replace(/^\/+/, '')
    .replace(/^media\//i, '')
    .replace(/\\/g, '/');
}
