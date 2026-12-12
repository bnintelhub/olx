import fs from 'fs';
import path from 'path';
import readline from 'readline';
import sharp from 'sharp';
import {
  DiskDriver,
  MEDIA_OFFLOAD_CONTROL_PREFIX,
  isPrivateChatMediaPath,
  normalizeRelativeMediaPath,
  resolveEffectiveCloudDeliveryType,
  writeNginxMediaConfigsAndSignal,
} from '@olx/shared';
import { prisma } from '@olx/database';
import { coreRedis } from '../config/redis';
import { invalidateDiskPresetVariants } from '../workers/media/preset-variants.util';
import {
  computeSha256,
  createWorkerCloudinaryDriver,
  createWorkerDiskDriver,
  readWorkerMediaSettings,
  updateOffloadedRedisSet,
  verifyWorkerCloudCredentials,
} from './worker-storage.helper';

function resolveTerminalJobStatus(succeeded: number, failed: number): 'COMPLETED' | 'FAILED' {
  return succeeded === 0 && failed > 0 ? 'FAILED' : 'COMPLETED';
}

function buildJobErrorSummary(
  failedItems: Array<{ id: string; path: string; error: string }>,
  explicitMessage?: string
) {
  if (!explicitMessage && failedItems.length === 0) return undefined;
  return {
    message: explicitMessage || failedItems[0]?.error || 'Migration completed with errors.',
    failedItems,
  };
}

function isCoLocatedThumbFile(relPath: string): boolean {
  return /(?:^|\/)med_[a-z0-9]+\/(?:thumb|thumbnail)\.[a-z0-9]+$/i.test(relPath);
}

const IGNORED_DISK_DIRS = new Set([
  'temp',
  'quarantine',
  'trash',
  'failed',
  'variants',
  'presets',
  'exports',
  '.nginx-staging',
]);

const NGINX_TIME_PATTERN = /\[(\d{2}\/[A-Za-z]{3}\/\d{4}:\d{2}:\d{2}:\d{2}\s+[+-]\d{4})\]\s+"(?:GET|HEAD)\s+\/media\/([^\s"?]+)/;

const MONTH_MAP: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export function isImageExtension(filePath: string): boolean {
  return /\.(webp|jpe?g|png|gif|avif|heic|svg)$/i.test(filePath);
}

export function isWithinOffPeakWindow(now = new Date(), startHour = 0, endHour = 6): boolean {
  const hour = now.getUTCHours();
  if (startHour === endHour) return true;
  if (startHour < endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

async function checkControl(jobId: string): Promise<'CONTINUE' | 'PAUSE' | 'CANCEL'> {
  const ctrl = await coreRedis.get(`${MEDIA_OFFLOAD_CONTROL_PREFIX}${jobId}`).catch(() => null);
  if (ctrl === 'PAUSE') return 'PAUSE';
  if (ctrl === 'CANCEL') return 'CANCEL';
  return 'CONTINUE';
}

export function resolveNginxStageDir(): string {
  return (
    process.env.MEDIA_NGINX_STAGE_DIR ||
    (fs.existsSync('/etc/nginx/media') ? '/etc/nginx/media' : path.resolve(process.cwd(), '../../infrastructure/nginx/media'))
  );
}

export async function regenerateNginxOffloadedMap(): Promise<{ count: number; filesWritten: string[] }> {
  const settings = await readWorkerMediaSettings();
  const entries: Array<{ path: string; cloudVersion?: string | null }> = [];
  let cursorId: string | undefined;

  while (true) {
    const batch = await prisma.mediaAsset.findMany({
      where: {
        storage: { in: ['cloudinary', 'both'] },
        status: 'READY',
        cloudPublicId: { not: null },
      },
      select: { id: true, path: true, storageKey: true, cloudVersion: true },
      orderBy: { id: 'asc' },
      take: 1000,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });

    if (batch.length === 0) break;
    cursorId = batch[batch.length - 1].id;

    for (const row of batch) {
      const rel = row.path || row.storageKey;
      if (rel && !isPrivateChatMediaPath(rel)) {
        entries.push({ path: rel, cloudVersion: row.cloudVersion });
      }
    }

    if (batch.length < 1000) break;
  }

  const stageDir = resolveNginxStageDir();
  const res = await writeNginxMediaConfigsAndSignal({
    targetDir: stageDir,
    canary: {
      servingMode: settings.servingMode,
      canaryPercent: settings.canaryPercent,
      teamOnlyServing: settings.teamOnlyServing,
      proxyThroughWebsite: settings.proxyThroughWebsite,
      cloudName: settings.cloudName,
      cloudinaryHealthy: settings.cloudinaryHealthy,
      teamIpAllowlist: settings.teamIpAllowlist,
    },
    offloadedEntries: entries,
    writeOffloadedMap: true,
  });

  return { count: entries.length, filesWritten: res.filesWritten };
}

/**
 * Walks disk root safely without modifying any files (Step 5 Backfill).
 */
async function collectDiskPaths(rootDir: string): Promise<string[]> {
  const paths: string[] = [];

  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DISK_DIRS.has(entry.name)) continue;
        await walk(full);
      } else if (entry.isFile()) {
        if (entry.name.startsWith('.') || entry.name.endsWith('.tmp')) continue;
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
        paths.push(rel);
      }
    }
  };

  if (fs.existsSync(rootDir)) {
    await walk(rootDir);
  }
  paths.sort((a, b) => a.localeCompare(b));
  return paths;
}

/**
 * Step 5: Read-only disk backfill creating/updating relative paths, checksums, and dimensions.
 * Never modifies, renames, or deletes disk files.
 */
