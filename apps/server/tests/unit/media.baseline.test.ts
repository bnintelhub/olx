import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app';
import {
  parseNginxMediaLogLine,
  summarizeMediaBaselineMetrics,
} from '../../../../infrastructure/scripts/media-baseline-metrics.mjs';

describe('Step 1: Fastify /media Static & Fallback Header Parity', () => {
  let tempMediaRoot: string;
  let originalMediaRoot: string | undefined;
  let app: FastifyInstance;

  beforeAll(async () => {
    tempMediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'olx-media-step1-'));
    originalMediaRoot = process.env.MEDIA_ROOT;
    process.env.MEDIA_ROOT = tempMediaRoot;
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    if (originalMediaRoot === undefined) {
      delete process.env.MEDIA_ROOT;
    } else {
      process.env.MEDIA_ROOT = originalMediaRoot;
    }
    await fs.promises.rm(tempMediaRoot, { recursive: true, force: true }).catch(() => {});
  });

  it('returns identical Cache-Control, ETag, Last-Modified, CORS, Content-Type, and 200 status for GET and HEAD', async () => {
    const fileDir = path.join(tempMediaRoot, 'ads', 'ad_123');
    fs.mkdirSync(fileDir, { recursive: true });
    const samplePath = path.join(fileDir, 'photo.webp');
    fs.writeFileSync(samplePath, Buffer.from('RIFFxxxxWEBPVP8 '));

    const getRes = await app.inject({
      method: 'GET',
      url: '/media/ads/ad_123/photo.webp',
    });
    const headRes = await app.inject({
      method: 'HEAD',
      url: '/media/ads/ad_123/photo.webp',
    });

    expect(getRes.statusCode).toBe(200);
    expect(headRes.statusCode).toBe(200);
    expect(headRes.rawPayload.length).toBe(0);

    for (const res of [getRes, headRes]) {
      expect(res.headers['cache-control']).toBe('public, max-age=2592000, immutable');
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.headers['content-type']).toBe('image/webp');
      expect(res.headers['etag']).toBeTruthy();
      expect(res.headers['last-modified']).toBeTruthy();
    }
    expect(headRes.headers['etag']).toBe(getRes.headers['etag']);
    expect(headRes.headers['last-modified']).toBe(getRes.headers['last-modified']);
  });

  it('serves legacy fallback paths via HEAD/GET with ETag, Last-Modified, 304 support, and matching headers', async () => {
    const legacyDir = path.join(tempMediaRoot, 'categories', 'med_legacy123');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'image.webp'), Buffer.from('RIFFxxxxWEBPVP8 '));

    const headRes = await app.inject({
      method: 'HEAD',
      url: '/media/med_legacy123',
    });
    expect(headRes.statusCode).toBe(200);
    expect(headRes.headers['content-type']).toBe('image/webp');
    expect(headRes.headers['cache-control']).toBe('public, max-age=2592000, immutable');
    expect(headRes.headers['access-control-allow-origin']).toBe('*');
    expect(headRes.headers['etag']).toBeTruthy();
    expect(headRes.headers['last-modified']).toBeTruthy();

    const notModifiedRes = await app.inject({
      method: 'GET',
      url: '/media/med_legacy123',
      headers: {
        'if-none-match': String(headRes.headers['etag']),
      },
    });
    expect(notModifiedRes.statusCode).toBe(304);
  });

  it('blocks protected internal prefixes with 403 and returns 404 for missing files', async () => {
    const blockedRes = await app.inject({ method: 'HEAD', url: '/media/temp/secret.jpg' });
    const missingRes = await app.inject({ method: 'HEAD', url: '/media/ads/non-existent.webp' });

    expect(blockedRes.statusCode).toBe(403);
    expect(missingRes.statusCode).toBe(404);
  });
});

describe('Step 1: Nginx /media Baseline Metrics Parser', () => {
  it('computes 4xx/5xx error rate, p95 latency, fallback count, and bandwidth accurately', () => {
    const sampleLogs = [
      '10.0.0.5 - - [09/Dec/2026:03:00:00 +0000] "GET /media/ads/1/img.webp HTTP/2.0" 200 10240 "-" "Mozilla/5.0" "1.2.3.4" rt=0.002 uct="-" bytes=10500 ust="-" urt="-"',
      '10.0.0.5 - - [09/Dec/2026:03:00:01 +0000] "HEAD /media/ads/2/thumb.webp HTTP/2.0" 200 0 "-" "curl/8.0" "-" rt=0.001 uct="-" bytes=320 ust="-" urt="-"',
      '10.0.0.5 - - [09/Dec/2026:03:00:02 +0000] "GET /media/legacy/old.jpg HTTP/2.0" 200 20480 "-" "Mozilla/5.0" "-" rt=0.015 uct="0.001" bytes=20800 ust="200" urt="0.014"',
      '10.0.0.5 - - [09/Dec/2026:03:00:03 +0000] "GET /media/missing.jpg HTTP/2.0" 404 160 "-" "Mozilla/5.0" "-" rt=0.008 uct="0.001" bytes=400 ust="404" urt="0.007"',
      '10.0.0.5 - - [09/Dec/2026:03:00:04 +0000] "GET /media/broken.jpg HTTP/2.0" 502 180 "-" "Mozilla/5.0" "-" rt=0.050 uct="0.010" bytes=480 ust="502" urt="0.050"',
      '10.0.0.5 - - [09/Dec/2026:03:00:05 +0000] "GET /api/v1/feed HTTP/2.0" 200 9000 "-" "Mozilla/5.0" "-" rt=0.025 uct="0.001" bytes=9300 ust="200" urt="0.024"',
    ];

    const parsed = sampleLogs.map(parseNginxMediaLogLine).filter(Boolean);
    expect(parsed).toHaveLength(5);

    const summary = summarizeMediaBaselineMetrics(parsed);
    expect(summary.totalRequests).toBe(5);
    expect(summary.diskHits).toBe(2);
    expect(summary.fallbackHits).toBe(3);
    expect(summary.status2xx).toBe(3);
    expect(summary.status4xx).toBe(1);
    expect(summary.status5xx).toBe(1);
    expect(summary.error4xxRatePct).toBe(20);
    expect(summary.error5xxRatePct).toBe(20);
    expect(summary.latencyMs.p95).toBe(50);
    expect(summary.bandwidth.totalBytes).toBe(32500);
    expect(summary.topErrorPaths.map((e) => e.uri)).toEqual(['/media/missing.jpg', '/media/broken.jpg']);
  });
});
