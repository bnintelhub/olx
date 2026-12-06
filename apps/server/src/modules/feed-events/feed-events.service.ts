import crypto from 'crypto';
import { prisma } from '../../config/prisma';
import { env } from '../../config/env';
import { cacheRedis, isCacheRedisReady } from '../../config/redis';
import {
  dispatchFeedEventsJob,
  FeedInteractionEventPayload,
  isFeedQueueBackpressured,
} from '../../jobs/feed.job';
import { SingleEventInput } from './feed-events.schema';

const DEDUPE_WINDOW_SEC: Record<string, number> = {
  IMPRESSION: 15,
  CLICK: 20,
  VIEW: 30,
  SEARCH: 5,
  CATEGORY_BROWSE: 10,
  WISHLIST: 5,
  CHAT: 5,
};

function shortHash(input: string): string {
  return crypto.createHash('sha1').update(input).digest('base64url').slice(0, 16);
}

export class FeedEventsService {
  /**
   * Validates, deduplicates, and enqueues interaction events asynchronously.
   * Uses a single pipelined Cache Redis round-trip per batch and Core queue backpressure.
   */
  static async ingest(
    authUserId: string | null,
    headerSessionId: string | null,
    items: SingleEventInput[]
  ): Promise<{ accepted: number; duplicates: number }> {
    const candidateEvents: FeedInteractionEventPayload[] = [];
    let duplicates = 0;

    // Validate listingIds in a single batched query if any are present
    const listingIds = Array.from(
      new Set(items.map((i) => i.listingId).filter((id): id is string => Boolean(id)))
    );
    let validListingMap = new Map<string, string>();
    if (listingIds.length > 0) {
      const existingAds = await prisma.ad.findMany({
        where: { id: { in: listingIds }, deletedAt: null },
        select: { id: true, categoryId: true },
      });
      validListingMap = new Map(existingAds.map((a) => [a.id, a.categoryId]));
    }

    const nowIso = new Date().toISOString();
    const batchSeenIds = new Set<string>();
    const batchSeenThrottles = new Set<string>();
    const dedupeSpecs: Array<{ idKey: string; throttleKey?: string; throttleTtl: number }> = [];

    for (const item of items) {
      if (item.listingId && !validListingMap.has(item.listingId)) {
        continue;
      }

      if (batchSeenIds.has(item.eventId)) {
        duplicates++;
        continue;
      }
      batchSeenIds.add(item.eventId);

      const actorKey = authUserId || item.sessionId || headerSessionId || 'anon';
      let throttleKey: string | undefined;
      let throttleTtl = 10;

      if (item.listingId) {
        throttleTtl = DEDUPE_WINDOW_SEC[item.eventType] || 10;
        const rawThrottle = `${actorKey}:${item.eventType}:${item.listingId}`;
        if (batchSeenThrottles.has(rawThrottle)) {
          duplicates++;
          continue;
        }
        batchSeenThrottles.add(rawThrottle);
        throttleKey = `e:t:${shortHash(rawThrottle)}`;
      }

      const resolvedCategoryId =
        item.categoryId ||
        (item.listingId ? validListingMap.get(item.listingId) || null : null);

      dedupeSpecs.push({
        idKey: `e:i:${shortHash(item.eventId)}`,
        throttleKey,
        throttleTtl,
      });

      candidateEvents.push({
        eventId: item.eventId,
        userId: authUserId,
        sessionId: item.sessionId || headerSessionId || null,
        listingId: item.listingId || null,
        categoryId: resolvedCategoryId,
        eventType: item.eventType,
        feedPosition: item.feedPosition,
        feedVersion: item.feedVersion || 'v1',
        metadata: item.metadata ? sanitizeMetadata(item.metadata) : undefined,
        occurredAt: nowIso,
      });
    }

    let validEvents = candidateEvents;
    const dedupeTtl = Math.max(30, env.FEED_EVENT_DEDUPE_TTL_SEC || 180);

    // Single pipelined dedupe + throttle check on evictable Cache Redis (DB unique constraint is long-tail backstop)
    if (candidateEvents.length > 0 && isCacheRedisReady()) {
      try {
        const pipeline = cacheRedis.pipeline();
        const opMap: Array<{ idx: number; hasThrottle: boolean }> = [];

        dedupeSpecs.forEach((spec, idx) => {
          pipeline.set(spec.idKey, '1', 'EX', dedupeTtl, 'NX');
          if (spec.throttleKey) {
            pipeline.set(spec.throttleKey, '1', 'EX', spec.throttleTtl, 'NX');
            opMap.push({ idx, hasThrottle: true });
          } else {
            opMap.push({ idx, hasThrottle: false });
          }
        });

        const replies = await pipeline.exec();
        if (replies) {
          const filtered: FeedInteractionEventPayload[] = [];
          let cursor = 0;

          for (const entry of opMap) {
            const idReply = replies[cursor++];
            const throttleReply = entry.hasThrottle ? replies[cursor++] : null;
            const idOk = !idReply?.[0] && Boolean(idReply?.[1]);
            const throttleOk = !entry.hasThrottle || (!throttleReply?.[0] && Boolean(throttleReply?.[1]));

            if (idOk && throttleOk) {
              filtered.push(candidateEvents[entry.idx]);
            } else {
              duplicates++;
            }
          }
          validEvents = filtered;
        }
      } catch {
        // Graceful degradation: proceed with batch-deduped events; DB unique eventId guards duplicates
      }
    }

    if (validEvents.length > 0) {
      const backpressured = await isFeedQueueBackpressured();
      // Under extreme burst pressure, shed low-priority IMPRESSION writes to protect Core Redis noeviction headroom
      const eventsToPersist = backpressured
        ? validEvents.filter((e) => e.eventType !== 'IMPRESSION')
        : validEvents;

      if (eventsToPersist.length > 0) {
        try {
          if (backpressured) {
            throw new Error('Feed queue backpressured');
          }
          await dispatchFeedEventsJob(eventsToPersist);
        } catch {
          await prisma.userInteraction
            .createMany({
              data: eventsToPersist.map((e) => ({
                eventId: e.eventId,
                userId: e.userId,
                sessionId: e.sessionId,
                listingId: e.listingId,
                categoryId: e.categoryId,
                eventType: e.eventType,
                metadata: e.metadata as any,
              })),
              skipDuplicates: true,
            })
            .catch(() => {});
        }
      }
    }

    return { accepted: validEvents.length, duplicates };
  }
}

function sanitizeMetadata(meta: Record<string, unknown>): Record<string, unknown> {
  const json = JSON.stringify(meta);
  if (json.length <= 1024) return meta;
  return { truncated: true };
}