export async function runBackfillDiskAssetsJob(jobId: string, options?: {
  batchSize?: number;
  delayMs?: number;
  offPeakOnly?: boolean;
  dryRun?: boolean;
  disk?: DiskDriver;
  onProgress?: (pct: number) => Promise<void> | void;
}) {
  const batchSize = Math.max(10, Math.min(200, options?.batchSize ?? 50));
  const delayMs = Math.max(0, Math.min(2000, options?.delayMs ?? 50));
  const disk = options?.disk ?? createWorkerDiskDriver();

  const existingJob = await prisma.mediaMigrationJob.findUnique({ where: { id: jobId } });
  const existingFilters =
    existingJob?.filters && typeof existingJob.filters === 'object' && !Array.isArray(existingJob.filters)
      ? (existingJob.filters as Record<string, any>)
      : {};
  const resumeAfterPath =
    (typeof existingFilters.resumeAfterPath === 'string' && existingFilters.resumeAfterPath) ||
    existingJob?.lastCursorId ||
    null;

  if (options?.offPeakOnly && !isWithinOffPeakWindow()) {
    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: { status: 'PAUSED', errorSummary: { message: 'Paused outside off-peak window' } as any },
    });
    return { status: 'PAUSED', processed: 0 };
  }

  const allPaths = (await collectDiskPaths(disk.getRootDir())).filter((p) => !isCoLocatedThumbFile(p));
  const startIndex = resumeAfterPath
    ? Math.max(0, allPaths.findIndex((p) => p > resumeAfterPath))
    : 0;
  const remaining =
    resumeAfterPath && startIndex === 0 && (!allPaths[0] || allPaths[0] <= resumeAfterPath)
      ? []
      : allPaths.slice(startIndex);

  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: {
      status: 'RUNNING',
      startedAt: existingJob?.startedAt ?? new Date(),
      totalFiles: allPaths.length,
    },
  });

  const fallbackOwner = await prisma.user.findFirst({
    where: { role: { in: ['SUPER_ADMIN', 'ADMIN'] } },
    select: { id: true },
  });

  let processed = existingJob?.processedFiles ?? 0;
  let succeeded = existingJob?.succeededFiles ?? 0;
  let skipped = existingJob?.skippedFiles ?? 0;
  let failed = existingJob?.failedFiles ?? 0;
  let lastPath = resumeAfterPath;
  const failedItems: Array<{ id: string; path: string; error: string }> = [];

  const buildBackfillCursorPayload = () => ({
    lastCursorId: lastPath && lastPath.length <= 36 ? lastPath : null,
    filters: (lastPath ? { ...existingFilters, resumeAfterPath: lastPath } : existingFilters) as any,
  });

  const flushProgress = async () => {
    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: {
        processedFiles: processed,
        succeededFiles: succeeded,
        skippedFiles: skipped,
        failedFiles: failed,
        ...buildBackfillCursorPayload(),
        ...(failedItems.length > 0 ? { errorSummary: buildJobErrorSummary(failedItems) as any } : {}),
      },
    });
    if (options?.onProgress && allPaths.length > 0) {
      await options.onProgress(Math.min(100, Math.round((processed / allPaths.length) * 100)));
    }
  };

  for (let i = 0; i < remaining.length; i += batchSize) {
    const ctrl = await checkControl(jobId);
    if (ctrl === 'PAUSE' || ctrl === 'CANCEL') {
      await prisma.mediaMigrationJob.update({
        where: { id: jobId },
        data: {
          status: ctrl === 'PAUSE' ? 'PAUSED' : 'CANCELLED',
          processedFiles: processed,
          succeededFiles: succeeded,
          skippedFiles: skipped,
          failedFiles: failed,
          ...buildBackfillCursorPayload(),
          ...(failedItems.length > 0 ? { errorSummary: buildJobErrorSummary(failedItems) as any } : {}),
        },
      });
      return { status: ctrl, processed };
    }

    const slice = remaining.slice(i, i + batchSize);
    const candidateIds = Array.from(
      new Set(
        slice
          .map((p) => p.match(/(med_[0-9a-z]+)/i)?.[1])
          .filter((id): id is string => Boolean(id))
      )
    );
    const existingRows =
      !options?.dryRun && slice.length > 0
        ? await prisma.mediaAsset.findMany({
            where: {
              OR: [
                { path: { in: slice } },
                { storageKey: { in: slice } },
                ...(candidateIds.length > 0 ? [{ id: { in: candidateIds } }] : []),
              ],
            },
            select: {
              id: true,
              path: true,
              storageKey: true,
              sizeBytes: true,
              checksum: true,
              width: true,
              height: true,
            },
          })
        : [];

    const existingByRel = new Map<string, (typeof existingRows)[number]>();
    const existingIdSet = new Set<string>();
    for (const row of existingRows) {
      existingIdSet.add(row.id);
      if (row.path) existingByRel.set(row.path, row);
      if (row.storageKey) existingByRel.set(row.storageKey, row);
    }

    for (const relPath of slice) {
      processed++;
      lastPath = relPath;
      try {
        const existingAsset = existingByRel.get(relPath);
        const fullPath = path.join(disk.getRootDir(), relPath);

        if (options?.dryRun) {
          const quickStat = await fs.promises.stat(fullPath).catch(() => null);
          if (!quickStat || !quickStat.isFile()) {
            skipped++;
          } else {
            succeeded++;
          }
          if (processed % 10 === 0) await flushProgress();
          continue;
        }

        if (
          existingAsset &&
          existingAsset.path === relPath &&
          existingAsset.checksum &&
          existingAsset.width &&
          existingAsset.height &&
          existingAsset.sizeBytes > 0n
        ) {
          const quickStat = await fs.promises.stat(fullPath).catch(() => null);
          if (quickStat?.isFile() && BigInt(quickStat.size) === existingAsset.sizeBytes) {
            skipped++;
            if (processed % 10 === 0) await flushProgress();
            continue;
          }
        }

        const stat = await disk.stat(relPath);
        if (!stat) {
          skipped++;
          if (processed % 10 === 0) await flushProgress();
          continue;
        }

        let width: number | null = existingAsset?.width ?? null;
        let height: number | null = existingAsset?.height ?? null;
        if (isImageExtension(relPath) && (!width || !height)) {
          const meta = await sharp(fullPath, { failOn: 'none' }).metadata().catch(() => null);
          width = meta?.width ?? null;
          height = meta?.height ?? null;
        }

        if (existingAsset) {
          await prisma.mediaAsset.update({
            where: { id: existingAsset.id },
            data: {
              path: relPath,
              sizeBytes: BigInt(stat.size),
              checksum: stat.checksum,
              width: width ?? undefined,
              height: height ?? undefined,
            },
          });
        } else if (fallbackOwner) {
          const idMatch = relPath.match(/(med_[0-9a-z]+)/i);
          const candidateId = idMatch?.[1];
          const useCandidateId = Boolean(candidateId && !existingIdSet.has(candidateId));
          if (useCandidateId && candidateId) {
            existingIdSet.add(candidateId);
          }

          await prisma.mediaAsset.create({
            data: {
              ...(useCandidateId && candidateId ? { id: candidateId } : {}),
              ownerId: fallbackOwner.id,
              entityType: relPath.startsWith('categories/')
                ? 'CATEGORY'
                : relPath.startsWith('banners/')
                ? 'BANNER'
                : relPath.startsWith('users/')
                ? 'USER'
                : relPath.startsWith('chats/')
                ? 'CHAT'
                : 'LISTING',
              path: relPath,
              storageKey: relPath,
              storage: 'disk',
              originalName: path.posix.basename(relPath),
              mimeType: stat.contentType || 'application/octet-stream',
              extension: path.posix.extname(relPath).replace(/^\./, '') || 'webp',
              sizeBytes: BigInt(stat.size),
              checksum: stat.checksum,
              width,
              height,
              status: 'READY',
              variants: { url: `/media/${relPath}` },
            },
          });
        } else {
          throw new Error('No active SUPER_ADMIN/ADMIN user available to own backfilled media assets.');
        }

        succeeded++;
      } catch (err: any) {
        failed++;
        if (failedItems.length < 200) {
          failedItems.push({ id: relPath, path: relPath, error: err?.message || 'Backfill failed' });
        }
      }

      if (processed % 10 === 0) {
        await flushProgress();
      }
    }

    await flushProgress();
    await sleep(delayMs);
  }

  const finalStatus = resolveTerminalJobStatus(succeeded, failed);
  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: {
      status: finalStatus,
      processedFiles: processed,
      succeededFiles: succeeded,
      skippedFiles: skipped,
      failedFiles: failed,
      ...buildBackfillCursorPayload(),
      errorSummary: (buildJobErrorSummary(failedItems) ?? null) as any,
      finishedAt: new Date(),
    },
  });

  return { status: finalStatus, processed, succeeded, skipped, failed };
}

