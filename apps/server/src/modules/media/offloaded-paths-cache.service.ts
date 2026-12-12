import {
  CloudinaryDriver,
  type CloudinaryDeliveryType,
  MEDIA_CIRCUIT_STATE_KEY,
  MEDIA_OFFLOADED_SET_KEY,
  type MediaPreset,
  isPrivateChatMediaPath,
  normalizeRelativeMediaPath,
  resolveEffectiveCloudDeliveryType,
  toCloudinaryTransformations,
} from '@olx/shared';
import { prisma } from '../../config/prisma';
import { coreRedis } from '../../config/redis';
import { MediaCredentialsService } from './media-credentials.service';
import { MediaSettingsService } from './media-settings.service';

const OFFLOADED_VERSIONS_HASH_KEY = 'media:offloaded:versions';
const OFFLOADED_DELIVERY_TYPES_HASH_KEY = 'media:offloaded:delivery_types';
const MEMORY_SYNC_INTERVAL_MS = 30_000;

function parseDeliveryType(raw?: string | null): CloudinaryDeliveryType | null {
  if (raw === 'upload' || raw === 'authenticated' || raw === 'private') {
    return raw;
  }
  return null;
}

const deliveryUrlBuilder = new CloudinaryDriver({
  getConfig: () => MediaCredentialsService.getDecryptedCredentialsForDriver(),
});

/**
 * Hot-path cache of Cloudinary-offloaded relative paths.
 * Uses in-memory Set + Redis SET/HASH so /media fallback never hits Postgres on requests.
 */
export class OffloadedPathsCacheService {
  private static offloadedPaths = new Set<string>();
  private static versionsByPath = new Map<string, string>();
  private static deliveryTypesByPath = new Map<string, CloudinaryDeliveryType>();
  private static hydrated = false;
  private static lastRefreshMs = 0;
  private static refreshPromise: Promise<void> | null = null;

  static resetForTests(): void {
    this.offloadedPaths.clear();
    this.versionsByPath.clear();
    this.deliveryTypesByPath.clear();
    this.hydrated = false;
    this.lastRefreshMs = 0;
    this.refreshPromise = null;
  }

  static seedInMemory(
    entries: Array<{ path: string; version?: string | null; deliveryType?: CloudinaryDeliveryType | null }>
  ): void {
    for (const entry of entries) {
      const clean = normalizeRelativeMediaPath(entry.path);
      this.offloadedPaths.add(clean);
      if (entry.version) {
        this.versionsByPath.set(clean, String(entry.version));
      }
      if (isPrivateChatMediaPath(clean) || entry.deliveryType) {
        this.deliveryTypesByPath.set(
          clean,
          resolveEffectiveCloudDeliveryType(clean, entry.deliveryType ?? 'authenticated')
        );
      }
    }
    this.hydrated = true;
    this.lastRefreshMs = Date.now();
  }

  static async markOffloaded(
    relativePath: string,
    cloudVersion?: string | null,
    deliveryType?: CloudinaryDeliveryType | null
  ): Promise<void> {
    const clean = normalizeRelativeMediaPath(relativePath);
    const effectiveType = isPrivateChatMediaPath(clean)
      ? 'authenticated'
      : parseDeliveryType(deliveryType);
    this.offloadedPaths.add(clean);
    if (cloudVersion) {
      this.versionsByPath.set(clean, String(cloudVersion));
    }
    if (effectiveType) {
      this.deliveryTypesByPath.set(clean, effectiveType);
    }
    this.hydrated = true;

    try {
      if (coreRedis.status === 'ready' || coreRedis.status === 'connect') {
        await coreRedis.sadd(MEDIA_OFFLOADED_SET_KEY, clean);
        if (cloudVersion) {
          await coreRedis.hset(OFFLOADED_VERSIONS_HASH_KEY, clean, String(cloudVersion));
        }
        if (effectiveType) {
          await coreRedis.hset(OFFLOADED_DELIVERY_TYPES_HASH_KEY, clean, effectiveType);
        }
      }
    } catch {
      // Redis sync failure does not break in-memory map
    }
  }

  static async removeOffloaded(relativePath: string): Promise<void> {
    const clean = normalizeRelativeMediaPath(relativePath);
    this.offloadedPaths.delete(clean);
    this.versionsByPath.delete(clean);
    this.deliveryTypesByPath.delete(clean);

    try {
      if (coreRedis.status === 'ready' || coreRedis.status === 'connect') {
        await coreRedis.srem(MEDIA_OFFLOADED_SET_KEY, clean);
        await coreRedis.hdel(OFFLOADED_VERSIONS_HASH_KEY, clean);
        await coreRedis.hdel(OFFLOADED_DELIVERY_TYPES_HASH_KEY, clean);
      }
    } catch {
      // Non-fatal
    }
  }

