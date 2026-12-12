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

const KEY_V1 = `v1:${crypto.createHash('sha256').update('fs-cap-bw-test-key').digest('hex')}`;
const GB = 1024 * 1024 * 1024;

describe('Media Hierarchical Explorer, 35% Cap Reserve Guardrail & Bandwidth Tracking', () => {
  let app: FastifyInstance;
  let tempMediaRoot: string;
  let origMediaRoot: string | undefined;
  let origMasterKey: string | undefined;

  let superAdminToken: string;
  let adminToken: string;
  let modToken: string;
  let storedSettings: any;
  let mockUsedBytes: number;
  let mockAssets: any[];

  beforeAll(async () => {
    tempMediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-fs-cap-bw-'));
    origMediaRoot = process.env.MEDIA_ROOT;
    origMasterKey = process.env.MEDIA_MASTER_KEY;

    process.env.MEDIA_ROOT = tempMediaRoot;
    process.env.MEDIA_MASTER_KEY = KEY_V1;

    app = await buildApp();
    await app.ready();

    superAdminToken = app.jwt.sign({ userId: 'usr_sa', role: 'SUPER_ADMIN' });
    adminToken = app.jwt.sign({ userId: 'usr_admin', role: 'ADMIN' });
    modToken = app.jwt.sign({ userId: 'usr_mod', role: 'MODERATOR' });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (origMediaRoot === undefined) delete process.env.MEDIA_ROOT;
    else process.env.MEDIA_ROOT = origMediaRoot;
    if (origMasterKey === undefined) delete process.env.MEDIA_MASTER_KEY;
    else process.env.MEDIA_MASTER_KEY = origMasterKey;

    await fs.promises.rm(tempMediaRoot, { recursive: true, force: true }).catch(() => {});
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    MediaSettingsService.invalidateCache();
    OffloadedPathsCacheService.resetForTests();

    mockUsedBytes = 4 * GB;
    storedSettings = {
      id: 'default',
      storageMode: 'disk',
      servingMode: 'disk',
      canaryPercent: 0,
      teamOnlyServing: false,
      teamIpAllowlist: [],
      autoThresholdsEnabled: false,
      localDiskCapBytes: BigInt(5 * GB),
      diskWarnPercent: 80,
      diskOffloadNewPercent: 90,
      diskResumePercent: 70,
      diskEmergencyMigratePercent: 95,
      localDeleteGraceDays: 7,
      hysteresisCloudActive: false,
      cloudinaryHealthy: true,
      lastHealthError: null,
      credentialsConfigured: true,
      cloudName: 'demo-cloud',
      encryptedApiKey: 'v1:enc',
      encryptedApiSecret: 'v1:enc',
      encryptionKeyVersion: 'v1',
    };

    mockAssets = [
      {
        id: 'med_d1',
        originalName: 'betta-fish.webp',
        path: 'ads/drafts/images/med_d1/image.webp',
        storageKey: 'ads/drafts/images/med_d1/image.webp',
        storage: 'disk',
        cloudPublicId: null,
        cloudVersion: null,
        mimeType: 'image/webp',
        sizeBytes: BigInt(120_000),
        width: 800,
        height: 600,
        variants: {},
        entityType: 'LISTING',
        entityId: 'ad_001',
        status: 'READY',
        deletedAt: null,
        localDeletedAt: null,
        createdAt: new Date('2026-12-01T10:00:00Z'),
        updatedAt: new Date('2026-12-01T10:00:00Z'),
        owner: { id: 'u1', email: 'rahul@example.com', profile: { name: 'Rahul' } },
      },
      {
        id: 'med_d2',
        originalName: 'aquarium-tank.webp',
        path: 'ads/draft/images/med_d2/image.webp',
        storageKey: 'ads/draft/images/med_d2/image.webp',
        storage: 'cloudinary',
        cloudPublicId: 'ads/draft/images/med_d2/image',
        cloudVersion: '42',
        mimeType: 'image/webp',
        sizeBytes: BigInt(250_000),
        width: 1200,
        height: 900,
        variants: {},
        entityType: 'LISTING',
        entityId: 'ad_002',
        status: 'READY',
        deletedAt: null,
        localDeletedAt: new Date('2026-12-05T10:00:00Z'),
        createdAt: new Date('2026-12-02T10:00:00Z'),
        updatedAt: new Date('2026-12-02T10:00:00Z'),
        owner: { id: 'u1', email: 'rahul@example.com', profile: { name: 'Rahul' } },
      },
      {
        id: 'med_c1',
        originalName: 'invoice.jpg',
        path: 'chats/conv_alpha/attachments/msg_1.jpg',
        storageKey: 'chats/conv_alpha/attachments/msg_1.jpg',
        storage: 'disk',
        cloudPublicId: null,
        cloudVersion: null,
        mimeType: 'image/jpeg',
        sizeBytes: BigInt(80_000),
        width: 640,
        height: 480,
        variants: {},
        entityType: 'CHAT',
        entityId: 'conv_alpha',
        status: 'READY',
        deletedAt: null,
        localDeletedAt: null,
        createdAt: new Date('2026-12-03T10:00:00Z'),
        updatedAt: new Date('2026-12-03T10:00:00Z'),
        owner: { id: 'u2', email: 'anita@example.com', profile: { name: 'Anita' } },
      },
      {
        id: 'med_c2',
        originalName: 'receipt.webp',
        path: 'chats/conv_beta/attachments/msg_2.webp',
        storageKey: 'chats/conv_beta/attachments/msg_2.webp',
        storage: 'both',
        cloudPublicId: 'chats/conv_beta/attachments/msg_2',
        cloudVersion: '7',
        mimeType: 'image/webp',
        sizeBytes: BigInt(95_000),
        width: 900,
        height: 700,
        variants: {},
        entityType: 'CHAT',
        entityId: 'conv_beta',
        status: 'READY',
        deletedAt: null,
        localDeletedAt: null,
        createdAt: new Date('2026-12-04T10:00:00Z'),
        updatedAt: new Date('2026-12-04T10:00:00Z'),
        owner: { id: 'u3', email: 'vikram@example.com', profile: { name: 'Vikram' } },
      },
      {
        id: 'med_b1',
        originalName: 'promo-banner.webp',
        path: 'banners/promo.webp',
        storageKey: 'banners/promo.webp',
        storage: 'disk',
        cloudPublicId: null,
        cloudVersion: null,
        mimeType: 'image/webp',
        sizeBytes: BigInt(45_000),
        width: 1920,
        height: 480,
        variants: {},
        entityType: 'BANNER',
        entityId: 'ban_1',
        status: 'READY',
        deletedAt: null,
        localDeletedAt: null,
        createdAt: new Date('2026-12-05T10:00:00Z'),
        updatedAt: new Date('2026-12-05T10:00:00Z'),
        owner: { id: 'u1', email: 'rahul@example.com', profile: { name: 'Rahul' } },
      },
      {
        id: 'med_cat1',
        originalName: 'electronics-icon.webp',
        path: 'categories/med_cat1/icon/icon.webp',
        storageKey: 'categories/med_cat1/icon/icon.webp',
        storage: 'disk',
        cloudPublicId: null,
        cloudVersion: null,
        mimeType: 'image/webp',
        sizeBytes: BigInt(18_000),
        width: 128,
        height: 128,
        variants: {},
        entityType: 'CATEGORY',
        entityId: 'cat_1',
        status: 'READY',
        deletedAt: null,
        localDeletedAt: null,
        createdAt: new Date('2026-12-06T10:00:00Z'),
        updatedAt: new Date('2026-12-06T10:00:00Z'),
        owner: { id: 'u1', email: 'rahul@example.com', profile: { name: 'Rahul' } },
      },
    ];

    vi.spyOn(redisConfig, 'getCoreState').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'setCoreState').mockResolvedValue();
    vi.spyOn(redisConfig, 'getCache').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'setCache').mockResolvedValue();

    vi.spyOn(prisma.user, 'findUnique').mockImplementation(async (args: any) => {
      const id = args?.where?.id;
      const role = id === 'usr_sa' ? 'SUPER_ADMIN' : id === 'usr_admin' ? 'ADMIN' : 'MODERATOR';
      return {
        id,
        role,
        status: 'ACTIVE',
        phoneNumber: '+919999999999',
        email: `${role.toLowerCase()}@example.com`,
        capabilities: [],
        profile: { accountType: 'ADMIN' },
      } as any;
    });

    vi.spyOn(prisma.mediaSettings, 'findUnique').mockImplementation(async () => storedSettings);
    vi.spyOn(prisma.mediaSettings, 'upsert').mockImplementation(async (args: any) => {
      storedSettings = { ...storedSettings, ...(args.update || {}), ...(args.create ? {} : {}) };
      if (args?.update?.localDiskCapBytes !== undefined) {
        storedSettings.localDiskCapBytes = BigInt(args.update.localDiskCapBytes);
      }
      return storedSettings;
    });

    vi.spyOn(prisma.mediaAuditLog, 'create').mockResolvedValue({ id: 'audit_1' } as any);
    vi.spyOn(prisma.mediaMigrationJob, 'count').mockResolvedValue(0);

    (prisma.mediaAsset as any).aggregate = vi.fn().mockImplementation(async () => ({
      _count: { id: 3 },
      _sum: { sizeBytes: BigInt(mockUsedBytes) },
    }));

    vi.spyOn(prisma.mediaAsset, 'groupBy').mockResolvedValue([] as any);
    vi.spyOn(prisma.mediaAsset, 'count').mockResolvedValue(mockAssets.length);

    vi.spyOn(prisma.mediaAsset, 'findMany').mockImplementation(async (args: any) => {
      let filtered = [...mockAssets];
      const orClause = args?.where?.OR;
      if (Array.isArray(orClause)) {
        filtered = filtered.filter((row) =>
          orClause.some((cond: any) => {
            if (cond?.path?.startsWith) return row.path.startsWith(cond.path.startsWith);
            if (cond?.storageKey?.startsWith) return row.storageKey.startsWith(cond.storageKey.startsWith);
            return false;
          })
        );
      }
      if (args?.where?.id?.in) {
        const idSet = new Set(args.where.id.in);
        filtered = filtered.filter((row) => idSet.has(row.id));
      }
      return filtered as any;
    });
  });

  it('enforces 35% safety reserve guardrail & SuperAdmin-only cap modification', async () => {
    // 1. Used = 4 GB, Cap = 5 GB -> attempting 3.9 GB must fail (below used)
    const belowUsedRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/media/settings',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { localDiskCapGb: 3.9 },
    });
    expect(belowUsedRes.statusCode).toBe(400);
    expect(belowUsedRes.json().error.code).toBe('MEDIA_CAP_BELOW_USED');

    // 2. Attempting 4.2 GB must fail (cuts into 35% reserve of remaining 1 GB -> min safe = 4.35 GB)
    const belowReserveRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/media/settings',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { localDiskCapGb: 4.2 },
    });
    expect(belowReserveRes.statusCode).toBe(400);
    expect(belowReserveRes.json().error.code).toBe('MEDIA_CAP_BELOW_SAFE_RESERVE');

    // 3. Regular ADMIN (non-SuperAdmin) cannot modify cap -> 403
    const adminCapRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/media/settings',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { localDiskCapGb: 8 },
    });
    expect(adminCapRes.statusCode).toBe(403);
    expect(adminCapRes.json().error.code).toBe('SUPER_ADMIN_REQUIRED');

    // 4. SuperAdmin extending cap to 8 GB succeeds
    const validRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/media/settings',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { localDiskCapGb: 8 },
    });
    expect(validRes.statusCode).toBe(200);
    expect(Number(validRes.json().data.localDiskCapBytes)).toBe(8 * GB);
  });

  it('tracks local disk media bandwidth on /media GET 200 and surfaces reserve + bandwidth in health dashboard', async () => {
    const sampleDir = path.join(tempMediaRoot, 'categories');
    fs.mkdirSync(sampleDir, { recursive: true });
    const samplePayload = Buffer.alloc(4096, 65);
    fs.writeFileSync(path.join(sampleDir, 'bw-sample.webp'), samplePayload);

    const beforeHealth = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/health',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(beforeHealth.statusCode).toBe(200);
    const beforeBytes = beforeHealth.json().data.mediaStorage.bandwidthBytes;

    const mediaRes = await app.inject({
      method: 'GET',
      url: '/media/categories/bw-sample.webp',
    });
    expect(mediaRes.statusCode).toBe(200);

    const afterHealth = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/health',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(afterHealth.statusCode).toBe(200);
    const ms = afterHealth.json().data.mediaStorage;

    expect(ms.bandwidthBytes - beforeBytes).toBeGreaterThanOrEqual(4096);
    expect(ms.bandwidthRequests).toBeGreaterThanOrEqual(1);
    expect(ms.reservePercent).toBe(35);
    expect(ms.reserveBytes).toBe(Math.ceil(1 * GB * 0.35));
    expect(ms.minSafeCapBytes).toBe(4 * GB + Math.ceil(1 * GB * 0.35));
  });

  it('browses hierarchical filesystem (ads -> drafts -> images, chats -> id -> attachments) with search, storage filter & sort', async () => {
    // 1. Root level shows top-level directories only (ads, chats, banners)
    const rootRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer',
      headers: { authorization: `Bearer ${modToken}` }, // checks GET requires MEDIA_READ / ADMIN
    });
    // Moderator lacks SETTINGS_MANAGE/ADMIN? Verify expected status
    expect(rootRes.statusCode).toBe(403);

    const saRootRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer?sortBy=largest&sortOrder=desc',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(saRootRes.statusCode).toBe(200);
    const rootData = saRootRes.json().data;
    expect(rootData.folders.map((f: any) => f.name)).toEqual(['ads', 'chats', 'banners', 'categories']);
    expect(rootData.folders[0].fileCount).toBe(2);
    expect(rootData.folders[0].totalBytes).toBe(370_000);
    expect(rootData.files).toEqual([]);

    // Category med_* folder is stripped cleanly: categories -> icon
    const catRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer?prefix=categories',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(catRes.statusCode).toBe(200);
    expect(catRes.json().data.folders.map((f: any) => f.fullPath)).toEqual(['categories/icon']);

    const catIconRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer?prefix=categories/icon',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(catIconRes.statusCode).toBe(200);
    expect(catIconRes.json().data.files.map((f: any) => f.id)).toEqual(['med_cat1']);
    expect(catIconRes.json().data.files[0].uploadedBy).toEqual({
      id: 'u1',
      name: 'Rahul',
      email: 'rahul@example.com',
    });

    // 2. Drill down: ads -> drafts -> images
    const adsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer?prefix=ads',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(adsRes.json().data.folders.map((f: any) => f.fullPath)).toEqual(['ads/drafts']);

    const draftsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer?prefix=ads/drafts',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(draftsRes.json().data.folders.map((f: any) => f.fullPath)).toEqual(['ads/drafts/images']);

    const imagesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer?prefix=ads/drafts/images&sortBy=largest&sortOrder=desc',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    const imagesData = imagesRes.json().data;
    expect(imagesData.folders).toEqual([]);
    expect(imagesData.files.map((f: any) => f.id)).toEqual(['med_d2', 'med_d1']);
    expect(imagesData.files[0].storageLocation).toBe('Cloudinary');
    expect(imagesData.files[0].thumbUrl).toBe('/media/ads/draft/images/med_d2/image.webp?preset=thumb');

    // 3. Filter inside ads/drafts/images by search & storage
    const cloudOnlyImagesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer?prefix=ads/drafts/images&storage=cloudinary',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(cloudOnlyImagesRes.json().data.files.map((f: any) => f.id)).toEqual(['med_d2']);

    // 4. Chats drill-down + search filter
    const chatsSearchRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer?prefix=chats&search=conv_beta',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(chatsSearchRes.json().data.folders.map((f: any) => f.name)).toEqual(['conv_beta']);

    const chatAttachRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/offload/explorer?prefix=chats/conv_alpha/attachments',
      headers: { authorization: `Bearer ${superAdminToken}` },
    });
    expect(chatAttachRes.json().data.files.map((f: any) => f.id)).toEqual(['med_c1']);
    expect(chatAttachRes.json().data.files[0].entityId).toBe('conv_alpha');
  });

  it('returns actionable conflict details for already-pending migration jobs and allows re-queuing stuck PENDING jobs', async () => {
    const pendingJob = {
      id: 'job_restore_pending_1',
      jobType: 'RESTORE_TO_DISK',
      status: 'PENDING',
      dryRun: false,
      totalFiles: 5,
      totalBytes: BigInt(1024),
      processedFiles: 0,
      succeededFiles: 0,
      failedFiles: 0,
      skippedFiles: 0,
      lastCursorId: null,
      batchSize: 50,
      delayMs: 50,
      createdAt: new Date(),
    };

    vi.spyOn(prisma.mediaMigrationJob, 'findFirst').mockResolvedValue(pendingJob as any);

    const startConflictRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/jobs',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { jobType: 'RESTORE_TO_DISK', dryRun: false },
    });
    expect(startConflictRes.statusCode).toBe(409);
    const conflictJson = startConflictRes.json();
    expect(conflictJson.error.code).toBe('MIGRATION_ALREADY_RUNNING');
    expect(conflictJson.error.details).toEqual({
      jobId: 'job_restore_pending_1',
      jobType: 'RESTORE_TO_DISK',
      status: 'PENDING',
    });

    vi.spyOn(redisConfig, 'isRedisHealthy').mockResolvedValue(true);
    vi.spyOn(prisma.mediaMigrationJob, 'findUnique').mockResolvedValue(pendingJob as any);
    vi.spyOn(prisma.mediaMigrationJob, 'update').mockResolvedValue(pendingJob as any);
    const queueSpy = vi.spyOn(mediaJob, 'queueMediaOffloadJob').mockResolvedValue({ id: 'q_1' } as any);

    const retryRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/jobs/job_restore_pending_1/control',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { action: 'RETRY' },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(queueSpy).toHaveBeenCalledTimes(1);
    expect(queueSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        migrationJobId: 'job_restore_pending_1',
        jobType: 'RESTORE_TO_DISK',
      })
    );

    // Also verifies stale RUNNING recovery when Redis queue has no active entry
    const staleRunningJob = { ...pendingJob, id: 'job_stale_running', status: 'RUNNING' };
    vi.spyOn(prisma.mediaMigrationJob, 'findUnique').mockResolvedValue(staleRunningJob as any);
    vi.spyOn(prisma.mediaMigrationJob, 'update').mockResolvedValue({ ...staleRunningJob, status: 'PENDING' } as any);
    const staleRetryRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/offload/jobs/job_stale_running/control',
      headers: { authorization: `Bearer ${superAdminToken}` },
      payload: { action: 'RETRY' },
    });
    expect(staleRetryRes.statusCode).toBe(200);
    expect(queueSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        migrationJobId: 'job_stale_running',
      })
    );
  });
});
