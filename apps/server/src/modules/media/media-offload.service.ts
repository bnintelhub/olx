import fs from 'fs';
import path from 'path';
import {
  CloudinaryDriver,
  EncryptionService,
  MEDIA_OFFLOAD_CONTROL_PREFIX,
  MediaMigrationJobType,
  isPrivateChatMediaPath,
  normalizeRelativeMediaPath,
  resolveAssetRelativePath,
  resolveEffectiveCloudDeliveryType,
} from '@olx/shared';
import { prisma } from '../../config/prisma';
import { coreRedis, isRedisHealthy } from '../../config/redis';
import { AppError } from '../../shared/errors/app-error';
import { resolveUploadDir } from '../../integrations/storage/storage.adapter';
import { queueMediaOffloadJob, mediaOffloadQueue } from '../../jobs/media.job';
import { MediaCredentialsService } from './media-credentials.service';
import { MediaSettingsService } from './media-settings.service';
import { MediaBandwidthService } from './media-bandwidth.service';
import { MediaCanaryService } from './media-canary.service';
import { OffloadedPathsCacheService } from './offloaded-paths-cache.service';
import { getStorageManager, StorageManager } from './storage/storage.manager';

const IGNORED_FOLDERS = new Set([
  'temp',
  'quarantine',
  'trash',
  'failed',
  'variants',
  'presets',
  'exports',
  '.nginx-staging',
]);

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

/**
 * Collapses per-asset UUID leaf directories (e.g. `.../med_abc123`) cleanly so folders
 * like `ads/drafts/images/**` aggregate together instead of splitting into 1-file rows.
 */
export function groupMediaFolderPath(relativePath: string): string {
  const clean = normalizeRelativeMediaPath(relativePath);
  const dir = path.posix.dirname(clean);
  if (!dir || dir === '.') return '/';

  const normalizedDraftDir = dir.replace(/^ads\/draft\//, 'ads/drafts/');
  const segments = normalizedDraftDir
    .split('/')
    .filter(Boolean)
    .filter((seg) => !/^med_[a-z0-9]+$/i.test(seg));
  if (segments[0] === 'ads' && segments[1] === 'drafts' && segments[2] === 'images') {
    return 'ads/drafts/images';
  }
  return segments.join('/') || '/';
}

const CAP_ALERT_REDIS_KEY = 'media:alert:cap_warn_notified';
let lastMemoryCapAlertMs = 0;

async function notifySuperAdminsCapExceeded(params: {
  usagePercent: number;
  usedFormatted: string;
  capFormatted: string;
  thresholdPercent: number;
}) {
  const now = Date.now();
  if (now - lastMemoryCapAlertMs < 6 * 3600 * 1000) return;

  try {
    if (coreRedis.status === 'ready' || coreRedis.status === 'connect') {
      const acquired = await coreRedis.set(CAP_ALERT_REDIS_KEY, '1', 'EX', 6 * 3600, 'NX');
      if (!acquired) return;
    }
    lastMemoryCapAlertMs = now;

    const superAdmins = await prisma.user.findMany({
      where: { role: 'SUPER_ADMIN', status: 'ACTIVE' },
      select: { id: true },
      take: 20,
    });
    if (superAdmins.length === 0) return;

    await prisma.notification.createMany({
      data: superAdmins.map((admin) => ({
        userId: admin.id,
        type: 'SYSTEM_ALERT',
        title: `Media Storage Used ${params.usagePercent}% Exceeded Cap`,
        body: `Local media usage reached ${params.usedFormatted} of ${params.capFormatted} (${params.thresholdPercent}% limit). Extend local media cap or switch storage mode to Cloud (Cloudinary).`,
        data: {
          category: 'MEDIA_CAP_WARNING',
          usagePercent: params.usagePercent,
          thresholdPercent: params.thresholdPercent,
        },
      })),
    });
  } catch {
    // Notification dispatch must never fail health dashboard reads
  }
}

async function collectDiskWalkStats(rootDir: string, existingPaths: Set<string>): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const stack: string[] = [rootDir];

  while (stack.length > 0 && files < 100000) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      const top = rel.split('/')[0];
      if (IGNORED_FOLDERS.has(top)) continue;

      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        if (!existingPaths.has(rel)) {
          const stat = await fs.promises.stat(fullPath).catch(() => null);
          if (stat) {
            files++;
            bytes += stat.size;
          }
        }
      }
    }
  }

  return { files, bytes };
}

