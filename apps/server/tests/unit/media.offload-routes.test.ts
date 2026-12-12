import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/config/prisma';
import * as redisConfig from '../../src/config/redis';
import * as mediaJob from '../../src/jobs/media.job';
import { MediaSettingsService } from '../../src/modules/media/media-settings.service';
import { OffloadedPathsCacheService } from '../../src/modules/media/offloaded-paths-cache.service';

const KEY_V1 = `v1:${crypto.createHash('sha256').update('routes-test-key-v1').digest('hex')}`;
const KEY_V2 = `v2:${crypto.createHash('sha256').update('routes-test-key-v2').digest('hex')}`;

describe('All Newly Added Media & Offload HTTP Routes', () => {
  let app: FastifyInstance;
  let tempMediaRoot: string;
  let tempStageDir: string;
  let origMediaRoot: string | undefined;
  let origStageDir: string | undefined;
  let origMasterKey: string | undefined;
  let origPrevKey: string | undefined;
  let origHealthToken: string | undefined;

  let superAdminToken: string;
  let modToken: string;
  let storedSettings: any;
  let migrationJobs: any[];
  let auditLogs: any[];
  let mediaAssets: any[];

  beforeAll(async () => {
    tempMediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-routes-media-'));
    tempStageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-routes-stage-'));
    origMediaRoot = process.env.MEDIA_ROOT;
    origStageDir = process.env.MEDIA_NGINX_STAGE_DIR;
    origMasterKey = process.env.MEDIA_MASTER_KEY;
    origPrevKey = process.env.MEDIA_MASTER_KEY_PREVIOUS;
    origHealthToken = process.env.MEDIA_INTERNAL_HEALTH_TOKEN;

    process.env.MEDIA_ROOT = tempMediaRoot;
    process.env.MEDIA_NGINX_STAGE_DIR = tempStageDir;
    process.env.MEDIA_MASTER_KEY = KEY_V1;
    process.env.MEDIA_INTERNAL_HEALTH_TOKEN = 'route-test-health-secret';

    app = await buildApp();
    await app.ready();

    superAdminToken = app.jwt.sign({ userId: 'usr_super_admin', role: 'SUPER_ADMIN' });
    modToken = app.jwt.sign({ userId: 'usr_mod', role: 'MODERATOR' });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (origMediaRoot === undefined) delete process.env.MEDIA_ROOT;
    else process.env.MEDIA_ROOT = origMediaRoot;
    if (origStageDir === undefined) delete process.env.MEDIA_NGINX_STAGE_DIR;
    else process.env.MEDIA_NGINX_STAGE_DIR = origStageDir;
    if (origMasterKey === undefined) delete process.env.MEDIA_MASTER_KEY;
    else process.env.MEDIA_MASTER_KEY = origMasterKey;
    if (origPrevKey === undefined) delete process.env.MEDIA_MASTER_KEY_PREVIOUS;
    else process.env.MEDIA_MASTER_KEY_PREVIOUS = origPrevKey;
    if (origHealthToken === undefined) delete process.env.MEDIA_INTERNAL_HEALTH_TOKEN;
    else process.env.MEDIA_INTERNAL_HEALTH_TOKEN = origHealthToken;

    await fs.promises.rm(tempMediaRoot, { recursive: true, force: true }).catch(() => {});
    await fs.promises.rm(tempStageDir, { recursive: true, force: true }).catch(() => {});
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    MediaSettingsService.invalidateCache();
    OffloadedPathsCacheService.resetForTests();
    process.env.MEDIA_MASTER_KEY = KEY_V1;
    delete process.env.MEDIA_MASTER_KEY_PREVIOUS;

    storedSettings = {
      id: 'default',
      storageMode: 'disk',
      servingMode: 'disk',
      canaryPercent: 0,
      teamOnlyServing: false,
      autoThresholdsEnabled: false,
      diskWarnPercent: 80,
      diskOffloadNewPercent: 90,
      diskResumePercent: 70,
      diskEmergencyMigratePercent: 95,
      localDeleteGraceDays: 7,
      localDiskCapBytes: BigInt(5 * 1024 * 1024 * 1024),
      cloudName: null,
      encryptedApiKey: null,
      encryptedApiSecret: null,
      credentialKeyVersion: null,
      credentialsConfigured: false,
      lastConnectionTestAt: null,
      lastConnectionTestOk: null,
      optimizationFormat: 'auto',
      optimizationQuality: 80,
      smartCompression: true,
      maxResizeWidth: 1920,
      maxResizeHeight: 1920,
      teamIpAllowlist: [],
      hysteresisCloudActive: false,
      cloudinaryHealthy: true,
      lastHealthCheckAt: null,
      lastHealthError: null,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    migrationJobs = [];
    auditLogs = [];
    mediaAssets = [
      {
        id: 'med_asset_1',
        ownerId: 'usr_super_admin',
        entityType: 'LISTING',
        entityId: 'ad_1',
        storageProvider: 'local',
        storageKey: 'ads/ad_1/pic.webp',
        path: 'ads/ad_1/pic.webp',
        storage: 'disk',
        cloudPublicId: null,
        cloudVersion: null,
        originalName: 'pic.webp',
        mimeType: 'image/webp',
        extension: 'webp',
        sizeBytes: BigInt(4096),
        width: 800,
        height: 600,
        status: 'READY',
        variants: { url: '/media/ads/ad_1/pic.webp' },
        failureReason: null,
        metadata: null,
        lastAccessedAt: new Date(),
        localDeletedAt: null,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        owner: {
          id: 'usr_super_admin',
          email: 'superadmin@gmail.com',
          phoneNumber: '+919876543207',
          profile: { name: 'Super Admin' },
        },
      },
    ];

    vi.spyOn(redisConfig, 'getCoreState').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'getCache').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'setCache').mockResolvedValue(undefined);
    vi.spyOn(redisConfig, 'isRedisHealthy').mockResolvedValue(true);
    vi.spyOn(mediaJob, 'queueMediaOffloadJob').mockResolvedValue({ id: 'bull_1' } as any);

    vi.spyOn(prisma.user, 'findUnique').mockImplementation((async (args: any) => {
      if (args?.where?.id === 'usr_super_admin') {
        return { id: 'usr_super_admin', role: 'SUPER_ADMIN', status: 'ACTIVE', capabilities: [] } as any;
      }
      if (args?.where?.id === 'usr_mod') {
        return { id: 'usr_mod', role: 'MODERATOR', status: 'ACTIVE', capabilities: [] } as any;
      }
      return null;
    }) as any);

    vi.spyOn(prisma.mediaSettings, 'findUnique').mockImplementation((async () => storedSettings) as any);
    vi.spyOn(prisma.mediaSettings, 'upsert').mockImplementation((async (args: any) => {
      storedSettings = { ...storedSettings, ...(args?.update || args?.create), updatedAt: new Date() };
      return storedSettings;
    }) as any);
    vi.spyOn(prisma.mediaSettings, 'update').mockImplementation((async (args: any) => {
      storedSettings = { ...storedSettings, ...(args?.data || {}), updatedAt: new Date() };
      return storedSettings;
    }) as any);

    vi.spyOn(prisma.mediaMigrationJob, 'findFirst').mockImplementation((async () => null) as any);
    vi.spyOn(prisma.mediaMigrationJob, 'count').mockImplementation((async () => migrationJobs.length) as any);
    vi.spyOn(prisma.mediaMigrationJob, 'findMany').mockImplementation((async () => migrationJobs) as any);
    vi.spyOn(prisma.mediaMigrationJob, 'findUnique').mockImplementation((async ({ where }: any) => {
      return migrationJobs.find((j) => j.id === where.id) ?? null;
    }) as any);
    vi.spyOn(prisma.mediaMigrationJob, 'create').mockImplementation((async ({ data }: any) => {
      const created = {
        id: `job_${migrationJobs.length + 1}`,
        processedFiles: 0,
        succeededFiles: 0,
        failedFiles: 0,
        skippedFiles: 0,
        lastCursorId: null,
        startedAt: null,
        finishedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      migrationJobs.unshift(created);
      return created;
    }) as any);
    vi.spyOn(prisma.mediaMigrationJob, 'update').mockImplementation((async ({ where, data }: any) => {
      const idx = migrationJobs.findIndex((j) => j.id === where.id);
      if (idx >= 0) {
        migrationJobs[idx] = { ...migrationJobs[idx], ...data, updatedAt: new Date() };
        return migrationJobs[idx];
      }
      return null as any;
    }) as any);

    vi.spyOn(prisma.mediaAuditLog, 'create').mockImplementation((async ({ data }: any) => {
      const entry = { id: `audit_${auditLogs.length + 1}`, createdAt: new Date(), ...data };
      auditLogs.unshift(entry);
      return entry;
    }) as any);
    vi.spyOn(prisma.mediaAuditLog, 'count').mockImplementation((async () => auditLogs.length) as any);
    vi.spyOn(prisma.mediaAuditLog, 'findMany').mockImplementation((async () => auditLogs) as any);

    vi.spyOn(prisma.mediaAsset, 'count').mockImplementation((async () => mediaAssets.length) as any);
    vi.spyOn(prisma.mediaAsset, 'aggregate').mockImplementation((async () => ({
      _count: { id: mediaAssets.length },
      _sum: { sizeBytes: BigInt(4096) },
    }) as any));
    vi.spyOn(prisma.mediaAsset, 'groupBy').mockImplementation((async () => ([
      { storage: 'disk', _count: { id: 1 }, _sum: { sizeBytes: BigInt(4096) } },
    ]) as any));
    vi.spyOn(prisma.mediaAsset, 'findMany').mockImplementation((async (args: any) => {
      if (args?.where?.cloudPublicId?.not === null) return [];
      if (args?.where?.id?.in) return mediaAssets.filter((a) => args.where.id.in.includes(a.id));
      if (args?.where?.id?.gt) return mediaAssets.filter((a) => a.id > args.where.id.gt);
      return mediaAssets;
    }) as any);
    vi.spyOn(prisma.mediaAsset, 'findUnique').mockImplementation((async (args: any) => {
      return (mediaAssets.find((a) => a.id === args?.where?.id) as any) ?? null;
    }) as any);
    vi.spyOn(prisma.profile, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.notification, 'createMany').mockResolvedValue({ count: 1 } as any);
    vi.spyOn(prisma.mediaAsset, 'update').mockImplementation((async ({ where, data }: any) => {
      const idx = mediaAssets.findIndex((a) => a.id === where.id);
      if (idx >= 0) {
        mediaAssets[idx] = { ...mediaAssets[idx], ...data };
        return mediaAssets[idx];
      }
      return {} as any;
    }) as any);
    vi.spyOn(prisma.ad, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.user, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.category, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.banner, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.message, 'findMany').mockResolvedValue([]);
  });

  it('GET & PATCH /api/v1/admin/media/settings and storage filter GET /api/v1/admin/media?storage=disk', async () => {
    const getRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/settings',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().data.storageMode).toBe('disk');

    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/media/settings',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: {
        optimizationFormat: 'webp',
        optimizationQuality: 85,
        smartCompression: true,
        maxResizeWidth: 1600,
        maxResizeHeight: 1600,
        teamIpAllowlist: ['127.0.0.1'],
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().data.optimizationQuality).toBe(85);
    expect(patchRes.json().data.maxResizeWidth).toBe(1600);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media?storage=disk&limit=10',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data).toHaveLength(1);
    expect(listRes.json().data[0].storage).toBe('disk');
  });

  it('GET / PUT / POST(test) / POST(rotate) /api/v1/admin/media/credentials including 503 when master key missing', async () => {
    delete process.env.MEDIA_MASTER_KEY;
    const missingKeyRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/media/credentials',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { cloudName: 'test-cloud', apiKey: '1234567890', apiSecret: 'sec_1234567890' },
    });
    expect(missingKeyRes.statusCode).toBe(503);
    expect(missingKeyRes.json().error.code).toBe('MEDIA_MASTER_KEY_MISSING');

    process.env.MEDIA_MASTER_KEY = KEY_V1;
    const secret = 'cloudinary_real_secret_4455';
    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/media/credentials',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { cloudName: 'test-cloud', apiKey: '112233445566', apiSecret: secret },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.body).not.toContain(secret);
    expect(putRes.json().data.apiSecretMasked).toBe('••••4455');

    const getRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/credentials',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body).not.toContain(secret);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '{"status":"ok"}',
      json: async () => ({}),
    } as any);

    const testRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/credentials/test',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: {},
    });
    expect(testRes.statusCode).toBe(200);
    expect(testRes.json().data.ok).toBe(true);
    fetchSpy.mockRestore();

    process.env.MEDIA_MASTER_KEY_PREVIOUS = KEY_V1;
    process.env.MEDIA_MASTER_KEY = KEY_V2;
    const rotateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/credentials/rotate',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: {},
    });
    expect(rotateRes.statusCode).toBe(200);
    expect(rotateRes.json().data.keyVersion).toBe('v2');
  });

  it('Offload Health, Previews, Job Runner Controls (Start/List/Pause/Retry/Cancel), Folders & Move, Bulk Delete, Canary Sync/Kill-Switch & Audit Logs', async () => {
    const healthRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/health',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().data.totalAssets).toBe(1);

    for (const jobType of ['BACKFILL', 'COPY_TO_CLOUD', 'RESTORE_TO_DISK', 'PURGE_LOCAL', 'EXPORT_ALL']) {
      const previewRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/media/offload/jobs/preview',
        headers: { authorization: `Bearer ${superAdminToken}` },
        payload: { jobType },
      });
      expect(previewRes.statusCode).toBe(200);
      expect(typeof previewRes.json().data.estimatedFiles).toBe('number');
    }

    const startRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/jobs',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { jobType: 'BACKFILL', dryRun: true, batchSize: 25, delayMs: 0 },
    });
    expect(startRes.statusCode).toBe(201);
    const jobId = startRes.json().data.id;

    const jobsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/jobs',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(jobsRes.statusCode).toBe(200);
    expect(jobsRes.json().data.length).toBe(1);

    for (const action of ['PAUSE', 'RETRY', 'CANCEL']) {
      const ctrlRes = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/media/offload/jobs/${jobId}/control`,
        headers: { authorization: `Bearer ${superAdminToken}` },
        payload: { action },
      });
      expect(ctrlRes.statusCode).toBe(200);
    }

    const foldersRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/folders',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(foldersRes.statusCode).toBe(200);
    expect(foldersRes.json().data.folders[0].folderPath).toBe('ads/ad_1');

    const srcDisk = path.join(tempMediaRoot, 'ads', 'ad_1', 'pic.webp');
    await fs.promises.mkdir(path.dirname(srcDisk), { recursive: true });
    await fs.promises.writeFile(srcDisk, Buffer.from('RIFFxxxxWEBPVP8 '));

    const moveRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/folders/move',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { fromPath: 'ads/ad_1', toPath: 'ads/ad_moved' },
    });
    expect(moveRes.statusCode).toBe(200);
    expect(moveRes.json().data.movedCount).toBe(1);
    expect(fs.existsSync(path.join(tempMediaRoot, 'ads', 'ad_moved', 'pic.webp'))).toBe(true);

    const deleteSpy = vi.spyOn(prisma.mediaAsset, 'delete').mockResolvedValue({} as any);
    const bulkRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/assets/bulk',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { ids: ['med_asset_1'], action: 'delete' },
    });
    expect(bulkRes.statusCode).toBe(200);
    expect(bulkRes.json().data.succeeded).toBe(1);
    expect(deleteSpy).toHaveBeenCalledWith({ where: { id: 'med_asset_1' } });

    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/canary/sync',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: {},
    });
    expect(syncRes.statusCode).toBe(200);

    const ksRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/canary/kill-switch',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { reason: 'Route verification test' },
    });
    expect(ksRes.statusCode).toBe(200);
    expect(ksRes.json().data.servingMode).toBe('disk');

    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/audit-logs',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(auditRes.statusCode).toBe(200);
    expect(auditRes.json().data.length).toBeGreaterThan(0);
  });

  it('Public /api/v1/media/client-error & internal rollback RBAC + webhook routes', async () => {
    const beaconRes = await app.inject({
      method: 'POST',
      url: '/api/v1/media/client-error',
      payload: { path: 'ads/test/a.webp', status: 503, error: 'Image timeout' },
    });
    expect(beaconRes.statusCode).toBe(202);
    expect(beaconRes.json().data.recorded).toBe(true);

    const modForbidden = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/jobs',
      headers: { authorization: `Bearer ${modToken}` },
      payload: { jobType: 'BACKFILL' },
    });
    expect(modForbidden.statusCode).toBe(403);

    const rollbackBad = await app.inject({
      method: 'POST',
      url: '/api/v1/media/internal/rollback',
      headers: { 'x-internal-health-token': 'bad' },
      payload: { reason: 'Probe' },
    });
    expect(rollbackBad.statusCode).toBe(403);

    const rollbackOk = await app.inject({
      method: 'POST',
      url: '/api/v1/media/internal/rollback',
      headers: { 'x-internal-health-token': 'route-test-health-secret' },
      payload: { reason: 'Probe threshold reached' },
    });
    expect(rollbackOk.statusCode).toBe(200);
    expect(rollbackOk.json().data.servingMode).toBe('disk');
  });

  it('Computes Media Storage Cap >=80% independently from VPS OS disk, returns Scope Local vs Cloud %, real Detail location, and groups ads/drafts/images/**', async () => {
    storedSettings.cloudName = 'bharat-cloud';
    storedSettings.localDiskCapBytes = BigInt(1000 * 1024 * 1024); // 1000 MB dedicated media cap
    MediaSettingsService.invalidateCache();

    // Add a Cloudinary asset + multiple per-UUID draft ad images under ads/drafts/images/med_*/image.webp
    mediaAssets.push(
      {
        ...mediaAssets[0],
        id: 'med_cloud_1',
        entityType: 'CATEGORY',
        path: 'categories/cat_1.webp',
        storageKey: 'categories/cat_1.webp',
        storage: 'cloudinary',
        cloudPublicId: 'categories/cat_1',
        cloudVersion: 'v55',
        localDeletedAt: new Date(),
        adImages: [],
      },
      {
        ...mediaAssets[0],
        id: 'med_draft_a',
        path: 'ads/drafts/images/med_draft_a/image.webp',
        storageKey: 'ads/drafts/images/med_draft_a/image.webp',
        storage: 'both',
        cloudPublicId: 'ads/drafts/images/med_draft_a/image',
        cloudVersion: 'v77',
      },
      {
        ...mediaAssets[0],
        id: 'med_draft_b',
        path: 'ads/drafts/images/med_draft_b/image.webp',
        storageKey: 'ads/drafts/images/med_draft_b/image.webp',
        storage: 'disk',
        cloudPublicId: null,
        cloudVersion: null,
      }
    );

    // Simulate 850 MB used in local media storage (>= 80% of 1000 MB cap)
    vi.spyOn(prisma.mediaAsset, 'aggregate').mockResolvedValue({
      _count: { id: 3 },
      _sum: { sizeBytes: BigInt(850 * 1024 * 1024) },
      _avg: { sizeBytes: BigInt(250 * 1024 * 1024) },
    } as any);
    vi.spyOn(redisConfig.coreRedis, 'set').mockResolvedValue('OK' as any);
    vi.spyOn(prisma.user, 'findMany').mockResolvedValue([{ id: 'usr_super_admin' }] as any);
    const notifySpy = vi.spyOn(prisma.notification, 'createMany').mockResolvedValue({ count: 1 } as any);

    const healthRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/health',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(healthRes.statusCode).toBe(200);
    const hData = healthRes.json().data;
    expect(hData.mediaStorage.usagePercent).toBe(85);
    expect(hData.alerts.some((a: any) => a.code === 'MEDIA_CAP_WARNING')).toBe(true);
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({ userId: 'usr_super_admin', type: 'SYSTEM_ALERT' }),
        ]),
      })
    );

    // 2. Patch localDiskCapGb to extend cap
    const extendRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/media/settings',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { localDiskCapGb: 10 },
    });
    expect(extendRes.statusCode).toBe(200);
    expect(extendRes.json().data.localDiskCapBytes).toBe(10 * 1024 * 1024 * 1024);

    // 3. Asset Deep Inspection returns real Cloudinary location + website-proxied thumb (never raw res.cloudinary.com when proxied)
    const detailRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/med_cloud_1',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json().data.storageLocation).toBe('Cloudinary');
    expect(detailRes.json().data.cloudinaryUrl).toBeNull();
    expect(detailRes.json().data.cloudOriginMasked).toContain('categories/cat_1');
    expect(detailRes.json().data.thumbnailUrl).toBe('/media/categories/cat_1.webp?preset=thumb');

    // 4. Overview returns accurate Local vs Cloud distribution per Scope (Categories 100% Cloud)
    vi.spyOn(prisma.mediaAsset, 'groupBy').mockImplementation((async ({ by }: any) => {
      if (by?.includes('entityType') && by?.includes('storage')) {
        return [
          { entityType: 'CATEGORY', storage: 'cloudinary', _count: { id: 1 }, _sum: { sizeBytes: BigInt(1000) } },
          { entityType: 'LISTING', storage: 'disk', _count: { id: 2 }, _sum: { sizeBytes: BigInt(2000) } },
          { entityType: 'LISTING', storage: 'both', _count: { id: 1 }, _sum: { sizeBytes: BigInt(1000) } },
        ] as any;
      }
      if (by?.includes('entityType')) {
        return [
          { entityType: 'CATEGORY', _count: { id: 1 }, _sum: { sizeBytes: BigInt(1000) } },
          { entityType: 'LISTING', _count: { id: 3 }, _sum: { sizeBytes: BigInt(3000) } },
        ] as any;
      }
      return [] as any;
    }) as any);

    const overviewRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/overview',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(overviewRes.statusCode).toBe(200);
    const catShare = overviewRes.json().data.storageShareByScope.find((s: any) => s.scope === 'CATEGORY');
    expect(catShare.cloudPercent).toBe(100);
    expect(catShare.localPercent).toBe(0);

    // 5. Folders collapses ads/drafts/images/med_*/image.webp -> ads/drafts/images/** & serves low-bandwidth folder assets
    const foldersRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/folders',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(foldersRes.statusCode).toBe(200);
    const draftsGroup = foldersRes.json().data.folders.find((f: any) => f.folderPath === 'ads/drafts/images');
    expect(draftsGroup.displayPattern).toBe('ads/drafts/images/**');
    expect(draftsGroup.fileCount).toBe(2);
    expect(draftsGroup.diskCount).toBe(1);
    expect(draftsGroup.bothCount).toBe(1);

    const folderAssetsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/folders/assets?folder=ads/drafts/images&page=1&limit=24',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(folderAssetsRes.statusCode).toBe(200);
    expect(folderAssetsRes.json().data.items.length).toBeGreaterThan(0);
  });
});
