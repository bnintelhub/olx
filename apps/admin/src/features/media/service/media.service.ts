import { apiClient } from '../../../lib/api-client';

export type MediaStatus = 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED';
export type MediaEntityScope =
  | 'ALL'
  | 'LISTING'
  | 'USER'
  | 'CATEGORY'
  | 'BANNER'
  | 'CHAT'
  | 'SYSTEM'
  | 'LISTING_IMAGE'
  | 'USER_AVATAR'
  | 'CATEGORY_BANNER'
  | 'REVIEW_IMAGE'
  | 'SUPPORT_ATTACHMENT'
  | 'UNATTACHED';

export interface MediaOverviewResponse {
  totalFiles: number;
  totalFilesFormatted: string;
  storageConsumed: {
    bytes: number;
    formatted: string;
    averageSizeBytes: number;
    averageSizeFormatted: string;
  };
  storageInfrastructure: {
    driver: string;
    isLocalDisk?: boolean;
    storageRoot?: string;
    volumeName?: string;
    mountPath?: string;
    syncStatusText: string;
    isHealthy?: boolean;
    publicUrl?: string;
    bucket?: string;
    endpoint?: string;
  };
  diskBreakdown?: Array<{
    scope: string;
    name: string;
    count: number;
    bytes: number;
    formatted: string;
    color: string;
    percentage: number;
  }>;
  storageShareByScope?: Array<{
    scope: string;
    name: string;
    color: string;
    totalCount: number;
    totalBytes: number;
    formattedTotal: string;
    diskOnlyCount: number;
    bothCount: number;
    cloudOnlyCount: number;
    localCount: number;
    localBytes: number;
    formattedLocal: string;
    localPercent: number;
    cloudCount: number;
    cloudBytes: number;
    formattedCloud: string;
    cloudPercent: number;
  }>;
  storageShareSummary?: {
    totalCount: number;
    localCount: number;
    cloudCount: number;
    bothCount: number;
    localPercent: number;
    cloudPercent: number;
    localBytesFormatted: string;
    cloudBytesFormatted: string;
  };
  optimizationTier: {
    tier: string;
    variantsPerImage: number;
    variantSpecs: string[];
    compressionAlgorithm: string;
    estimatedStorageSaved: string;
  };
  statusBreakdown: Record<string, number>;
  scopeBreakdown: Record<string, number>;
  mimeTypeBreakdown: Record<string, number>;
  orphanedMedia: {
    count: number;
    unattachedCount?: number;
    zeroByteCount?: number;
    failedCount?: number;
    cleanupRecommended: boolean;
    cleanupEndpoint: string;
  };
  physicalDisk?: {
    totalFilesOnDisk: number;
    totalDiskSizeBytes: number;
    totalDiskSizeFormatted: string;
    orphanFilesCount: number;
    orphanDiskSizeBytes: number;
    orphanDiskSizeFormatted: string;
    ghostRecordsCount: number;
  } | null;
  recentUploads: Array<{
    id: string;
    originalName: string;
    mimeType: string;
    fileSize: number;
    fileSizeFormatted: string;
    status: MediaStatus;
    scope: MediaEntityScope;
    thumbnailUrl: string | null;
    createdAt: string;
  }>;
}