export class MediaOffloadService {
  /**
   * Computes disk usage %, Cloudinary quota/credits usage, circuit status, and job failure counts.
   */
  static async getHealthDashboard() {
    const uploadDir = resolveUploadDir();
    let diskTotalBytes = 0;
    let diskFreeBytes = 0;
    let diskUsedBytes = 0;
    let diskUsagePercent = 0;

    try {
      if (typeof fs.promises.statfs === 'function') {
        const statfs = await fs.promises.statfs(uploadDir);
        const bsize = Number(statfs.bsize);
        diskTotalBytes = Number(statfs.blocks) * bsize;
        diskFreeBytes = Number(statfs.bavail) * bsize;
        diskUsedBytes = Math.max(0, diskTotalBytes - diskFreeBytes);
        diskUsagePercent = diskTotalBytes > 0 ? Number(((diskUsedBytes / diskTotalBytes) * 100).toFixed(1)) : 0;
      }
    } catch {
      // Directory might not exist yet in clean test environments
    }

    const [settings, storageGroups, localMediaAgg, failedJobsCount, activeJobsCount, totalAssets, localBandwidth] = await Promise.all([
      MediaSettingsService.getPublicSettings(),
      prisma.mediaAsset.groupBy({
        by: ['storage'],
        where: { deletedAt: null },
        _count: { id: true },
        _sum: { sizeBytes: true },
      }),
      prisma.mediaAsset.aggregate({
        where: { deletedAt: null, localDeletedAt: null, storage: { in: ['disk', 'both'] } },
        _count: { id: true },
        _sum: { sizeBytes: true },
      }),
      prisma.mediaMigrationJob.count({ where: { status: 'FAILED' } }),
      prisma.mediaMigrationJob.count({ where: { status: { in: ['PENDING', 'RUNNING'] } } }),
      prisma.mediaAsset.count({ where: { deletedAt: null } }),
      MediaBandwidthService.getLocalBandwidthStats(),
    ]);

    const mediaUsedBytes = Number(localMediaAgg?._sum?.sizeBytes ?? 0);
    const mediaCapBytes = Math.max(100 * 1024 * 1024, Number(settings.localDiskCapBytes || 5 * 1024 * 1024 * 1024));
    const mediaUsagePercent = Number(((mediaUsedBytes / mediaCapBytes) * 100).toFixed(1));
    const mediaFreeBytes = Math.max(0, mediaCapBytes - mediaUsedBytes);
    const capReserve = MediaSettingsService.computeSafeMediaCapReserve(mediaUsedBytes, mediaCapBytes);

    const breakdown: Record<'disk' | 'both' | 'cloudinary', { count: number; bytes: number; formatted: string }> = {
      disk: { count: 0, bytes: 0, formatted: '0 B' },
      both: { count: 0, bytes: 0, formatted: '0 B' },
      cloudinary: { count: 0, bytes: 0, formatted: '0 B' },
    };

    for (const g of storageGroups) {
      const key = g.storage === 'cloudinary' || g.storage === 'both' ? g.storage : 'disk';
      const bytes = Number(g._sum.sizeBytes ?? 0);
      breakdown[key].count += g._count.id;
      breakdown[key].bytes += bytes;
      breakdown[key].formatted = formatBytes(breakdown[key].bytes);
    }

    let cloudinaryUsage: {
      reachable: boolean;
      creditsUsed: number | null;
      creditsLimit: number | null;
      creditsUsagePercent: number | null;
      storageBytes: number | null;
      storageFormatted: string | null;
      bandwidthBytes: number | null;
      bandwidthFormatted: string | null;
      quotaAlertNearLimit: boolean;
      error?: string;
    } = {
      reachable: false,
      creditsUsed: null,
      creditsLimit: null,
      creditsUsagePercent: null,
      storageBytes: null,
      storageFormatted: null,
      bandwidthBytes: null,
      bandwidthFormatted: null,
      quotaAlertNearLimit: false,
    };

    if (settings.credentialsConfigured) {
      try {
        const driver = new CloudinaryDriver({
          getConfig: () => MediaCredentialsService.getDecryptedCredentialsForDriver(),
          getSyncCloudName: () => settings.cloudName,
        });
        const usage = await driver.fetchUsageStats();
        cloudinaryUsage = {
          reachable: true,
          ...usage,
          storageFormatted: typeof usage.storageBytes === 'number' ? formatBytes(usage.storageBytes) : null,
          bandwidthFormatted: typeof usage.bandwidthBytes === 'number' ? formatBytes(usage.bandwidthBytes) : null,
          quotaAlertNearLimit:
            typeof usage.creditsUsagePercent === 'number' && usage.creditsUsagePercent >= 80,
        };
      } catch (err: any) {
        cloudinaryUsage.error = err?.message || 'Unable to query Cloudinary usage API';
      }
    }

    const alerts: Array<{ severity: 'warning' | 'critical'; code: string; message: string }> = [];
    if (mediaUsagePercent >= settings.diskEmergencyMigratePercent) {
      alerts.push({
        severity: 'critical',
        code: 'MEDIA_CAP_CRITICAL',
        message: `Media storage used ${mediaUsagePercent}% (${formatBytes(mediaUsedBytes)} / ${formatBytes(mediaCapBytes)} cap) reached emergency limit (${settings.diskEmergencyMigratePercent}%). Extend local media cap or switch storage to Cloud.`,
      });
      void notifySuperAdminsCapExceeded({
        usagePercent: mediaUsagePercent,
        usedFormatted: formatBytes(mediaUsedBytes),
        capFormatted: formatBytes(mediaCapBytes),
        thresholdPercent: settings.diskWarnPercent,
      });
    } else if (mediaUsagePercent >= settings.diskOffloadNewPercent) {
      alerts.push({
        severity: 'warning',
        code: 'MEDIA_CAP_OFFLOAD_ACTIVE',
        message: `Media storage used ${mediaUsagePercent}% (${formatBytes(mediaUsedBytes)} / ${formatBytes(mediaCapBytes)} cap) exceeded ${settings.diskOffloadNewPercent}%. Switch storage to Cloud or extend local media cap.`,
      });
      void notifySuperAdminsCapExceeded({
        usagePercent: mediaUsagePercent,
        usedFormatted: formatBytes(mediaUsedBytes),
        capFormatted: formatBytes(mediaCapBytes),
        thresholdPercent: settings.diskWarnPercent,
      });
    } else if (mediaUsagePercent >= settings.diskWarnPercent) {
      alerts.push({
        severity: 'warning',
        code: 'MEDIA_CAP_WARNING',
        message: `Media storage used ${mediaUsagePercent}% (${formatBytes(mediaUsedBytes)} / ${formatBytes(mediaCapBytes)} cap) exceeded ${settings.diskWarnPercent}%. Extend local storage cap or switch to Cloud storage.`,
      });
      void notifySuperAdminsCapExceeded({
        usagePercent: mediaUsagePercent,
        usedFormatted: formatBytes(mediaUsedBytes),
        capFormatted: formatBytes(mediaCapBytes),
        thresholdPercent: settings.diskWarnPercent,
      });
    }

    if (!settings.cloudinaryHealthy) {
      alerts.push({
        severity: 'critical',
        code: 'CLOUDINARY_UNHEALTHY',
        message: settings.lastHealthError || 'Cloudinary health circuit tripped; serving temporarily pinned to disk.',
      });
    }

    if (cloudinaryUsage.quotaAlertNearLimit) {
      alerts.push({
        severity: 'warning',
        code: 'CLOUDINARY_QUOTA_HIGH',
        message: `Cloudinary credit usage is at ${cloudinaryUsage.creditsUsagePercent}% (limit alert >= 80%).`,
      });
    }

    if (failedJobsCount > 0) {
      alerts.push({
        severity: 'warning',
        code: 'FAILED_MIGRATIONS',
        message: `${failedJobsCount} media migration job(s) ended with failures.`,
      });
    }

    return {
      disk: {
        rootDir: uploadDir,
        totalBytes: diskTotalBytes,
        freeBytes: diskFreeBytes,
        usedBytes: diskUsedBytes,
        usagePercent: diskUsagePercent,
        formattedTotal: formatBytes(diskTotalBytes),
        formattedUsed: formatBytes(diskUsedBytes),
        formattedFree: formatBytes(diskFreeBytes),
      },
      mediaStorage: {
        usedBytes: mediaUsedBytes,
        capBytes: mediaCapBytes,
        freeBytes: mediaFreeBytes,
        usagePercent: mediaUsagePercent,
        localAssetCount: Number(localMediaAgg?._count?.id ?? 0),
        formattedUsed: formatBytes(mediaUsedBytes),
        formattedCap: formatBytes(mediaCapBytes),
        formattedFree: formatBytes(mediaFreeBytes),
        reservePercent: capReserve.reservePercent,
        reserveBytes: capReserve.reserveBytes,
        reserveFormatted: formatBytes(capReserve.reserveBytes),
        usableHeadroomBytes: capReserve.usableHeadroomBytes,
        usableHeadroomFormatted: formatBytes(capReserve.usableHeadroomBytes),
        minSafeCapBytes: capReserve.minSafeCapBytes,
        minSafeCapFormatted: formatBytes(capReserve.minSafeCapBytes),
        bandwidthBytes: localBandwidth.bandwidthBytes,
        bandwidthFormatted: localBandwidth.bandwidthFormatted,
        bandwidthRequests: localBandwidth.requests,
        fastifyBandwidthBytes: localBandwidth.fastifyBytes,
        nginxEdgeBandwidthBytes: localBandwidth.nginxEdgeBytes,
      },
      storageBreakdown: breakdown,
      totalAssets,
      settings,
      cloudinaryUsage,
      jobs: {
        activeCount: activeJobsCount,
        failedCount: failedJobsCount,
      },
      alerts,
    };
  }

