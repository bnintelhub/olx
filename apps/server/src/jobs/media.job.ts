import { Queue, QueueEvents, Job } from 'bullmq';
import {
  MediaResource,
  MEDIA_OFFLOAD_QUEUE_NAME,
  MediaOffloadJobPayload,
} from '@olx/shared';
import { getRedisBullConnection, isRedisHealthy } from '../config/redis';

export interface MediaProcessJobData {
  mediaId: string;
  tempPath: string;
  userId: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  baseUrl?: string;
  resource?: MediaResource;
  resourceId?: string;
  mediaType?: string;
}

export interface MediaJobResult {
  status: 'READY' | 'FAILED';
  width: number | null;
  height: number | null;
  storageKey: string;
  thumbKey?: string;
}

export interface MediaDeadLetterJobData extends MediaProcessJobData {
  originalJobId?: string;
  error: string;
  stack?: string;
  attemptsMade: number;
  failedAt: string;
}

const connection = getRedisBullConnection();

// Primary Media Processing Queue with exponential retry policy
export const mediaQueue = new Queue<MediaProcessJobData>('media-process', {
  connection,
  skipVersionCheck: true,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000, // 2s, 4s, 8s backoff
    },
    removeOnComplete: {
      count: 1000,
      age: 24 * 3600, // Keep completed job telemetry for 24h
    },
    removeOnFail: {
      count: 2000,
      age: 7 * 24 * 3600,
    },
  },
});

mediaQueue.on('error', (err) => {
  console.warn('[BullMQ Media Queue] Redis connection warning:', err.message);
});

// Dead Letter Queue (DLQ) for poisoned or exhausted media jobs
export const mediaDeadLetterQueue = new Queue<MediaDeadLetterJobData>('media-dead-letter', {
  connection,
  skipVersionCheck: true,
  defaultJobOptions: {
    removeOnComplete: { count: 2000, age: 30 * 24 * 3600 },
    removeOnFail: { count: 2000, age: 30 * 24 * 3600 },
  },
});

mediaDeadLetterQueue.on('error', (err) => {
  console.warn('[BullMQ Media DLQ] Redis connection warning:', err.message);
});

let mediaQueueEvents: QueueEvents | null = null;

function getMediaQueueEvents(): QueueEvents {
  if (!mediaQueueEvents) {
    mediaQueueEvents = new QueueEvents('media-process', {
      connection,
      skipVersionCheck: true,
    });
    mediaQueueEvents.on('error', (err) => {
      console.warn('[BullMQ Media QueueEvents] Redis connection warning:', err.message);
    });
  }
  return mediaQueueEvents;
}

// Non-blocking fire-and-forget enqueue
export async function queueMediaProcessingJob(data: MediaProcessJobData) {
  return mediaQueue.add('process-image', data, {
    jobId: data.mediaId,
  });
}

// Low-priority background offload queue processed by the dedicated offload worker
export const mediaOffloadQueue = new Queue<MediaOffloadJobPayload>(MEDIA_OFFLOAD_QUEUE_NAME, {
  connection,
  skipVersionCheck: true,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { count: 200, age: 7 * 24 * 3600 },
    removeOnFail: { count: 200, age: 14 * 24 * 3600 },
  },
});

mediaOffloadQueue.on('error', (err) => {
  console.warn('[BullMQ Media Offload Queue] Redis connection warning:', err.message);
});

export async function queueMediaOffloadJob(data: MediaOffloadJobPayload) {
  return mediaOffloadQueue.add(`offload:${data.jobType}`, data, {
    jobId: `${data.migrationJobId}-${Date.now()}`,
  });
}

// Waits cleanly within a bounded deadline so listing images serve processed/watermarked bytes immediately
export async function waitForMediaJob(
  job: Job<MediaProcessJobData> | null | undefined,
  timeoutMs = 8000
): Promise<MediaJobResult | null> {
  if (!job || !(await isRedisHealthy())) {
    return null;
  }

  let timer: NodeJS.Timeout | null = null;
  try {
    const events = getMediaQueueEvents();
    const completionPromise = (async () => {
      await events.waitUntilReady();
      const result = await job.waitUntilFinished(events, timeoutMs);
      return result && typeof result === 'object' ? (result as MediaJobResult) : null;
    })();

    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });

    return await Promise.race([completionPromise, timeoutPromise]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function closeMediaQueues(): Promise<void> {
  await Promise.allSettled([
    mediaQueueEvents ? mediaQueueEvents.close() : Promise.resolve(),
    mediaQueue.close(),
    mediaDeadLetterQueue.close(),
    mediaOffloadQueue.close(),
  ]);
  mediaQueueEvents = null;
}