/**
 * Step 7: Copies verified disk images to Cloudinary (COPY + verify size & checksum),
 * updates `storage = 'both'`, adds to offloaded set, and regenerates `offloaded.map` in batches.
 */
export async function runCopyToCloudJob(jobId: string, options?: {
  batchSize?: number;
  delayMs?: number;
  dryRun?: boolean;
  retryIds?: string[];
  disk?: DiskDriver;
  cloudDriver?: ReturnType<typeof createWorkerCloudinaryDriver>;
  onProgress?: (pct: number) => Promise<void> | void;
}) {
  const batchSize = Math.max(5, Math.min(200, options?.batchSize ?? 25));
  const delayMs = Math.max(0, Math.min(2000, options?.delayMs ?? 50));
  const disk = options?.disk ?? createWorkerDiskDriver();
  const cloud = options?.cloudDriver ?? createWorkerCloudinaryDriver();

  if (!options?.dryRun && !options?.cloudDriver) {
    try {
      await verifyWorkerCloudCredentials();
    } catch (err: any) {
      const msg = err?.message || 'Unable to unlock Cloudinary credentials.';
      await prisma.mediaMigrationJob.update({
        where: { id: jobId },
        data: {
          status: 'FAILED',
          errorSummary: { message: msg, failedItems: [] } as any,
          finishedAt: new Date(),
        },
      });
      return { status: 'FAILED', processed: 0, succeeded: 0, failed: 0, error: msg };
    }
  }

  const existingJob = await prisma.mediaMigrationJob.findUnique({ where: { id: jobId } });
  let cursorId: string | undefined = existingJob?.lastCursorId ?? undefined;

  const baseWhere: any = {
    storage: 'disk',
    status: 'READY',
    deletedAt: null,
    ...(options?.retryIds?.length ? { id: { in: options.retryIds } } : {}),
  };

  const agg = await prisma.mediaAsset.aggregate({
    where: baseWhere,
    _count: { id: true },
    _sum: { sizeBytes: true },
  });

  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: {
      status: 'RUNNING',
      startedAt: existingJob?.startedAt ?? new Date(),
      totalFiles: agg._count.id,
      totalBytes: agg._sum.sizeBytes ?? BigInt(0),
    },
  });

  if (options?.dryRun) {
    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: {
        status: 'COMPLETED',
        finishedAt: new Date(),
      },
    });
    return {
      status: 'COMPLETED',
      totalFiles: agg._count.id,
      totalBytes: Number(agg._sum.sizeBytes ?? 0),
    };
  }

  let processed = existingJob?.processedFiles ?? 0;
  let succeeded = existingJob?.succeededFiles ?? 0;
  let skipped = existingJob?.skippedFiles ?? 0;
  let failed = existingJob?.failedFiles ?? 0;
  const failedItems: Array<{ id: string; path: string; error: string }> = [];
  let batchesSinceMapSync = 0;

  while (true) {
    const ctrl = await checkControl(jobId);
    if (ctrl === 'PAUSE' || ctrl === 'CANCEL') {
      if (batchesSinceMapSync > 0) {
        await regenerateNginxOffloadedMap().catch(() => {});
      }
      await prisma.mediaMigrationJob.update({
        where: { id: jobId },
        data: {
          status: ctrl === 'PAUSE' ? 'PAUSED' : 'CANCELLED',
          processedFiles: processed,
          succeededFiles: succeeded,
          skippedFiles: skipped,
          failedFiles: failed,
          lastCursorId: cursorId ?? null,
          errorSummary: { failedItems } as any,
        },
      });
      return { status: ctrl, processed, succeeded, failed };
    }

    const batch = await prisma.mediaAsset.findMany({
      where: {
        ...baseWhere,
        ...(cursorId ? { id: { gt: cursorId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: batchSize,
    });

    if (batch.length === 0) break;
    cursorId = batch[batch.length - 1].id;

    for (const asset of batch) {
      processed++;
      const rawRel = asset.path || asset.storageKey;
      if (!rawRel || !isImageExtension(rawRel)) {
        skipped++;
        continue;
      }

      try {
        const cleanRel = normalizeRelativeMediaPath(rawRel);
        const diskStat = await disk.stat(cleanRel);
        if (!diskStat) {
          skipped++;
          continue;
        }

        const stream = await disk.get(cleanRel);
        const chunks: Buffer[] = [];
        for await (const chunk of stream) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const buffer = Buffer.concat(chunks);
        const localSha256 = computeSha256(buffer);

        const settings = await readWorkerMediaSettings();
        const targetDeliveryType = resolveEffectiveCloudDeliveryType(cleanRel, settings.cloudinaryAccessType);
        const uploadRes = await cloud.put(cleanRel, buffer, {
          contentType: diskStat.contentType || asset.mimeType,
          overwrite: true,
          invalidate: true,
          deliveryType: targetDeliveryType,
          expectedChecksum: localSha256,
        });

        if (uploadRes.size !== diskStat.size) {
          throw new Error(`Verification size mismatch: disk=${diskStat.size}, cloud=${uploadRes.size}`);
        }

        const savedDeliveryType = resolveEffectiveCloudDeliveryType(
          cleanRel,
          uploadRes.deliveryType || targetDeliveryType
        );

        await prisma.mediaAsset.update({
          where: { id: asset.id },
          data: {
            path: cleanRel,
            storage: 'both',
            cloudPublicId: uploadRes.cloudPublicId,
            cloudVersion: uploadRes.cloudVersion,
            cloudDeliveryType: savedDeliveryType,
            checksum: localSha256,
          },
        });

        await updateOffloadedRedisSet(cleanRel, 'add', uploadRes.cloudVersion, savedDeliveryType);
        succeeded++;
        batchesSinceMapSync++;
      } catch (err: any) {
        failed++;
        if (failedItems.length < 200) {
          failedItems.push({ id: asset.id, path: rawRel, error: err?.message || 'Copy failed' });
        }
      }
      if (processed % 10 === 0 && options?.onProgress && agg._count.id > 0) {
        await options.onProgress(Math.min(100, Math.round((processed / agg._count.id) * 100)));
      }
    }

    if (batchesSinceMapSync >= 20) {
      await regenerateNginxOffloadedMap().catch(() => {});
      batchesSinceMapSync = 0;
    }

    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: {
        processedFiles: processed,
        succeededFiles: succeeded,
        skippedFiles: skipped,
        failedFiles: failed,
        lastCursorId: cursorId,
        errorSummary: (buildJobErrorSummary(failedItems) ?? { failedItems }) as any,
      },
    });
    if (options?.onProgress && agg._count.id > 0) {
      await options.onProgress(Math.min(100, Math.round((processed / agg._count.id) * 100)));
    }

    await sleep(delayMs);
  }

  if (succeeded > 0) {
    await regenerateNginxOffloadedMap().catch(() => {});
  }

  const finalStatus = resolveTerminalJobStatus(succeeded, failed);
  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: {
      status: finalStatus,
      processedFiles: processed,
      succeededFiles: succeeded,
      skippedFiles: skipped,
      failedFiles: failed,
      lastCursorId: cursorId ?? null,
      errorSummary: (buildJobErrorSummary(failedItems) ?? { failedItems }) as any,
      finishedAt: new Date(),
    },
  });

  return { status: finalStatus, processed, succeeded, skipped, failed };
}

