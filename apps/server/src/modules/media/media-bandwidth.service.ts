import { coreRedis } from '../../config/redis';

const LOCAL_BYTES_REDIS_KEY = 'media:bandwidth:local:bytes';
const LOCAL_REQUESTS_REDIS_KEY = 'media:bandwidth:local:requests';
const NGINX_BYTES_REDIS_KEY = 'media:bandwidth:nginx:bytes';
const NGINX_REQUESTS_REDIS_KEY = 'media:bandwidth:nginx:requests';

const FLUSH_INTERVAL_MS = 5000;
const FLUSH_THRESHOLD_REQUESTS = 20;

let unflushedBytes = 0;
let unflushedRequests = 0;
let lastFlushAt = 0;
let flushingPromise: Promise<void> | null = null;

function isRedisReady(): boolean {
  return coreRedis.status === 'ready' || coreRedis.status === 'connect';
}

export function formatBandwidthBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export class MediaBandwidthService {
  /**
   * Zero-DB, non-blocking counter invoked from Fastify `/media` onResponse hook.
   */
  static recordLocalBytesServed(bytes: number): void {
    if (!Number.isFinite(bytes) || bytes <= 0) return;

    unflushedBytes += Math.round(bytes);
    unflushedRequests += 1;

    const now = Date.now();
    if (unflushedRequests >= FLUSH_THRESHOLD_REQUESTS || now - lastFlushAt >= FLUSH_INTERVAL_MS) {
      void this.flush().catch(() => {});
    }
  }

  static async flush(): Promise<void> {
    if (flushingPromise) return flushingPromise;
    if (unflushedBytes <= 0 && unflushedRequests <= 0) return;
    if (!isRedisReady()) return;

    const deltaBytes = unflushedBytes;
    const deltaRequests = unflushedRequests;
    unflushedBytes = 0;
    unflushedRequests = 0;
    lastFlushAt = Date.now();

    flushingPromise = (async () => {
      try {
        const pipeline = coreRedis.pipeline();
        if (deltaBytes > 0) pipeline.incrby(LOCAL_BYTES_REDIS_KEY, deltaBytes);
        if (deltaRequests > 0) pipeline.incrby(LOCAL_REQUESTS_REDIS_KEY, deltaRequests);
        await pipeline.exec();
      } catch {
        // Restore pending counters if Redis write fails transiently
        unflushedBytes += deltaBytes;
        unflushedRequests += deltaRequests;
      } finally {
        flushingPromise = null;
      }
    })();

    return flushingPromise;
  }

  static async getLocalBandwidthStats(): Promise<{
    bandwidthBytes: number;
    bandwidthFormatted: string;
    requests: number;
    fastifyBytes: number;
    nginxEdgeBytes: number;
    source: 'redis+memory' | 'memory_only';
  }> {
    await this.flush();

    let redisFastifyBytes = 0;
    let redisFastifyRequests = 0;
    let nginxEdgeBytes = 0;
    let nginxRequests = 0;
    let usedRedis = false;

    if (isRedisReady()) {
      try {
        const [b, r, nb, nr] = await coreRedis.mget(
          LOCAL_BYTES_REDIS_KEY,
          LOCAL_REQUESTS_REDIS_KEY,
          NGINX_BYTES_REDIS_KEY,
          NGINX_REQUESTS_REDIS_KEY
        );
        redisFastifyBytes = Number(b || 0) || 0;
        redisFastifyRequests = Number(r || 0) || 0;
        nginxEdgeBytes = Number(nb || 0) || 0;
        nginxRequests = Number(nr || 0) || 0;
        usedRedis = true;
      } catch {
        // Fall back to unflushed in-memory counters when Redis read fails
      }
    }

    const fastifyBytes = redisFastifyBytes + unflushedBytes;
    const totalBytes = fastifyBytes + nginxEdgeBytes;
    const totalRequests = redisFastifyRequests + nginxRequests + unflushedRequests;

    return {
      bandwidthBytes: totalBytes,
      bandwidthFormatted: formatBandwidthBytes(totalBytes),
      requests: totalRequests,
      fastifyBytes,
      nginxEdgeBytes,
      source: usedRedis ? 'redis+memory' : 'memory_only',
    };
  }
}