  /**
   * Computes pre-flight "N files, X GB" estimate before launching any migration job.
   */
  static async previewMigration(jobType: MediaMigrationJobType) {
    const settings = await MediaSettingsService.getSettings();

    if (jobType === 'BACKFILL') {
      const uploadDir = resolveUploadDir();
      const rows = await prisma.mediaAsset.findMany({
        select: { path: true, storageKey: true },
      });
      const existingPaths = new Set<string>();
      for (const r of rows) {
        const rel = resolveAssetRelativePath(r);
        if (rel) existingPaths.add(rel);
      }
      const { files, bytes } = await collectDiskWalkStats(uploadDir, existingPaths);
      return {
        jobType,
        estimatedFiles: files,
        estimatedBytes: bytes,
        estimatedFormatted: formatBytes(bytes),
        estimatedGb: Number((bytes / (1024 ** 3)).toFixed(3)),
      };
    }

    if (jobType === 'COPY_TO_CLOUD') {
      const agg = await prisma.mediaAsset.aggregate({
        where: { storage: 'disk', status: 'READY', deletedAt: null },
        _count: { id: true },
        _sum: { sizeBytes: true },
      });
      const bytes = Number(agg._sum.sizeBytes ?? 0);
      return {
        jobType,
        estimatedFiles: agg._count.id,
        estimatedBytes: bytes,
        estimatedFormatted: formatBytes(bytes),
        estimatedGb: Number((bytes / (1024 ** 3)).toFixed(3)),
      };
    }

    if (jobType === 'RESTORE_TO_DISK') {
      const agg = await prisma.mediaAsset.aggregate({
        where: {
          cloudPublicId: { not: null },
          status: 'READY',
          deletedAt: null,
          OR: [
            { storage: 'cloudinary' },
            { storage: 'both', localDeletedAt: { not: null } },
          ],
        },
        _count: { id: true },
        _sum: { sizeBytes: true },
      });
      const bytes = Number(agg._sum.sizeBytes ?? 0);
      return {
        jobType,
        estimatedFiles: agg._count.id,
        estimatedBytes: bytes,
        estimatedFormatted: formatBytes(bytes),
        estimatedGb: Number((bytes / (1024 ** 3)).toFixed(3)),
      };
    }

    if (jobType === 'PURGE_LOCAL') {
      const cutoff = new Date(Date.now() - settings.localDeleteGraceDays * 24 * 60 * 60 * 1000);
      const agg = await prisma.mediaAsset.aggregate({
        where: {
          storage: 'both',
          cloudPublicId: { not: null },
          status: 'READY',
          localDeletedAt: null,
          updatedAt: { lte: cutoff },
          OR: [{ lastAccessedAt: null }, { lastAccessedAt: { lte: cutoff } }],
        },
        _count: { id: true },
        _sum: { sizeBytes: true },
      });
      const bytes = Number(agg._sum.sizeBytes ?? 0);
      return {
        jobType,
        estimatedFiles: agg._count.id,
        estimatedBytes: bytes,
        estimatedFormatted: formatBytes(bytes),
        estimatedGb: Number((bytes / (1024 ** 3)).toFixed(3)),
        graceDays: settings.localDeleteGraceDays,
      };
    }

    if (jobType === 'SECURE_CLOUD_ACCESS') {
      const agg = await prisma.mediaAsset.aggregate({
        where: {
          storage: { in: ['cloudinary', 'both'] },
          cloudPublicId: { not: null },
          OR: [
            { cloudDeliveryType: { not: settings.cloudinaryAccessType } },
            { path: { startsWith: 'chats/' }, cloudDeliveryType: { not: 'authenticated' } },
            { storageKey: { startsWith: 'chats/' }, cloudDeliveryType: { not: 'authenticated' } },
          ],
          status: 'READY',
          deletedAt: null,
        },
        _count: { id: true },
        _sum: { sizeBytes: true },
      });
      const bytes = Number(agg._sum.sizeBytes ?? 0);
      return {
        jobType,
        estimatedFiles: agg._count.id,
        estimatedBytes: bytes,
        estimatedFormatted: formatBytes(bytes),
        estimatedGb: Number((bytes / (1024 ** 3)).toFixed(3)),
      };
    }

    const agg = await prisma.mediaAsset.aggregate({
      where: { status: 'READY', deletedAt: null },
      _count: { id: true },
      _sum: { sizeBytes: true },
    });
    const bytes = Number(agg._sum.sizeBytes ?? 0);
    return {
      jobType,
      estimatedFiles: agg._count.id,
      estimatedBytes: bytes,
      estimatedFormatted: formatBytes(bytes),
      estimatedGb: Number((bytes / (1024 ** 3)).toFixed(3)),
    };
  }

