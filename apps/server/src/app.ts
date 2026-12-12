// Polyfill BigInt serialization for Fastify / JSON.stringify
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

import fastify, { FastifyInstance } from 'fastify';
import path from 'path';
import fs from 'fs';
import querystring from 'querystring';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fastifySSE from '@fastify/sse';
import { corsPlugin } from './plugins/cors.plugin';
import { rateLimitPlugin } from './plugins/rate-limit.plugin';
import { swaggerPlugin } from './plugins/swagger.plugin';
import { errorHandlerPlugin } from './plugins/error-handler.plugin';
import { authPlugin } from './plugins/auth.plugin';
import { responseMetricsPlugin } from './plugins/response-metrics.plugin';
import { env } from './config/env';
import { checkDatabaseConnection } from './config/prisma';
import { isRedisHealthy, isCacheRedisHealthy } from './config/redis';
import { resolveUploadDir } from './integrations/storage/storage.adapter';
import { OffloadedPathsCacheService } from './modules/media/offloaded-paths-cache.service';
import {
  MEDIA_LOGGER_REDACT_PATHS,
  isPrivateChatMediaPath,
  redactStringSecrets,
} from '@olx/shared';
import {
  applyMediaResponseHeaders,
  guardPrivateChatMediaRequest,
  normalizeMediaRequestSubPath,
} from './modules/media/media-access.guard';

// Modular Route Imports
import { authRoutes } from './modules/auth/auth.routes';
import { categoryRoutes } from './modules/categories/categories.routes';
import { locationRoutes, adminLocationRoutes } from './modules/locations/locations.routes';
import { listingRoutes } from './modules/listings/listings.routes';
import { userRoutes } from './modules/users/users.routes';
import { chatRoutes } from './modules/chat/chat.routes';
import { chatAdminRoutes } from './modules/chat/chat.admin.routes';
import { reportRoutes } from './modules/reports/reports.routes';
import { paymentRoutes } from './modules/payments/payments.routes';
import { adminRoutes } from './modules/admin/admin.routes';
import { uploadRoutes } from './modules/uploads/uploads.routes';
import { mediaRoutes, cloudinaryWebhookRoutes } from './modules/media/media.routes';
import { notificationRoutes } from './modules/notifications/notifications.routes';
import { revenueRoutes } from './modules/revenue/revenue.routes';
import { bannerRoutes } from './modules/banners/banners.routes';
import { supportRoutes, adminSupportRoutes } from './modules/support/support.routes';
import { ListingsController } from './modules/listings/listings.controller';
import { defaultStorage } from './integrations/storage/storage.adapter';
import { eventsRoutes } from './modules/events/events.routes';
import { feedRoutes } from './modules/feed/feed.routes';
import { feedEventRoutes } from './modules/feed-events/feed-events.routes';
import { MediaBandwidthService } from './modules/media/media-bandwidth.service';

