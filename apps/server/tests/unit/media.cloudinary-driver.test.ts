import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import {
  CloudinaryDriver,
  CloudinaryFetchLike,
  DiskDriver,
  StorageDriver,
  buildCloudinarySignature,
  toCloudinaryPublicId,
} from '@olx/shared';

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

interface MockCloudinaryStore {
  objects: Map<
    string,
    {
      buffer: Buffer;
      version: string;
      etag: string;
      format: string;
    }
  >;
  requests: Array<{ url: string; method: string; formEntries?: Record<string, string> }>;
  queuedResponses: Array<{ status: number; headers?: Record<string, string>; body?: any }>;
}

function createMockCloudinaryDriver(store: MockCloudinaryStore) {
  let versionCounter = 1000;

  const mockFetch: CloudinaryFetchLike = async (input, init) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const formEntries: Record<string, string> = {};

    if (init?.body instanceof FormData) {
      for (const [k, v] of init.body.entries()) {
        formEntries[k] = typeof v === 'string' ? v : `[Blob:${(v as Blob).size}]`;
      }
    } else if (init?.body instanceof URLSearchParams) {
      for (const [k, v] of init.body.entries()) {
        formEntries[k] = v;
      }
    }

    store.requests.push({ url, method, formEntries });

    if (store.queuedResponses.length > 0) {
      const next = store.queuedResponses.shift()!;
      return {
        ok: next.status >= 200 && next.status < 300,
        status: next.status,
        headers: {
          get: (name: string) => next.headers?.[name.toLowerCase()] ?? null,
        },
        text: async () => (typeof next.body === 'string' ? next.body : JSON.stringify(next.body || {})),
        json: async () => next.body ?? {},
      };
    }

    if (url.endsWith('/image/upload') && method === 'POST') {
      const form = init?.body as FormData;
      const publicId = String(form.get('public_id'));
      const file = form.get('file') as Blob;
      const arrayBuf = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      const md5 = crypto.createHash('md5').update(buffer).digest('hex');
      const version = String(++versionCounter);

      store.objects.set(publicId, { buffer, version, etag: md5, format: 'webp' });

      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => '',
        json: async () => ({
          public_id: publicId,
          version,
          bytes: buffer.length,
          etag: md5,
          format: 'webp',
        }),
      };
    }

    if (url.includes('/resources/image/upload/') && method === 'GET') {
      const prefix = '/resources/image/upload/';
      const publicId = decodeURI(url.slice(url.indexOf(prefix) + prefix.length));
      const found = store.objects.get(publicId);
      if (!found) {
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          text: async () => 'Not Found',
          json: async () => ({ error: { message: 'Not Found' } }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => '',
        json: async () => ({
          public_id: publicId,
          version: found.version,
          bytes: found.buffer.length,
          etag: found.etag,
          format: found.format,
          created_at: new Date().toISOString(),
        }),
      };
    }

    if (url.startsWith('https://res.cloudinary.com/') && method === 'GET') {
      const match = url.match(/\/image\/upload\/(?:[^/]+\/)?(?:v\d+\/)?(.+)\.[^./]+$/);
      const publicId = match?.[1] || '';
      const found = store.objects.get(publicId);
      if (!found) {
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          text: async () => 'Not found',
          json: async () => ({}),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => found.buffer.toString('utf8'),
        json: async () => ({}),
        arrayBuffer: async () =>
          found.buffer.buffer.slice(found.buffer.byteOffset, found.buffer.byteOffset + found.buffer.byteLength),
      };
    }

    if (url.endsWith('/image/rename') && method === 'POST') {
      const fromId = formEntries.from_public_id;
      const toId = formEntries.to_public_id;
      const found = store.objects.get(fromId);
      if (!found) {
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          text: async () => 'Missing source',
          json: async () => ({}),
        };
      }
      store.objects.delete(fromId);
      store.objects.set(toId, found);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => '',
        json: async () => ({ public_id: toId }),
      };
    }

    if (url.endsWith('/image/destroy') && method === 'POST') {
      const publicId = formEntries.public_id;
      store.objects.delete(publicId);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => '',
        json: async () => ({ result: 'ok' }),
      };
    }

    return {
      ok: false,
      status: 500,
      headers: { get: () => null },
      text: async () => `Unhandled mock URL: ${method} ${url}`,
      json: async () => ({}),
    };
  };

  return new CloudinaryDriver({
    getConfig: async () => ({
      cloudName: 'demo-olx-cloud',
      apiKey: 'demo_key_123456',
      apiSecret: 'super_secret_demo_999',
    }),
    getSyncCloudName: () => 'demo-olx-cloud',
    fetchImpl: mockFetch,
    maxRetries: 3,
    baseDelayMs: 5,
  });
}