/**
 * Step 7: Restores Cloudinary assets back onto local disk cleanly (verified bytes/checksum).
 */
export async function runRestoreToDiskJob(jobId: string, options?: {
  batchSize?: number;
  delayMs?: number;
  dryRun?: boolean;
  disk?: DiskDriver;
  cloudDriver?: ReturnType<typeof createWorkerCloudinaryDriver>;
  onProgress?: (pct: number) => Promise<void> | void;
}) {
  const batchSize = Math.max(5, Math.min(200, options?.batchSize ?? 25));
  const delayMs = Math.max(0, Math.min(2000, options?.delayMs ?? 50));
  const disk = options?.disk ?? createWorkerDiskDriver();
  const cloud = options?.cloudDriver ?? createWorkerCloudinaryDriver();

  const existingJob = await prisma.mediaMigrationJob.findUnique({ where: { id: jobId } });
  let cursorId: string | undefined = existingJob?.lastCursorId ?? undefined;

  if (!options?.dryRun && !options?.cloudDriver) {
    try {
      await verifyWorkerCloudCredentials();
    } catch (err: any) {
      const msg = err?.message || 'Unable to unlock Cloudinary credentials.';
      await prisma.mediaMigrationJob.update({
        where: { id: jobId },
        data: {
          status: 'FAILED',
          errorSummary: { message: msg, failedItems: [] } as any,
          finishedAt: new Date(),
        },
      });
      return { status: 'FAILED', processed: 0, succeeded: 0, failed: 0, error: msg };
    }
  }

  const where = {
    cloudPublicId: { not: null },
    status: 'READY' as const,
    deletedAt: null,
    OR: [
      { storage: 'cloudinary' },
      { storage: 'both', localDeletedAt: { not: null } },
    ],
  };

  const totalCount = await prisma.mediaAsset.count({ where });
  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: {
      status: 'RUNNING',
      startedAt: existingJob?.startedAt ?? new Date(),
      totalFiles: totalCount,
    },
  });

  if (options?.dryRun) {
    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: {
        status: 'COMPLETED',
        finishedAt: new Date(),
      },
    });
    return { status: 'COMPLETED', totalFiles: totalCount, processed: 0, succeeded: 0, failed: 0 };
  }

  let processed = existingJob?.processedFiles ?? 0;
  let succeeded = existingJob?.succeededFiles ?? 0;
  let skipped = existingJob?.skippedFiles ?? 0;
  let failed = existingJob?.failedFiles ?? 0;
  const failedItems: Array<{ id: string; path: string; error: string }> = [];

  const flushRestoreProgress = async () => {
    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: {
        processedFiles: processed,
        succeededFiles: succeeded,
        skippedFiles: skipped,
        failedFiles: failed,
        lastCursorId: cursorId ?? null,
        errorSummary: (buildJobErrorSummary(failedItems) ?? { failedItems }) as any,
      },
    });
    if (options?.onProgress && totalCount > 0) {
      await options.onProgress(Math.min(100, Math.round((processed / totalCount) * 100)));
    }
  };

  while (true) {
    const ctrl = await checkControl(jobId);
    if (ctrl === 'PAUSE' || ctrl === 'CANCEL') {
      await prisma.mediaMigrationJob.update({
        where: { id: jobId },
        data: {
          status: ctrl === 'PAUSE' ? 'PAUSED' : 'CANCELLED',
          processedFiles: processed,
          succeededFiles: succeeded,
          skippedFiles: skipped,
          failedFiles: failed,
          lastCursorId: cursorId ?? null,
          errorSummary: (buildJobErrorSummary(failedItems) ?? { failedItems }) as any,
        },
      });
      return { status: ctrl, processed, succeeded, failed };
    }

    const batch = await prisma.mediaAsset.findMany({
      where: {
        ...where,
        ...(cursorId ? { id: { gt: cursorId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: batchSize,
    });

    if (batch.length === 0) break;
    cursorId = batch[batch.length - 1].id;

    for (const asset of batch) {
      processed++;
      const cleanRel = normalizeRelativeMediaPath(asset.path || asset.storageKey);
      try {
        let stream: NodeJS.ReadableStream;
        let expectedRemoteSize: number | null = null;

        if (typeof (cloud as any).getWithMetadata === 'function') {
          const dl = await (cloud as any).getWithMetadata(cleanRel, {
            publicId: asset.cloudPublicId,
            version: asset.cloudVersion,
          });
          stream = dl.stream;
          expectedRemoteSize = dl.expectedSize ?? null;
        } else {
          stream = await cloud.get(cleanRel);
        }

        const putRes = await disk.put(cleanRel, stream, { contentType: asset.mimeType });
        // Verify restored byte count against exact Cloudinary remote asset size (avoids false failures when DB sizeBytes sums image + thumb)
        if (expectedRemoteSize !== null && expectedRemoteSize > 0) {
          if (putRes.size !== expectedRemoteSize) {
            throw new Error(`Restore size mismatch: remote=${expectedRemoteSize}, disk=${putRes.size}`);
          }
        } else if (asset.sizeBytes > 0n && BigInt(putRes.size) !== asset.sizeBytes) {
          throw new Error(`Restore size mismatch: expected ${asset.sizeBytes}, got ${putRes.size}`);
        }

        // Best-effort restore of co-located thumb variant if tracked on DB
        const variantsObj = asset.variants && typeof asset.variants === 'object' ? (asset.variants as Record<string, any>) : null;
        const thumbKeyRaw =
          typeof variantsObj?.thumb === 'string'
            ? variantsObj.thumb
            : typeof variantsObj?.thumbnail === 'string'
            ? variantsObj.thumbnail
            : null;
        const thumbRelCandidate = thumbKeyRaw
          ? thumbKeyRaw.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/^media\//, '')
          : null;
        if (thumbRelCandidate && thumbRelCandidate !== cleanRel && typeof (cloud as any).getWithMetadata === 'function') {
          const cleanThumb = normalizeRelativeMediaPath(thumbRelCandidate);
          await (cloud as any)
            .getWithMetadata(cleanThumb)
            .then((thumbDl: any) => disk.put(cleanThumb, thumbDl.stream, { contentType: asset.mimeType }))
            .catch(() => {});
        }

        await prisma.mediaAsset.update({
          where: { id: asset.id },
          data: {
            storage: 'both',
            localDeletedAt: null,
            checksum: putRes.checksum,
          },
        });
        succeeded++;
      } catch (err: any) {
        failed++;
        if (failedItems.length < 200) {
          failedItems.push({ id: asset.id, path: cleanRel, error: err?.message || 'Restore failed' });
        }
      }

      if (processed % 10 === 0) {
        await flushRestoreProgress();
      }
    }

    await flushRestoreProgress();
    await sleep(delayMs);
  }

  const finalStatus = resolveTerminalJobStatus(succeeded, failed);
  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: {
      status: finalStatus,
      processedFiles: processed,
      succeededFiles: succeeded,
      skippedFiles: skipped,
      failedFiles: failed,
      lastCursorId: cursorId ?? null,
      errorSummary: (buildJobErrorSummary(failedItems) ?? { failedItems }) as any,
      finishedAt: new Date(),
    },
  });

  return { status: finalStatus, processed, succeeded, skipped, failed };
}

/**
 * Step 7 + Rule #3: Deletes local copies ONLY after grace period (default 7 days),
 * processing cold (`last_accessed_at` oldest/null) files first after verifying Cloudinary remote stat.
 */
export async function runPurgeLocalColdFilesJob(jobId: string, options?: {
  batchSize?: number;
  delayMs?: number;
  graceDays?: number;
  dryRun?: boolean;
  disk?: DiskDriver;
  cloudDriver?: ReturnType<typeof createWorkerCloudinaryDriver>;
}) {
  const settings = await readWorkerMediaSettings();
  const graceDays = Math.max(1, options?.graceDays ?? settings.localDeleteGraceDays ?? 7);
  const cutoff = new Date(Date.now() - graceDays * 24 * 3600 * 1000);
  const batchSize = Math.max(5, Math.min(200, options?.batchSize ?? 25));
  const delayMs = Math.max(0, Math.min(2000, options?.delayMs ?? 50));
  const disk = options?.disk ?? createWorkerDiskDriver();
  const cloud = options?.cloudDriver ?? createWorkerCloudinaryDriver();

  const where = {
    storage: 'both',
    status: 'READY' as const,
    localDeletedAt: null,
    updatedAt: { lte: cutoff },
    OR: [{ lastAccessedAt: null }, { lastAccessedAt: { lte: cutoff } }],
  };

  const agg = await prisma.mediaAsset.aggregate({
    where,
    _count: { id: true },
    _sum: { sizeBytes: true },
  });

  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: {
      status: 'RUNNING',
      startedAt: new Date(),
      totalFiles: agg._count.id,
      totalBytes: agg._sum.sizeBytes ?? BigInt(0),
    },
  });

  if (options?.dryRun) {
    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', finishedAt: new Date() },
    });
    return { status: 'COMPLETED', totalFiles: agg._count.id, totalBytes: Number(agg._sum.sizeBytes ?? 0) };
  }

  let processed = 0;
  let succeeded = 0;
  let skipped = 0;
  let failed = 0;
  let cursorId: string | undefined;
  const skippedOrFailedIds = new Set<string>();

  while (true) {
    const ctrl = await checkControl(jobId);
    if (ctrl === 'PAUSE' || ctrl === 'CANCEL') {
      await prisma.mediaMigrationJob.update({
        where: { id: jobId },
        data: {
          status: ctrl === 'PAUSE' ? 'PAUSED' : 'CANCELLED',
          processedFiles: processed,
          succeededFiles: succeeded,
          skippedFiles: skipped,
          failedFiles: failed,
          lastCursorId: cursorId ?? null,
        },
      });
      return { status: ctrl, processed, succeeded };
    }

    // Cold files first (`lastAccessedAt ASC NULLS FIRST`); exclude already failed/skipped rows for this run
    const batch = await prisma.mediaAsset.findMany({
      where: {
        ...where,
        ...(skippedOrFailedIds.size > 0 ? { id: { notIn: Array.from(skippedOrFailedIds) } } : {}),
      },
      orderBy: [{ lastAccessedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }, { id: 'asc' }],
      take: batchSize,
    });

    if (batch.length === 0) break;
    cursorId = batch[batch.length - 1].id;

    for (const asset of batch) {
      processed++;
      const cleanRel = normalizeRelativeMediaPath(asset.path || asset.storageKey);
      try {
        const remote = await cloud.stat(cleanRel, asset.cloudPublicId);
        const localStat = await disk.stat(cleanRel).catch(() => null);
        const expectedSize = localStat ? BigInt(localStat.size) : asset.sizeBytes;
        if (!remote || (expectedSize > 0n && BigInt(remote.size) !== expectedSize)) {
          skipped++;
          skippedOrFailedIds.add(asset.id);
          continue;
        }

        await disk.delete(cleanRel);
        await invalidateDiskPresetVariants(cleanRel, disk);
        await prisma.mediaAsset.update({
          where: { id: asset.id },
          data: {
            storage: 'cloudinary',
            localDeletedAt: new Date(),
          },
        });
        await updateOffloadedRedisSet(cleanRel, 'add', remote.cloudVersion || asset.cloudVersion);
        succeeded++;
      } catch {
        failed++;
        skippedOrFailedIds.add(asset.id);
      }
    }

    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: {
        processedFiles: processed,
        succeededFiles: succeeded,
        skippedFiles: skipped,
        failedFiles: failed,
        lastCursorId: cursorId,
      },
    });
    await sleep(delayMs);
  }

  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: {
      status: 'COMPLETED',
      processedFiles: processed,
      succeededFiles: succeeded,
      skippedFiles: skipped,
      failedFiles: failed,
      finishedAt: new Date(),
    },
  });

  return { status: 'COMPLETED', processed, succeeded, skipped, failed };
}

