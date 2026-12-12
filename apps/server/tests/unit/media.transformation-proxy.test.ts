import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { Readable } from 'stream';
import { FastifyInstance } from 'fastify';
import {
  CloudinaryDriver,
  DEFAULT_MEDIA_TRANSFORMATION_CONFIG,
  applyUnifiedSharpTransformations,
  isPrivateChatMediaPath,
  normalizeMediaTransformationConfig,
  renderCanaryConfig,
  renderOffloadedMap,
  resolveEffectiveCloudDeliveryType,
  toCloudinaryTransformations,
} from '@olx/shared';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/config/prisma';
import * as redisConfig from '../../src/config/redis';
import { MediaSettingsService } from '../../src/modules/media/media-settings.service';
import { OffloadedPathsCacheService } from '../../src/modules/media/offloaded-paths-cache.service';
import { generateMediaTransformPreview } from '../../src/modules/media/media-transform-preview.service';

describe('Decoupled Media Transformations & Website Origin Proxy Security', () => {
  let app: FastifyInstance;
  let tempMediaRoot: string;

  beforeEach(async () => {
    vi.restoreAllMocks();
    MediaSettingsService.invalidateCache();
    OffloadedPathsCacheService.resetForTests();

    tempMediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-transform-proxy-'));
    process.env.MEDIA_ROOT = tempMediaRoot;

    vi.spyOn(redisConfig, 'getCoreState').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'getCache').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'setCache').mockResolvedValue(undefined);
    vi.spyOn(redisConfig, 'isRedisHealthy').mockResolvedValue(false);

    vi.spyOn(prisma.mediaSettings, 'findUnique').mockResolvedValue({
      id: 'default',
      storageMode: 'both',
      servingMode: 'cloudinary',
      canaryPercent: 50,
      teamOnlyServing: false,
      autoThresholdsEnabled: false,
      diskWarnPercent: 80,
      diskOffloadNewPercent: 90,
      diskResumePercent: 70,
      diskEmergencyMigratePercent: 95,
      localDeleteGraceDays: 7,
      localDiskCapBytes: BigInt(5 * 1024 ** 3),
      proxyThroughWebsite: true,
      cloudinaryAccessType: 'authenticated',
      cloudName: 'dxefgwzgz',
      encryptedApiKey: 'v1:mock:key',
      encryptedApiSecret: 'v1:mock:secret',
      credentialKeyVersion: 'v1',
      credentialsConfigured: true,
      lastConnectionTestAt: new Date(),
      lastConnectionTestOk: true,
      optimizationFormat: 'webp',
      optimizationQuality: 80,
      smartCompression: true,
      maxResizeWidth: 1600,
      maxResizeHeight: 1200,
      transformationConfig: DEFAULT_MEDIA_TRANSFORMATION_CONFIG,
      teamIpAllowlist: [],
      hysteresisCloudActive: false,
      cloudinaryHealthy: true,
      lastHealthCheckAt: null,
      lastHealthError: null,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);

    app = await buildApp();
  });

  afterEach(async () => {
    await app.close().catch(() => {});
    if (tempMediaRoot && fs.existsSync(tempMediaRoot)) {
      fs.rmSync(tempMediaRoot, { recursive: true, force: true });
    }
  });

  it('compiles all 6 decoupled switches identically to Cloudinary transformation arrays', () => {
    const cfg = normalizeMediaTransformationConfig({
      resizing: { enabled: true, width: 250, height: 400, crop: 'fill', gravity: 'auto' },
      formatConversion: { enabled: true, format: 'auto' },
      effects: {
        enabled: true,
        angle: 20,
        grayscale: false,
        blur: 0,
        sharpen: 0,
        brightness: 0,
        contrast: 0,
        outline: { enabled: true, width: 6, color: 'brown' },
      },
      overlay: { enabled: true, mode: 'text', text: 'BLX Verified', gravity: 'south_east', opacity: 80, fontSize: 22, color: '#FFFFFF' },
      optimization: { enabled: true, quality: 'auto', stripMetadata: true, progressive: true, smartCompression: true },
      responsive: { enabled: true, breakpoints: [320, 640], dprAuto: true, generatePresets: ['thumb', 'card'] },
    });

    const sdkSteps = toCloudinaryTransformations(cfg);
    expect(sdkSteps[0]).toEqual({ width: 250, height: 400, crop: 'fill', gravity: 'auto' });
    expect(sdkSteps).toContainEqual({ angle: 20 });
    expect(sdkSteps).toContainEqual({ effect: 'outline:6', color: 'brown' });
    expect(sdkSteps).toContainEqual({ quality: 'auto', flags: 'strip_profile' });
    expect(sdkSteps).toContainEqual({ fetch_format: 'auto' });
    expect(sdkSteps).toContainEqual({ dpr: 'auto' });

    const disabledCfg = normalizeMediaTransformationConfig({
      resizing: { enabled: false },
      formatConversion: { enabled: false },
      effects: { enabled: false, angle: 45, outline: { enabled: true, width: 8, color: 'red' } },
      overlay: { enabled: false },
      optimization: { enabled: false },
      responsive: { enabled: false },
    });
    expect(toCloudinaryTransformations(disabledCfg)).toEqual([]);
  });

  it('applies unified Sharp pipeline identically across resize, format, effects, outline, and overlay', async () => {
    const basePng = await sharp({
      create: { width: 400, height: 300, channels: 4, background: { r: 24, g: 112, b: 184, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const cfg = normalizeMediaTransformationConfig({
      resizing: { enabled: true, width: 250, height: 400, crop: 'fill', gravity: 'center' },
      formatConversion: { enabled: true, format: 'webp' },
      effects: {
        enabled: true,
        angle: 0,
        grayscale: true,
        blur: 0,
        sharpen: 50,
        brightness: 0,
        contrast: 10,
        outline: { enabled: true, width: 5, color: '#8B4513' },
      },
      overlay: { enabled: true, mode: 'text', text: 'BLX TEST', gravity: 'south_east', opacity: 80, fontSize: 18, color: '#FFFFFF' },
      optimization: { enabled: true, quality: 75, stripMetadata: true, progressive: true, smartCompression: true },
    });

    const out = await applyUnifiedSharpTransformations(sharp, basePng, cfg);
    expect(out.format).toBe('webp');
    expect(out.mimeType).toBe('image/webp');
    // 250 + 5*2 border = 260, 400 + 5*2 border = 410
    expect(out.width).toBe(260);
    expect(out.height).toBe(410);
    expect(out.sizeBytes).toBeGreaterThan(100);
  });

  it('generates signed authenticated Cloudinary delivery URLs with CloudinaryDriver SDK helpers', async () => {
    const driver = new CloudinaryDriver({
      getConfig: async () => ({
        cloudName: 'dxefgwzgz',
        apiKey: '998877665544',
        apiSecret: 'super_secret_key_for_signing',
      }),
      defaultDeliveryType: 'authenticated',
    });

    const signed = await driver.signedUrl('ads/drafts/images/med_123/image.webp', {
      deliveryType: 'authenticated',
      version: '1796950672',
      transformations: toCloudinaryTransformations(
        normalizeMediaTransformationConfig({
          resizing: { enabled: true, width: 250, height: 400, crop: 'fill' },
          formatConversion: { enabled: true, format: 'auto' },
        })
      ),
    });

    expect(signed).toContain('https://res.cloudinary.com/dxefgwzgz/image/authenticated/s--');
    expect(signed).toContain('/v1796950672/ads/drafts/images/med_123/image.webp');
  });

  it('keeps /media/* responses strictly on first-party website origin (never 302 to res.cloudinary.com) and supports presets', async () => {
    const sampleWebp = await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 40, g: 160, b: 120 } },
    })
      .webp()
      .toBuffer();

    OffloadedPathsCacheService.seedInMemory([
      { path: 'ads/drafts/images/med_proxy_1/image.webp', version: '1796950672' },
    ]);

    const proxySpy = vi.spyOn(OffloadedPathsCacheService, 'fetchProxiedCloudAsset').mockResolvedValue({
      stream: Readable.from(sampleWebp),
      expectedSize: sampleWebp.length,
      cloudPublicId: 'ads/drafts/images/med_proxy_1/image',
      cloudVersion: '1796950672',
      contentType: 'image/webp',
      deliveryType: 'authenticated',
    });

    const res = await app.inject({
      method: 'GET',
      url: '/media/ads/drafts/images/med_proxy_1/image.webp?preset=thumb',
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers.location).toBeUndefined();
    expect(res.headers['x-media-origin']).toBe('website-proxy');
    expect(res.headers['content-type']).toBe('image/webp');
    expect(proxySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        relativePath: 'ads/drafts/images/med_proxy_1/image.webp',
        preset: 'thumb',
      })
    );

    // Nginx canary config must force * "disk" when proxyThroughWebsite is true
    const canaryConf = renderCanaryConfig({
      servingMode: 'cloudinary',
      canaryPercent: 100,
      teamOnlyServing: false,
      proxyThroughWebsite: true,
      cloudName: 'dxefgwzgz',
      cloudinaryHealthy: true,
    });
    expect(canaryConf).toContain('* "disk";');
    expect(canaryConf).toContain('default "";');

    // Live admin preview helper renders real data URI + transformation array
    vi.spyOn(prisma.mediaAsset, 'findFirst').mockResolvedValue(null);
    const preview = await generateMediaTransformPreview({
      preset: 'thumb',
      transformationConfig: {
        formatConversion: { enabled: true, format: 'webp' },
        effects: { enabled: true, outline: { enabled: true, width: 4, color: '#8B4513' } },
      },
    });
    expect(preview.previewDataUrl.startsWith('data:image/webp;base64,')).toBe(true);
    expect(preview.cloudinaryTransformations.length).toBeGreaterThan(0);
  });

  it('serves public SEO media publicly while enforcing strict authenticated delivery + login guard on private chats/', async () => {
    const sampleWebp = await sharp({
      create: { width: 320, height: 240, channels: 3, background: { r: 20, g: 120, b: 200 } },
    })
      .webp()
      .toBuffer();

    // 1. Public category disk image is publicly crawlable without login & has long public cache headers
    const catRel = 'categories/electronics/icon.webp';
    const catFull = path.join(tempMediaRoot, catRel);
    fs.mkdirSync(path.dirname(catFull), { recursive: true });
    fs.writeFileSync(catFull, sampleWebp);

    const publicRes = await app.inject({
      method: 'GET',
      url: '/media/categories/electronics/icon.webp',
    });
    expect(publicRes.statusCode).toBe(200);
    expect(publicRes.headers['cache-control']).toBe('public, max-age=2592000, immutable');

    // 2. Private chat image on disk & offloaded in cloud: reject anonymous (401) & encoded bypass attempts
    const chatRel = 'chats/conv-secret-1/attachments/med_chat_1/image.webp';
    const chatFull = path.join(tempMediaRoot, chatRel);
    fs.mkdirSync(path.dirname(chatFull), { recursive: true });
    fs.writeFileSync(chatFull, sampleWebp);

    const anonChatRes = await app.inject({
      method: 'GET',
      url: `/media/${chatRel}`,
    });
    expect(anonChatRes.statusCode).toBe(401);

    const encodedAnonRes = await app.inject({
      method: 'GET',
      url: '/media/chats%2Fconv-secret-1%2Fattachments%2Fmed_chat_1%2Fimage.webp',
    });
    expect(encodedAnonRes.statusCode).toBe(401);

    const uploadsAnonRes = await app.inject({
      method: 'GET',
      url: `/uploads/${chatRel}`,
    });
    expect(uploadsAnonRes.statusCode).toBe(401);

    // 3. Unrelated logged-in user gets 403 Forbidden
    vi.spyOn(prisma.user, 'findUnique').mockImplementation((async (args: any) => {
      const uid = args?.where?.id;
      if (uid === 'user-stranger') {
        return { id: 'user-stranger', role: 'USER', status: 'ACTIVE', phoneNumber: null, email: 's@test.com', capabilities: null, profile: null } as any;
      }
      if (uid === 'user-buyer') {
        return { id: 'user-buyer', role: 'USER', status: 'ACTIVE', phoneNumber: null, email: 'b@test.com', capabilities: null, profile: null } as any;
      }
      if (uid === 'staff-mod') {
        return { id: 'staff-mod', role: 'MODERATOR', status: 'ACTIVE', phoneNumber: null, email: 'm@test.com', capabilities: null, profile: null } as any;
      }
      return null;
    }) as any);

    vi.spyOn(prisma.conversation, 'findUnique').mockResolvedValue({
      buyerId: 'user-buyer',
      sellerId: 'user-seller',
    } as any);
    vi.spyOn(prisma.mediaAsset, 'findFirst').mockResolvedValue(null);

    const strangerToken = (app as any).jwt.sign({ userId: 'user-stranger', role: 'USER' });
    const strangerRes = await app.inject({
      method: 'GET',
      url: `/media/${chatRel}`,
      headers: { cookie: `access_token=${strangerToken}` },
    });
    expect(strangerRes.statusCode).toBe(403);

    // 4. Conversation buyer gets 200 OK with strict private no-store cache headers
    const buyerToken = (app as any).jwt.sign({ userId: 'user-buyer', role: 'USER' });
    const buyerDiskRes = await app.inject({
      method: 'GET',
      url: `/media/${chatRel}`,
      headers: { cookie: `access_token=${buyerToken}` },
    });
    expect(buyerDiskRes.statusCode).toBe(200);
    expect(buyerDiskRes.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(String(buyerDiskRes.headers.vary)).toContain('Cookie');
    expect(buyerDiskRes.headers['access-control-allow-origin']).toBeUndefined();

    // 5. Staff via admin_access_token on <img> request (without x-app-context) also gets 200 OK
    const staffToken = (app as any).jwt.sign({ userId: 'staff-mod', role: 'MODERATOR' });
    const staffDiskRes = await app.inject({
      method: 'GET',
      url: `/media/${chatRel}`,
      headers: { cookie: `admin_access_token=${staffToken}` },
    });
    expect(staffDiskRes.statusCode).toBe(200);
    expect(staffDiskRes.headers['cache-control']).toBe('private, no-store, max-age=0');

    // 6. Offloaded chats/ asset with local disk deleted & global proxyThroughWebsite=false MUST NOT 302 redirect
    fs.unlinkSync(chatFull);
    MediaSettingsService.invalidateCache();
    vi.spyOn(prisma.mediaSettings, 'findUnique').mockResolvedValue({
      id: 'default',
      storageMode: 'both',
      servingMode: 'cloudinary',
      canaryPercent: 100,
      teamOnlyServing: false,
      autoThresholdsEnabled: false,
      diskWarnPercent: 80,
      diskOffloadNewPercent: 90,
      diskResumePercent: 70,
      diskEmergencyMigratePercent: 95,
      localDeleteGraceDays: 7,
      localDiskCapBytes: BigInt(5 * 1024 ** 3),
      proxyThroughWebsite: false,
      cloudinaryAccessType: 'upload',
      cloudName: 'dxefgwzgz',
      encryptedApiKey: 'v1:mock:key',
      encryptedApiSecret: 'v1:mock:secret',
      credentialKeyVersion: 'v1',
      credentialsConfigured: true,
      lastConnectionTestAt: new Date(),
      lastConnectionTestOk: true,
      optimizationFormat: 'webp',
      optimizationQuality: 80,
      smartCompression: true,
      maxResizeWidth: 1600,
      maxResizeHeight: 1200,
      transformationConfig: DEFAULT_MEDIA_TRANSFORMATION_CONFIG,
      teamIpAllowlist: [],
      hysteresisCloudActive: false,
      cloudinaryHealthy: true,
      lastHealthCheckAt: null,
      lastHealthError: null,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);

    OffloadedPathsCacheService.seedInMemory([
      { path: chatRel, version: '1796950672', deliveryType: 'authenticated' },
    ]);

    const chatOffloadState = await OffloadedPathsCacheService.checkOffloadedState(chatRel);
    expect(chatOffloadState.proxyThroughWebsite).toBe(true);
    expect(chatOffloadState.directRedirectUrl).toBeNull();
    expect(chatOffloadState.deliveryType).toBe('authenticated');

    const proxySpy = vi.spyOn(OffloadedPathsCacheService, 'fetchProxiedCloudAsset').mockResolvedValue({
      stream: Readable.from(sampleWebp),
      expectedSize: sampleWebp.length,
      cloudPublicId: 'chats/conv-secret-1/attachments/med_chat_1/image',
      cloudVersion: '1796950672',
      contentType: 'image/webp',
      deliveryType: 'authenticated',
    });

    const buyerCloudProxyRes = await app.inject({
      method: 'GET',
      url: `/media/${chatRel}`,
      headers: { cookie: `access_token=${buyerToken}` },
    });
    expect(buyerCloudProxyRes.statusCode).toBe(200);
    expect(buyerCloudProxyRes.headers.location).toBeUndefined();
    expect(buyerCloudProxyRes.headers['x-media-origin']).toBe('website-proxy');
    expect(buyerCloudProxyRes.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(proxySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        relativePath: chatRel,
        deliveryTypeHint: 'authenticated',
      })
    );

    // 7. Helper guards: strict authenticated for chats/, configurable for public ads/, excluded from Nginx offloaded.map
    expect(isPrivateChatMediaPath(chatRel)).toBe(true);
    expect(isPrivateChatMediaPath('ads/drafts/images/med_1/image.webp')).toBe(false);
    expect(resolveEffectiveCloudDeliveryType(chatRel, 'upload')).toBe('authenticated');
    expect(resolveEffectiveCloudDeliveryType('ads/drafts/images/med_1/image.webp', 'upload')).toBe('upload');

    const renderedMap = renderOffloadedMap([
      { path: 'ads/drafts/images/med_1/image.webp', cloudVersion: '101' },
      { path: chatRel, cloudVersion: '102' },
    ]);
    expect(renderedMap).toContain('/media/ads/drafts/images/med_1/image.webp');
    expect(renderedMap).not.toContain('conv-secret-1');
  });
});
