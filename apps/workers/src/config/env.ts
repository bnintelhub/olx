import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { resolveMediaRoot } from '@olx/shared';

// Load environment variables from root environment files (.env.production / .env.development / .env)
const isProd = process.env.NODE_ENV === 'production';
const envFileNames = [
  ...(isProd ? ['.env.production', 'env.production'] : ['.env.development', 'env.development']),
  '.env',
  '.env.production',
  '.env.development',
  '.env.local',
];

const candidateDirs = [
  process.cwd(),
  path.resolve(process.cwd(), '..'),
  path.resolve(process.cwd(), '../..'),
  path.resolve(__dirname, '../../..'),
  path.resolve(__dirname, '../../../..'),
];

for (const dir of candidateDirs) {
  for (const envName of envFileNames) {
    const fullPath = path.join(dir, envName);
    if (fs.existsSync(fullPath)) {
      dotenv.config({ path: fullPath });
    }
  }
}
dotenv.config();

function sanitizeRedisUrl(raw: string | undefined, fallback: string): string {
  return (raw || fallback)
    .trim()
    .replace(/^(REDIS_CORE_URL|REDIS_CACHE_URL|CORE_REDIS_URL|CACHE_REDIS_URL|REDIS_URL)\s*=\s*/i, '')
    .replace(/^['"]|['"]$/g, '')
    .trim();
}

const rawRedisUrl = sanitizeRedisUrl(process.env.REDIS_URL, 'redis://127.0.0.1:6379');
const rawCoreRedisUrl = sanitizeRedisUrl(
  process.env.REDIS_CORE_URL || process.env.CORE_REDIS_URL,
  rawRedisUrl
);
const rawCacheRedisUrl = sanitizeRedisUrl(
  process.env.REDIS_CACHE_URL || process.env.CACHE_REDIS_URL,
  rawCoreRedisUrl
);

export const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  REDIS_URL: rawRedisUrl,
  CORE_REDIS_URL: rawCoreRedisUrl,
  CACHE_REDIS_URL: rawCacheRedisUrl,
  MEDIA_ROOT: resolveMediaRoot(process.env.MEDIA_ROOT),
};

export function getRedisBullConnection() {
  try {
    const parsed = new URL(env.CORE_REDIS_URL);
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