/**
 * Step 7: Exports all verified originals + manifest JSON to `exports/export-<jobId>/`.
 */
export async function runExportAllOriginalsJob(jobId: string, options?: {
  batchSize?: number;
  disk?: DiskDriver;
  cloudDriver?: ReturnType<typeof createWorkerCloudinaryDriver>;
}) {
  const disk = options?.disk ?? createWorkerDiskDriver();
  const exportRoot = path.join(disk.getRootDir(), 'exports', `export-${jobId}`);
  await fs.promises.mkdir(exportRoot, { recursive: true });

  const totalCount = await prisma.mediaAsset.count({ where: { status: 'READY', deletedAt: null } });
  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date(), totalFiles: totalCount },
  });

  const manifest: Array<{ id: string; path: string; storage: string; sizeBytes: number; checksum: string | null }> = [];
  let cursorId: string | undefined;
  let processed = 0;
  let succeeded = 0;
  let failed = 0;

  while (true) {
    const batch = await prisma.mediaAsset.findMany({
      where: { status: 'READY', deletedAt: null },
      orderBy: { id: 'asc' },
      take: options?.batchSize ?? 50,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });
    if (batch.length === 0) break;
    cursorId = batch[batch.length - 1].id;

    for (const asset of batch) {
      processed++;
      const cleanRel = normalizeRelativeMediaPath(asset.path || asset.storageKey);
      try {
        const destFile = path.join(exportRoot, cleanRel);
        await fs.promises.mkdir(path.dirname(destFile), { recursive: true });
        if (await disk.exists(cleanRel)) {
          const stream = await disk.get(cleanRel);
          await fs.promises.writeFile(destFile, stream as any);
        } else {
          const cloud = options?.cloudDriver ?? createWorkerCloudinaryDriver();
          const stream = await cloud.get(cleanRel);
          await fs.promises.writeFile(destFile, stream as any);
        }
        manifest.push({
          id: asset.id,
          path: cleanRel,
          storage: asset.storage,
          sizeBytes: Number(asset.sizeBytes),
          checksum: asset.checksum,
        });
        succeeded++;
      } catch {
        failed++;
      }
    }

    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: { processedFiles: processed, succeededFiles: succeeded, failedFiles: failed, lastCursorId: cursorId },
    });
  }

  await fs.promises.writeFile(
    path.join(exportRoot, 'manifest.json'),
    JSON.stringify({ jobId, exportedAt: new Date().toISOString(), count: manifest.length, assets: manifest }, null, 2)
  );

  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: { status: 'COMPLETED', processedFiles: processed, succeededFiles: succeeded, failedFiles: failed, finishedAt: new Date() },
  });

  return { status: 'COMPLETED', exportRoot, count: manifest.length };
}