function runStorageDriverContractSuite(
  label: string,
  factory: () => Promise<{ driver: StorageDriver; cleanup: () => Promise<void> }>
) {
  let driver: StorageDriver;
  let cleanup: (() => Promise<void>) | undefined;

  describe(`StorageDriver Contract Suite: ${label}`, () => {
    beforeEach(async () => {
      const ctx = await factory();
      driver = ctx.driver;
      cleanup = ctx.cleanup;
    });

    afterEach(async () => {
      await cleanup?.();
    });

    it('implements put, exists, stat, get roundtrip preserving exact byte payload & checksum', async () => {
      const payload = Buffer.from(`RIFF${crypto.randomBytes(32).toString('hex')}WEBP`);
      const relPath = 'ads/ad_contract/photo.webp';

      const putRes = await driver.put(relPath, payload, { contentType: 'image/webp' });
      expect(putRes.path).toBe(relPath);
      expect(putRes.size).toBe(payload.length);
      expect(putRes.checksum).toBe(crypto.createHash('sha256').update(payload).digest('hex'));

      expect(await driver.exists(relPath)).toBe(true);
      expect(await driver.exists('ads/ad_contract/nonexistent.webp')).toBe(false);

      const stat = await driver.stat(relPath);
      expect(stat).not.toBeNull();
      expect(stat?.size).toBe(payload.length);
      expect(await driver.stat('ads/ad_contract/nonexistent.webp')).toBeNull();

      const readBack = await streamToBuffer(await driver.get(relPath));
      expect(readBack.equals(payload)).toBe(true);
    });

    it('supports readable stream upload and move without data loss', async () => {
      const payload = Buffer.from('streamed-image-bytes-v1');
      const src = 'banners/banner_1/hero.webp';
      const dst = 'banners/banner_1_archived/hero.webp';

      await driver.put(src, Readable.from([payload]), { contentType: 'image/webp' });
      expect(await driver.exists(src)).toBe(true);

      await driver.move(src, dst);
      expect(await driver.exists(src)).toBe(false);
      expect(await driver.exists(dst)).toBe(true);

      const movedBytes = await streamToBuffer(await driver.get(dst));
      expect(movedBytes.equals(payload)).toBe(true);
    });

    it('deletes assets cleanly and generates URLs for default and named presets', async () => {
      const rel = 'users/u_42/avatar.webp';
      await driver.put(rel, Buffer.from('avatar-payload'), { contentType: 'image/webp' });

      const defaultUrl = driver.url(rel);
      const presetUrl = driver.url(rel, 'avatar');
      expect(defaultUrl.length).toBeGreaterThan(0);
      expect(presetUrl.length).toBeGreaterThan(0);

      await driver.delete(rel);
      expect(await driver.exists(rel)).toBe(false);
    });
  });
}