  private static async refreshFromRedisIfNeeded(): Promise<void> {
    if (Date.now() - this.lastRefreshMs < MEMORY_SYNC_INTERVAL_MS && this.hydrated) {
      return;
    }
    if (coreRedis.status !== 'ready' && coreRedis.status !== 'connect') {
      return;
    }
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      try {
        const [paths, versions, deliveryTypes] = await Promise.all([
          coreRedis.smembers(MEDIA_OFFLOADED_SET_KEY),
          coreRedis.hgetall(OFFLOADED_VERSIONS_HASH_KEY),
          coreRedis.hgetall(OFFLOADED_DELIVERY_TYPES_HASH_KEY),
        ]);
        const nextSet = new Set<string>();
        for (const p of paths) {
          nextSet.add(p);
        }
        const nextVersions = new Map<string, string>();
        for (const [k, v] of Object.entries(versions || {})) {
          if (v) nextVersions.set(k, v);
        }
        const nextTypes = new Map<string, CloudinaryDeliveryType>();
        for (const [k, v] of Object.entries(deliveryTypes || {})) {
          const parsed = parseDeliveryType(v);
          if (parsed) {
            nextTypes.set(k, resolveEffectiveCloudDeliveryType(k, parsed));
          }
        }
        this.offloadedPaths = nextSet;
        this.versionsByPath = nextVersions;
        this.deliveryTypesByPath = nextTypes;
        this.hydrated = true;
        this.lastRefreshMs = Date.now();
      } catch {
        // Ignore transient Redis read errors on hot path
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  static async checkOffloadedState(relativePath: string): Promise<{
    offloaded: boolean;
    version: string | null;
    proxyThroughWebsite: boolean;
    directRedirectUrl: string | null;
    deliveryType: CloudinaryDeliveryType;
  }> {
    let clean: string;
    try {
      clean = normalizeRelativeMediaPath(relativePath);
    } catch {
      return {
        offloaded: false,
        version: null,
        proxyThroughWebsite: true,
        directRedirectUrl: null,
        deliveryType: 'authenticated',
      };
    }

    const isPrivateChat = isPrivateChatMediaPath(clean);
    const settings = await MediaSettingsService.getSettings();
    const fallbackType: CloudinaryDeliveryType = isPrivateChat ? 'authenticated' : settings.cloudinaryAccessType;

    if (!settings.cloudName || !settings.credentialsConfigured || !settings.cloudinaryHealthy) {
      return {
        offloaded: false,
        version: null,
        proxyThroughWebsite: isPrivateChat ? true : settings.proxyThroughWebsite,
        directRedirectUrl: null,
        deliveryType: fallbackType,
      };
    }

    if (coreRedis.status === 'ready' || coreRedis.status === 'connect') {
      const circuitVal = await coreRedis.get(MEDIA_CIRCUIT_STATE_KEY).catch(() => null);
      if (circuitVal === '0' || circuitVal === 'false') {
        return {
          offloaded: false,
          version: null,
          proxyThroughWebsite: isPrivateChat ? true : settings.proxyThroughWebsite,
          directRedirectUrl: null,
          deliveryType: fallbackType,
        };
      }
    }

    let isOffloaded = this.offloadedPaths.has(clean);
    let version = this.versionsByPath.get(clean) ?? null;
    let deliveryType = isPrivateChat
      ? ('authenticated' as const)
      : (this.deliveryTypesByPath.get(clean) ?? settings.cloudinaryAccessType);

    if (!isOffloaded && (coreRedis.status === 'ready' || coreRedis.status === 'connect')) {
      const member = await coreRedis.sismember(MEDIA_OFFLOADED_SET_KEY, clean).catch(() => 0);
      if (member === 1) {
        isOffloaded = true;
        this.offloadedPaths.add(clean);
        const [redisVer, redisTypeRaw] = await Promise.all([
          coreRedis.hget(OFFLOADED_VERSIONS_HASH_KEY, clean).catch(() => null),
          coreRedis.hget(OFFLOADED_DELIVERY_TYPES_HASH_KEY, clean).catch(() => null),
        ]);
        version = redisVer;
        if (version) this.versionsByPath.set(clean, version);
        const parsedRedisType = parseDeliveryType(redisTypeRaw);
        if (!isPrivateChat && parsedRedisType) {
          deliveryType = parsedRedisType;
          this.deliveryTypesByPath.set(clean, deliveryType);
        }
      }
      void this.refreshFromRedisIfNeeded();
    }

    if (!isOffloaded) {
      return {
        offloaded: false,
        version: null,
        proxyThroughWebsite: isPrivateChat ? true : settings.proxyThroughWebsite,
        directRedirectUrl: null,
        deliveryType,
      };
    }

    // Private chat images NEVER 302-redirect to CDN URLs; they stay behind Fastify auth + strict proxy.
    const forceWebsiteProxy = isPrivateChat || settings.proxyThroughWebsite !== false;

    const formatOverride =
      settings.optimizationFormat === 'webp' || settings.optimizationFormat === 'avif'
        ? settings.optimizationFormat
        : 'auto';

    const directRedirectUrl = !forceWebsiteProxy
      ? deliveryUrlBuilder.formatDeliveryUrl({
          cloudName: settings.cloudName,
          relativePath: clean,
          version,
          formatOverride,
          qualityOverride: settings.optimizationQuality,
        })
      : null;

    return {
      offloaded: true,
      version,
      proxyThroughWebsite: forceWebsiteProxy,
      directRedirectUrl,
      deliveryType,
    };
  }

  /**
   * Streams an offloaded/authenticated Cloudinary asset server-side so external CDN URLs remain hidden.
   */
  static async fetchProxiedCloudAsset(params: {
    relativePath: string;
    preset?: MediaPreset;
    version?: string | null;
    deliveryTypeHint?: CloudinaryDeliveryType | null;
  }) {
    const clean = normalizeRelativeMediaPath(params.relativePath);
    const isPrivateChat = isPrivateChatMediaPath(clean);
    const settings = await MediaSettingsService.getSettings();
    const version = params.version ?? this.versionsByPath.get(clean) ?? null;
    const deliveryType = isPrivateChat
      ? 'authenticated'
      : (params.deliveryTypeHint ?? this.deliveryTypesByPath.get(clean) ?? settings.cloudinaryAccessType);
    const transformations = params.preset
      ? toCloudinaryTransformations(settings.transformationConfig, params.preset)
      : undefined;

    return deliveryUrlBuilder.getWithMetadata(clean, {
      version,
      preset: params.preset,
      deliveryType,
      strictDeliveryType: isPrivateChat,
      transformations,
      format:
        settings.transformationConfig.formatConversion.enabled &&
        settings.transformationConfig.formatConversion.format !== 'auto'
          ? settings.transformationConfig.formatConversion.format
          : undefined,
    });
  }

  /**
   * Resolves a 302 Cloudinary redirect URL ONLY when website proxy mode is explicitly disabled.
   * Performs ZERO DB queries on the hot path.
   */
  static async getRedirectTarget(relativePath: string): Promise<string | null> {
    const state = await this.checkOffloadedState(relativePath);
    if (!state.offloaded || state.proxyThroughWebsite) {
      return null;
    }
    return state.directRedirectUrl;
  }

  /**
   * Batched offline sync used only by startup/migration workers (never on HTTP request hot path).
   */
  static async syncFromDatabase(): Promise<number> {
    const batchSize = 1000;
    let cursorId: string | undefined;
    const syncedPaths: string[] = [];
    const versionEntries: Record<string, string> = {};
    const deliveryTypeEntries: Record<string, string> = {};

    while (true) {
      const rows = await prisma.mediaAsset.findMany({
        where: {
          storage: { in: ['cloudinary', 'both'] },
          status: 'READY',
        },
        select: {
          id: true,
          path: true,
          storageKey: true,
          cloudVersion: true,
          cloudDeliveryType: true,
        },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
      });

      if (rows.length === 0) break;
      cursorId = rows[rows.length - 1].id;

      for (const row of rows) {
        const rel = row.path || row.storageKey;
        if (!rel) continue;
        try {
          const clean = normalizeRelativeMediaPath(rel);
          syncedPaths.push(clean);
          this.offloadedPaths.add(clean);
          if (row.cloudVersion) {
            this.versionsByPath.set(clean, row.cloudVersion);
            versionEntries[clean] = row.cloudVersion;
          }
          const resolvedType = resolveEffectiveCloudDeliveryType(
            clean,
            parseDeliveryType(row.cloudDeliveryType) ?? 'upload'
          );
          this.deliveryTypesByPath.set(clean, resolvedType);
          deliveryTypeEntries[clean] = resolvedType;
        } catch {
          // Skip invalid keys
        }
      }

      if (rows.length < batchSize) break;
    }

    this.hydrated = true;
    this.lastRefreshMs = Date.now();

    if (
      syncedPaths.length > 0 &&
      (coreRedis.status === 'ready' || coreRedis.status === 'connect')
    ) {
      for (let i = 0; i < syncedPaths.length; i += 500) {
        await coreRedis.sadd(MEDIA_OFFLOADED_SET_KEY, ...syncedPaths.slice(i, i + 500));
      }
      const verKeys = Object.keys(versionEntries);
      if (verKeys.length > 0) {
        for (let i = 0; i < verKeys.length; i += 250) {
          const slice: Record<string, string> = {};
          for (const k of verKeys.slice(i, i + 250)) {
            slice[k] = versionEntries[k];
          }
          await coreRedis.hset(OFFLOADED_VERSIONS_HASH_KEY, slice);
        }
      }
      const typeKeys = Object.keys(deliveryTypeEntries);
      if (typeKeys.length > 0) {
        for (let i = 0; i < typeKeys.length; i += 250) {
          const slice: Record<string, string> = {};
          for (const k of typeKeys.slice(i, i + 250)) {
            slice[k] = deliveryTypeEntries[k];
          }
          await coreRedis.hset(OFFLOADED_DELIVERY_TYPES_HASH_KEY, slice);
        }
      }
    }

    return syncedPaths.length;
  }
}