/**
 * Zero-Impact Rule #6: Batch-updates `media_assets.last_accessed_at` from Nginx access logs.
 * Never executed inside HTTP request handlers.
 */
export async function syncLastAccessedFromNginxLogs(inputStream: NodeJS.ReadableStream): Promise<number> {
  const rl = readline.createInterface({ input: inputStream, crlfDelay: Infinity });
  const latestAccessByPath = new Map<string, Date>();

  for await (const line of rl) {
    const m = line.match(NGINX_TIME_PATTERN);
    if (!m) continue;

    // Parse "09/Dec/2026:03:38:55 +0000"
    const parts = m[1].match(/^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})\s+([+-])(\d{2})(\d{2})$/);
    if (!parts) continue;
    const month = MONTH_MAP[parts[2]];
    if (month === undefined) continue;
    const utcMs = Date.UTC(Number(parts[3]), month, Number(parts[1]), Number(parts[4]), Number(parts[5]), Number(parts[6]));
    const offsetMin = (parts[7] === '+' ? 1 : -1) * (Number(parts[8]) * 60 + Number(parts[9]));
    const ts = new Date(utcMs - offsetMin * 60_000);

    try {
      const rel = normalizeRelativeMediaPath(m[2]);
      const prev = latestAccessByPath.get(rel);
      if (!prev || ts > prev) {
        latestAccessByPath.set(rel, ts);
      }
    } catch {
      // Ignore malformed URIs
    }
  }

  let updated = 0;
  for (const [rel, ts] of latestAccessByPath.entries()) {
    const res = await prisma.mediaAsset.updateMany({
      where: {
        OR: [{ path: rel }, { storageKey: rel }],
        AND: [{ OR: [{ lastAccessedAt: null }, { lastAccessedAt: { lt: ts } }] }],
      },
      data: { lastAccessedAt: ts },
    });
    updated += res.count;
  }

  return updated;
}