describe('Step 4 & Step 12: Shared StorageDriver Contract & CloudinaryDriver Specifics', () => {
  runStorageDriverContractSuite('DiskDriver', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-disk-contract-'));
    return {
      driver: new DiskDriver(dir),
      cleanup: async () => {
        await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      },
    };
  });

  runStorageDriverContractSuite('CloudinaryDriver (mock transport)', async () => {
    const store: MockCloudinaryStore = {
      objects: new Map(),
      requests: [],
      queuedResponses: [],
    };
    return {
      driver: createMockCloudinaryDriver(store),
      cleanup: async () => {
        store.objects.clear();
        store.requests = [];
      },
    };
  });

  it('enforces public_id = relative path without extension, unique_filename=false, overwrite=true by default', async () => {
    expect(toCloudinaryPublicId('/ads/ad_9/front.webp')).toBe('ads/ad_9/front');
    expect(toCloudinaryPublicId('categories/cars.png')).toBe('categories/cars');

    const store: MockCloudinaryStore = { objects: new Map(), requests: [], queuedResponses: [] };
    const driver = createMockCloudinaryDriver(store);

    await driver.put('ads/ad_9/front.webp', Buffer.from('image-data'), { contentType: 'image/webp' });
    const uploadReq = store.requests.find((r) => r.url.endsWith('/image/upload'));
    expect(uploadReq?.formEntries?.public_id).toBe('ads/ad_9/front');
    expect(uploadReq?.formEntries?.unique_filename).toBe('false');
    expect(uploadReq?.formEntries?.overwrite).toBe('true');
    expect(uploadReq?.formEntries?.invalidate).toBe('true');

    const expectedSig = buildCloudinarySignature(
      {
        invalidate: 'true',
        overwrite: 'true',
        public_id: 'ads/ad_9/front',
        timestamp: uploadReq!.formEntries!.timestamp,
        unique_filename: 'false',
      },
      'super_secret_demo_999'
    );
    expect(uploadReq?.formEntries?.signature).toBe(expectedSig);
  });

  it('retries 429 rate-limit responses with backoff and detects size mismatch', async () => {
    const store: MockCloudinaryStore = {
      objects: new Map(),
      requests: [],
      queuedResponses: [
        { status: 429, headers: { 'retry-after': '0' }, body: 'Rate limited' },
        { status: 503, body: 'Temporary failure' },
      ],
    };
    const driver = createMockCloudinaryDriver(store);

    const payload = Buffer.from('retry-success-bytes');
    const result = await driver.put('ads/ad_retry/img.webp', payload, { contentType: 'image/webp' });
    expect(result.size).toBe(payload.length);
    expect(store.requests.filter((r) => r.url.endsWith('/image/upload')).length).toBe(3);

    // Reject size mismatch response from remote API
    store.queuedResponses.push({
      status: 200,
      body: { public_id: 'ads/ad_bad/img', version: 1, bytes: 1, etag: 'abc' },
    });
    await expect(
      driver.put('ads/ad_bad/img.webp', Buffer.from('expected-bigger-bytes'))
    ).rejects.toThrow(/(?:integrity|size) mismatch/i);
  });

  it('builds named preset URLs with cloudVersion cache busting and signed private URLs', async () => {
    const store: MockCloudinaryStore = { objects: new Map(), requests: [], queuedResponses: [] };
    const driver = createMockCloudinaryDriver(store);

    const heroUrl = driver.formatDeliveryUrl({
      cloudName: 'demo-olx-cloud',
      relativePath: 'banners/winter.webp',
      preset: 'hero',
      version: 'v179600',
    });
    expect(heroUrl).toBe(
      'https://res.cloudinary.com/demo-olx-cloud/image/upload/w_1600,h_900,c_limit,f_auto,q_auto/v179600/banners/winter.webp'
    );

    const signed = await driver.signedUrl('verification/kyc_1.png', {
      preset: 'card',
      version: '99',
      deliveryType: 'authenticated',
    });
    expect(signed).toMatch(
      /^https:\/\/res\.cloudinary\.com\/demo-olx-cloud\/image\/authenticated\/s--[A-Za-z0-9_-]{8}--\/w_640,h_480,c_limit,f_auto,q_auto\/v99\/verification\/kyc_1\.png$/
    );
  });
});
