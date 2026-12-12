import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { FastifyInstance } from 'fastify';
import {
  DiskDriver,
  EncryptionService,
  sanitizeSvgBuffer,
  sanitizeUploadFilename,
  sniffUploadMediaBytes,
} from '@olx/shared';

// Mock sharp before importing worker offload tasks so worker jobs run cleanly in server unit test suite
vi.mock('sharp', () => {
  const mockFactory = () => ({
    metadata: async () => ({ width: 1200, height: 800 }),
    rotate: function () { return this; },
    resize: function () { return this; },
    webp: function () { return this; },
    avif: function () { return this; },
    toFile: async (outPath: string) => {
      await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
      await fs.promises.writeFile(outPath, Buffer.from('RIFFxxxxWEBPVP8 mock-preset'));
    },
  });
  return { default: mockFactory };
});

vi.mock('../../../workers/src/config/redis', () => ({
  coreRedis: {
    status: 'end',
    get: async () => null,
    sadd: async () => 1,
    srem: async () => 1,
    hset: async () => 1,
    hdel: async () => 1,
  },
  closeWorkerRedisClients: async () => {},
}));

import { prisma } from '../../src/config/prisma';
import * as redisConfig from '../../src/config/redis';
import { buildApp } from '../../src/app';
import { MediaSettingsService } from '../../src/modules/media/media-settings.service';
import { OffloadedPathsCacheService } from '../../src/modules/media/offloaded-paths-cache.service';
import { MediaCanaryService } from '../../src/modules/media/media-canary.service';
import { MediaWebhookService } from '../../src/modules/media/media-webhook.service';
import { MediaOffloadService } from '../../src/modules/media/media-offload.service';
import { resolveMediaAssetUrl } from '../../src/modules/media/storage/asset-url.helper';
import { StorageManager } from '../../src/modules/media/storage/storage.manager';
import {
  probeCloudinarySamples,
  writeKillSwitchCanaryFile,
} from '../../../../infrastructure/scripts/cloudinary-health-check.mjs';
import {
  evaluateAutoThresholdsWithHysteresis,
  runBackfillDiskAssetsJob,
  runCopyToCloudJob,
  runPurgeLocalColdFilesJob,
  runRestoreToDiskJob,
  syncLastAccessedFromNginxLogs,
} from '../../../workers/src/tasks/media-offload.tasks';

const TEST_MASTER_KEY = `v1:${crypto.createHash('sha256').update('pipeline-test-master-key').digest('hex')}`;
const WEBHOOK_API_SECRET = 'cloudinary_webhook_secret_12345';

