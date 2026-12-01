import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const waitForMediaJobMock = vi.fn();
const findManyMock = vi.fn();
const writeVariantFileMock = vi.fn();
const tempRoot = path.join(process.cwd(), 'test-media-finalize');

vi.mock('../../src/jobs/media.job', () => ({
  queueMediaProcessingJob: vi.fn(),
  waitForMediaJob: (...args: any[]) => waitForMediaJobMock(...args),
}));

vi.mock('../../src/config/prisma', () => ({
  prisma: {
    mediaAsset: {
      findMany: (...args: any[]) => findManyMock(...args),
    },
  },
}));

vi.mock('../../src/integrations/storage/storage.adapter', () => ({
  defaultStorage: {
    getUploadDir: () => tempRoot,
    writeVariantFile: (...args: any[]) => writeVariantFileMock(...args),
  },
}));

import { MediaService } from '../../src/modules/media/media.service';

describe('MediaService listing image finalization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fs.mkdirSync(path.join(tempRoot, 'temp'), { recursive: true });
    writeVariantFileMock.mockResolvedValue('ads/drafts/images/med_ad2/image.webp');
  });

  afterEach(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  });

  it('skips waiting and fallback logic for non-listing uploads (e.g. chats)', async () => {
    const staged = [{ mediaId: 'med_chat1', job: { id: 'med_chat1' }, status: 'processing' }];

    await MediaService.finalizeQueuedImages(staged, 'chats');

    expect(waitForMediaJobMock).not.toHaveBeenCalled();
    expect(findManyMock).not.toHaveBeenCalled();
    expect(staged[0].status).toBe('processing');
  });

  it('marks listing image ready with processed dimensions when worker finishes', async () => {
    waitForMediaJobMock.mockResolvedValue({
      status: 'READY',
      width: 1280,
      height: 720,
      storageKey: 'ads/drafts/images/med_ad1/image.webp',
    });
    findManyMock.mockResolvedValue([
      { id: 'med_ad1', status: 'READY', width: 1280, height: 720, failureReason: null },
    ]);

    const staged: any[] = [
      {
        mediaId: 'med_ad1',
        job: { id: 'med_ad1' },
        status: 'processing',
        width: null,
        height: null,
        originalName: 'car.jpg',
        storageKey: 'ads/drafts/images/med_ad1/image.webp',
      },
    ];

    await MediaService.finalizeQueuedImages(staged, 'ads');

    expect(waitForMediaJobMock).toHaveBeenCalledTimes(1);
    expect(staged[0].status).toBe('ready');
    expect(staged[0].width).toBe(1280);
    expect(staged[0].height).toBe(720);
  });

  it('writes fallback file only if worker timed out before creating destination file', async () => {
    waitForMediaJobMock.mockResolvedValue(null);
    findManyMock.mockResolvedValue([
      { id: 'med_ad2', status: 'PROCESSING', width: null, height: null, failureReason: null },
    ]);

    const tempFile = path.join(tempRoot, 'temp', 'temp_med_ad2.tmp');
    fs.writeFileSync(tempFile, Buffer.from('raw-fallback-image'));

    const staged: any[] = [
      {
        mediaId: 'med_ad2',
        job: { id: 'med_ad2' },
        tempPath: tempFile,
        status: 'processing',
        width: null,
        height: null,
        originalName: 'bike.jpg',
        storageKey: 'ads/drafts/images/med_ad2/image.webp',
      },
    ];

    await MediaService.finalizeQueuedImages(staged, 'ads');

    expect(writeVariantFileMock).toHaveBeenCalledWith(
      'ads/drafts/images/med_ad2/image.webp',
      Buffer.from('raw-fallback-image')
    );
    expect(staged[0].status).toBe('processing');
  });

  it('throws error when worker marks uploaded listing image as FAILED', async () => {
    waitForMediaJobMock.mockResolvedValue(null);
    findManyMock.mockResolvedValue([
      { id: 'med_ad3', status: 'FAILED', width: null, height: null, failureReason: 'Corrupt image' },
    ]);

    const staged: any[] = [
      {
        mediaId: 'med_ad3',
        job: { id: 'med_ad3' },
        status: 'processing',
        width: null,
        height: null,
        originalName: 'broken.jpg',
        storageKey: 'ads/drafts/images/med_ad3/image.webp',
      },
    ];

    await expect(MediaService.finalizeQueuedImages(staged, 'ads')).rejects.toThrow('Corrupt image');
  });
});
