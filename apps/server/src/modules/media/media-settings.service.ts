import {
  type CloudinaryDeliveryType,
  DEFAULT_MEDIA_TRANSFORMATION_CONFIG,
  MediaServingMode,
  MediaStorageMode,
  type MediaTransformationConfig,
  normalizeMediaTransformationConfig,
  redactSensitiveData,
} from '@olx/shared';
import { prisma } from '../../config/prisma';
import { AppError } from '../../shared/errors/app-error';

export const DEFAULT_LOCAL_DISK_CAP_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB default cap for local media storage

export interface MediaSettingsSnapshot {
  id: string;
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
  proxyThroughWebsite: boolean;
  cloudinaryAccessType: CloudinaryDeliveryType;
  cloudName: string | null;
  credentialsConfigured: boolean;
  credentialKeyVersion: string | null;
  lastConnectionTestAt: Date | null;
  lastConnectionTestOk: boolean | null;
  optimizationFormat: string;
  optimizationQuality: number;
  smartCompression: boolean;
  maxResizeWidth: number;
  maxResizeHeight: number;
  transformationConfig: MediaTransformationConfig;
  teamIpAllowlist: string[];
  hysteresisCloudActive: boolean;
  cloudinaryHealthy: boolean;
  lastHealthCheckAt: Date | null;
  lastHealthError: string | null;
  updatedBy: string | null;
  updatedAt: Date | null;
}

export interface PublicMediaSettings {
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
  proxyThroughWebsite: boolean;
  cloudinaryAccessType: CloudinaryDeliveryType;
  cloudName: string | null;
  credentialsConfigured: boolean;
  credentialKeyVersion: string | null;
  lastConnectionTestAt: string | null;
  lastConnectionTestOk: boolean | null;
  optimizationFormat: string;
  optimizationQuality: number;
  smartCompression: boolean;
  maxResizeWidth: number;
  maxResizeHeight: number;
  transformationConfig: MediaTransformationConfig;
  teamIpAllowlist: string[];
  hysteresisCloudActive: boolean;
  cloudinaryHealthy: boolean;
  lastHealthCheckAt: string | null;
  lastHealthError: string | null;
  updatedAt: string | null;
}

export interface UpdateMediaSettingsInput {
  storageMode?: MediaStorageMode;
  servingMode?: MediaServingMode;
  canaryPercent?: number;
  teamOnlyServing?: boolean;
  autoThresholdsEnabled?: boolean;
  diskWarnPercent?: number;
  diskOffloadNewPercent?: number;
  diskResumePercent?: number;
  diskEmergencyMigratePercent?: number;
  localDeleteGraceDays?: number;
  localDiskCapGb?: number;
  localDiskCapBytes?: number;
  proxyThroughWebsite?: boolean;
  cloudinaryAccessType?: 'upload' | 'authenticated';
  optimizationFormat?: 'auto' | 'webp' | 'avif';
  optimizationQuality?: number;
  smartCompression?: boolean;
  maxResizeWidth?: number;
  maxResizeHeight?: number;
  transformationConfig?: unknown;
  teamIpAllowlist?: string[];
}

export const DEFAULT_MEDIA_SETTINGS: MediaSettingsSnapshot = {
  id: 'default',
  storageMode: 'disk',
  servingMode: 'disk',
  canaryPercent: 0,
  teamOnlyServing: false,
  autoThresholdsEnabled: false,
  diskWarnPercent: 80,
  diskOffloadNewPercent: 90,
  diskResumePercent: 70,
  diskEmergencyMigratePercent: 95,
  localDeleteGraceDays: 7,
  localDiskCapBytes: DEFAULT_LOCAL_DISK_CAP_BYTES,
  proxyThroughWebsite: true,
  cloudinaryAccessType: 'authenticated',
  cloudName: null,
  credentialsConfigured: false,
  credentialKeyVersion: null,
  lastConnectionTestAt: null,
  lastConnectionTestOk: null,
  optimizationFormat: 'auto',
  optimizationQuality: 80,
  smartCompression: true,
  maxResizeWidth: 1920,
  maxResizeHeight: 1920,
  transformationConfig: { ...DEFAULT_MEDIA_TRANSFORMATION_CONFIG },
  teamIpAllowlist: [],
  hysteresisCloudActive: false,
  cloudinaryHealthy: true,
  lastHealthCheckAt: null,
  lastHealthError: null,
  updatedBy: null,
  updatedAt: null,
};

const CACHE_TTL_MS = 15_000;