export interface MediaItem {
  id: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  fileSizeFormatted: string;
  width: number | null;
  height: number | null;
  status: MediaStatus;
  scope: MediaEntityScope;
  isAttached: boolean;
  attachedToId: string | null;
  diskPath: string;
  path?: string | null;
  storage?: 'disk' | 'cloudinary' | 'both' | string;
  cloudPublicId?: string | null;
  cloudVersion?: string | null;
  cloudinaryUrl?: string | null;
  cloudOriginMasked?: string | null;
  storageLocation: string;
  url?: string | null;
  variants: {
    thumbnail?: string;
    card?: string;
    medium?: string;
    large?: string;
    [key: string]: string | undefined;
  };
  thumbnailUrl: string | null;
  displayUrl: string | null;
  largeUrl: string | null;
  errorMessage?: string | null;
  uploader?: {
    id: string;
    email: string;
    name: string | null;
    phoneNumber: string | null;
  };
  attachedAd?: {
    id: string;
    title: string;
    price: number;
    status: string;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface GetMediaParams {
  page?: number;
  limit?: number;
  status?: string;
  storage?: string;
  scope?: string;
  mimeType?: string;
  search?: string;
  userId?: string;
  sortBy?: 'createdAt' | 'fileSize' | 'updatedAt';
  sortOrder?: 'asc' | 'desc';
}

export interface GetMediaResponse {
  items: MediaItem[];
  pagination: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
}

export interface UpdateMediaMetadataPayload {
  originalName?: string;
  scope?: MediaEntityScope;
  isAttached?: boolean;
  attachedToId?: string | null;
  status?: MediaStatus;
}

export interface DiskAuditFile {
  name: string;
  path: string;
  folder: string;
  sizeBytes: number;
  sizeFormatted: string;
  modifiedAt: string;
  reason: string;
}

export interface DiskAuditResult {
  diskRoot: string;
  totalFilesOnDisk: number;
  totalDiskSizeBytes: number;
  totalDiskSizeFormatted: string;
  databaseAssetsCount: number;
  activeFilesCount: number;
  activeDiskSizeBytes: number;
  activeDiskSizeFormatted: string;
  orphanFilesCount: number;
  orphanDiskSizeBytes: number;
  orphanDiskSizeFormatted: string;
  ghostRecordsCount: number;
  folderBreakdown: Array<{
    folder: string;
    count: number;
    sizeBytes: number;
    sizeFormatted: string;
  }>;
  orphansList: DiskAuditFile[];
  ghostsList: Array<{
    id: string;
    storageKey: string;
    entityType: string;
    originalName: string;
  }>;
}

export type MediaStorageMode = 'disk' | 'cloudinary' | 'both';
export type MediaServingMode = 'disk' | 'cloudinary' | 'auto';
export type MediaMigrationJobType =
  | 'BACKFILL'
  | 'COPY_TO_CLOUD'
  | 'RESTORE_TO_DISK'
  | 'PURGE_LOCAL'
  | 'EXPORT_ALL'
  | 'SECURE_CLOUD_ACCESS';

export interface MediaTransformationConfig {
  resizing: {
    enabled: boolean;
    width: number | null;
    height: number | null;
    crop: 'limit' | 'fill' | 'fit' | 'scale' | 'crop' | 'thumb';
    gravity:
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
  };
  formatConversion: {
    enabled: boolean;
    format: 'auto' | 'webp' | 'avif' | 'jpeg' | 'png';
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
    mode: 'brand_svg' | 'text' | 'image';
    text: string;
    imagePublicId: string;
    gravity: 'south_east' | 'south_west' | 'north_east' | 'north_west' | 'center';
    opacity: number;
    fontSize: number;
    color: string;
  };
  optimization: {
    enabled: boolean;
    quality: 'auto' | 'auto:best' | 'auto:good' | 'auto:eco' | 'auto:low' | number;
    stripMetadata: boolean;
    progressive: boolean;
    smartCompression: boolean;
  };
  responsive: {
    enabled: boolean;
    breakpoints: number[];
    dprAuto: boolean;
    generatePresets: Array<'thumb' | 'card' | 'hero' | 'avatar'>;
  };
}

export const DEFAULT_MEDIA_TRANSFORMATION_CONFIG: MediaTransformationConfig = {
  resizing: { enabled: false, width: 1600, height: 1200, crop: 'limit', gravity: 'auto' },
  formatConversion: { enabled: true, format: 'webp' },
  effects: {
    enabled: false,
    angle: 0,
    grayscale: false,
    blur: 0,
    sharpen: 0,
    brightness: 0,
    contrast: 0,
    outline: { enabled: false, width: 6, color: '#8B4513' },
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

export interface MediaTransformPreviewResult {
  mediaId: string | null;
  relativePath: string;
  originalBytes: number;
  transformedBytes: number;
  savingsPercent: number;
  width: number;
  height: number;
  format: string;
  mimeType: string;
  previewDataUrl: string;
  cloudinaryTransformations: Array<Record<string, unknown>>;
  transformationConfig: MediaTransformationConfig;
}

export interface MediaOffloadSettings {
  storageMode: MediaStorageMode;
  servingMode: MediaServingMode;
  canaryPercent: number;
  teamOnlyServing: boolean;
  autoThresholdsEnabled: boolean;
  diskWarnPercent: number;
  diskOffloadNewPercent: number;
  diskResumePercent: number;
  diskEmergencyMigratePercent: number;
  localDeleteGraceDays: number;
  localDiskCapBytes: number;
  localDiskCapGb?: number;
  proxyThroughWebsite?: boolean;
  cloudinaryAccessType?: 'upload' | 'authenticated';
  cloudName: string | null;
  credentialsConfigured: boolean;
  credentialKeyVersion: string | null;
  lastConnectionTestAt: string | null;
  lastConnectionTestOk: boolean | null;
  optimizationFormat: 'auto' | 'webp' | 'avif';
  optimizationQuality: number;
  smartCompression: boolean;
  maxResizeWidth: number;
  maxResizeHeight: number;
  transformationConfig?: MediaTransformationConfig;
  teamIpAllowlist: string[];
  hysteresisCloudActive: boolean;
  cloudinaryHealthy: boolean;
  lastHealthCheckAt: string | null;
  lastHealthError: string | null;
  updatedAt: string | null;
}

export interface MaskedCloudinaryCredentials {
  credentialsConfigured: boolean;
  cloudName: string | null;
  apiKeyMasked: string | null;
  apiSecretMasked: string | null;
  keyVersion: string | null;
  activeMasterKeyVersion: string | null;
  needsKeyRotation: boolean;
  lastConnectionTestAt: string | null;
  lastConnectionTestOk: boolean | null;
}

export interface MediaHealthDashboard {
  disk: {
    rootDir: string;
    totalBytes: number;
    freeBytes: number;
    usedBytes: number;
    usagePercent: number;
    formattedTotal: string;
    formattedUsed: string;
    formattedFree: string;
  };
  mediaStorage: {
    usedBytes: number;
    capBytes: number;
    freeBytes: number;
    usagePercent: number;
    localAssetCount: number;
    formattedUsed: string;
    formattedCap: string;
    formattedFree: string;
    reservePercent?: number;
    reserveBytes?: number;
    reserveFormatted?: string;
    usableHeadroomBytes?: number;
    usableHeadroomFormatted?: string;
    minSafeCapBytes?: number;
    minSafeCapFormatted?: string;
    bandwidthBytes?: number;
    bandwidthFormatted?: string;
    bandwidthRequests?: number;
    fastifyBandwidthBytes?: number;
    nginxEdgeBandwidthBytes?: number;
  };
  storageBreakdown: Record<'disk' | 'both' | 'cloudinary', { count: number; bytes: number; formatted: string }>;
  totalAssets: number;
  settings: MediaOffloadSettings;
  cloudinaryUsage: {
    reachable: boolean;
    creditsUsed: number | null;
    creditsLimit: number | null;
    creditsUsagePercent: number | null;
    storageBytes: number | null;
    storageFormatted?: string | null;
    bandwidthBytes: number | null;
    bandwidthFormatted?: string | null;
    quotaAlertNearLimit: boolean;
    error?: string;
  };
  jobs: {
    activeCount: number;
    failedCount: number;
  };
  alerts: Array<{ severity: 'warning' | 'critical'; code: string; message: string }>;
}

export interface MediaMigrationJobItem {
  id: string;
  jobType: MediaMigrationJobType;
  status: 'PENDING' | 'RUNNING' | 'PAUSED' | 'CANCELLED' | 'COMPLETED' | 'FAILED';
  dryRun: boolean;
  totalFiles: number;
  totalBytes: number;
  totalBytesFormatted: string;
  processedFiles: number;
  succeededFiles: number;
  failedFiles: number;
  skippedFiles: number;
  lastCursorId: string | null;
  batchSize: number;
  delayMs: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  errorSummary?: {
    message?: string;
    failedItems?: Array<{ id: string; path: string; error: string }>;
  } | null;
}

export interface MediaFolderNode {
  name: string;
  fullPath: string;
  folder: string;
  fileCount: number;
  totalBytes: number;
  totalFormatted: string;
  diskCount: number;
  bothCount: number;
  cloudCount: number;
  lastModifiedAt: string | null;
}

export interface FileSystemBreadcrumb {
  label: string;
  path: string;
}

export interface FileSystemFileItem {
  id: string;
  originalName: string;
  path: string;
  storage: 'disk' | 'both' | 'cloudinary';
  storageLocation: string;
  fileSize: number;
  fileSizeFormatted: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  scope: string;
  entityId: string | null;
  attached: boolean;
  status: string;
  thumbUrl: string | null;
  previewUrl: string | null;
  uploadedBy: { id: string; name: string | null; email: string } | null;
  createdAt: string;
}

export interface FileSystemBrowseParams {
  prefix?: string;
  search?: string;
  storage?: 'ALL' | 'disk' | 'both' | 'cloudinary';
  sortBy?: 'latest' | 'largest' | 'name';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export interface FileSystemBrowseResponse {
  prefix: string;
  breadcrumbs: FileSystemBreadcrumb[];
  folders: MediaFolderNode[];
  totalFolders: number;
  files: FileSystemFileItem[];
  pagination: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
  };
  summary: {
    folderCount: number;
    directFileCount: number;
    totalFilesInScope: number;
    totalBytesInScope: number;
    totalFormattedInScope: string;
  };
}

export interface MediaFolderAssetItem {
  id: string;
  originalName: string;
  path: string;
  storage: 'disk' | 'cloudinary' | 'both';
  storageLocation: string;
  fileSize: number;
  fileSizeFormatted: string;
  width: number | null;
  height: number | null;
  thumbUrl: string | null;
  createdAt: string;
}

export interface MediaFolderAssetsResponse {
  folder: string;
  items: MediaFolderAssetItem[];
  pagination: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
  };
}

export interface MediaAuditLogItem {
  id: string;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, any> | null;
  ipAddress: string | null;
  createdAt: string;
}

export const mediaService = {
  // Retrieves high-level media storage KPIs, WebP compression metrics, and S3 status
  async getOverview(): Promise<MediaOverviewResponse> {
    const res = await apiClient.get('/admin/media/overview');
    return res.data?.data;
  },

  // Lists all media records with pagination, searching, and status/scope filters
  async getMediaList(params: GetMediaParams): Promise<GetMediaResponse> {
    const res = await apiClient.get('/admin/media', {
      params: {
        page: params.page ?? 1,
        limit: params.limit ?? 20,
        status: params.status && params.status !== 'ALL' ? params.status : undefined,
        storage: params.storage && params.storage !== 'ALL' ? params.storage : undefined,
        scope: params.scope && params.scope !== 'ALL' ? params.scope : undefined,
        search: params.search && params.search.trim() ? params.search.trim() : undefined,
        sortBy: params.sortBy ?? 'createdAt',
        sortOrder: params.sortOrder ?? 'desc',
      },
    });

    return {
      items: res.data?.data || [],
      pagination: res.data?.pagination || {
        page: 1,
        limit: 20,
        totalItems: 0,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    };
  },

  // Retrieves detailed single media metadata
  async getMediaDetail(id: string): Promise<MediaItem> {
    const res = await apiClient.get(`/admin/media/${id}`);
    return res.data?.data;
  },

  // Updates metadata fields (original name, scope, attachment link)
  async updateMediaMetadata(id: string, payload: UpdateMediaMetadataPayload): Promise<any> {
    const res = await apiClient.patch(`/admin/media/${id}`, payload);
    return res.data;
  },

  // Replaces image file on disk & S3 with immediate purge of old files
  async replaceMediaFile(id: string, file: File): Promise<any> {
    const formData = new FormData();
    formData.append('file', file);

    const res = await apiClient.patch(`/admin/media/${id}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
    return res.data;
  },

  // Permanently deletes media record and purges all physical variants from disk/S3
  async deleteMedia(id: string): Promise<{ success: boolean; freedBytes: number; freedFormatted: string; message: string }> {
    const res = await apiClient.delete(`/admin/media/${id}`);
    return res.data;
  },

  // Batch purges unattached orphan files to reclaim disk and S3 space (default 0 = purge all unattached)
  async cleanupOrphans(hours = 0): Promise<{ success: boolean; deletedCount: number; healedCount?: number; freedBytes: number; freedFormatted: string; message: string }> {
    const res = await apiClient.post(`/admin/media/cleanup-orphans?hours=${hours}`);
    return res.data;
  },

  // Audits physical storage on disk and cross-references against database to identify orphans and junk
  async getDiskAudit(): Promise<DiskAuditResult> {
    const res = await apiClient.get('/admin/media/disk-audit');
    return res.data?.data;
  },

  // Synchronizes banner images from disk into catalog
  async syncBannerMedia(): Promise<{ success: boolean; syncedCount: number; message: string }> {
    const res = await apiClient.post('/admin/media/sync-banners');
    return res.data?.data;
  },

  // Purges unreferenced junk and orphan files directly from physical disk
  async cleanupDiskOrphans(): Promise<{ success: boolean; deletedCount: number; freedBytes: number; freedFormatted: string; deletedFiles: string[]; message: string }> {
    const res = await apiClient.post('/admin/media/cleanup-disk-orphans');
    return res.data?.data;
  },

  async getOffloadHealth(): Promise<MediaHealthDashboard> {
    const res = await apiClient.get('/admin/media/offload/health');
    return res.data?.data;
  },

  async getSettings(): Promise<MediaOffloadSettings> {
    const res = await apiClient.get('/admin/media/settings');
    return res.data?.data;
  },

  async updateSettings(payload: Partial<MediaOffloadSettings>): Promise<MediaOffloadSettings> {
    const res = await apiClient.patch('/admin/media/settings', payload);
    return res.data?.data;
  },

  async getCredentials(): Promise<MaskedCloudinaryCredentials> {
    const res = await apiClient.get('/admin/media/credentials');
    return res.data?.data;
  },

  async saveCredentials(payload: { cloudName: string; apiKey: string; apiSecret: string }): Promise<MaskedCloudinaryCredentials> {
    const res = await apiClient.put('/admin/media/credentials', payload);
    return res.data?.data;
  },

  async testCredentials(payload?: { cloudName?: string; apiKey?: string; apiSecret?: string }) {
    const res = await apiClient.post('/admin/media/credentials/test', payload || {});
    return res.data?.data as { ok: boolean; cloudName: string; testedAt: string; latencyMs: number; message: string };
  },

  async rotateCredentials(payload?: { cloudName?: string; apiKey?: string; apiSecret?: string }): Promise<MaskedCloudinaryCredentials> {
    const res = await apiClient.post('/admin/media/credentials/rotate', payload || {});
    return res.data?.data;
  },

  async previewMigrationJob(jobType: MediaMigrationJobType) {
    const res = await apiClient.post('/admin/media/offload/jobs/preview', { jobType });
    return res.data?.data as {
      jobType: MediaMigrationJobType;
      estimatedFiles: number;
      estimatedBytes: number;
      estimatedFormatted: string;
      estimatedGb: number;
    };
  },

  async listMigrationJobs(page = 1, limit = 15): Promise<{ items: MediaMigrationJobItem[]; pagination: any }> {
    const res = await apiClient.get('/admin/media/offload/jobs', { params: { page, limit } });
    return { items: res.data?.data || [], pagination: res.data?.pagination };
  },

  async startMigrationJob(payload: { jobType: MediaMigrationJobType; dryRun?: boolean; batchSize?: number; delayMs?: number }) {
    const res = await apiClient.post('/admin/media/offload/jobs', payload);
    return res.data?.data as MediaMigrationJobItem;
  },

  async controlMigrationJob(id: string, action: 'PAUSE' | 'CANCEL' | 'RETRY') {
    const res = await apiClient.post(`/admin/media/offload/jobs/${id}/control`, { action });
    return res.data?.data;
  },

  async getFolders(params: FileSystemBrowseParams = {}): Promise<FileSystemBrowseResponse> {
    const res = await apiClient.get('/admin/media/offload/explorer', { params });
    return res.data?.data;
  },

  async getFolderAssets(folder: string, page = 1, limit = 24): Promise<MediaFolderAssetsResponse> {
    const res = await apiClient.get('/admin/media/offload/folders/assets', {
      params: { folder, page, limit },
    });
    return res.data?.data;
  },

  async moveFolderOrFile(payload: { fromPath: string; toPath: string }) {
    const res = await apiClient.post('/admin/media/offload/folders/move', payload);
    return res.data?.data as { movedCount: number; fromPath: string; toPath: string };
  },

  async bulkAssetAction(payload: { ids: string[]; action: 'copy-to-cloud' | 'restore-to-disk' | 'delete' }) {
    const res = await apiClient.post('/admin/media/offload/assets/bulk', payload);
    return res.data?.data as { action: string; requested: number; succeeded: number; failed: number };
  },

  async syncCanaryConfig() {
    const res = await apiClient.post('/admin/media/offload/canary/sync', {});
    return res.data?.data;
  },

  async triggerKillSwitch(reason?: string) {
    const res = await apiClient.post('/admin/media/offload/canary/kill-switch', { reason });
    return res.data?.data;
  },

  async previewTransformations(payload: {
    mediaId?: string;
    preset?: 'thumb' | 'card' | 'hero' | 'avatar';
    transformationConfig?: MediaTransformationConfig;
  }): Promise<MediaTransformPreviewResult> {
    const res = await apiClient.post('/admin/media/offload/transform-preview', payload);
    return res.data?.data;
  },

  async getOffloadAuditLogs(page = 1, limit = 30): Promise<{ items: MediaAuditLogItem[]; pagination: any }> {
    const res = await apiClient.get('/admin/media/offload/audit-logs', { params: { page, limit } });
    return { items: res.data?.data || [], pagination: res.data?.pagination };
  },
};

