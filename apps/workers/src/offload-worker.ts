import './config/env';
import { Worker, Queue, Job } from 'bullmq';
import {
  MEDIA_OFFLOAD_QUEUE_NAME,
  MediaOffloadJobPayload,
  MediaMigrationJobType,
} from '@olx/shared';
import { prisma } from '@olx/database';
import { getRedisBullConnection } from './config/env';
import { closeWorkerRedisClients } from './config/redis';
import {
  evaluateAutoThresholdsWithHysteresis,
  runBackfillDiskAssetsJob,
  runCopyToCloudJob,
  runExportAllOriginalsJob,
  runPurgeLocalColdFilesJob,
  runRestoreToDiskJob,
  runSecureCloudAccessJob,
} from './tasks/media-offload.tasks';

const THRESHOLD_CHECK_INTERVAL_MS = 10 * 60 * 1000;

async function reconcileOrphanedPendingJobs(connection: ReturnType<typeof getRedisBullConnection>) {
  const pendingCutoff = new Date(Date.now() - 8000);
  const staleRunningCutoff = new Date(Date.now() - 60_000);
  const candidateRows = await prisma.mediaMigrationJob.findMany({
    where: {
      OR: [
        { status: 'PENDING', updatedAt: { lt: pendingCutoff } },
        { status: 'RUNNING', updatedAt: { lt: staleRunningCutoff } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: 20,
  });

  if (candidateRows.length === 0) return;

  const queue = new Queue<MediaOffloadJobPayload>(MEDIA_OFFLOAD_QUEUE_NAME, {
    connection,
    skipVersionCheck: true,
  });

  try {
    const existingJobs = await queue.getJobs(['waiting', 'active', 'delayed', 'prioritized']);
    const queuedMigrationIds = new Set(
      existingJobs.map((j) => j.data?.migrationJobId).filter((id): id is string => Boolean(id))
    );

    for (const row of candidateRows) {
      if (queuedMigrationIds.has(row.id)) continue;
      if (row.status === 'RUNNING') {
        await prisma.mediaMigrationJob.update({
          where: { id: row.id },
          data: { status: 'PENDING' },
        });
      }
      await queue.add(
        `offload:${row.jobType}`,
        {
          migrationJobId: row.id,
          jobType: row.jobType as MediaMigrationJobType,
          dryRun: row.dryRun,
          batchSize: row.batchSize,
          delayMs: row.delayMs,
          actorUserId: row.createdBy ?? undefined,
        },
        { jobId: `${row.id}-${Date.now()}` }
      );
      console.log(`[Offload Worker] Reconciled orphaned ${row.status} migration job ${row.id} (${row.jobType}).`);
    }
  } finally {
    await queue.close().catch(() => {});
  }
}

export function startMediaOffloadWorker() {
  const connection = getRedisBullConnection();

  const offloadWorker = new Worker<MediaOffloadJobPayload>(
    MEDIA_OFFLOAD_QUEUE_NAME,
    async (job: Job<MediaOffloadJobPayload>) => {
      const { migrationJobId, jobType, dryRun = false, batchSize = 50, delayMs = 50 } = job.data;
      const onProgress = async (pct: number) => {
        await job.updateProgress(pct).catch(() => {});
      };

      if (jobType === 'BACKFILL') {
        return runBackfillDiskAssetsJob(migrationJobId, { batchSize, delayMs, dryRun, onProgress });
      }
      if (jobType === 'COPY_TO_CLOUD') {
        return runCopyToCloudJob(migrationJobId, { batchSize, delayMs, dryRun, onProgress });
      }
      if (jobType === 'RESTORE_TO_DISK') {
        return runRestoreToDiskJob(migrationJobId, { batchSize, delayMs, dryRun, onProgress });
      }
      if (jobType === 'PURGE_LOCAL') {
        return runPurgeLocalColdFilesJob(migrationJobId, { batchSize, delayMs, dryRun });
      }
      if (jobType === 'EXPORT_ALL') {
        return runExportAllOriginalsJob(migrationJobId, { batchSize });
      }
      if (jobType === 'SECURE_CLOUD_ACCESS') {
        return runSecureCloudAccessJob(migrationJobId, { batchSize, delayMs, dryRun, onProgress });
      }
      throw new Error(`Unsupported migration job type: ${jobType}`);
    },
    {
      connection,
      concurrency: 1,
      skipVersionCheck: true,
      lockDuration: 120_000,
      stalledInterval: 60_000,
    }
  );

  offloadWorker.on('error', (err) => {
    console.warn('[Offload Worker] Redis warning:', err.message);
  });

  // Recover any DB PENDING jobs orphaned if worker restarted or Redis queue restarted
  offloadWorker.once('ready', () => {
    reconcileOrphanedPendingJobs(connection).catch((err) => {
      console.warn('[Offload Worker] Pending job reconciliation skipped:', err?.message || err);
    });
  });

  return offloadWorker;
}

const isEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes('offload-worker');

if (isEntry) {
  console.log('☁️ Starting Low-Priority Isolated Media Offload Worker...');
  const worker = startMediaOffloadWorker();

  const thresholdTimer = setInterval(() => {
    evaluateAutoThresholdsWithHysteresis().catch((err) => {
      console.warn('[Threshold Monitor] Warning:', err.message);
    });
  }, THRESHOLD_CHECK_INTERVAL_MS);

  const shutdown = async (signal: string) => {
    console.log(`\nReceived ${signal}. Stopping offload worker gracefully...`);
    clearInterval(thresholdTimer);
    await worker.close();
    await closeWorkerRedisClients();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
