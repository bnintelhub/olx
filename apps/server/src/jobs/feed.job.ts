import { Queue } from 'bullmq';
import { getRedisBullConnection } from '../config/redis';

export type FeedEventType =
  | 'IMPRESSION'
  | 'CLICK'
  | 'VIEW'
  | 'SEARCH'
  | 'CATEGORY_BROWSE'
  | 'WISHLIST'
  | 'CHAT';

export interface FeedInteractionEventPayload {
  eventId: string;
  userId: string | null;
  sessionId: string | null;
  listingId?: string | null;
  categoryId?: string | null;
  eventType: FeedEventType;
  feedPosition?: number;
  feedVersion?: string;
  metadata?: Record<string, any>;
  occurredAt: string;
}

export type FeedJobData =
  | {
      type: 'TRACK_EVENTS';
      events: FeedInteractionEventPayload[];
    }
  | {
      type: 'REFRESH_USER_CANDIDATES';
      userId: string;
    };

const connection = getRedisBullConnection();
const FEED_QUEUE_MAX_WAITING = Math.max(1000, Number(process.env.FEED_QUEUE_MAX_WAITING) || 25000);
const DEPTH_CHECK_INTERVAL_MS = 2000;

let cachedWaitingCount = 0;
let lastDepthCheckAt = 0;

export const feedEventsQueue = new Queue<FeedJobData>('feed-events', {
  connection,
  skipVersionCheck: true,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
    removeOnComplete: {
      count: 500,
      age: 3600,
    },
    removeOnFail: {
      count: 1000,
      age: 24 * 3600,
    },
  },
});

feedEventsQueue.on('error', (err) => {
  console.warn('[BullMQ Feed Queue] Redis connection warning:', err.message);
});

/** Samples waiting depth every 2s so burst shedding protects Core Redis without adding per-request RTT. */
export async function isFeedQueueBackpressured(): Promise<boolean> {
  const now = Date.now();
  if (now - lastDepthCheckAt >= DEPTH_CHECK_INTERVAL_MS) {
    lastDepthCheckAt = now;
    try {
      cachedWaitingCount = await feedEventsQueue.getWaitingCount();
    } catch {
      // Keep last known count on transient Redis errors
    }
  }
  return cachedWaitingCount >= FEED_QUEUE_MAX_WAITING;
}

export async function dispatchFeedEventsJob(events: FeedInteractionEventPayload[]): Promise<string | null> {
  if (!events.length) return null;
  const dedupeKey = events.length === 1 ? `evt_${events[0].eventId}` : undefined;
  const job = await feedEventsQueue.add(
    'track-events',
    { type: 'TRACK_EVENTS', events },
    dedupeKey ? { jobId: dedupeKey } : undefined
  );
  return job.id || null;
}

export async function dispatchFeedCandidateRefreshJob(userId: string): Promise<string | null> {
  if (!userId) return null;
  // Coalesce concurrent refresh requests per user via deterministic jobId
  const job = await feedEventsQueue.add(
    'refresh-candidates',
    { type: 'REFRESH_USER_CANDIDATES', userId },
    { jobId: `refresh_${userId}` }
  );
  return job.id || null;
}
