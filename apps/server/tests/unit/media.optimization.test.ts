import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MEDIA_IMAGE_PROFILES, resolveMediaImageProfile } from '@olx/shared';
import {
  cleanStorageKey,
  formatAdImage,
  toPublicMediaUrl,
} from '../../src/shared/utils/media-url.util';
import { MediaService } from '../../src/modules/media/media.service';
import * as mediaJob from '../../src/jobs/media.job';
import { prisma } from '../../src/config/prisma';
import { DiskStorageAdapter } from '../../src/integrations/storage/storage.adapter';

describe('Media Storage & Optimization Profiles', () => {
  it('assigns compact resource-specific image profiles', () => {
    const category = resolveMediaImageProfile('categories');
    expect(category.maxWidth).toBe(256);
    expect(category.maxHeight).toBe(256);
    expect(category.preserveTransparency).toBe(true);
    expect(category.thumbMaxWidth).toBeUndefined();

    const user = resolveMediaImageProfile('USER');
    expect(user.maxWidth).toBe(320);
    expect(user.fit).toBe('cover');
    expect(user.thumbMaxWidth).toBeUndefined();

    const listing = resolveMediaImageProfile('LISTING');
    expect(listing.maxWidth).toBe(1280);
    expect(listing.thumbMaxWidth).toBe(480);
    expect(listing.thumbQuality).toBe(75);
    expect(listing.quality).toBe(82);

    const chat = resolveMediaImageProfile('chats');
    expect(chat.maxWidth).toBe(1280);
    expect(chat.thumbMaxWidth).toBeUndefined();

    const banner = resolveMediaImageProfile('BANNER');
    expect(banner.maxWidth).toBe(1600);
    expect(banner.maxHeight).toBe(900);
    expect(banner.thumbMaxWidth).toBeUndefined();
    expect(MEDIA_IMAGE_PROFILES.LISTING.thumbMaxWidth).toBe(480);
  });

  it('strips query parameters and hashes cleanly when normalizing storage keys', () => {
    expect(
      cleanStorageKey('http://localhost:5000/media/categories/med_abc/icon/image.webp?retry=2')
    ).toBe('categories/med_abc/icon/image.webp');
    expect(
      cleanStorageKey('/media/users/usr_1/avatar/med_xyz/image.webp#cache')
    ).toBe('users/usr_1/avatar/med_xyz/image.webp');
  });

  it('prefers thumb variant for card thumbnailUrl while keeping url/displayUrl full size', () => {
    const formatted = formatAdImage({
      id: 'img_1',
      mediaAssetId: 'med_123',
      isCover: true,
      mediaAsset: {
        id: 'med_123',
        storageKey: 'ads/ad_1/images/med_123/image.webp',
        sizeBytes: BigInt(45000),
        variants: {
          url: '/media/ads/ad_1/images/med_123/image.webp',
          thumb: '/media/ads/ad_1/images/med_123/thumb.webp',
        },
      },
    });

    expect(formatted.url).toBe(toPublicMediaUrl('ads/ad_1/images/med_123/image.webp'));
    expect(formatted.displayUrl).toBe(formatted.url);
    expect(formatted.originalUrl).toBe(formatted.url);
    expect(formatted.thumbnailUrl).toBe(toPublicMediaUrl('ads/ad_1/images/med_123/thumb.webp'));
  });

  it('falls back to main url for thumbnailUrl when no thumb variant exists', () => {
    const formatted = formatAdImage({
      id: 'img_2',
      mediaAssetId: 'med_456',
      mediaAsset: {
        id: 'med_456',
        storageKey: 'ads/ad_2/images/med_456/image.webp',
        sizeBytes: BigInt(32000),
        variants: { url: '/media/ads/ad_2/images/med_456/image.webp' },
      },
    });

    expect(formatted.thumbnailUrl).toBe(formatted.url);
  });
});

describe('MediaService.finalizeQueuedImages resource waits', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('waits for categories uploads so compact WebP is ready and populates dimensions', async () => {
    const waitSpy = vi.spyOn(mediaJob, 'waitForMediaJob').mockResolvedValue({
      status: 'READY',
      width: 256,
      height: 256,
      storageKey: 'categories/med_cat1/icon/med_cat1/image.webp',
    });

    vi.spyOn(prisma.mediaAsset, 'findMany').mockResolvedValue([
      {
        id: 'med_cat1',
        status: 'READY',
        width: 256,
        height: 256,
        variants: { url: '/media/categories/med_cat1/icon/med_cat1/image.webp' },
        failureReason: null,
      } as any,
    ]);

    const writeSpy = vi.spyOn(DiskStorageAdapter.prototype, 'writeVariantFile');
    const staged: any[] = [
      {
        mediaId: 'med_cat1',
        originalName: 'car.png',
        storageKey: 'categories/med_cat1/icon/med_cat1/image.webp',
        tempPath: '/tmp/cat.tmp',
        job: { id: 'med_cat1' },
        status: 'processing',
        variants: { url: '/media/categories/med_cat1/icon/med_cat1/image.webp' },
      },
    ];

    await MediaService.finalizeQueuedImages(staged, 'categories');

    expect(waitSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(staged[0].status).toBe('ready');
    expect(staged[0].width).toBe(256);
    expect(staged[0].height).toBe(256);
  });

  it('populates thumb variant on ads uploads when worker returns thumbKey', async () => {
    vi.spyOn(mediaJob, 'waitForMediaJob').mockResolvedValue({
      status: 'READY',
      width: 1280,
      height: 960,
      storageKey: 'ads/ad_1/images/med_ad1/image.webp',
      thumbKey: 'ads/ad_1/images/med_ad1/thumb.webp',
    });

    vi.spyOn(prisma.mediaAsset, 'findMany').mockResolvedValue([
      {
        id: 'med_ad1',
        status: 'READY',
        width: 1280,
        height: 960,
        variants: {
          url: '/media/ads/ad_1/images/med_ad1/image.webp',
          thumb: '/media/ads/ad_1/images/med_ad1/thumb.webp',
        },
        failureReason: null,
      } as any,
    ]);

    const staged: any[] = [
      {
        mediaId: 'med_ad1',
        originalName: 'phone.jpg',
        storageKey: 'ads/ad_1/images/med_ad1/image.webp',
        tempPath: '/tmp/phone.tmp',
        job: { id: 'med_ad1' },
        status: 'processing',
        variants: { url: '/media/ads/ad_1/images/med_ad1/image.webp' },
      },
    ];

    await MediaService.finalizeQueuedImages(staged, 'ads');

    expect(staged[0].thumbKey).toBe('ads/ad_1/images/med_ad1/thumb.webp');
    expect(staged[0].variants.thumb).toContain('/media/ads/ad_1/images/med_ad1/thumb.webp');
  });
});
