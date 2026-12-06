import Redis, { RedisOptions } from 'ioredis';
import { env } from './env';

export const CORE_REDIS_URL = env.REDIS_CORE_URL || env.CORE_REDIS_URL || env.REDIS_URL;
export const CACHE_REDIS_URL = env.REDIS_CACHE_URL || env.CACHE_REDIS_URL || CORE_REDIS_URL;

interface ManagedRedisClient {
  client: Redis;
  isConnected: () => boolean;
}

function buildClientOptions(url: string, overrides: Partial<RedisOptions> = {}): RedisOptions {
  const isTls = url.startsWith('rediss://');
  const isProd = env.NODE_ENV === 'production';

  return {
    tls: isTls ? { rejectUnauthorized: false } : undefined,
    maxRetriesPerRequest: 3,
    retryStrategy(times) {
      if (!isProd && times > 5) {
        return null;
      }
      return Math.min(times * 200, 3000);
    },
    lazyConnect: true,
    keepAlive: 10000,
    enableReadyCheck: false,
    ...overrides,
  };
}

function createManagedRedis(
  url: string,
  label: string,
  overrides: Partial<RedisOptions> = {}
): ManagedRedisClient {
  let connected = false;
  const client = new Redis(url, buildClientOptions(url, overrides));

  client.on('connect', () => {
    connected = true;
    console.log(`${label} connected successfully`);
  });

  client.on('ready', () => {
    connected = true;
  });

  client.on('error', (err) => {
    connected = false;
    console.warn(`${label} error (falling back gracefully):`, err.message);
  });

  client.on('close', () => {
    connected = false;
  });

  return {
    client,
    isConnected: () => connected || client.status === 'ready' || client.status === 'connect',
  };
}

const managedCore = createManagedRedis(CORE_REDIS_URL, 'Core Redis');
// Fail fast on disposable cache reads/writes so cache stalls never block API requests
const managedCache = createManagedRedis(CACHE_REDIS_URL, 'Cache Redis', {
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
  commandTimeout: 750,
});

export const coreRedis = managedCore.client;
export const cacheRedis = managedCache.client;
// Keep `redis` pointing to Core Redis so BullMQ, Socket.IO, Rate Limiting, and Chat stay on noeviction
export const redis = coreRedis;

export function isCacheRedisReady(): boolean {
  return managedCache.isConnected();
}

export async function initRedis(): Promise<void> {
  const results = await Promise.allSettled([
    coreRedis.connect(),
    cacheRedis === coreRedis ? Promise.resolve() : cacheRedis.connect(),
  ]);

  if (results[0].status === 'rejected') {
    console.warn('Could not establish initial Core Redis connection:', results[0].reason?.message);
  }
  if (results[1].status === 'rejected') {
    console.warn('Could not establish initial Cache Redis connection:', results[1].reason?.message);
  }
}

export function closeRedis(): void {
  coreRedis.disconnect();
  cacheRedis.disconnect();
}

async function pingManaged(managed: ManagedRedisClient): Promise<boolean> {
  if (!managed.isConnected()) return false;
  try {
    return (await managed.client.ping()) === 'PONG';
  } catch {
    return false;
  }
}

export async function isRedisHealthy(): Promise<boolean> {
  return pingManaged(managedCore);
}

export async function isCacheRedisHealthy(): Promise<boolean> {
  return pingManaged(managedCache);
}

async function getJsonValue<T>(managed: ManagedRedisClient, key: string): Promise<T | null> {
  if (!managed.isConnected()) return null;
  try {
    const data = await managed.client.get(key);
    return data ? (JSON.parse(data) as T) : null;
  } catch {
    return null;
  }
}

async function setJsonValue(
  managed: ManagedRedisClient,
  key: string,
  value: unknown,
  ttlSeconds?: number
): Promise<void> {
  if (!managed.isConnected()) return;
  try {
    const serialized = JSON.stringify(value);
    if (ttlSeconds && ttlSeconds > 0) {
      await managed.client.set(key, serialized, 'EX', ttlSeconds);
    } else {
      await managed.client.set(key, serialized);
    }
  } catch {
    // Ignore write failures so callers can fall back to DB cleanly
  }
}

async function delJsonKeys(managed: ManagedRedisClient, ...keys: string[]): Promise<void> {
  if (!managed.isConnected() || keys.length === 0) return;
  try {
    await managed.client.del(...keys);
  } catch {
    // Ignore delete failures
  }
}

// Critical persistent/non-evictable state helpers (sessions, suspension blacklists, OTP cooldowns)
export async function getCoreState<T>(key: string): Promise<T | null> {
  return getJsonValue<T>(managedCore, key);
}

export async function setCoreState(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
  return setJsonValue(managedCore, key, value, ttlSeconds);
}

export async function delCoreState(...keys: string[]): Promise<void> {
  return delJsonKeys(managedCore, ...keys);
}

// Disposable evictable cache helpers (search, feeds, listings, categories, user profile read cache)
export async function getCache<T>(key: string): Promise<T | null> {
  return getJsonValue<T>(managedCache, key);
}

export async function setCache(key: string, value: unknown, ttlSeconds = 300): Promise<void> {
  return setJsonValue(managedCache, key, value, ttlSeconds);
}

export async function delCache(...keys: string[]): Promise<void> {
  return delJsonKeys(managedCache, ...keys);
}

export function getRedisBullConnection() {
  try {
    let rawUrl = (CORE_REDIS_URL || '').trim();
    rawUrl = rawUrl.replace(/^(REDIS_CORE_URL|CORE_REDIS_URL|REDIS_URL)\s*=\s*/i, '').replace(/^['"]|['"]$/g, '');
    const parsed = new URL(rawUrl);
    const isTls = parsed.protocol === 'rediss:';

    return {
      host: parsed.hostname || '127.0.0.1',
      port: parsed.port ? Number(parsed.port) : 6379,
      password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
      username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
      tls: isTls ? { rejectUnauthorized: false } : undefined,
      maxRetriesPerRequest: null,
      keepAlive: 10000,
      enableReadyCheck: false,
    };
  } catch {
    return {
      host: '127.0.0.1',
      port: 6379,
      maxRetriesPerRequest: null,
    };
  }
}