function normalizeStorageMode(val?: string | null): MediaStorageMode {
  if (val === 'cloudinary' || val === 'both') return val;
  return 'disk';
}

function normalizeServingMode(val?: string | null): MediaServingMode {
  if (val === 'cloudinary' || val === 'auto') return val;
  return 'disk';
}

export class MediaSettingsService {
  static readonly CAP_RESERVE_PERCENT = 35;

  /**
   * Reserves 35% of remaining media space for live traffic spikes and calculates the minimum safe cap.
   */
  static computeSafeMediaCapReserve(mediaUsedBytes: number, currentCapBytes: number) {
    const safeUsed = Math.max(0, Math.round(mediaUsedBytes));
    const safeCap = Math.max(0, Math.round(currentCapBytes));
    const remainingBytes = Math.max(0, safeCap - safeUsed);
    const reserveBytes =
      safeUsed > 0 ? Math.ceil(remainingBytes * (MediaSettingsService.CAP_RESERVE_PERCENT / 100)) : 0;
    const minSafeCapBytes = Math.max(100 * 1024 * 1024, safeUsed + reserveBytes);
    const usableHeadroomBytes = Math.max(0, remainingBytes - reserveBytes);

    return {
      reservePercent: MediaSettingsService.CAP_RESERVE_PERCENT,
      remainingBytes,
      reserveBytes,
      usableHeadroomBytes,
      minSafeCapBytes,
    };
  }
  private static cached: { value: MediaSettingsSnapshot; expiresAt: number } | null = null;

  static invalidateCache(): void {
    this.cached = null;
  }

  static async getSettings(forceRefresh = false): Promise<MediaSettingsSnapshot> {
    if (!forceRefresh && this.cached && Date.now() < this.cached.expiresAt) {
      return this.cached.value;
    }

    try {
      const row = await prisma.mediaSettings.findUnique({
        where: { id: 'default' },
      });

      if (!row) {
        const snapshot = { ...DEFAULT_MEDIA_SETTINGS };
        this.cached = { value: snapshot, expiresAt: Date.now() + CACHE_TTL_MS };
        return snapshot;
      }

      const snapshot: MediaSettingsSnapshot = {
        id: row.id,
        storageMode: normalizeStorageMode(row.storageMode),
        servingMode: normalizeServingMode(row.servingMode),
        canaryPercent: row.canaryPercent,
        teamOnlyServing: row.teamOnlyServing,
        autoThresholdsEnabled: row.autoThresholdsEnabled,
        diskWarnPercent: row.diskWarnPercent,
        diskOffloadNewPercent: row.diskOffloadNewPercent,
        diskResumePercent: row.diskResumePercent,
        diskEmergencyMigratePercent: row.diskEmergencyMigratePercent,
        localDeleteGraceDays: row.localDeleteGraceDays,
        localDiskCapBytes: Number((row as any).localDiskCapBytes ?? DEFAULT_LOCAL_DISK_CAP_BYTES),
        proxyThroughWebsite: (row as any).proxyThroughWebsite !== false,
        cloudinaryAccessType:
          (row as any).cloudinaryAccessType === 'upload' || (row as any).cloudinaryAccessType === 'private'
            ? (row as any).cloudinaryAccessType
            : 'authenticated',
        cloudName: row.cloudName ?? null,
        credentialsConfigured: Boolean(
          row.credentialsConfigured && row.cloudName && row.encryptedApiKey && row.encryptedApiSecret
        ),
        credentialKeyVersion: row.credentialKeyVersion ?? null,
        lastConnectionTestAt: row.lastConnectionTestAt ?? null,
        lastConnectionTestOk: row.lastConnectionTestOk ?? null,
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
        hysteresisCloudActive: row.hysteresisCloudActive,
        cloudinaryHealthy: row.cloudinaryHealthy,
        lastHealthCheckAt: row.lastHealthCheckAt ?? null,
        lastHealthError: row.lastHealthError ?? null,
        updatedBy: row.updatedBy ?? null,
        updatedAt: row.updatedAt ?? null,
      };

      this.cached = { value: snapshot, expiresAt: Date.now() + CACHE_TTL_MS };
      return snapshot;
    } catch {
      // Fail open with disk-only OFF defaults if DB is unreachable during boot or offline unit tests
      return { ...DEFAULT_MEDIA_SETTINGS };
    }
  }