describe('Steps 5–12: Media Upload Security, Fallback Redirect, Canary, Webhook & Hysteresis', () => {
  let tempMediaRoot: string;
  let tempStageDir: string;
  let originalMediaRoot: string | undefined;
  let originalStageDir: string | undefined;
  let originalMasterKey: string | undefined;
  let originalInternalToken: string | undefined;
  let app: FastifyInstance;
  let adminToken: string;
  let moderatorToken: string;
  let settingsRow: any;

  beforeAll(async () => {
    tempMediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-media-pipeline-'));
    tempStageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-nginx-stage-'));
    originalMediaRoot = process.env.MEDIA_ROOT;
    originalStageDir = process.env.MEDIA_NGINX_STAGE_DIR;
    originalMasterKey = process.env.MEDIA_MASTER_KEY;
    originalInternalToken = process.env.MEDIA_INTERNAL_HEALTH_TOKEN;

    process.env.MEDIA_ROOT = tempMediaRoot;
    process.env.MEDIA_NGINX_STAGE_DIR = tempStageDir;
    process.env.MEDIA_MASTER_KEY = TEST_MASTER_KEY;
    process.env.MEDIA_INTERNAL_HEALTH_TOKEN = 'internal-probe-token-999';

    app = await buildApp();
    await app.ready();

    adminToken = app.jwt.sign({ userId: 'usr_super_admin', role: 'SUPER_ADMIN' });
    moderatorToken = app.jwt.sign({ userId: 'usr_mod', role: 'MODERATOR' });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (originalMediaRoot === undefined) delete process.env.MEDIA_ROOT;
    else process.env.MEDIA_ROOT = originalMediaRoot;
    if (originalStageDir === undefined) delete process.env.MEDIA_NGINX_STAGE_DIR;
    else process.env.MEDIA_NGINX_STAGE_DIR = originalStageDir;
    if (originalMasterKey === undefined) delete process.env.MEDIA_MASTER_KEY;
    else process.env.MEDIA_MASTER_KEY = originalMasterKey;
    if (originalInternalToken === undefined) delete process.env.MEDIA_INTERNAL_HEALTH_TOKEN;
    else process.env.MEDIA_INTERNAL_HEALTH_TOKEN = originalInternalToken;

    await fs.promises.rm(tempMediaRoot, { recursive: true, force: true }).catch(() => {});
    await fs.promises.rm(tempStageDir, { recursive: true, force: true }).catch(() => {});
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    MediaSettingsService.invalidateCache();
    OffloadedPathsCacheService.resetForTests();
    MediaCanaryService.resetBrowserErrorsForTests();

    const enc = new EncryptionService({ masterKey: TEST_MASTER_KEY });
    const encryptedKey = enc.encrypt('112233445566778', 'media_settings:default:api_key');
    const encryptedSecret = enc.encrypt(WEBHOOK_API_SECRET, 'media_settings:default:api_secret');

    settingsRow = {
      id: 'default',
      storageMode: 'disk',
      servingMode: 'auto',
      canaryPercent: 10,
      teamOnlyServing: false,
      autoThresholdsEnabled: true,
      diskWarnPercent: 80,
      diskOffloadNewPercent: 90,
      diskResumePercent: 70,
      diskEmergencyMigratePercent: 95,
      localDeleteGraceDays: 7,
      localDiskCapBytes: BigInt(5 * 1024 * 1024 * 1024),
      cloudName: 'bharat-demo-cloud',
      encryptedApiKey: encryptedKey.ciphertext,
      encryptedApiSecret: encryptedSecret.ciphertext,
      credentialKeyVersion: 'v1',
      credentialsConfigured: true,
      lastConnectionTestAt: new Date(),
      lastConnectionTestOk: true,
      optimizationFormat: 'auto',
      optimizationQuality: 80,
      smartCompression: true,
      maxResizeWidth: 1920,
      maxResizeHeight: 1920,
      teamIpAllowlist: ['203.0.113.5'],
      hysteresisCloudActive: false,
      cloudinaryHealthy: true,
      lastHealthCheckAt: null,
      lastHealthError: null,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    vi.spyOn(redisConfig, 'getCoreState').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'getCache').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'setCache').mockResolvedValue(undefined);
    vi.spyOn(redisConfig, 'isRedisHealthy').mockResolvedValue(false);

    vi.spyOn(prisma.user, 'findUnique').mockImplementation((async (args: any) => {
      if (args?.where?.id === 'usr_super_admin') {
        return { id: 'usr_super_admin', role: 'SUPER_ADMIN', status: 'ACTIVE', capabilities: [] } as any;
      }
      if (args?.where?.id === 'usr_mod') {
        return { id: 'usr_mod', role: 'MODERATOR', status: 'ACTIVE', capabilities: [] } as any;
      }
      return null;
    }) as any);

    vi.spyOn(prisma.mediaSettings, 'findUnique').mockImplementation((async () => settingsRow) as any);
    vi.spyOn(prisma.mediaSettings, 'findFirst').mockImplementation((async () => settingsRow) as any);
    vi.spyOn(prisma.mediaSettings, 'upsert').mockImplementation((async (args: any) => {
      settingsRow = { ...settingsRow, ...(args?.update || args?.create), updatedAt: new Date() };
      return settingsRow;
    }) as any);
    vi.spyOn(prisma.mediaSettings, 'update').mockImplementation((async (args: any) => {
      settingsRow = { ...settingsRow, ...(args?.data || {}), updatedAt: new Date() };
      return settingsRow;
    }) as any);
    vi.spyOn(prisma.mediaAuditLog, 'create').mockImplementation((async (args: any) => args.data) as any);
  });

  it('Step 6: sanitizes upload filenames, sniffs magic bytes, and strips SVG XSS vectors', () => {
    expect(sanitizeUploadFilename('../../etc/passwd\x00.jpg')).toBe('passwd.jpg');
    expect(sanitizeUploadFilename('my photo (final!).png')).toBe('my-photo-final.png');

    // Forged executable disguised with .jpg extension must return null or fail magic byte sniffing
    const fakeExe = Buffer.from('MZ\x90\x00This is not an image at all');
    expect(sniffUploadMediaBytes(fakeExe)).toBeNull();

    const realJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const realWebp = Buffer.from('RIFF\x00\x00\x00\x00WEBP');
    expect(sniffUploadMediaBytes(realJpeg)?.mime).toBe('image/jpeg');
    expect(sniffUploadMediaBytes(realWebp)?.mime).toBe('image/webp');

    const maliciousSvg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>fetch("http://evil")</script><foreignObject><div>x</div></foreignObject><a xlink:href="javascript:alert(2)"><rect width="10" height="10"/></a></svg>'
    );
    const cleaned = sanitizeSvgBuffer(maliciousSvg).toString('utf8');
    expect(cleaned).not.toContain('<script');
    expect(cleaned).not.toContain('onload=');
    expect(cleaned).not.toContain('foreignObject');
    expect(cleaned).not.toContain('javascript:');
    expect(cleaned).toContain('<svg');
  });

  it('Step 6 & 10: preserves /media URL stability across storage transitions and formats named cloud presets with cloudVersion', () => {
    const asset = {
      path: 'ads/ad_99/front.webp',
      storage: 'both',
      cloudPublicId: 'ads/ad_99/front',
      cloudVersion: 'v17777',
    };

    // Serving on disk or auto keeps /media/<relative-path> untouched
    expect(
      resolveMediaAssetUrl(asset, {
        settings: { ...settingsRow, servingMode: 'disk' },
      })
    ).toBe('/media/ads/ad_99/front.webp');

    expect(
      resolveMediaAssetUrl(asset, {
        preset: 'thumb',
        settings: { ...settingsRow, servingMode: 'disk' },
      })
    ).toBe('/media/ads/ad_99/presets/thumb.webp');

    // Default website proxy mode never exposes res.cloudinary.com even when servingMode = 'cloudinary'
    expect(
      resolveMediaAssetUrl(asset, {
        preset: 'hero',
        settings: { ...settingsRow, servingMode: 'cloudinary', proxyThroughWebsite: true },
      })
    ).toBe('/media/ads/ad_99/front.webp?preset=hero');

    // When website proxy is explicitly disabled, formats named preset + version cache buster
    expect(
      resolveMediaAssetUrl(asset, {
        preset: 'hero',
        settings: { ...settingsRow, servingMode: 'cloudinary', proxyThroughWebsite: false },
      })
    ).toBe(
      'https://res.cloudinary.com/bharat-demo-cloud/image/upload/w_1600,h_900,c_limit,f_auto,q_80/v17777/ads/ad_99/front.webp'
    );
  });

  it('Step 1, 6, 12: serves legacy untracked disk files directly and redirects offloaded files 302 with ZERO DB queries on hot path', async () => {
    const legacyDir = path.join(tempMediaRoot, 'legacy');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'old-flyer.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]));

    const mediaFindSpy = vi.spyOn(prisma.mediaAsset, 'findFirst');
    const mediaFindUniqueSpy = vi.spyOn(prisma.mediaAsset, 'findUnique');

    // 1. Legacy file with no DB row serves 200 without hitting DB
    const legacyRes = await app.inject({ method: 'GET', url: '/media/legacy/old-flyer.jpg' });
    expect(legacyRes.statusCode).toBe(200);
    expect(legacyRes.headers['cache-control']).toBe('public, max-age=2592000, immutable');

    // 2. When website proxy is disabled, missing local file redirects 302 with zero DB hits
    settingsRow.proxyThroughWebsite = false;
    MediaSettingsService.invalidateCache();
    OffloadedPathsCacheService.seedInMemory([{ path: 'ads/ad_cloud/img.webp', version: 'v444' }]);

    const redirectRes = await app.inject({ method: 'GET', url: '/media/ads/ad_cloud/img.webp' });
    expect(redirectRes.statusCode).toBe(302);
    expect(redirectRes.headers['cache-control']).toBe('public, max-age=3600');
    expect(redirectRes.headers['location']).toBe(
      'https://res.cloudinary.com/bharat-demo-cloud/image/upload/v444/ads/ad_cloud/img.webp'
    );
    expect(mediaFindSpy).not.toHaveBeenCalled();
    expect(mediaFindUniqueSpy).not.toHaveBeenCalled();

    // 3. Circuit breaker when Cloudinary is DOWN stops redirecting and falls back to 404
    settingsRow.cloudinaryHealthy = false;
    MediaSettingsService.invalidateCache();
    const downRes = await app.inject({ method: 'GET', url: '/media/ads/ad_cloud/img.webp' });
    expect(downRes.statusCode).toBe(404);
  });

  it('Step 8: auto-trips kill switch on browser error threshold, health probe failure, and internal rollback webhook', async () => {
    vi.spyOn(prisma.mediaAsset, 'findMany').mockResolvedValue([]);

    // Trigger 10 browser error reports -> automatic kill switch
    for (let i = 1; i <= 9; i++) {
      const r = await MediaCanaryService.recordBrowserErrorBeacon({ path: `ads/err/${i}.webp`, status: 503 });
      expect(r.rolledBack).toBe(false);
    }
    const tenth = await MediaCanaryService.recordBrowserErrorBeacon({ path: 'ads/err/10.webp', status: 503 });
    expect(tenth.rolledBack).toBe(true);
    expect(settingsRow.servingMode).toBe('disk');
    expect(settingsRow.canaryPercent).toBe(0);
    expect(settingsRow.cloudinaryHealthy).toBe(false);

    const canaryConf = fs.readFileSync(path.join(tempStageDir, 'canary.conf'), 'utf8');
    expect(canaryConf).toContain('* "disk";');
    expect(fs.existsSync(path.join(tempStageDir, 'reload.signal'))).toBe(true);

    // External health probe script check + kill switch file generator
    const probeReport = await probeCloudinarySamples(
      ['https://res.cloudinary.com/demo/a.webp', 'https://res.cloudinary.com/demo/b.webp'],
      {
        fetchImpl: async () => ({ ok: false, status: 503 }) as any,
      }
    );
    expect(probeReport.shouldRollback).toBe(true);
    expect(probeReport.failedCount).toBe(2);
    writeKillSwitchCanaryFile(tempStageDir);
    expect(fs.readFileSync(path.join(tempStageDir, 'canary.conf'), 'utf8')).toContain('* "disk";');

    // Internal HTTP rollback token check
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/v1/media/internal/rollback',
      headers: { 'x-internal-health-token': 'wrong-token' },
      payload: { reason: 'probe' },
    });
    expect(forbidden.statusCode).toBe(403);

    settingsRow.servingMode = 'auto';
    settingsRow.canaryPercent = 50;
    settingsRow.cloudinaryHealthy = true;
    const okRollback = await app.inject({
      method: 'POST',
      url: '/api/v1/media/internal/rollback',
      headers: { 'x-internal-health-token': 'internal-probe-token-999' },
      payload: { reason: 'Latency breach' },
    });
    expect(okRollback.statusCode).toBe(200);
    expect(settingsRow.canaryPercent).toBe(0);
    expect(settingsRow.cloudinaryHealthy).toBe(false);
  });

  it('Step 12: verifies Cloudinary webhook SHA-1 HMAC signature and rejects stale/tampered requests without leaking secret', async () => {
    const payload = {
      notification_type: 'upload',
      public_id: 'ads/ad_wh/item',
      version: 9988,
      bytes: 1234,
    };
    const rawBody = JSON.stringify(payload);
    const freshTs = String(Math.floor(Date.now() / 1000));
    const staleTs = String(Math.floor(Date.now() / 1000) - 9000);
    const validSig = crypto
      .createHash('sha1')
      .update(`${rawBody}${freshTs}${WEBHOOK_API_SECRET}`)
      .digest('hex');

    expect(
      MediaWebhookService.verifyCloudinarySignature({
        rawBody,
        timestamp: freshTs,
        signature: validSig,
        apiSecret: WEBHOOK_API_SECRET,
      })
    ).toBe(true);
    expect(
      MediaWebhookService.verifyCloudinarySignature({
        rawBody,
        timestamp: staleTs,
        signature: crypto.createHash('sha1').update(`${rawBody}${staleTs}${WEBHOOK_API_SECRET}`).digest('hex'),
        apiSecret: WEBHOOK_API_SECRET,
      })
    ).toBe(false);

    // Missing or invalid signature via HTTP -> 401
    const badRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/cloudinary',
      headers: {
        'content-type': 'application/json',
        'x-cld-timestamp': freshTs,
        'x-cld-signature': '0000000000000000000000000000000000000000',
      },
      payload: rawBody,
    });
    expect(badRes.statusCode).toBe(401);
    expect(badRes.body).not.toContain(WEBHOOK_API_SECRET);

    vi.spyOn(prisma.mediaAsset, 'findMany').mockResolvedValue([
      { id: 'med_wh1', path: 'ads/ad_wh/item.webp', storageKey: 'ads/ad_wh/item.webp', storage: 'both' } as any,
    ]);
    const updateSpy = vi.spyOn(prisma.mediaAsset, 'update').mockResolvedValue({} as any);

    const goodRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/cloudinary',
      headers: {
        'content-type': 'application/json',
        'x-cld-timestamp': freshTs,
        'x-cld-signature': validSig,
      },
      payload: rawBody,
    });
    expect(goodRes.statusCode).toBe(200);
    expect(goodRes.body).not.toContain(WEBHOOK_API_SECRET);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'med_wh1' },
        data: expect.objectContaining({ cloudVersion: 'v9988' }),
      })
    );
  });

  it('Step 9 & 12: enforces RBAC permissions on offload control plane routes', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/v1/admin/media/offload/health' });
    expect(unauth.statusCode).toBe(401);

    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/canary/kill-switch',
      headers: { authorization: `Bearer ${moderatorToken}` },
      payload: {},
    });
    expect(forbidden.statusCode).toBe(403);

    vi.spyOn(prisma.mediaAsset, 'groupBy').mockResolvedValue([] as any);
    vi.spyOn(prisma.mediaAsset, 'aggregate').mockResolvedValue({
      _count: { id: 0 },
      _sum: { sizeBytes: BigInt(0) },
    } as any);
    vi.spyOn(prisma.mediaAsset, 'count').mockResolvedValue(0);
    vi.spyOn(prisma.mediaMigrationJob, 'count').mockResolvedValue(0);
    settingsRow.credentialsConfigured = false;
    MediaSettingsService.invalidateCache();

    const adminOk = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/health',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(adminOk.statusCode).toBe(200);
    expect(adminOk.body).not.toContain(WEBHOOK_API_SECRET);
  });

  it('Step 9: syncs folder/file move across both Disk and Cloudinary without leaving orphans', async () => {
    const disk = new DiskDriver(tempMediaRoot);
    await disk.put('ads/draft_a/img1.webp', Buffer.from('photo-one'), { contentType: 'image/webp' });

    const movedCloudCalls: Array<{ from: string; to: string }> = [];
    const mockCloud: any = {
      name: 'cloudinary',
      move: async (from: string, to: string) => {
        movedCloudCalls.push({ from, to });
      },
    };

    const manager = new StorageManager({ diskDriver: disk, cloudDriver: mockCloud });

    vi.spyOn(prisma.mediaAsset, 'findMany')
      .mockResolvedValueOnce([
        {
          id: 'med_mv1',
          path: 'ads/draft_a/img1.webp',
          storageKey: 'ads/draft_a/img1.webp',
          storage: 'both',
          cloudPublicId: 'ads/draft_a/img1',
          cloudVersion: 'v1',
          variants: { url: '/media/ads/draft_a/img1.webp' },
        } as any,
      ])
      .mockResolvedValueOnce([]);
    const updateSpy = vi.spyOn(prisma.mediaAsset, 'update').mockResolvedValue({} as any);

    const res = await MediaOffloadService.movePathAcrossStorages(
      { fromPath: 'ads/draft_a', toPath: 'ads/published_a' },
      'usr_super_admin',
      '127.0.0.1',
      manager
    );

    expect(res.movedCount).toBe(1);
    expect(await disk.exists('ads/draft_a/img1.webp')).toBe(false);
    expect(await disk.exists('ads/published_a/img1.webp')).toBe(true);
    expect(movedCloudCalls).toEqual([
      { from: 'ads/draft_a/img1.webp', to: 'ads/published_a/img1.webp' },
    ]);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'med_mv1' },
        data: expect.objectContaining({
          path: 'ads/published_a/img1.webp',
          cloudPublicId: 'ads/published_a/img1',
        }),
      })
    );
  });

  it('Step 5, 7, 11: verifies Backfill/Copy idempotency & crash-resume, Cold-first Purge, and Threshold Hysteresis', async () => {
    const workerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-worker-test-'));
    try {
    const disk = new DiskDriver(workerRoot);
    // Valid 1x1 PNG so real Sharp metadata parser returns width=1, height=1 accurately
    const f1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const f2 = Buffer.from(f1);
    await disk.put('ads/batch/1.png', f1, { contentType: 'image/png' });
    await disk.put('ads/batch/2.png', f2, { contentType: 'image/png' });

    const assetRecords = new Map<string, any>();
    assetRecords.set('med_1', {
      id: 'med_1',
      ownerId: 'usr_super_admin',
      entityType: 'LISTING',
      path: 'ads/batch/1.png',
      storageKey: 'ads/batch/1.png',
      storage: 'disk',
      sizeBytes: BigInt(f1.length),
      checksum: null,
      cloudPublicId: null,
      cloudVersion: null,
      status: 'READY',
      deletedAt: null,
      localDeletedAt: null,
      lastAccessedAt: new Date(Date.now() - 20 * 24 * 60 * 60 * 1000),
      createdAt: new Date(Date.now() - 25 * 24 * 60 * 60 * 1000),
      updatedAt: new Date(Date.now() - 20 * 24 * 60 * 60 * 1000),
    });
    assetRecords.set('med_2', {
      id: 'med_2',
      ownerId: 'usr_super_admin',
      entityType: 'LISTING',
      path: 'ads/batch/2.png',
      storageKey: 'ads/batch/2.png',
      storage: 'disk',
      sizeBytes: BigInt(f2.length),
      checksum: null,
      cloudPublicId: null,
      cloudVersion: null,
      status: 'READY',
      deletedAt: null,
      localDeletedAt: null,
      lastAccessedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const jobState: Record<string, any> = {
      job_backfill: { id: 'job_backfill', jobType: 'BACKFILL', status: 'PENDING', lastCursorId: null },
      job_copy: { id: 'job_copy', jobType: 'COPY_TO_CLOUD', status: 'PENDING', lastCursorId: null, processedFiles: 0, succeededFiles: 0, failedFiles: 0, skippedFiles: 0 },
      job_purge: { id: 'job_purge', jobType: 'PURGE_LOCAL', status: 'PENDING', lastCursorId: null },
    };

    vi.spyOn(prisma.user, 'findFirst').mockResolvedValue({ id: 'usr_super_admin' } as any);
    vi.spyOn(prisma.mediaMigrationJob, 'findUnique').mockImplementation((async ({ where }: any) => jobState[where.id] ?? null) as any);
    vi.spyOn(prisma.mediaMigrationJob, 'update').mockImplementation((async ({ where, data }: any) => {
      jobState[where.id] = { ...jobState[where.id], ...data };
      return jobState[where.id];
    }) as any);
    vi.spyOn(prisma.mediaMigrationJob, 'create').mockImplementation((async ({ data }: any) => {
      const id = `job_${Date.now()}`;
      jobState[id] = { id, ...data };
      return jobState[id];
    }) as any);
    vi.spyOn(prisma.mediaAsset, 'create').mockImplementation((async ({ data }: any) => {
      assetRecords.set(data.id || `med_${assetRecords.size + 1}`, data);
      return data;
    }) as any);

    vi.spyOn(prisma.mediaAsset, 'aggregate').mockImplementation((async ({ where }: any) => {
      const list = Array.from(assetRecords.values()).filter((a) => !where?.storage || a.storage === where.storage);
      const sum = list.reduce((acc, a) => acc + BigInt(a.sizeBytes), BigInt(0));
      return { _count: { id: list.length }, _sum: { sizeBytes: sum } } as any;
    }) as any);

    vi.spyOn(prisma.mediaAsset, 'findFirst').mockImplementation((async ({ where }: any) => {
      const ors: any[] = where?.OR || [];
      for (const a of assetRecords.values()) {
        if (ors.some((c) => c.path === a.path || c.storageKey === a.storageKey)) {
          return { id: a.id } as any;
        }
      }
      return null;
    }) as any);

    vi.spyOn(prisma.mediaAsset, 'findMany').mockImplementation((async ({ where, cursor, skip, take }: any) => {
      let rows = Array.from(assetRecords.values()).filter((a) => {
        if (where?.storage && typeof where.storage === 'string' && a.storage !== where.storage) return false;
        if (where?.storage?.in && !where.storage.in.includes(a.storage)) return false;
        if (where?.id?.gt && !(a.id > where.id.gt)) return false;
        if (where?.id?.notIn && where.id.notIn.includes(a.id)) return false;
        if (where?.OR?.some((c: any) => c.lastAccessedAt?.lte) && a.lastAccessedAt > new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)) {
          return false;
        }
        return true;
      });
      rows.sort((a, b) => a.id.localeCompare(b.id));
      if (cursor?.id) {
        const idx = rows.findIndex((r) => r.id === cursor.id);
        rows = idx >= 0 ? rows.slice(idx + (skip || 0)) : [];
      }
      return take ? rows.slice(0, take) : rows;
    }) as any);

    vi.spyOn(prisma.mediaAsset, 'update').mockImplementation((async ({ where, data }: any) => {
      const cur = assetRecords.get(where.id);
      const next = { ...cur, ...data };
      assetRecords.set(where.id, next);
      return next;
    }) as any);

    // 1. Read-only Backfill populates width/height/checksum without altering disk files
    const bf = await runBackfillDiskAssetsJob('job_backfill', { disk, batchSize: 10, delayMs: 0 });
    expect(bf.status).toBe('COMPLETED');
    expect(assetRecords.get('med_1').width).toBeGreaterThan(0);
    expect(await disk.exists('ads/batch/1.png')).toBe(true);

    // 2. Copy to Cloud (simulate partial crash resume after med_1 already synced, resuming from lastCursorId='med_1')
    const cloudMap = new Map<string, Buffer>();
    const cloudDriver: any = {
      put: async (rel: string, data: Buffer) => {
        cloudMap.set(rel, data);
        return { path: rel, size: data.length, cloudPublicId: rel.replace(/\.png$/, ''), cloudVersion: 'v101' };
      },
      stat: async (rel: string) => {
        const b = cloudMap.get(rel);
        return b ? { path: rel, size: b.length, cloudPublicId: rel.replace(/\.png$/, ''), cloudVersion: 'v101' } : null;
      },
    };

    const copy1 = await runCopyToCloudJob('job_copy', { disk, cloudDriver, batchSize: 10, delayMs: 0 });
    expect(copy1.status).toBe('COMPLETED');
    expect(assetRecords.get('med_1').storage).toBe('both');
    expect(assetRecords.get('med_2').storage).toBe('both');

    // Crash-resume check: reset med_2 to 'disk' with checkpoint lastCursorId='med_1' -> resumes cleanly on med_2 only
    assetRecords.get('med_2').storage = 'disk';
    jobState.job_copy.lastCursorId = 'med_1';
    const resumed = await runCopyToCloudJob('job_copy', { disk, cloudDriver, batchSize: 10, delayMs: 0 });
    expect(resumed.status).toBe('COMPLETED');
    expect(assetRecords.get('med_2').storage).toBe('both');

    // 3. Purge Local Cold Files: deletes cold med_1 (>7d) and leaves hot med_2 on disk!
    const purgeRes = await runPurgeLocalColdFilesJob('job_purge', { disk, cloudDriver, graceDays: 7, batchSize: 10, delayMs: 0 });
    expect(purgeRes.status).toBe('COMPLETED');
    expect(await disk.exists('ads/batch/1.png')).toBe(false);
    expect(assetRecords.get('med_1').storage).toBe('cloudinary');
    expect(await disk.exists('ads/batch/2.png')).toBe(true);
    expect(assetRecords.get('med_2').storage).toBe('both');

    // 4. Batch nginx log access updater (Rule #6)
    const updateManySpy = vi.spyOn(prisma.mediaAsset, 'updateMany').mockResolvedValue({ count: 1 });
    const nginxLog = Readable.from([
      '127.0.0.1 - - [09/Dec/2026:03:38:55 +0000] "GET /media/ads/batch/2.png HTTP/1.1" 200 1234',
    ]);
    const syncedAccess = await syncLastAccessedFromNginxLogs(nginxLog);
    expect(syncedAccess).toBe(1);
    expect(updateManySpy).toHaveBeenCalledTimes(1);

    // 5. Auto-Thresholds with Hysteresis (80 warn -> 90 cloud -> 75 stay cloud -> 68 resume disk -> 96 emergency)
    settingsRow.autoThresholdsEnabled = true;
    settingsRow.hysteresisCloudActive = false;

    const rWarn = await evaluateAutoThresholdsWithHysteresis(82);
    expect(rWarn.actionTaken).toBe('WARN');
    expect(rWarn.hysteresisCloudActive).toBe(false);

    const rCloud = await evaluateAutoThresholdsWithHysteresis(91);
    expect(rCloud.actionTaken).toBe('SWITCHED_TO_CLOUD');
    expect(rCloud.hysteresisCloudActive).toBe(true);

    // Must remain active inside hysteresis band (between 70% and 90%)
    const rBand = await evaluateAutoThresholdsWithHysteresis(75);
    expect(rBand.actionTaken).toBe('NONE');
    expect(rBand.hysteresisCloudActive).toBe(true);

    // Drops below 70% -> hysteresis releases back to disk
    const rResume = await evaluateAutoThresholdsWithHysteresis(68);
    expect(rResume.actionTaken).toBe('RESUMED_DISK');
    expect(rResume.hysteresisCloudActive).toBe(false);

    // Spikes >= 95% -> triggers emergency migrate job
    vi.spyOn(prisma.mediaMigrationJob, 'findFirst').mockResolvedValue({ id: 'already_running' } as any);
    const rEmerg = await evaluateAutoThresholdsWithHysteresis(96);
    expect(rEmerg.actionTaken).toBe('EMERGENCY_MIGRATE');
    expect(rEmerg.hysteresisCloudActive).toBe(true);

    // Without overrideDiskPercent: uses mediaUsedBytes / localDiskCapBytes cleanly (ignoring VPS host disk)
    settingsRow.hysteresisCloudActive = false;
    settingsRow.localDiskCapBytes = BigInt(1000);
    vi.spyOn(prisma.mediaAsset, 'aggregate').mockResolvedValue({
      _count: { id: 1 },
      _sum: { sizeBytes: BigInt(850) },
    } as any);
    const rComputed = await evaluateAutoThresholdsWithHysteresis();
    expect(rComputed.diskUsedPercent).toBe(85);
    expect(rComputed.actionTaken).toBe('WARN');
    } finally {
      await fs.promises.rm(workerRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('runRestoreToDiskJob verifies against remote bytes when DB sizeBytes sums image+thumb, marks FAILED on 0/N errors, and backfill skips med thumb variants', async () => {
    const workerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-restore-bf-'));
    try {
      const disk = new DiskDriver(workerRoot);
      const imgBuf = Buffer.from('RIFFxxxxWEBPVP8 main-restored-bytes');
      const combinedDbSizeBytes = BigInt(imgBuf.length + 128); // simulates image + thumb storedSizeBytes

      // Prepare disk folder containing image.webp + co-located thumb.webp to verify backfill ignores thumb.webp
      const draftDir = path.join(workerRoot, 'ads', 'drafts', 'images', 'med_abc123');
      await fs.promises.mkdir(draftDir, { recursive: true });
      await fs.promises.writeFile(path.join(draftDir, 'image.webp'), imgBuf);
      await fs.promises.writeFile(path.join(draftDir, 'thumb.webp'), Buffer.from('RIFFxxxxWEBPVP8 thumb'));

      const restoreRows: any[] = [
        {
          id: 'med_restore_1',
          path: 'ads/drafts/images/med_restore_1/image.webp',
          storageKey: 'ads/drafts/images/med_restore_1/image.webp',
          mimeType: 'image/webp',
          sizeBytes: combinedDbSizeBytes,
          storage: 'cloudinary',
          cloudPublicId: 'ads/drafts/images/med_restore_1/image',
          cloudVersion: '99',
          status: 'READY',
          deletedAt: null,
          localDeletedAt: new Date(),
          variants: {},
        },
      ];

      const jobStore: Record<string, any> = {
        job_r_ok: { id: 'job_r_ok', jobType: 'RESTORE_TO_DISK', status: 'PENDING', lastCursorId: null },
        job_r_fail: { id: 'job_r_fail', jobType: 'RESTORE_TO_DISK', status: 'PENDING', lastCursorId: null },
        job_bf_skip: { id: 'job_bf_skip', jobType: 'BACKFILL', status: 'PENDING', lastCursorId: null },
      };
      const createdBackfillAssets: any[] = [];
      const progressCalls: number[] = [];

      vi.spyOn(prisma.mediaMigrationJob, 'findUnique').mockImplementation((async ({ where }: any) => jobStore[where.id] ?? null) as any);
      vi.spyOn(prisma.mediaMigrationJob, 'update').mockImplementation((async ({ where, data }: any) => {
        jobStore[where.id] = { ...jobStore[where.id], ...data };
        return jobStore[where.id];
      }) as any);
      vi.spyOn(prisma.mediaAsset, 'count').mockResolvedValue(1);
      vi.spyOn(prisma.user, 'findFirst').mockResolvedValue({ id: 'usr_super_admin' } as any);

      // Test 1: Restore with getWithMetadata succeeds even when asset.sizeBytes = main + thumb
      vi.spyOn(prisma.mediaAsset, 'findMany').mockImplementation((async ({ where }: any) => {
        if (where?.id?.gt) return [];
        return restoreRows as any;
      }) as any);
      const assetUpdateSpy = vi.spyOn(prisma.mediaAsset, 'update').mockResolvedValue({} as any);

      const okCloudDriver: any = {
        getWithMetadata: async () => ({
          stream: Readable.from([imgBuf]),
          expectedSize: imgBuf.length,
          cloudPublicId: 'ads/drafts/images/med_restore_1/image',
          cloudVersion: '99',
        }),
      };

      const rOk = await runRestoreToDiskJob('job_r_ok', {
        disk,
        cloudDriver: okCloudDriver,
        batchSize: 10,
        delayMs: 0,
        onProgress: (p) => { progressCalls.push(p); },
      });
      expect(rOk.status).toBe('COMPLETED');
      expect(rOk.succeeded).toBe(1);
      expect(rOk.failed).toBe(0);
      expect(await disk.exists('ads/drafts/images/med_restore_1/image.webp')).toBe(true);
      expect(assetUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'med_restore_1' },
          data: expect.objectContaining({ storage: 'both', localDeletedAt: null }),
        })
      );
      expect(progressCalls).toContain(100);

      // Test 2: Restore where all assets fail marks FAILED and surfaces errorSummary.message
      const failCloudDriver: any = {
        getWithMetadata: async () => {
          throw new Error('Cloudinary asset not found (HTTP 404)');
        },
      };
      const rFail = await runRestoreToDiskJob('job_r_fail', {
        disk,
        cloudDriver: failCloudDriver,
        batchSize: 10,
        delayMs: 0,
      });
      expect(rFail.status).toBe('FAILED');
      expect(rFail.failed).toBe(1);
      expect(jobStore.job_r_fail.status).toBe('FAILED');
      expect(jobStore.job_r_fail.errorSummary?.message).toContain('HTTP 404');
      expect(jobStore.job_r_fail.errorSummary?.failedItems).toHaveLength(1);

      // Test 3: Backfill ignores med_abc123/thumb.webp and only creates med_abc123 for image.webp
      vi.spyOn(prisma.mediaAsset, 'findMany').mockResolvedValue([] as any);
      vi.spyOn(prisma.mediaAsset, 'create').mockImplementation((async ({ data }: any) => {
        createdBackfillAssets.push(data);
        return data;
      }) as any);

      const bfRes = await runBackfillDiskAssetsJob('job_bf_skip', { disk, batchSize: 10, delayMs: 0 });
      expect(bfRes.status).toBe('COMPLETED');
      expect(createdBackfillAssets.some((a) => String(a.path).includes('thumb.webp'))).toBe(false);
      expect(createdBackfillAssets.some((a) => a.id === 'med_abc123')).toBe(true);
      expect(jobStore.job_bf_skip.lastCursorId).toBeNull();
      expect(String(jobStore.job_bf_skip.filters?.resumeAfterPath || '')).toContain('.webp');
    } finally {
      await fs.promises.rm(workerRoot, { recursive: true, force: true }).catch(() => {});
    }
  });
});
