import crypto from 'crypto';
import {
  CloudinaryDriver,
  type CloudinaryDeliveryType,
  DiskDriver,
  EncryptionService,
  MEDIA_OFFLOADED_SET_KEY,
  MediaStorageMode,
  type MediaTransformationConfig,
  DEFAULT_MEDIA_TRANSFORMATION_CONFIG,
  normalizeMediaTransformationConfig,
  normalizeRelativeMediaPath,
  resolveEffectiveCloudDeliveryType,
} from '@olx/shared';
import { prisma } from '@olx/database';
import { coreRedis } from '../config/redis';

const AAD_API_KEY = 'media_settings:default:api_key';
const AAD_API_SECRET = 'media_settings:default:api_secret';
const OFFLOADED_VERSIONS_HASH_KEY = 'media:offloaded:versions';
const OFFLOADED_DELIVERY_TYPES_HASH_KEY = 'media:offloaded:delivery_types';

export interface WorkerMediaSettings {
  storageMode: MediaStorageMode;
  servingMode: 'disk' | 'cloudinary' | 'auto';
  canaryPercent: number;
  teamOnlyServing: boolean;
  autoThresholdsEnabled: boolean;
  hysteresisCloudActive: boolean;
  cloudinaryHealthy: boolean;
  diskWarnPercent: number;
  diskOffloadNewPercent: number;
  diskResumePercent: number;
  diskEmergencyMigratePercent: number;
  localDeleteGraceDays: number;
  localDiskCapBytes: number;
  proxyThroughWebsite: boolean;
  cloudinaryAccessType: CloudinaryDeliveryType;
  optimizationFormat: string;
  optimizationQuality: number;
  smartCompression: boolean;
  maxResizeWidth: number;
  maxResizeHeight: number;
  transformationConfig: MediaTransformationConfig;
  teamIpAllowlist: string[];
  cloudName: string | null;
  credentialsConfigured: boolean;
}

export function computeSha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export async function readWorkerMediaSettings(): Promise<WorkerMediaSettings> {
  try {
    const row = await prisma.mediaSettings.findUnique({ where: { id: 'default' } });
    if (!row) {
      return defaultWorkerSettings();
    }

    const storageMode: MediaStorageMode =
      row.storageMode === 'cloudinary' || row.storageMode === 'both' ? row.storageMode : 'disk';
    const servingMode =
      row.servingMode === 'cloudinary' || row.servingMode === 'auto' ? row.servingMode : 'disk';

    return {
      storageMode,
      servingMode,
      canaryPercent: row.canaryPercent,
      teamOnlyServing: row.teamOnlyServing,
      autoThresholdsEnabled: row.autoThresholdsEnabled,
      hysteresisCloudActive: row.hysteresisCloudActive,
      cloudinaryHealthy: row.cloudinaryHealthy,
      diskWarnPercent: row.diskWarnPercent,
      diskOffloadNewPercent: row.diskOffloadNewPercent,
      diskResumePercent: row.diskResumePercent,
      diskEmergencyMigratePercent: row.diskEmergencyMigratePercent,
      localDeleteGraceDays: row.localDeleteGraceDays,
      localDiskCapBytes: Number((row as any).localDiskCapBytes ?? 5 * 1024 * 1024 * 1024),
      proxyThroughWebsite: (row as any).proxyThroughWebsite !== false,
      cloudinaryAccessType:
        (row as any).cloudinaryAccessType === 'upload' || (row as any).cloudinaryAccessType === 'private'
          ? (row as any).cloudinaryAccessType
          : 'authenticated',
      optimizationFormat: row.optimizationFormat,
      optimizationQuality: row.optimizationQuality,
      smartCompression: row.smartCompression,
      maxResizeWidth: row.maxResizeWidth,
      maxResizeHeight: row.maxResizeHeight,
      transformationConfig: normalizeMediaTransformationConfig((row as any).transformationConfig, {
        quality: row.optimizationQuality,
        format: row.optimizationFormat,
        maxDimension: Math.max(row.maxResizeWidth, row.maxResizeHeight),
      }),
      teamIpAllowlist: Array.isArray(row.teamIpAllowlist)
        ? (row.teamIpAllowlist as unknown[]).filter((ip): ip is string => typeof ip === 'string')
        : [],
      cloudName: row.cloudName ?? null,
      credentialsConfigured: Boolean(
        row.credentialsConfigured && row.cloudName && row.encryptedApiKey && row.encryptedApiSecret
      ),
    };
  } catch {
    return defaultWorkerSettings();
  }
}