  static async getPublicSettings(forceRefresh = false): Promise<PublicMediaSettings> {
    const settings = await this.getSettings(forceRefresh);
    return {
      storageMode: settings.storageMode,
      servingMode: settings.servingMode,
      canaryPercent: settings.canaryPercent,
      teamOnlyServing: settings.teamOnlyServing,
      autoThresholdsEnabled: settings.autoThresholdsEnabled,
      diskWarnPercent: settings.diskWarnPercent,
      diskOffloadNewPercent: settings.diskOffloadNewPercent,
      diskResumePercent: settings.diskResumePercent,
      diskEmergencyMigratePercent: settings.diskEmergencyMigratePercent,
      localDeleteGraceDays: settings.localDeleteGraceDays,
      localDiskCapBytes: settings.localDiskCapBytes,
      proxyThroughWebsite: settings.proxyThroughWebsite,
      cloudinaryAccessType: settings.cloudinaryAccessType,
      cloudName: settings.cloudName,
      credentialsConfigured: settings.credentialsConfigured,
      credentialKeyVersion: settings.credentialKeyVersion,
      lastConnectionTestAt: settings.lastConnectionTestAt
        ? settings.lastConnectionTestAt.toISOString()
        : null,
      lastConnectionTestOk: settings.lastConnectionTestOk,
      optimizationFormat: settings.optimizationFormat,
      optimizationQuality: settings.optimizationQuality,
      smartCompression: settings.smartCompression,
      maxResizeWidth: settings.maxResizeWidth,
      maxResizeHeight: settings.maxResizeHeight,
      transformationConfig: settings.transformationConfig,
      teamIpAllowlist: settings.teamIpAllowlist,
      hysteresisCloudActive: settings.hysteresisCloudActive,
      cloudinaryHealthy: settings.cloudinaryHealthy,
      lastHealthCheckAt: settings.lastHealthCheckAt
        ? settings.lastHealthCheckAt.toISOString()
        : null,
      lastHealthError: settings.lastHealthError,
      updatedAt: settings.updatedAt ? settings.updatedAt.toISOString() : null,
    };
  }

