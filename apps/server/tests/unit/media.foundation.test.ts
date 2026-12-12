import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import {
  DiskDriver,
  normalizeRelativeMediaPath,
} from '@olx/shared';
import {
  DEFAULT_MEDIA_SETTINGS,
  MediaSettingsService,
} from '../../src/modules/media/media-settings.service';
import { StorageManager } from '../../src/modules/media/storage/storage.manager';
import { prisma } from '../../src/config/prisma';

describe('Step 2: DiskDriver & Path Traversal Protection', () => {
  let rootDir: string;
  let driver: DiskDriver;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-disk-driver-'));
    driver = new DiskDriver(rootDir);
  });

  afterEach(async () => {
    await fs.promises.rm(rootDir, { recursive: true, force: true }).catch(() => {});
  });

  it('rejects traversal, full URLs, null bytes, and sibling directory prefix bypasses', async () => {
    expect(() => normalizeRelativeMediaPath('../etc/passwd')).toThrow(/Security Exception/);
    expect(() => normalizeRelativeMediaPath('ads/../../secret.jpg')).toThrow(/Security Exception/);
    expect(() => normalizeRelativeMediaPath('https://res.cloudinary.com/demo/img.webp')).toThrow(/Security Exception/);
    expect(() => normalizeRelativeMediaPath('/media\0/x.webp')).toThrow(/Security Exception/);
    expect(() => normalizeRelativeMediaPath('C:\\Windows\\system.ini')).toThrow(/Security Exception/);

    expect(normalizeRelativeMediaPath('/ads/123/image.webp')).toBe('ads/123/image.webp');
    expect(normalizeRelativeMediaPath('ads\\123\\thumb.webp')).toBe('ads/123/thumb.webp');

    // Verify sibling directory prefix check cannot pass
    const siblingDir = `${rootDir}-evil`;
    fs.mkdirSync(siblingDir, { recursive: true });
    try {
      await expect(driver.exists('../' + path.basename(siblingDir) + '/pwn.jpg')).rejects.toThrow(/Security Exception/);
    } finally {
      await fs.promises.rm(siblingDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('implements put, get, stat (with sha256 checksum), exists, move, delete, and relative preset urls', async () => {
    const payload = Buffer.from('step2-test-webp-bytes');
    const putRes = await driver.put('ads/ad_1/image.webp', payload, { contentType: 'image/webp' });

    expect(putRes.path).toBe('ads/ad_1/image.webp');
    expect(putRes.size).toBe(payload.length);
    expect(putRes.checksum).toHaveLength(64);
    expect(await driver.exists('ads/ad_1/image.webp')).toBe(true);

    const stat = await driver.stat('ads/ad_1/image.webp');
    expect(stat).not.toBeNull();
    expect(stat?.size).toBe(payload.length);
    expect(stat?.checksum).toBe(putRes.checksum);
    expect(stat?.contentType).toBe('image/webp');

    // Stream write + read verification
    await driver.put('ads/ad_2/stream.webp', Readable.from([Buffer.from('streamed-bytes')]));
    const stream = await driver.get('ads/ad_2/stream.webp');
    const readChunks: Buffer[] = [];
    for await (const chunk of stream) {
      readChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    expect(Buffer.concat(readChunks).toString('utf8')).toBe('streamed-bytes');

    // Move
    await driver.move('ads/ad_2/stream.webp', 'ads/ad_2/moved.webp');
    expect(await driver.exists('ads/ad_2/stream.webp')).toBe(false);
    expect(await driver.exists('ads/ad_2/moved.webp')).toBe(true);

    // Relative URL + named preset mapping (no raw transformation strings)
    expect(driver.url('ads/ad_1/image.webp')).toBe('/media/ads/ad_1/image.webp');
    expect(driver.url('ads/ad_1/image.webp', 'thumb')).toBe('/media/ads/ad_1/presets/thumb.webp');
    expect(driver.url('ads/ad_1/image.webp', 'card')).toBe('/media/ads/ad_1/presets/card.webp');

    // Delete is idempotent
    await driver.delete('ads/ad_1/image.webp');
    await driver.delete('ads/ad_1/image.webp');
    expect(await driver.exists('ads/ad_1/image.webp')).toBe(false);
    expect(await driver.stat('ads/ad_1/image.webp')).toBeNull();
  });
});

describe('Step 2: MediaSettingsService & StorageManager (Flags Default OFF)', () => {
  let rootDir: string;
  let manager: StorageManager;

  beforeEach(() => {
    vi.restoreAllMocks();
    MediaSettingsService.invalidateCache();
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-storage-mgr-'));
    manager = new StorageManager({ diskDriver: new DiskDriver(rootDir) });
  });

  afterEach(async () => {
    await fs.promises.rm(rootDir, { recursive: true, force: true }).catch(() => {});
  });

  it('defaults to disk-only storage & serving with all flags OFF and never exposes encrypted fields', async () => {
    vi.spyOn(prisma.mediaSettings, 'findUnique').mockResolvedValue(null);

    const pub = await MediaSettingsService.getPublicSettings();
    expect(pub.storageMode).toBe('disk');
    expect(pub.servingMode).toBe('disk');
    expect(pub.canaryPercent).toBe(0);
    expect(pub.teamOnlyServing).toBe(false);
    expect(pub.autoThresholdsEnabled).toBe(false);
    expect(pub.credentialsConfigured).toBe(false);
    expect((pub as any).encryptedApiKey).toBeUndefined();
    expect((pub as any).encryptedApiSecret).toBeUndefined();
  });

  it('blocks enabling cloud mode until Cloudinary credentials are configured', async () => {
    vi.spyOn(prisma.mediaSettings, 'findUnique').mockResolvedValue({
      ...DEFAULT_MEDIA_SETTINGS,
      createdAt: new Date(),
      updatedAt: new Date(),
      encryptedApiKey: null,
      encryptedApiSecret: null,
    } as any);

    await expect(
      MediaSettingsService.updateSettings({ storageMode: 'both' }, 'admin_1')
    ).rejects.toMatchObject({ statusCode: 400, code: 'CLOUDINARY_NOT_CONFIGURED' });

    const upsertSpy = vi.spyOn(prisma.mediaSettings, 'upsert').mockResolvedValue({
      ...DEFAULT_MEDIA_SETTINGS,
      localDeleteGraceDays: 14,
      optimizationQuality: 85,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    const auditSpy = vi.spyOn(prisma.mediaAuditLog, 'create').mockResolvedValue({} as any);
    vi.spyOn(prisma.mediaSettings, 'findUnique').mockResolvedValue({
      ...DEFAULT_MEDIA_SETTINGS,
      localDeleteGraceDays: 14,
      optimizationQuality: 85,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);

    const updated = await MediaSettingsService.updateSettings(
      { localDeleteGraceDays: 14, optimizationQuality: 85 },
      'admin_1',
      '10.0.0.10'
    );
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorUserId: 'admin_1',
          action: 'MEDIA_SETTINGS_UPDATED',
          targetType: 'MEDIA_SETTINGS',
        }),
      })
    );
    expect(updated.localDeleteGraceDays).toBe(14);
    expect(updated.optimizationQuality).toBe(85);
  });

  it('writes and reads through DiskDriver cleanly by default and rejects unconfigured cloud backend', async () => {
    vi.spyOn(prisma.mediaSettings, 'findUnique').mockResolvedValue(null);

    const { primary, storedIn } = await manager.put('categories/med_1/icon.webp', Buffer.from('icon-webp'));
    expect(storedIn).toBe('disk');
    expect(primary.path).toBe('categories/med_1/icon.webp');
    expect(manager.url('categories/med_1/icon.webp', { preset: 'thumb' })).toBe('/media/categories/med_1/presets/thumb.webp');

    await expect(
      manager.put('categories/med_2/icon.webp', Buffer.from('x'), { targetMode: 'cloudinary' })
    ).rejects.toMatchObject({ statusCode: 503, code: 'CLOUD_DRIVER_UNAVAILABLE' });
  });
});