  static async startMigrationJob(
    input: {
      jobType: MediaMigrationJobType;
      dryRun?: boolean;
      batchSize?: number;
      delayMs?: number;
    },
    actorUserId?: string,
    ipAddress?: string
  ) {
    if ((input.jobType === 'COPY_TO_CLOUD' || input.jobType === 'RESTORE_TO_DISK' || input.jobType === 'PURGE_LOCAL') && !input.dryRun) {
      const settings = await MediaSettingsService.getSettings(true);
      if (!settings.credentialsConfigured) {
        throw new AppError(
          400,
          'CLOUDINARY_NOT_CONFIGURED',
          'Configure Cloudinary credentials before running cloud migration or restore jobs.'
        );
      }
      try {
        new EncryptionService().getActiveKeyVersion();
      } catch (err: any) {
        throw new AppError(
          503,
          err?.code || 'MEDIA_MASTER_KEY_MISSING',
          err?.message || 'MEDIA_MASTER_KEY environment variable is required to decrypt Cloudinary credentials.'
        );
      }
    }

    const existingActive = await prisma.mediaMigrationJob.findFirst({
      where: {
        jobType: input.jobType,
        status: { in: ['PENDING', 'RUNNING'] },
      },
    });
    if (existingActive) {
      throw new AppError(
        409,
        'MIGRATION_ALREADY_RUNNING',
        `A ${input.jobType} job (${existingActive.id}) is already ${existingActive.status.toLowerCase()}. Use Re-queue or Cancel in the Job History table.`,
        {
          jobId: existingActive.id,
          jobType: existingActive.jobType,
          status: existingActive.status,
        }
      );
    }

    const preview = await this.previewMigration(input.jobType);
    const job = await prisma.mediaMigrationJob.create({
      data: {
        jobType: input.jobType,
        status: 'PENDING',
        dryRun: Boolean(input.dryRun),
        totalFiles: preview.estimatedFiles,
        totalBytes: BigInt(preview.estimatedBytes),
        batchSize: input.batchSize ?? 50,
        delayMs: input.delayMs ?? 50,
        createdBy: actorUserId ?? null,
      },
    });

    const redisOk = await isRedisHealthy();
    if (!redisOk) {
      await prisma.mediaMigrationJob.update({
        where: { id: job.id },
        data: { status: 'FAILED', errorSummary: { message: 'Redis queue unavailable' } },
      });
      throw new AppError(503, 'QUEUE_UNAVAILABLE', 'Redis is unavailable; cannot enqueue background migration job.');
    }

    await coreRedis.del(`${MEDIA_OFFLOAD_CONTROL_PREFIX}${job.id}`).catch(() => {});
    await queueMediaOffloadJob({
      migrationJobId: job.id,
      jobType: input.jobType,
      dryRun: Boolean(input.dryRun),
      batchSize: input.batchSize ?? 50,
      delayMs: input.delayMs ?? 50,
      actorUserId,
    });

    await MediaSettingsService.recordAuditLog({
      actorUserId,
      action: `MEDIA_JOB_STARTED:${input.jobType}`,
      targetType: 'MEDIA_MIGRATION_JOB',
      targetId: job.id,
      details: {
        jobType: input.jobType,
        dryRun: Boolean(input.dryRun),
        estimatedFiles: preview.estimatedFiles,
        estimatedBytes: preview.estimatedBytes,
      },
      ipAddress,
    });

    return {
      ...job,
      totalBytes: Number(job.totalBytes),
      totalBytesFormatted: formatBytes(Number(job.totalBytes)),
    };
  }

  static async listJobs(page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const [totalItems, rows] = await Promise.all([
      prisma.mediaMigrationJob.count(),
      prisma.mediaMigrationJob.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
    ]);

    return {
      items: rows.map((row) => ({
        ...row,
        totalBytes: Number(row.totalBytes),
        totalBytesFormatted: formatBytes(Number(row.totalBytes)),
      })),
      pagination: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
    };
  }