function defaultWorkerSettings(): WorkerMediaSettings {
  return {
    storageMode: 'disk',
    servingMode: 'disk',
    canaryPercent: 0,
    teamOnlyServing: false,
    autoThresholdsEnabled: false,
    hysteresisCloudActive: false,
    cloudinaryHealthy: true,
    diskWarnPercent: 80,
    diskOffloadNewPercent: 90,
    diskResumePercent: 70,
    diskEmergencyMigratePercent: 95,
    localDeleteGraceDays: 7,
    localDiskCapBytes: 5 * 1024 * 1024 * 1024,
    proxyThroughWebsite: true,
    cloudinaryAccessType: 'authenticated',
    optimizationFormat: 'auto',
    optimizationQuality: 80,
    smartCompression: true,
    maxResizeWidth: 1920,
    maxResizeHeight: 1920,
    transformationConfig: { ...DEFAULT_MEDIA_TRANSFORMATION_CONFIG },
    teamIpAllowlist: [],
    cloudName: null,
    credentialsConfigured: false,
  };
}

export function resolveEffectiveUploadMode(settings: WorkerMediaSettings): MediaStorageMode {
  if (settings.autoThresholdsEnabled && settings.hysteresisCloudActive && settings.cloudinaryHealthy) {
    return 'cloudinary';
  }
  return settings.storageMode;
}

export function createWorkerDiskDriver(): DiskDriver {
  return new DiskDriver();
}

export async function verifyWorkerCloudCredentials(
  encryptionService = new EncryptionService()
): Promise<void> {
  const row = await prisma.mediaSettings.findUnique({ where: { id: 'default' } });
  if (!row || !row.credentialsConfigured || !row.cloudName || !row.encryptedApiKey || !row.encryptedApiSecret) {
    throw new Error('Cloudinary credentials are not configured.');
  }
  // Fails immediately if MEDIA_MASTER_KEY is missing or rotated out
  encryptionService.decrypt(row.encryptedApiKey, AAD_API_KEY);
  encryptionService.decrypt(row.encryptedApiSecret, AAD_API_SECRET);
}

export function createWorkerCloudinaryDriver(
  encryptionService = new EncryptionService(),
  defaultDeliveryType: CloudinaryDeliveryType = 'authenticated'
): CloudinaryDriver {
  return new CloudinaryDriver({
    defaultDeliveryType,
    getConfig: async () => {
      const row = await prisma.mediaSettings.findUnique({ where: { id: 'default' } });
      if (!row || !row.credentialsConfigured || !row.cloudName || !row.encryptedApiKey || !row.encryptedApiSecret) {
        throw new Error('Cloudinary credentials are not configured');
      }
      return {
        cloudName: row.cloudName,
        apiKey: encryptionService.decrypt(row.encryptedApiKey, AAD_API_KEY),
        apiSecret: encryptionService.decrypt(row.encryptedApiSecret, AAD_API_SECRET),
      };
    },
  });
}

export async function updateOffloadedRedisSet(
  relativePath: string,
  action: 'add' | 'remove',
  cloudVersion?: string | null,
  deliveryType?: CloudinaryDeliveryType | null
): Promise<void> {
  try {
    const clean = normalizeRelativeMediaPath(relativePath);
    if (action === 'add') {
      await coreRedis.sadd(MEDIA_OFFLOADED_SET_KEY, clean);
      if (cloudVersion) {
        await coreRedis.hset(OFFLOADED_VERSIONS_HASH_KEY, clean, String(cloudVersion));
      }
      if (deliveryType || clean.startsWith('chats/')) {
        await coreRedis.hset(
          OFFLOADED_DELIVERY_TYPES_HASH_KEY,
          clean,
          resolveEffectiveCloudDeliveryType(clean, deliveryType ?? 'authenticated')
        );
      }
    } else {
      await coreRedis.srem(MEDIA_OFFLOADED_SET_KEY, clean);
      await coreRedis.hdel(OFFLOADED_VERSIONS_HASH_KEY, clean);
      await coreRedis.hdel(OFFLOADED_DELIVERY_TYPES_HASH_KEY, clean);
    }
  } catch {
    // Non-fatal; DB remains source of truth
  }
}
