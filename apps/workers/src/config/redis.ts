import Redis from 'ioredis';
import { env } from './env';

let coreClient: Redis | null = null;
let cacheClient: Redis | null = null;

export function getRedisClient(): Redis {
  if (!coreClient) {
    const isTls = env.CORE_REDIS_URL.startsWith('rediss://');
    coreClient = new Redis(env.CORE_REDIS_URL, {
      tls: isTls ? { rejectUnauthorized: false } : undefined,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    });

    coreClient.on('error', (err) => {
      console.warn('[Workers Core Redis] Error:', err.message);
    });
  }

  return coreClient;
}

export function getCacheRedisClient(): Redis {
  if (!cacheClient) {
    const isTls = env.CACHE_REDIS_URL.startsWith('rediss://');
    cacheClient = new Redis(env.CACHE_REDIS_URL, {
      tls: isTls ? { rejectUnauthorized: false } : undefined,
      maxRetriesPerRequest: 2,
      connectTimeout: 2000,
      commandTimeout: 1500,
      enableReadyCheck: false,
    });

    cacheClient.on('error', (err) => {
      console.warn('[Workers Cache Redis] Error:', err.message);
    });
  }

  return cacheClient;
}

export async function closeWorkerRedisClients(): Promise<void> {
  await Promise.allSettled([
    coreClient ? coreClient.quit() : Promise.resolve(),
    cacheClient ? cacheClient.quit() : Promise.resolve(),
  ]);
  coreClient = null;
  cacheClient = null;
}

export const coreRedis = getRedisClient();
export const cacheRedis = getCacheRedisClient();
export const redis = coreRedis;