/**
 * Step 11: Disk auto-thresholds with hysteresis (`80% warn -> 90% offload new -> <70% resume disk -> 95% migrate cold`).
 */
export async function evaluateAutoThresholdsWithHysteresis(overrideDiskPercent?: number): Promise<{
  diskUsedPercent: number;
  hysteresisCloudActive: boolean;
  actionTaken: 'NONE' | 'WARN' | 'SWITCHED_TO_CLOUD' | 'RESUMED_DISK' | 'EMERGENCY_MIGRATE';
}> {
  const settings = await readWorkerMediaSettings();
  if (!settings.autoThresholdsEnabled || !settings.credentialsConfigured) {
    return { diskUsedPercent: 0, hysteresisCloudActive: settings.hysteresisCloudActive, actionTaken: 'NONE' };
  }

  let diskUsedPercent = overrideDiskPercent ?? 0;
  if (overrideDiskPercent === undefined) {
    // Evaluate thresholds strictly against dedicated Media Storage Cap rather than full VPS OS disk
    const mediaAgg = await prisma.mediaAsset.aggregate({
      where: { deletedAt: null, localDeletedAt: null, storage: { in: ['disk', 'both'] } },
      _sum: { sizeBytes: true },
    });
    const mediaUsedBytes = Number(mediaAgg._sum.sizeBytes ?? 0);
    const mediaCapBytes = settings.localDiskCapBytes;
    if (mediaCapBytes > 0) {
      diskUsedPercent = Number(((mediaUsedBytes / mediaCapBytes) * 100).toFixed(1));
    }
  }

  let nextHysteresis = settings.hysteresisCloudActive;
  let actionTaken: 'NONE' | 'WARN' | 'SWITCHED_TO_CLOUD' | 'RESUMED_DISK' | 'EMERGENCY_MIGRATE' = 'NONE';

  if (diskUsedPercent >= settings.diskEmergencyMigratePercent) {
    nextHysteresis = true;
    actionTaken = 'EMERGENCY_MIGRATE';
  } else if (diskUsedPercent >= settings.diskOffloadNewPercent) {
    nextHysteresis = true;
    actionTaken = 'SWITCHED_TO_CLOUD';
  } else if (settings.hysteresisCloudActive && diskUsedPercent < settings.diskResumePercent) {
    // Hysteresis release strictly requires falling below `diskResumePercent` (default 70%)
    nextHysteresis = false;
    actionTaken = 'RESUMED_DISK';
  } else if (diskUsedPercent >= settings.diskWarnPercent) {
    actionTaken = 'WARN';
  }

  if (nextHysteresis !== settings.hysteresisCloudActive) {
    await prisma.mediaSettings.update({
      where: { id: 'default' },
      data: { hysteresisCloudActive: nextHysteresis },
    });
    await prisma.mediaAuditLog.create({
      data: {
        action: nextHysteresis ? 'MEDIA_THRESHOLD_SWITCH_CLOUD' : 'MEDIA_THRESHOLD_RESUME_DISK',
        targetType: 'MEDIA_SETTINGS',
        targetId: 'default',
        details: { diskUsedPercent, hysteresisCloudActive: nextHysteresis },
      },
    });
  } else if (actionTaken === 'WARN' || actionTaken === 'EMERGENCY_MIGRATE') {
    await prisma.mediaAuditLog.create({
      data: {
        action: actionTaken === 'EMERGENCY_MIGRATE' ? 'MEDIA_THRESHOLD_EMERGENCY_95' : 'MEDIA_THRESHOLD_WARN_80',
        targetType: 'MEDIA_SETTINGS',
        targetId: 'default',
        details: { diskUsedPercent },
      },
    });
  }

  if (actionTaken === 'EMERGENCY_MIGRATE') {
    const activeCopy = await prisma.mediaMigrationJob.findFirst({
      where: { jobType: 'COPY_TO_CLOUD', status: { in: ['PENDING', 'RUNNING'] } },
      select: { id: true },
    });
    if (!activeCopy) {
      const job = await prisma.mediaMigrationJob.create({
        data: { jobType: 'COPY_TO_CLOUD', status: 'PENDING', batchSize: 50, delayMs: 50 },
      });
      await runCopyToCloudJob(job.id, { batchSize: 50, delayMs: 50 }).catch(() => {});
    }
  }

  return { diskUsedPercent, hysteresisCloudActive: nextHysteresis, actionTaken };
}