export async function buildApp(): Promise<FastifyInstance> {
  const app = fastify({
    logger: {
      level: env.NODE_ENV === 'development' ? 'info' : 'warn',
      redact: {
        paths: MEDIA_LOGGER_REDACT_PATHS,
        censor: '[REDACTED]',
      },
      serializers: {
        err(err: Error & { statusCode?: number; code?: string }) {
          return {
            type: err?.name || 'Error',
            message: redactStringSecrets(err?.message || ''),
            stack: redactStringSecrets(err?.stack || ''),
            ...(err?.code ? { code: err.code } : {}),
            ...(err?.statusCode ? { statusCode: err.statusCode } : {}),
          };
        },
      },
    },
    trustProxy: true,
    ignoreTrailingSlash: true,
    connectionTimeout: 0,    // Disable aggressive socket timeout to allow long-lived SSE streams
    keepAliveTimeout: 65000, // 65s keep-alive timeout (aligned with Nginx 65s)
    requestTimeout: 0,       // Allow streaming requests (SSE) without premature termination
  });

  // Security headers
  await app.register(fastifyHelmet, {
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
    hsts: env.NODE_ENV === 'production',
  });

  // Parse HTTP cookies for cookie-based authentication
  await app.register(fastifyCookie, {
    secret: env.JWT_ACCESS_SECRET,
    hook: 'onRequest',
  });

  // Support application/x-www-form-urlencoded payloads for payment provider callbacks & webhooks
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, body, defaultDone) => {
    try {
      const parsed = querystring.parse(typeof body === 'string' ? body : body.toString('utf-8'));
      defaultDone(null, parsed);
    } catch (err: any) {
      defaultDone(err, undefined);
    }
  });

  // Gracefully handle empty application/json payloads (e.g. PATCH/POST with no body) as {} instead of 500/FST_ERR_CTP_EMPTY_JSON_BODY
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, defaultDone) => {
    if (!body || (typeof body === 'string' && body.trim() === '')) {
      return defaultDone(null, {});
    }
    try {
      const parsed = JSON.parse(typeof body === 'string' ? body : body.toString('utf-8'));
      defaultDone(null, parsed);
    } catch (err: any) {
      defaultDone(err, undefined);
    }
  });

  // Plugins
  await app.register(corsPlugin);
  await app.register(rateLimitPlugin);
  await app.register(swaggerPlugin);
  await app.register(responseMetricsPlugin);
  await app.register(fastifySSE, { heartbeatInterval: 15000 });
  // Register auth early so private /media/chats/* and legacy /uploads/chats/* can verify sessions
  await app.register(authPlugin);

  // Protect legacy /uploads/chats/* and /olx-media/chats/* static mounts identically to /media/chats/*
  app.addHook('onRequest', async (req, reply) => {
    const urlLower = req.url.toLowerCase();
    const prefix = urlLower.startsWith('/uploads/')
      ? '/uploads'
      : urlLower.startsWith('/olx-media/')
        ? '/olx-media'
        : null;
    if (!prefix) return;

    const cleanSub = normalizeMediaRequestSubPath(req.url, prefix);
    if (cleanSub === null) {
      return reply.code(400).send({
        success: false,
        error: { code: 'BAD_REQUEST', message: 'Malformed media path encoding' },
      });
    }
    if (isPrivateChatMediaPath(cleanSub)) {
      const allowed = await guardPrivateChatMediaRequest(app, req, reply, cleanSub);
      if (!allowed) return reply;
    }
  });

  // File Uploads & Static files
  await app.register(fastifyMultipart, {
    limits: {
      fileSize: 50 * 1024 * 1024, // 50MB max per file (supports 50MB promotional videos)
      files: 10, // max 10 files per batch
    },
  });

  const sharedUploadDir = defaultStorage.getUploadDir();
  const uploadRoots = [
    sharedUploadDir,
    path.resolve(process.cwd(), 'uploads'),
    path.resolve(sharedUploadDir, 'apps/workers/uploads'),
    path.resolve(process.cwd(), '../workers/uploads'),
  ].filter((p, i, a) => fs.existsSync(p) && a.indexOf(p) === i);

  await app.register(fastifyStatic, {
    root: uploadRoots.length > 1 ? uploadRoots : sharedUploadDir,
    prefix: '/uploads/',
    decorateReply: false,
    cacheControl: false,
    setHeaders: (reply, pathName) => {
      if (isPrivateChatMediaPath(pathName)) {
        applyMediaResponseHeaders(reply, true);
        return;
      }
      // Long-lived immutable caching for pre-processed image variants
      if (pathName.endsWith('.webp') || pathName.endsWith('.avif') || pathName.includes('variants')) {
        reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  });

  // Support direct /olx-media/ URLs from local storage mirror
  await app.register(fastifyStatic, {
    root: uploadRoots.length > 1 ? uploadRoots : sharedUploadDir,
    prefix: '/olx-media/',
    decorateReply: false,
    cacheControl: false,
    setHeaders: (reply, pathName) => {
      if (isPrivateChatMediaPath(pathName)) {
        applyMediaResponseHeaders(reply, true);
        return;
      }
      if (pathName.endsWith('.webp') || pathName.endsWith('.avif') || pathName.includes('variants')) {
        reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  });

  // Support direct /media/ URLs from persistent local filesystem root (MEDIA_ROOT).
  // Encapsulated under /media so its scoped 404 fallback handles legacy paths without colliding with root errorHandlerPlugin.
  const mediaRoot = resolveUploadDir();
  if (!fs.existsSync(mediaRoot)) {
    try { fs.mkdirSync(mediaRoot, { recursive: true }); } catch {}
  }

  await app.register(async (mediaApp) => {
    // Track served local media bytes asynchronously without any DB reads/writes on hot path
    mediaApp.addHook('onResponse', async (req, reply) => {
      if (req.method !== 'GET') return;
      if (reply.statusCode !== 200 && reply.statusCode !== 206) return;
      const contentLength = reply.getHeader('content-length');
      const parsedBytes =
        typeof contentLength === 'number'
          ? contentLength
          : typeof contentLength === 'string'
          ? Number.parseInt(contentLength, 10)
          : 0;
      if (Number.isFinite(parsedBytes) && parsedBytes > 0) {
        MediaBandwidthService.recordLocalBytesServed(parsedBytes);
      }
    });

    // Enforce auth for private /media/chats/*, block internal dirs, and serve ?preset= variants cleanly
    mediaApp.addHook('onRequest', async (req, reply) => {
      if (/^\/media\/(?:temp|quarantine|trash|failed)(?:\/|$|\?)/i.test(req.url)) {
        return reply.code(403).send({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Access denied' },
        });
      }

      const cleanPath = normalizeMediaRequestSubPath(req.url, '/media');
      if (cleanPath === null) {
        return reply.code(400).send({
          success: false,
          error: { code: 'BAD_REQUEST', message: 'Malformed media path' },
        });
      }

      const isPrivateChat = isPrivateChatMediaPath(cleanPath);
      if (isPrivateChat) {
        const allowed = await guardPrivateChatMediaRequest(app, req, reply, cleanPath);
        if (!allowed) return reply;
      }

      // Intercept ?preset=thumb|card|hero|avatar so disk hits serve cached/resized variants cleanly
      if ((req.method === 'GET' || req.method === 'HEAD') && cleanPath) {
        const queryIdx = req.url.indexOf('?');
        if (queryIdx !== -1) {
          const searchParams = new URLSearchParams(req.url.slice(queryIdx + 1));
          const presetParam = searchParams.get('preset');
          if (
            presetParam === 'thumb' ||
            presetParam === 'card' ||
            presetParam === 'hero' ||
            presetParam === 'avatar'
          ) {
            const dir = path.posix.dirname(cleanPath);
            const presetExts = ['webp', 'avif', 'jpeg', 'png'];
            for (const ext of presetExts) {
              const candidate =
                dir && dir !== '.'
                  ? path.join(mediaRoot, dir, 'presets', `${presetParam}.${ext}`)
                  : path.join(mediaRoot, 'presets', `${presetParam}.${ext}`);
              try {
                const st = await fs.promises.stat(candidate);
                if (st.isFile()) {
                  reply.header('Content-Type', `image/${ext}`).header('Content-Length', st.size);
                  applyMediaResponseHeaders(reply, isPrivateChat);
                  return req.method === 'HEAD'
                    ? reply.code(200).send()
                    : reply.send(fs.createReadStream(candidate));
                }
              } catch {
                // Try next preset extension or fall through
              }
            }

            // Fallback: if original is on disk, transform once on demand using shared Sharp config
            const origCandidate = path.join(mediaRoot, cleanPath);
            try {
              const origStat = await fs.promises.stat(origCandidate);
              if (origStat.isFile()) {
                const [{ default: sharp }, { applyUnifiedSharpTransformations }, { MediaSettingsService }] =
                  await Promise.all([
                    import('sharp'),
                    import('@olx/shared'),
                    import('./modules/media/media-settings.service'),
                  ]);
                const settings = await MediaSettingsService.getSettings();
                const rawBuf = await fs.promises.readFile(origCandidate);
                const out = await applyUnifiedSharpTransformations(sharp, rawBuf, settings.transformationConfig, {
                  preset: presetParam,
                });
                const cacheRel =
                  dir && dir !== '.'
                    ? path.join(mediaRoot, dir, 'presets', `${presetParam}.${out.format}`)
                    : path.join(mediaRoot, 'presets', `${presetParam}.${out.format}`);
                await fs.promises.mkdir(path.dirname(cacheRel), { recursive: true }).catch(() => {});
                await fs.promises.writeFile(cacheRel, out.buffer).catch(() => {});

                reply.header('Content-Type', out.mimeType).header('Content-Length', out.sizeBytes);
                applyMediaResponseHeaders(reply, isPrivateChat);
                return req.method === 'HEAD' ? reply.code(200).send() : reply.send(out.buffer);
              }
            } catch {
              // Continue to offloaded proxy / 404 handler below
            }
          }
        }
      }
    });

    await mediaApp.register(fastifyStatic, {
      root: mediaRoot,
      prefix: '/',
      decorateReply: false,
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        applyMediaResponseHeaders(reply, isPrivateChatMediaPath(filePath));
      },
    });

    // Async legacy fallback for /media/* misses after @fastify/static handles fast direct hits (ETag/304/Range)
    mediaApp.setNotFoundHandler(async (req, reply) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const cleanPath = normalizeMediaRequestSubPath(req.url, '/media');
        if (cleanPath && !cleanPath.includes('..')) {
          const isPrivateChat = isPrivateChatMediaPath(cleanPath);
          const candidatePrefixes = isPrivateChat
            ? []
            : [
                'categories',
                'ads',
                'ads/drafts/images',
                'banners',
                'users',
                'images',
              ];
          const mimeTypes: Record<string, string> = {
            '.webp': 'image/webp',
            '.avif': 'image/avif',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.png': 'image/png',
            '.svg': 'image/svg+xml',
            '.gif': 'image/gif',
            '.mp4': 'video/mp4',
            '.pdf': 'application/pdf',
          };

          const resolveFallbackFile = async (): Promise<{ filePath: string; stat: fs.Stats } | null> => {
            const candidates = [
              path.join(mediaRoot, cleanPath),
              ...candidatePrefixes.map((prefix) => path.join(mediaRoot, prefix, cleanPath)),
            ];
            for (const candidate of candidates) {
              try {
                const stat = await fs.promises.stat(candidate);
                if (stat.isFile()) return { filePath: candidate, stat };
                if (stat.isDirectory()) {
                  const indexFile = path.join(candidate, 'image.webp');
                  const indexStat = await fs.promises.stat(indexFile);
                  if (indexStat.isFile()) return { filePath: indexFile, stat: indexStat };
                }
              } catch {
                // Ignore missing fallback candidate
              }
            }
            return null;
          };

          const target = await resolveFallbackFile();
          if (target) {
            const ext = path.extname(target.filePath).toLowerCase();
            const etag = `"${Math.floor(target.stat.mtimeMs / 1000).toString(16)}-${target.stat.size.toString(16)}"`;
            const lastModified = target.stat.mtime.toUTCString();

            reply
              .header('Content-Type', mimeTypes[ext] || 'application/octet-stream')
              .header('Content-Length', target.stat.size)
              .header('ETag', etag)
              .header('Last-Modified', lastModified)
              .header('Accept-Ranges', 'bytes');
            applyMediaResponseHeaders(reply, isPrivateChat);

            const ifNoneMatch = req.headers['if-none-match'];
            const ifModifiedSince = req.headers['if-modified-since'];
            if (
              !isPrivateChat &&
              ((typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').map((v) => v.trim()).includes(etag)) ||
                (typeof ifModifiedSince === 'string' && Date.parse(ifModifiedSince) >= Math.floor(target.stat.mtimeMs / 1000) * 1000))
            ) {
              return reply.code(304).send();
            }

            if (req.method === 'HEAD') {
              return reply.code(200).send();
            }

            return reply.send(fs.createReadStream(target.filePath));
          }

          // File absent from disk: check in-memory/Redis offloaded set (zero DB reads on hot path)
          const offloadedState = await OffloadedPathsCacheService.checkOffloadedState(cleanPath);
          if (offloadedState.offloaded) {
            if (!isPrivateChat && !offloadedState.proxyThroughWebsite && offloadedState.directRedirectUrl) {
              return reply
                .code(302)
                .header('Cache-Control', 'public, max-age=3600')
                .header('Location', offloadedState.directRedirectUrl)
                .send();
            }

            try {
              const queryIdx = req.url.indexOf('?');
              const presetVal =
                queryIdx !== -1 ? new URLSearchParams(req.url.slice(queryIdx + 1)).get('preset') : null;
              const validPreset =
                presetVal === 'thumb' || presetVal === 'card' || presetVal === 'hero' || presetVal === 'avatar'
                  ? presetVal
                  : undefined;

              const proxied = await OffloadedPathsCacheService.fetchProxiedCloudAsset({
                relativePath: cleanPath,
                preset: validPreset,
                version: offloadedState.version,
                deliveryTypeHint: isPrivateChat ? 'authenticated' : offloadedState.deliveryType,
              });
              if (proxied) {
                reply
                  .header('Content-Type', proxied.contentType || 'image/webp')
                  .header('X-Media-Origin', 'website-proxy');
                applyMediaResponseHeaders(reply, isPrivateChat);
                if (proxied.expectedSize !== null && proxied.expectedSize > 0) {
                  reply.header('Content-Length', proxied.expectedSize);
                }
                return req.method === 'HEAD' ? reply.code(200).send() : reply.send(proxied.stream);
              }
            } catch {
              // Fall through to 404 if upstream cloud object does not exist or times out
            }
          }
        }
      }

      return reply.status(404).send({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: `Route ${req.method} ${req.url} not found`,
        },
      });
    });
  }, { prefix: '/media' });

  // Error Handler (registered after scoped /media notFoundHandler)
  await app.register(errorHandlerPlugin);

  // Load Balancer Liveness Probe: Fast zero-overhead check for load balancers (AWS ALB, NGINX, Traefik)
  app.get('/health', async (_request, reply) => {
    return reply.status(200).send({
      status: 'ok',
      service: 'olx-fastify-backend',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  // Load Balancer Readiness Probe: Validates database and cache readiness before routing traffic
  app.get('/ready', async (_request, reply) => {
    const [dbHealthy, redisHealthy, cacheRedisHealthy] = await Promise.all([
      checkDatabaseConnection(),
      isRedisHealthy(),
      isCacheRedisHealthy(),
    ]);

    const isReady = dbHealthy;
    return reply.status(isReady ? 200 : 503).send({
      status: isReady ? 'ready' : 'unhealthy',
      database: dbHealthy ? 'connected' : 'disconnected',
      redis: redisHealthy ? 'connected' : 'disconnected',
      redisCache: cacheRedisHealthy ? 'connected' : 'disconnected',
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  // API v1 Modular Routes
  await app.register(async (api) => {
    // Health Check
    api.get('/health', async (request, reply) => {
      const [dbHealthy, redisHealthy, cacheRedisHealthy] = await Promise.all([
        checkDatabaseConnection(),
        isRedisHealthy(),
        isCacheRedisHealthy(),
      ]);

      const isHealthy = dbHealthy;
      return reply.status(isHealthy ? 200 : 503).send({
        status: isHealthy ? 'healthy' : 'degraded',
        timestamp: new Date().toISOString(),
        service: 'olx-fastify-backend',
        database: {
          type: 'PostgreSQL 16 (Docker)',
          status: dbHealthy ? 'connected' : 'disconnected',
        },
        redis: {
          type: 'Redis 7 (Core + Cache)',
          status: redisHealthy ? 'connected' : 'disconnected',
          core: redisHealthy ? 'connected' : 'disconnected',
          cache: cacheRedisHealthy ? 'connected' : 'disconnected',
        },
      });
    });

    // User my-ads dashboard endpoint
    api.get(
      '/user/my-ads',
      { preHandler: [app.authenticate] },
      ListingsController.getMyAds
    );

    // Register modules
    await api.register(authRoutes, { prefix: '/auth' });
    await api.register(categoryRoutes, { prefix: '/categories' });
    await api.register(locationRoutes, { prefix: '/locations' });
    await api.register(listingRoutes, { prefix: '/ads' });
    await api.register(listingRoutes, { prefix: '/listings' });
    await api.register(userRoutes, { prefix: '/user' });
    await api.register(chatRoutes, { prefix: '/chat' });
    await api.register(chatRoutes); // Direct /conversations alias
    await api.register(reportRoutes, { prefix: '/moderation' });
    await api.register(paymentRoutes, { prefix: '/payments' });
    await api.register(adminRoutes, { prefix: '/admin' });
    await api.register(eventsRoutes, { prefix: '/admin/events' });
    await api.register(adminLocationRoutes, { prefix: '/admin/locations' });
    await api.register(chatAdminRoutes, { prefix: '/admin/chat' });
    await api.register(uploadRoutes, { prefix: '/uploads' });
    await api.register(mediaRoutes, { prefix: '/media' });
    await api.register(cloudinaryWebhookRoutes, { prefix: '/webhooks' });
    await api.register(notificationRoutes, { prefix: '/notifications' });
    await api.register(revenueRoutes, { prefix: '/revenue' });
    await api.register(bannerRoutes, { prefix: '/banners' });
    await api.register(supportRoutes, { prefix: '/support' });
    await api.register(adminSupportRoutes, { prefix: '/admin/support' });
    await api.register(feedRoutes, { prefix: '/feed' });
    await api.register(feedEventRoutes, { prefix: '/events' });
  }, { prefix: '/api/v1' });

  return app;
}