  static async updateSettings(
    input: UpdateMediaSettingsInput,
    actorUserId?: string,
    ipAddress?: string
  ): Promise<PublicMediaSettings> {
    const current = await this.getSettings(true);

    const nextStorage = input.storageMode ?? current.storageMode;
    const nextServing = input.servingMode ?? current.servingMode;
    const nextCanary = input.canaryPercent ?? current.canaryPercent;
    const nextResume = input.diskResumePercent ?? current.diskResumePercent;
    const nextWarn = input.diskWarnPercent ?? current.diskWarnPercent;
    const nextOffloadNew = input.diskOffloadNewPercent ?? current.diskOffloadNewPercent;
    const nextEmergency = input.diskEmergencyMigratePercent ?? current.diskEmergencyMigratePercent;

    const nextAutoThresholds = input.autoThresholdsEnabled ?? current.autoThresholdsEnabled;

    if (
      (nextStorage !== 'disk' || nextServing !== 'disk' || nextCanary > 0 || nextAutoThresholds) &&
      !current.credentialsConfigured
    ) {
      throw new AppError(
        400,
        'CLOUDINARY_NOT_CONFIGURED',
        'Configure and verify Cloudinary credentials before enabling cloud storage, auto-thresholds, or canary serving.'
      );
    }

    if (nextCanary < 0 || nextCanary > 100) {
      throw new AppError(400, 'INVALID_CANARY_PERCENT', 'canaryPercent must be between 0 and 100.');
    }

    if (nextResume >= nextOffloadNew) {
      throw new AppError(
        400,
        'INVALID_HYSTERESIS_THRESHOLDS',
        'diskResumePercent must be strictly lower than diskOffloadNewPercent.'
      );
    }

    if (nextWarn > nextOffloadNew || nextOffloadNew > nextEmergency) {
      throw new AppError(
        400,
        'INVALID_THRESHOLD_ORDER',
        'Disk thresholds must satisfy warn <= offloadNew <= emergencyMigrate.'
      );
    }

    const { localDiskCapGb, localDiskCapBytes: rawCapBytes, transformationConfig: rawTransformInput, ...restInput } = input;
    const resolvedCapBytes =
      typeof rawCapBytes === 'number' && rawCapBytes > 0
        ? Math.round(rawCapBytes)
        : typeof localDiskCapGb === 'number' && localDiskCapGb > 0
        ? Math.round(localDiskCapGb * 1024 * 1024 * 1024)
        : undefined;

    if (resolvedCapBytes !== undefined && resolvedCapBytes < 100 * 1024 * 1024) {
      throw new AppError(400, 'INVALID_DISK_CAP', 'Local media cap must be at least 0.1 GB (100 MB).');
    }

    if (resolvedCapBytes !== undefined) {
      let mediaUsedBytes = 0;
      if (typeof (prisma as any)?.mediaAsset?.aggregate === 'function') {
        const agg = await prisma.mediaAsset.aggregate({
          where: {
            deletedAt: null,
            localDeletedAt: null,
            storage: { in: ['disk', 'both'] },
          },
          _sum: { sizeBytes: true },
        });
        mediaUsedBytes = Number(agg?._sum?.sizeBytes || 0);
      }

      const currentSettings = await this.getSettings();
      const { reservePercent, remainingBytes, reserveBytes, minSafeCapBytes } =
        this.computeSafeMediaCapReserve(mediaUsedBytes, currentSettings.localDiskCapBytes);

      const formatGb = (b: number) => `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;

      if (resolvedCapBytes < mediaUsedBytes) {
        throw new AppError(
          400,
          'MEDIA_CAP_BELOW_USED',
          `Cannot set local media cap to ${formatGb(resolvedCapBytes)} because ${formatGb(mediaUsedBytes)} is already used. Minimum safe cap (including ${reservePercent}% live-traffic reserve) is ${formatGb(minSafeCapBytes)}.`
        );
      }

      if (resolvedCapBytes < minSafeCapBytes) {
        throw new AppError(
          400,
          'MEDIA_CAP_BELOW_SAFE_RESERVE',
          `Cannot lower cap to ${formatGb(resolvedCapBytes)}: ${reservePercent}% of remaining ${formatGb(remainingBytes)} (${formatGb(reserveBytes)}) must stay reserved for live traffic. Minimum allowed cap is ${formatGb(minSafeCapBytes)}.`
        );
      }
    }

    let normalizedTransform: MediaTransformationConfig | undefined;
    if (rawTransformInput !== undefined) {
      normalizedTransform = normalizeMediaTransformationConfig(rawTransformInput);
      const q = normalizedTransform.optimization.quality;
      restInput.optimizationQuality =
        typeof q === 'number'
          ? Math.max(10, Math.min(100, q))
          : q === 'auto:best'
            ? 92
            : q === 'auto:good'
              ? 82
              : q === 'auto:eco'
                ? 68
                : q === 'auto:low'
                  ? 52
                  : 80;
      const fmt = normalizedTransform.formatConversion.format;
      restInput.optimizationFormat = fmt === 'avif' ? 'avif' : fmt === 'webp' ? 'webp' : 'auto';
      restInput.smartCompression = normalizedTransform.optimization.smartCompression;
      if (normalizedTransform.resizing.width && normalizedTransform.resizing.width >= 200) {
        restInput.maxResizeWidth = normalizedTransform.resizing.width;
      }
      if (normalizedTransform.resizing.height && normalizedTransform.resizing.height >= 200) {
        restInput.maxResizeHeight = normalizedTransform.resizing.height;
      }
    }

    const dbPayload = {
      ...restInput,
      ...(resolvedCapBytes !== undefined ? { localDiskCapBytes: BigInt(resolvedCapBytes) } : {}),
      ...(normalizedTransform !== undefined ? { transformationConfig: normalizedTransform as any } : {}),
    };

    await prisma.mediaSettings.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        ...dbPayload,
        updatedBy: actorUserId ?? null,
      },
      update: {
        ...dbPayload,
        updatedBy: actorUserId ?? null,
      },
    });

    await this.recordAuditLog({
      actorUserId,
      action: 'MEDIA_SETTINGS_UPDATED',
      targetType: 'MEDIA_SETTINGS',
      targetId: 'default',
      details: input as Record<string, unknown>,
      ipAddress,
    });

    this.invalidateCache();
    return this.getPublicSettings(true);
  }

  static async recordAuditLog(params: {
    actorUserId?: string;
    action: string;
    targetType: string;
    targetId?: string;
    details?: Record<string, unknown>;
    ipAddress?: string;
  }): Promise<void> {
    try {
      const sanitizedDetails = redactSensitiveData(params.details ?? {});
      await prisma.mediaAuditLog.create({
        data: {
          actorUserId: params.actorUserId ?? null,
          action: params.action,
          targetType: params.targetType,
          targetId: params.targetId ?? null,
          details: sanitizedDetails as any,
          ipAddress: params.ipAddress ?? null,
        },
      });
    } catch {
      // Never block primary storage flow if audit table write fails transiently
    }
  }
}