/**
 * Transitions existing Cloudinary assets to the active access policy (e.g., public -> authenticated)
 * so legacy cloud URLs are locked behind HMAC signed proxy requests.
 */
export async function runSecureCloudAccessJob(jobId: string, options?: {
  batchSize?: number;
  delayMs?: number;
  dryRun?: boolean;
  onProgress?: (pct: number) => Promise<void>;
}) {
  const existingJob = await prisma.mediaMigrationJob.findUnique({ where: { id: jobId } });
  const batchSize = options?.batchSize ?? existingJob?.batchSize ?? 50;
  const delayMs = options?.delayMs ?? existingJob?.delayMs ?? 50;
  const settings = await readWorkerMediaSettings();
  const targetType = settings.cloudinaryAccessType;
  const cloud = createWorkerCloudinaryDriver(undefined, targetType);

  try {
    await verifyWorkerCloudCredentials();
  } catch (err: any) {
    const msg = err?.message || 'Cloudinary credentials unavailable.';
    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: { status: 'FAILED', errorSummary: { message: msg, failedItems: [] } as any, finishedAt: new Date() },
    });
    return { status: 'FAILED', processed: 0, succeeded: 0, failed: 0, error: msg };
  }

  const where = {
    storage: { in: ['cloudinary', 'both'] },
    cloudPublicId: { not: null },
    OR: [
      { cloudDeliveryType: { not: targetType } },
      { path: { startsWith: 'chats/' }, cloudDeliveryType: { not: 'authenticated' } },
      { storageKey: { startsWith: 'chats/' }, cloudDeliveryType: { not: 'authenticated' } },
    ],
    status: 'READY' as const,
    deletedAt: null,
  };

  const totalCount = await prisma.mediaAsset.count({ where });
  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: existingJob?.startedAt ?? new Date(), totalFiles: totalCount },
  });

  if (options?.dryRun) {
    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', finishedAt: new Date() },
    });
    return { status: 'COMPLETED', totalFiles: totalCount, processed: 0, succeeded: 0, failed: 0 };
  }

  let processed = existingJob?.processedFiles ?? 0;
  let succeeded = existingJob?.succeededFiles ?? 0;
  let failed = existingJob?.failedFiles ?? 0;
  const failedItems: Array<{ id: string; path: string; error: string }> = [];
  let cursorId = existingJob?.lastCursorId ?? undefined;

  while (true) {
    const batch = await prisma.mediaAsset.findMany({
      where,
      take: batchSize,
      orderBy: { id: 'asc' },
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });
    if (batch.length === 0) break;
    cursorId = batch[batch.length - 1].id;

    for (const asset of batch) {
      processed++;
      const rawRel = asset.path || asset.storageKey || '';
      try {
        const cleanRel = normalizeRelativeMediaPath(rawRel);
        const assetTargetType = resolveEffectiveCloudDeliveryType(cleanRel, targetType);
        const currentType = asset.cloudDeliveryType === 'authenticated' || asset.cloudDeliveryType === 'private'
          ? asset.cloudDeliveryType
          : 'upload';
        if (currentType === assetTargetType) {
          succeeded++;
          continue;
        }
        const res = await cloud.setAccessType(cleanRel, assetTargetType, {
          publicId: asset.cloudPublicId,
          currentType,
        });
        await prisma.mediaAsset.update({
          where: { id: asset.id },
          data: {
            cloudDeliveryType: res.deliveryType,
            cloudVersion: res.cloudVersion || asset.cloudVersion,
          },
        });
        await updateOffloadedRedisSet(cleanRel, 'add', res.cloudVersion || asset.cloudVersion, res.deliveryType);
        succeeded++;
      } catch (err: any) {
        failed++;
        if (failedItems.length < 200) {
          failedItems.push({ id: asset.id, path: rawRel, error: err?.message || 'Access lock failed' });
        }
      }
    }

    await prisma.mediaMigrationJob.update({
      where: { id: jobId },
      data: {
        processedFiles: processed,
        succeededFiles: succeeded,
        failedFiles: failed,
        lastCursorId: cursorId,
        errorSummary: (buildJobErrorSummary(failedItems) ?? { failedItems }) as any,
      },
    });
    if (options?.onProgress && totalCount > 0) {
      await options.onProgress(Math.min(100, Math.round((processed / totalCount) * 100)));
    }
    await sleep(delayMs);
  }

  const finalStatus = resolveTerminalJobStatus(succeeded, failed);
  await prisma.mediaMigrationJob.update({
    where: { id: jobId },
    data: {
      status: finalStatus,
      processedFiles: processed,
      succeededFiles: succeeded,
      failedFiles: failed,
      errorSummary: (buildJobErrorSummary(failedItems) ?? null) as any,
      finishedAt: new Date(),
    },
  });
  return { status: finalStatus, processed, succeeded, failed };
}