  static async controlJob(
    jobId: string,
    action: 'PAUSE' | 'CANCEL' | 'RETRY',
    actorUserId?: string,
    ipAddress?: string
  ) {
    const job = await prisma.mediaMigrationJob.findUnique({ where: { id: jobId } });
    if (!job) {
      throw new AppError(404, 'JOB_NOT_FOUND', `Migration job "${jobId}" was not found`);
    }

    if (action === 'PAUSE' || action === 'CANCEL') {
      await coreRedis.set(`${MEDIA_OFFLOAD_CONTROL_PREFIX}${jobId}`, action, 'EX', 86400).catch(() => {});
      const updated = await prisma.mediaMigrationJob.update({
        where: { id: jobId },
        data: {
          status: action === 'PAUSE' ? 'PAUSED' : 'CANCELLED',
          ...(action === 'CANCEL' ? { finishedAt: new Date() } : {}),
        },
      });
      await MediaSettingsService.recordAuditLog({
        actorUserId,
        action: `MEDIA_JOB_${action}`,
        targetType: 'MEDIA_MIGRATION_JOB',
        targetId: jobId,
        details: { jobType: job.jobType },
        ipAddress,
      });
      return { ...updated, totalBytes: Number(updated.totalBytes) };
    }

    if (job.status === 'COMPLETED' || job.status === 'CANCELLED') {
      throw new AppError(
        400,
        'INVALID_JOB_STATE',
        `Cannot re-queue or retry a job in "${job.status}" state.`
      );
    }

    const redisOk = await isRedisHealthy();
    if (!redisOk) {
      throw new AppError(503, 'QUEUE_UNAVAILABLE', 'Redis is unavailable; cannot re-queue background migration job.');
    }

    let alreadyQueued = false;
    if (
      (coreRedis.status === 'ready' || coreRedis.status === 'connect') &&
      typeof (mediaOffloadQueue as any)?.getJobs === 'function'
    ) {
      const existingQueueJobs = await Promise.race([
        mediaOffloadQueue.getJobs(['waiting', 'active', 'delayed', 'prioritized']).catch(() => []),
        new Promise<any[]>((resolve) => setTimeout(() => resolve([]), 1000)),
      ]);
      alreadyQueued = existingQueueJobs.some((j) => j.data?.migrationJobId === job.id);
    }

    if (job.status === 'RUNNING' && alreadyQueued) {
      throw new AppError(
        409,
        'JOB_STILL_ACTIVE',
        `Job "${job.id}" is actively running in the worker queue. Pause or cancel it first.`
      );
    }

    await coreRedis.del(`${MEDIA_OFFLOAD_CONTROL_PREFIX}${jobId}`).catch(() => {});
    const updated = await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: {
        status: 'PENDING',
        finishedAt: null,
      },
    });

    if (!alreadyQueued) {
      await queueMediaOffloadJob({
        migrationJobId: job.id,
        jobType: job.jobType as MediaMigrationJobType,
        dryRun: job.dryRun,
        batchSize: job.batchSize,
        delayMs: job.delayMs,
        actorUserId,
      });
    }

    await MediaSettingsService.recordAuditLog({
      actorUserId,
      action: 'MEDIA_JOB_RETRY',
      targetType: 'MEDIA_MIGRATION_JOB',
      targetId: jobId,
      details: { jobType: job.jobType, resumeFromCursor: job.lastCursorId },
      ipAddress,
    });

    return { ...updated, totalBytes: Number(updated.totalBytes) };
  }

  /**
   * Builds unified folder tree across ALL DB records grouped logically (e.g. `ads/drafts/images/**`)
   * with accurate Disk vs Both vs Cloud counts across the full catalog.
   */
  static async getFolderTree() {
    const folderMap = new Map<
      string,
      {
        folderPath: string;
        displayPattern: string;
        fileCount: number;
        totalBytes: number;
        diskCount: number;
        bothCount: number;
        cloudCount: number;
      }
    >();

    let cursorId: string | undefined;
    const batchSize = 2000;

    while (true) {
      const assets = await prisma.mediaAsset.findMany({
        where: {
          deletedAt: null,
          ...(cursorId ? { id: { gt: cursorId } } : {}),
        },
        select: { id: true, path: true, storageKey: true, storage: true, cloudPublicId: true, sizeBytes: true },
        orderBy: { id: 'asc' },
        take: batchSize,
      });

      if (assets.length === 0) break;
      cursorId = assets[assets.length - 1].id;

      for (const item of assets) {
        const rel = resolveAssetRelativePath({ path: item.path, storageKey: item.storageKey });
        if (!rel) continue;

        let folderPath = '/';
        try {
          folderPath = groupMediaFolderPath(rel);
        } catch {
          continue;
        }

        const displayPattern = folderPath === 'ads/drafts/images' ? 'ads/drafts/images/**' : folderPath;
        const existing = folderMap.get(folderPath) ?? {
          folderPath,
          displayPattern,
          fileCount: 0,
          totalBytes: 0,
          diskCount: 0,
          bothCount: 0,
          cloudCount: 0,
        };

        existing.fileCount++;
        existing.totalBytes += Number(item.sizeBytes || 0);
        if (item.storage === 'cloudinary') {
          existing.cloudCount++;
        } else if (item.storage === 'both' || item.cloudPublicId) {
          existing.bothCount++;
        } else {
          existing.diskCount++;
        }
        folderMap.set(folderPath, existing);
      }

      if (assets.length < batchSize) break;
    }

    const folders = Array.from(folderMap.values())
      .sort((a, b) => {
        if (a.folderPath === 'ads/drafts/images') return -1;
        if (b.folderPath === 'ads/drafts/images') return 1;
        return b.fileCount - a.fileCount || a.folderPath.localeCompare(b.folderPath);
      })
      .map((f) => ({
        ...f,
        totalFormatted: formatBytes(f.totalBytes),
      }));

    return { folders, totalFolders: folders.length };
  }

  /**
   * Returns paginated low-bandwidth thumbnails & metadata for a grouped folder (e.g. `ads/drafts/images`).
   */
  static async getFolderAssets(input: { folder: string; page?: number; limit?: number }) {
    const page = Math.max(1, input.page ?? 1);
    const limit = Math.min(60, Math.max(1, input.limit ?? 24));
    const skip = (page - 1) * limit;
    const settings = await MediaSettingsService.getSettings();

    const cleanFolder = input.folder.trim().replace(/^\/+/, '').replace(/\/+$/, '');
    const draftPrefixes =
      cleanFolder === 'ads/drafts/images' || cleanFolder === 'ads/draft/images'
        ? ['ads/drafts/images/', 'ads/draft/images/']
        : cleanFolder === '' || cleanFolder === '/'
        ? []
        : [`${cleanFolder}/`];

    const where: any = { deletedAt: null };
    if (draftPrefixes.length > 0) {
      where.OR = draftPrefixes.flatMap((prefix) => [
        { path: { startsWith: prefix } },
        { storageKey: { startsWith: prefix } },
      ]);
    }

    const [totalItems, rows] = await Promise.all([
      prisma.mediaAsset.count({ where }),
      prisma.mediaAsset.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          originalName: true,
          path: true,
          storageKey: true,
          storage: true,
          cloudPublicId: true,
          cloudVersion: true,
          mimeType: true,
          sizeBytes: true,
          width: true,
          height: true,
          variants: true,
          createdAt: true,
        },
      }),
    ]);

    const items = rows.map((row) => {
      const rel = resolveAssetRelativePath({ path: row.path, storageKey: row.storageKey });
      const variantsObj = row.variants && typeof row.variants === 'object' ? (row.variants as Record<string, any>) : {};
      const diskThumb = variantsObj.thumb || variantsObj.thumbnail || (rel ? `/media/${rel}` : null);
      const isCloud = row.storage === 'cloudinary' || row.storage === 'both' || Boolean(row.cloudPublicId);

      let thumbUrl = diskThumb ? (diskThumb.startsWith('/') ? diskThumb : `/media/${diskThumb.replace(/^media\//, '')}`) : null;
      if (isCloud && rel) {
        thumbUrl =
          settings.proxyThroughWebsite === false && !isPrivateChatMediaPath(rel) && settings.cloudName && row.cloudPublicId
            ? `https://res.cloudinary.com/${encodeURIComponent(settings.cloudName)}/image/upload/w_320,h_320,c_limit,f_auto,q_60/${
                row.cloudVersion ? `v${String(row.cloudVersion).replace(/^v/, '')}/` : ''
              }${row.cloudPublicId}.${path.posix.extname(rel || row.storageKey).replace(/^\./, '') || 'webp'}`
            : `/media/${rel.replace(/^\/+/, '')}?preset=thumb`;
      }

      return {
        id: row.id,
        originalName: row.originalName,
        path: rel || row.storageKey,
        storage: row.storage === 'cloudinary' ? 'cloudinary' : row.storage === 'both' || row.cloudPublicId ? 'both' : 'disk',
        storageLocation:
          row.storage === 'cloudinary' ? 'Cloudinary' : row.storage === 'both' || row.cloudPublicId ? 'Disk + Cloudinary' : 'Local Disk',
        fileSize: Number(row.sizeBytes),
        fileSizeFormatted: formatBytes(Number(row.sizeBytes)),
        width: row.width,
        height: row.height,
        thumbUrl,
        createdAt: row.createdAt,
      };
    });

    return {
      folder: cleanFolder || '/',
      items,
      pagination: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
    };
  }

  /**
   * Browses media hierarchically at a given directory prefix (e.g. `""` -> `ads` -> `ads/drafts` -> `ads/drafts/images`)
   * with immediate subfolders, filtered/sorted direct files, breadcrumbs, and lightweight thumbnails.
   */
  static async browseFileSystem(input: {
    prefix?: string;
    search?: string;
    storage?: 'ALL' | 'disk' | 'both' | 'cloudinary';
    sortBy?: 'latest' | 'largest' | 'name';
    sortOrder?: 'asc' | 'desc';
    page?: number;
    limit?: number;
  } = {}) {
    const cleanPrefix = (input.prefix || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '')
      .replace(/^ads\/draft(?=$|\/)/, 'ads/drafts');

    const searchLower = (input.search || '').trim().toLowerCase();
    const storageFilter = input.storage || 'ALL';
    const sortBy = input.sortBy || 'latest';
    const sortOrder = input.sortOrder || (sortBy === 'name' ? 'asc' : 'desc');
    const page = Math.max(1, input.page ?? 1);
    const limit = Math.min(60, Math.max(1, input.limit ?? 24));
    const settings = await MediaSettingsService.getSettings();

    const breadcrumbs: Array<{ label: string; path: string }> = [{ label: 'Root', path: '' }];
    if (cleanPrefix) {
      const parts = cleanPrefix.split('/').filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        breadcrumbs.push({
          label: parts[i],
          path: parts.slice(0, i + 1).join('/'),
        });
      }
    }

    const where: any = { deletedAt: null };
    if (cleanPrefix) {
      const topRoot = cleanPrefix.split('/')[0];
      // Collapsed med_* directories inside categories/banners/users can sit before nested folder segments (e.g. categories/med_xxx/icon)
      const prefixes =
        topRoot === 'categories' || topRoot === 'banners' || topRoot === 'users'
          ? [topRoot]
          : [cleanPrefix];
      if (cleanPrefix === 'ads/drafts' || cleanPrefix.startsWith('ads/drafts/')) {
        prefixes.push(cleanPrefix.replace(/^ads\/drafts/, 'ads/draft'));
      }
      where.OR = prefixes.flatMap((p) => [
        { path: { startsWith: `${p}/` } },
        { storageKey: { startsWith: `${p}/` } },
      ]);
    }

    interface FolderBucket {
      name: string;
      fullPath: string;
      fileCount: number;
      totalBytes: number;
      diskCount: number;
      bothCount: number;
      cloudCount: number;
      lastModifiedAt: number;
    }

    interface MatchedFileRef {
      id: string;
      name: string;
      sizeBytes: number;
      createdAtMs: number;
    }

    const folderMap = new Map<string, FolderBucket>();
    const matchedFiles: MatchedFileRef[] = [];
    let scopeFileCount = 0;
    let scopeTotalBytes = 0;

    let cursorId: string | undefined;
    const batchSize = 2000;

    while (true) {
      const rows = await prisma.mediaAsset.findMany({
        where,
        take: batchSize,
        ...(cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
        orderBy: { id: 'asc' },
        select: {
          id: true,
          originalName: true,
          path: true,
          storageKey: true,
          storage: true,
          cloudPublicId: true,
          sizeBytes: true,
          entityId: true,
          entityType: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      if (rows.length === 0) break;

      for (const row of rows) {
        const effectiveStorage: 'disk' | 'both' | 'cloudinary' =
          row.storage === 'cloudinary' ? 'cloudinary' : row.storage === 'both' || row.cloudPublicId ? 'both' : 'disk';

        if (storageFilter !== 'ALL' && effectiveStorage !== storageFilter) {
          continue;
        }

        const rel = resolveAssetRelativePath({ path: row.path, storageKey: row.storageKey }) || row.storageKey;
        const cleanRel = rel.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^ads\/draft\//, 'ads/drafts/');
        const logicalDir = groupMediaFolderPath(cleanRel);
        const normLogicalDir = logicalDir === '/' ? '' : logicalDir;
        const sizeBytes = Number(row.sizeBytes ?? 0);
        const modifiedMs = new Date(row.updatedAt ?? row.createdAt).getTime();

        const matchesAssetText =
          !searchLower ||
          row.id.toLowerCase().includes(searchLower) ||
          (row.originalName || '').toLowerCase().includes(searchLower) ||
          cleanRel.toLowerCase().includes(searchLower) ||
          (row.entityId || '').toLowerCase().includes(searchLower) ||
          String(row.entityType || '').toLowerCase().includes(searchLower);

        if (normLogicalDir === cleanPrefix) {
          if (matchesAssetText) {
            matchedFiles.push({
              id: row.id,
              name: (row.originalName || path.posix.basename(cleanRel)).toLowerCase(),
              sizeBytes,
              createdAtMs: new Date(row.createdAt).getTime(),
            });
            scopeFileCount++;
            scopeTotalBytes += sizeBytes;
          }
          continue;
        }

        const expectedPrefix = cleanPrefix ? `${cleanPrefix}/` : '';
        if (cleanPrefix && !normLogicalDir.startsWith(expectedPrefix)) {
          continue;
        }

        const remainder = cleanPrefix ? normLogicalDir.slice(expectedPrefix.length) : normLogicalDir;
        const nextSegment = remainder.split('/').filter(Boolean)[0];
        if (!nextSegment) continue;

        const folderNameMatches = !searchLower || nextSegment.toLowerCase().includes(searchLower);
        if (!folderNameMatches && !matchesAssetText) {
          continue;
        }

        const fullPath = cleanPrefix ? `${cleanPrefix}/${nextSegment}` : nextSegment;
        const bucket = folderMap.get(nextSegment) ?? {
          name: nextSegment,
          fullPath,
          fileCount: 0,
          totalBytes: 0,
          diskCount: 0,
          bothCount: 0,
          cloudCount: 0,
          lastModifiedAt: 0,
        };

        bucket.fileCount += 1;
        bucket.totalBytes += sizeBytes;
        if (effectiveStorage === 'disk') bucket.diskCount += 1;
        else if (effectiveStorage === 'both') bucket.bothCount += 1;
        else bucket.cloudCount += 1;
        if (modifiedMs > bucket.lastModifiedAt) bucket.lastModifiedAt = modifiedMs;

        folderMap.set(nextSegment, bucket);
        scopeFileCount++;
        scopeTotalBytes += sizeBytes;
      }

      if (rows.length < batchSize) break;
      cursorId = rows[rows.length - 1].id;
    }

    const dirMultiplier = sortOrder === 'asc' ? 1 : -1;
    const folders = Array.from(folderMap.values())
      .sort((a, b) => {
        if (sortBy === 'largest') return (a.totalBytes - b.totalBytes) * dirMultiplier || a.name.localeCompare(b.name);
        if (sortBy === 'name') return a.name.localeCompare(b.name) * dirMultiplier;
        return (a.lastModifiedAt - b.lastModifiedAt) * dirMultiplier || a.name.localeCompare(b.name);
      })
      .map((f) => ({
        name: f.name,
        fullPath: f.fullPath,
        folder: f.fullPath,
        fileCount: f.fileCount,
        totalBytes: f.totalBytes,
        totalFormatted: formatBytes(f.totalBytes),
        diskCount: f.diskCount,
        bothCount: f.bothCount,
        cloudCount: f.cloudCount,
        lastModifiedAt: f.lastModifiedAt ? new Date(f.lastModifiedAt).toISOString() : null,
      }));

    matchedFiles.sort((a, b) => {
      if (sortBy === 'largest') return (a.sizeBytes - b.sizeBytes) * dirMultiplier;
      if (sortBy === 'name') return a.name.localeCompare(b.name) * dirMultiplier;
      return (a.createdAtMs - b.createdAtMs) * dirMultiplier;
    });

    const totalItems = matchedFiles.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const safePage = Math.min(page, totalPages);
    const skip = (safePage - 1) * limit;
    const pageRefs = matchedFiles.slice(skip, skip + limit);
    const pageIds = pageRefs.map((r) => r.id);

    const detailRows =
      pageIds.length > 0
        ? await prisma.mediaAsset.findMany({
            where: { id: { in: pageIds } },
            select: {
              id: true,
              originalName: true,
              path: true,
              storageKey: true,
              storage: true,
              cloudPublicId: true,
              cloudVersion: true,
              mimeType: true,
              sizeBytes: true,
              width: true,
              height: true,
              variants: true,
              entityType: true,
              entityId: true,
              status: true,
              createdAt: true,
              owner: {
                select: {
                  id: true,
                  email: true,
                  profile: { select: { name: true } },
                },
              },
            },
          })
        : [];

    const detailById = new Map(detailRows.map((r) => [r.id, r]));
    const files = pageIds
      .map((id) => detailById.get(id))
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .map((row) => {
        const rel = resolveAssetRelativePath({ path: row.path, storageKey: row.storageKey }) || row.storageKey;
        const variantsObj = row.variants && typeof row.variants === 'object' ? (row.variants as Record<string, any>) : {};
        const diskThumb = variantsObj.thumb || variantsObj.thumbnail || (rel ? `/media/${rel}` : null);
        const isCloud = row.storage === 'cloudinary' || row.storage === 'both' || Boolean(row.cloudPublicId);

        let thumbUrl = diskThumb ? (diskThumb.startsWith('/') ? diskThumb : `/media/${diskThumb.replace(/^media\//, '')}`) : null;
        let previewUrl = rel ? `/media/${rel.replace(/^\/+/, '')}` : thumbUrl;

        if (isCloud && rel) {
          if (settings.proxyThroughWebsite === false && !isPrivateChatMediaPath(rel) && settings.cloudName && row.cloudPublicId) {
            const ext = path.posix.extname(rel || row.storageKey).replace(/^\./, '') || 'webp';
            const ver = row.cloudVersion ? `v${String(row.cloudVersion).replace(/^v/, '')}/` : '';
            const cleanPublicId = row.cloudPublicId.replace(/\.[a-z0-9]+$/i, '');
            thumbUrl = `https://res.cloudinary.com/${encodeURIComponent(settings.cloudName)}/image/upload/w_320,h_320,c_limit,f_auto,q_60/${ver}${cleanPublicId}.${ext}`;
            previewUrl = `https://res.cloudinary.com/${encodeURIComponent(settings.cloudName)}/image/upload/f_auto,q_auto/${ver}${cleanPublicId}.${ext}`;
          } else {
            const websitePath = `/media/${rel.replace(/^\/+/, '')}`;
            thumbUrl = `${websitePath}?preset=thumb`;
            previewUrl = websitePath;
          }
        }

        const storageNormalized: 'disk' | 'both' | 'cloudinary' =
          row.storage === 'cloudinary' ? 'cloudinary' : row.storage === 'both' || row.cloudPublicId ? 'both' : 'disk';

        const ownerRow = (row as any).owner as
          | { id: string; email?: string | null; name?: string | null; profile?: { name?: string | null } | null }
          | null
          | undefined;

        return {
          id: row.id,
          originalName: row.originalName,
          path: rel,
          storage: storageNormalized,
          storageLocation:
            storageNormalized === 'cloudinary'
              ? 'Cloudinary'
              : storageNormalized === 'both'
              ? 'Disk + Cloudinary'
              : 'Local Disk',
          fileSize: Number(row.sizeBytes),
          fileSizeFormatted: formatBytes(Number(row.sizeBytes)),
          mimeType: row.mimeType,
          width: row.width,
          height: row.height,
          scope: String(row.entityType || 'LISTING'),
          entityId: row.entityId ?? null,
          attached: Boolean(row.entityId),
          status: row.status,
          thumbUrl,
          previewUrl,
          uploadedBy: ownerRow
            ? {
                id: ownerRow.id,
                name: ownerRow.profile?.name ?? ownerRow.name ?? null,
                email: ownerRow.email ?? '',
              }
            : null,
          createdAt: row.createdAt,
        };
      });

    return {
      prefix: cleanPrefix,
      breadcrumbs,
      folders,
      totalFolders: folders.length,
      files,
      pagination: {
        page: safePage,
        limit,
        totalItems,
        totalPages,
      },
      summary: {
        folderCount: folders.length,
        directFileCount: matchedFiles.length,
        totalFilesInScope: scopeFileCount,
        totalBytesInScope: scopeTotalBytes,
        totalFormattedInScope: formatBytes(scopeTotalBytes),
      },
    };
  }

  /**
   * Renames/moves a file or entire folder across BOTH Disk and Cloudinary without leaving orphans.
   */
  static async movePathAcrossStorages(
    input: { fromPath: string; toPath: string },
    actorUserId?: string,
    ipAddress?: string,
    storageManager: StorageManager = getStorageManager()
  ) {
    const fromClean = normalizeRelativeMediaPath(input.fromPath);
    const toClean = normalizeRelativeMediaPath(input.toPath);
    if (fromClean === toClean) {
      throw new AppError(400, 'SAME_PATH', 'Destination path must differ from source path.');
    }

    const candidates = await prisma.mediaAsset.findMany({
      where: {
        deletedAt: null,
        OR: [
          { path: fromClean },
          { storageKey: fromClean },
          { path: { startsWith: `${fromClean}/` } },
          { storageKey: { startsWith: `${fromClean}/` } },
        ],
      },
    });

    if (candidates.length === 0) {
      // Allow moving an untracked disk file cleanly too
      const existsOnDisk = await storageManager.exists(fromClean, 'disk');
      if (!existsOnDisk) {
        throw new AppError(404, 'PATH_NOT_FOUND', `No files or folders matched "${fromClean}".`);
      }
      await storageManager.move(fromClean, toClean, 'disk');
      return { movedCount: 1, fromPath: fromClean, toPath: toClean };
    }

    let movedCount = 0;
    for (const asset of candidates) {
      const oldRel = resolveAssetRelativePath({ path: asset.path, storageKey: asset.storageKey });
      const newRel =
        oldRel === fromClean
          ? toClean
          : `${toClean}/${oldRel.slice(fromClean.length + 1)}`;

      const mode = (asset.storage === 'cloudinary' || asset.storage === 'both' ? asset.storage : 'disk') as
        | 'disk'
        | 'cloudinary'
        | 'both';

      await storageManager.move(oldRel, newRel, mode);
      const newPublicId =
        mode === 'cloudinary' || mode === 'both'
          ? newRel.replace(/\.[^/.]+$/, '')
          : asset.cloudPublicId;

      const nextVariants =
        asset.variants && typeof asset.variants === 'object'
          ? { ...(asset.variants as Record<string, any>), url: `/media/${newRel}` }
          : { url: `/media/${newRel}` };

      await prisma.mediaAsset.update({
        where: { id: asset.id },
        data: {
          path: newRel,
          storageKey: newRel,
          cloudPublicId: newPublicId,
          variants: nextVariants,
        },
      });

      if (mode === 'cloudinary' || mode === 'both') {
        await OffloadedPathsCacheService.removeOffloaded(oldRel);
        const preservedType = resolveEffectiveCloudDeliveryType(
          newRel,
          asset.cloudDeliveryType === 'upload' || asset.cloudDeliveryType === 'private'
            ? asset.cloudDeliveryType
            : 'authenticated'
        );
        await OffloadedPathsCacheService.markOffloaded(newRel, asset.cloudVersion, preservedType);
      }

      movedCount++;
    }

    await MediaCanaryService.syncNginxConfig(true).catch(() => {});
    await MediaSettingsService.recordAuditLog({
      actorUserId,
      action: 'MEDIA_PATH_MOVED',
      targetType: 'MEDIA_FOLDER',
      targetId: fromClean,
      details: { fromPath: fromClean, toPath: toClean, movedCount },
      ipAddress,
    });

    return { movedCount, fromPath: fromClean, toPath: toClean };
  }

  /**
   * Executes bulk asset actions (copy-to-cloud, restore-to-disk, delete) across storage backends.
   */
  static async bulkAssetAction(
    input: { ids: string[]; action: 'copy-to-cloud' | 'restore-to-disk' | 'delete' },
    actorUserId?: string,
    ipAddress?: string,
    storageManager: StorageManager = getStorageManager()
  ) {
    const assets = await prisma.mediaAsset.findMany({
      where: { id: { in: input.ids }, deletedAt: null },
    });

    if (assets.length === 0) {
      throw new AppError(404, 'MEDIA_NOT_FOUND', 'No matching active media assets were found.');
    }

    const settings = await MediaSettingsService.getSettings();
    let succeeded = 0;
    const errors: Array<{ id: string; error: string }> = [];

    for (const asset of assets) {
      const rel = resolveAssetRelativePath({ path: asset.path, storageKey: asset.storageKey });
      try {
        if (input.action === 'copy-to-cloud') {
          if (!rel) throw new Error('Missing relative path');
          const disk = storageManager.getDiskDriver();
          const stat = await disk.stat(rel);
          if (!stat) throw new Error('Source file missing on disk');
          const stream = await disk.get(rel);
          const targetDeliveryType = resolveEffectiveCloudDeliveryType(rel, settings.cloudinaryAccessType);
          const putRes = (await storageManager.put(rel, stream, {
            targetMode: 'cloudinary',
            contentType: asset.mimeType,
            overwrite: true,
            invalidate: true,
            deliveryType: targetDeliveryType,
          })).primary as any;

          const savedDeliveryType = resolveEffectiveCloudDeliveryType(
            rel,
            putRes.deliveryType || targetDeliveryType
          );

          await prisma.mediaAsset.update({
            where: { id: asset.id },
            data: {
              path: rel,
              storage: asset.localDeletedAt ? 'cloudinary' : 'both',
              cloudPublicId: putRes.cloudPublicId || rel.replace(/\.[^/.]+$/, ''),
              cloudVersion: putRes.cloudVersion || null,
              cloudDeliveryType: savedDeliveryType,
              checksum: stat.checksum || asset.checksum,
            },
          });
          await OffloadedPathsCacheService.markOffloaded(rel, putRes.cloudVersion || null, savedDeliveryType);
          succeeded++;
        } else if (input.action === 'restore-to-disk') {
          if (!rel) throw new Error('Missing relative path');
          if (asset.storage !== 'cloudinary' && asset.storage !== 'both') {
            succeeded++;
            continue;
          }
          const cloud = await storageManager.getOrCreateCloudDriver();
          const stream = await cloud.get(rel);
          await storageManager.getDiskDriver().put(rel, stream, { contentType: asset.mimeType });
          await prisma.mediaAsset.update({
            where: { id: asset.id },
            data: { storage: 'both', localDeletedAt: null },
          });
          succeeded++;
        } else if (input.action === 'delete') {
          if (rel) {
            const deleteTarget =
              asset.storage === 'cloudinary' || asset.storage === 'both' ? asset.storage : 'disk';
            await storageManager.delete(rel, deleteTarget).catch(() => {});
            await OffloadedPathsCacheService.removeOffloaded(rel);
          }
          await prisma.mediaAsset.delete({ where: { id: asset.id } });
          succeeded++;
        }
      } catch (err: any) {
        errors.push({ id: asset.id, error: err?.message || 'Operation failed' });
      }
    }

    await MediaCanaryService.syncNginxConfig(true).catch(() => {});
    await MediaSettingsService.recordAuditLog({
      actorUserId,
      action: `MEDIA_BULK_${input.action.toUpperCase()}`,
      targetType: 'MEDIA_ASSET',
      targetId: `${assets.length}_items`,
      details: { action: input.action, requested: input.ids.length, succeeded, failed: errors.length },
      ipAddress,
    });

    return {
      action: input.action,
      requested: input.ids.length,
      succeeded,
      failed: errors.length,
      errors,
    };
  }

  static async getAuditLogs(page = 1, limit = 30) {
    const skip = (page - 1) * limit;
    const [totalItems, items] = await Promise.all([
      prisma.mediaAuditLog.count(),
      prisma.mediaAuditLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
    ]);

    return {
      items,
      pagination: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
    };
  }
}
