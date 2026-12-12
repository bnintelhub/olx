const path = require('path');
const fs = require('fs');

// Load monorepo env files before instantiating PrismaClient
const envCandidates = [
  path.resolve(__dirname, '../../../.env'),
  path.resolve(__dirname, '../../../.env.production'),
  path.resolve(__dirname, '../../../.env.development'),
  path.resolve(__dirname, '../.env'),
  path.resolve(__dirname, '../prisma/.env'),
];

for (const envPath of envCandidates) {
  if (!fs.existsSync(envPath)) continue;
  try {
    const content = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of content.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf('=');
      if (idx > 0) {
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim().replace(/^['"](.*)['"]$/, '$1');
        if (!process.env[key] && val) process.env[key] = val;
      }
    }
  } catch {
    // Ignore unreadable env files
  }
}

const { PrismaClient } = require('@prisma/client');

const CONCURRENT_INDEX_STATEMENTS = [
  'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "media_assets_path_key" ON "media_assets"("path")',
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS "media_assets_storage_idx" ON "media_assets"("storage")',
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS "media_assets_cloud_public_id_idx" ON "media_assets"("cloud_public_id")',
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS "media_assets_last_accessed_at_idx" ON "media_assets"("last_accessed_at")',
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS "media_assets_storage_local_deleted_at_last_accessed_at_idx" ON "media_assets"("storage", "local_deleted_at", "last_accessed_at")',
];

async function run() {
  const prisma = new PrismaClient();
  try {
    for (const sql of CONCURRENT_INDEX_STATEMENTS) {
      await prisma.$executeRawUnsafe(sql);
      console.log(`[db:indexes:media] OK: ${sql}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

run().catch((err) => {
  console.error('[db:indexes:media] Failed:', err.message);
  process.exit(1);
});
