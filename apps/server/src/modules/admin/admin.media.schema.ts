import { z } from 'zod';
import { MediaAssetStatus, MediaEntityType } from '@prisma/client';

export const normalizeMediaScope = (val: unknown) => {
  if (typeof val !== 'string') return val;
  const upper = val.toUpperCase().trim();
  if (upper === 'CATEGORY_BANNER' || upper === 'CATEGORY_ICON' || upper === 'CATEGORIES') return 'CATEGORY';
  if (upper === 'LISTING_IMAGE' || upper === 'LISTINGS' || upper === 'ADS') return 'LISTING';
  if (upper === 'USER_AVATAR' || upper === 'AVATARS' || upper === 'USERS') return 'USER';
  if (upper === 'BANNER_IMAGE' || upper === 'BANNERS') return 'BANNER';
  if (upper === 'CHAT_ATTACHMENT' || upper === 'CHATS') return 'CHAT';
  if (upper === 'REVIEW_IMAGE' || upper === 'SUPPORT_ATTACHMENT' || upper === 'SYSTEM_ASSET') return 'SYSTEM';
  return upper;
};

export const adminMediaQuerySchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(100).default(20),
  status: z.union([z.nativeEnum(MediaAssetStatus), z.literal('ALL')]).optional(),
  storage: z.enum(['ALL', 'disk', 'cloudinary', 'both']).optional(),
  scope: z.preprocess(
    normalizeMediaScope,
    z.union([z.nativeEnum(MediaEntityType), z.literal('ALL'), z.literal('UNATTACHED')]).optional()
  ),
  mimeType: z.string().optional(),
  search: z.string().optional(),
  userId: z.string().optional(),
  sortBy: z.enum(['createdAt', 'sizeBytes', 'updatedAt']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});

export const updateMediaMetadataSchema = z.object({
  originalName: z.string().min(1).max(255).optional(),
  scope: z.preprocess(
    normalizeMediaScope,
    z.nativeEnum(MediaEntityType).optional()
  ),
  isAttached: z.boolean().optional(),
  attachedToId: z.string().nullable().optional(),
  status: z.nativeEnum(MediaAssetStatus).optional(),
});

export const updateMediaSettingsSchema = z.object({
  storageMode: z.enum(['disk', 'cloudinary', 'both']).optional(),
  servingMode: z.enum(['disk', 'cloudinary', 'auto']).optional(),
  canaryPercent: z.coerce.number().int().min(0).max(100).optional(),
  teamOnlyServing: z.boolean().optional(),
  autoThresholdsEnabled: z.boolean().optional(),
  diskWarnPercent: z.coerce.number().int().min(10).max(99).optional(),
  diskOffloadNewPercent: z.coerce.number().int().min(10).max(99).optional(),
  diskResumePercent: z.coerce.number().int().min(5).max(95).optional(),
  diskEmergencyMigratePercent: z.coerce.number().int().min(10).max(99).optional(),
  localDeleteGraceDays: z.coerce.number().int().min(1).max(365).optional(),
  localDiskCapGb: z.coerce.number().min(0.1).max(10000).optional(),
  localDiskCapBytes: z.coerce.number().int().min(100 * 1024 * 1024).optional(),
  proxyThroughWebsite: z.boolean().optional(),
  cloudinaryAccessType: z.enum(['upload', 'authenticated']).optional(),
  optimizationFormat: z.enum(['auto', 'webp', 'avif']).optional(),
  optimizationQuality: z.coerce.number().int().min(10).max(100).optional(),
  smartCompression: z.boolean().optional(),
  maxResizeWidth: z.coerce.number().int().min(200).max(8000).optional(),
  maxResizeHeight: z.coerce.number().int().min(200).max(8000).optional(),
  transformationConfig: z.record(z.unknown()).optional(),
  teamIpAllowlist: z.array(z.string().trim().min(3).max(64)).max(200).optional(),
});

export const saveCloudinaryCredentialsSchema = z.object({
  cloudName: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{2,120}$/, 'Invalid Cloudinary cloud name'),
  apiKey: z.string().trim().min(6, 'API key is required').max(200),
  apiSecret: z.string().trim().min(8, 'API secret is required').max(255),
});

export const testCloudinaryConnectionSchema = z
  .object({
    cloudName: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{2,120}$/, 'Invalid Cloudinary cloud name')
      .optional(),
    apiKey: z.string().trim().min(6).max(200).optional(),
    apiSecret: z.string().trim().min(8).max(255).optional(),
  })
  .refine(
    (v) => {
      const provided = [v.cloudName, v.apiKey, v.apiSecret].filter(Boolean).length;
      return provided === 0 || provided === 3;
    },
    { message: 'Provide either all 3 fields (cloudName, apiKey, apiSecret) or omit all to test saved credentials.' }
  );

export const rotateCloudinaryCredentialsSchema = z
  .object({
    cloudName: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{2,120}$/, 'Invalid Cloudinary cloud name')
      .optional(),
    apiKey: z.string().trim().min(6).max(200).optional(),
    apiSecret: z.string().trim().min(8).max(255).optional(),
  })
  .refine(
    (v) => Boolean(v.apiKey) === Boolean(v.apiSecret),
    { message: 'Both apiKey and apiSecret must be provided together when replacing API credentials.' }
  );

export type AdminMediaQueryInput = z.infer<typeof adminMediaQuerySchema>;
export type UpdateMediaMetadataInput = z.infer<typeof updateMediaMetadataSchema>;

export const migrationJobPreviewSchema = z.object({
  jobType: z.enum(['BACKFILL', 'COPY_TO_CLOUD', 'RESTORE_TO_DISK', 'PURGE_LOCAL', 'EXPORT_ALL', 'SECURE_CLOUD_ACCESS']),
});

export const startMigrationJobSchema = z.object({
  jobType: z.enum(['BACKFILL', 'COPY_TO_CLOUD', 'RESTORE_TO_DISK', 'PURGE_LOCAL', 'EXPORT_ALL', 'SECURE_CLOUD_ACCESS']),
  dryRun: z.boolean().optional().default(false),
  batchSize: z.coerce.number().int().min(5).max(500).optional().default(50),
  delayMs: z.coerce.number().int().min(0).max(2000).optional().default(50),
});

export const transformPreviewSchema = z.object({
  mediaId: z.string().optional(),
  preset: z.enum(['thumb', 'card', 'hero', 'avatar']).optional(),
  transformationConfig: z.record(z.unknown()).optional(),
});

export const controlMigrationJobSchema = z.object({
  action: z.enum(['PAUSE', 'CANCEL', 'RETRY']),
});

export const moveMediaPathSchema = z.object({
  fromPath: z.string().min(1).max(300),
  toPath: z.string().min(1).max(300),
});

export const bulkMediaActionSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  action: z.enum(['copy-to-cloud', 'restore-to-disk', 'delete']),
});

export const folderBrowseQuerySchema = z.object({
  prefix: z.string().max(300).optional().default(''),
  search: z.string().trim().max(120).optional().default(''),
  storage: z.enum(['ALL', 'disk', 'both', 'cloudinary']).optional().default('ALL'),
  sortBy: z.enum(['latest', 'largest', 'name']).optional().default('latest'),
  sortOrder: z.enum(['asc', 'desc']).optional().default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(60).default(24),
});

export const folderAssetsQuerySchema = z.object({
  folder: z.string().min(1).max(300),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(60).default(24),
});

export const killSwitchSchema = z.object({
  reason: z.string().min(1).max(240).optional(),
});
