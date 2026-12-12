import fs from 'fs';
import path from 'path';
import {
  MEDIA_CIRCUIT_STATE_KEY,
  isPrivateChatMediaPath,
  writeNginxMediaConfigsAndSignal,
} from '@olx/shared';
import { prisma } from '../../config/prisma';
import { coreRedis } from '../../config/redis';
import { MediaSettingsService } from './media-settings.service';
import { OffloadedPathsCacheService } from './offloaded-paths-cache.service';

const BROWSER_ERROR_WINDOW_MS = 5 * 60 * 1000;
const BROWSER_ERROR_ROLLBACK_THRESHOLD = 10;

export function resolveNginxStageDir(): string {
  return (
    process.env.MEDIA_NGINX_STAGE_DIR ||
    (fs.existsSync('/etc/nginx/media')
      ? '/etc/nginx/media'
      : path.resolve(process.cwd(), 'infrastructure/nginx/media'))
  );
}

export class MediaCanaryService {
  private static recentBrowserErrors: Array<{ ts: number; path: string; status?: number }> = [];

  static resetBrowserErrorsForTests(): void {
    this.recentBrowserErrors = [];
  }

  /**
   * Generates canary.conf, team-ips.conf, and offloaded.map from DB state and touches reload signal.
   */
  static async syncNginxConfig(includeOffloadedMap = true): Promise<{
    filesWritten: string[];
    signalPath: string;
    offloadedCount: number;
  }> {
    const settings = await MediaSettingsService.getSettings(true);
    let entries: Array<{ path: string; cloudVersion?: string | null }> = [];

    if (includeOffloadedMap) {
      let cursorId: string | undefined;
      while (true) {
        const batch = await prisma.mediaAsset.findMany({
          where: {
            storage: { in: ['cloudinary', 'both'] },
            status: 'READY',
            cloudPublicId: { not: null },
          },
          select: { id: true, path: true, storageKey: true, cloudVersion: true },
          orderBy: { id: 'asc' },
          take: 1000,
          ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        });
        if (batch.length === 0) break;
        cursorId = batch[batch.length - 1].id;
        for (const r of batch) {
          const rel = r.path || r.storageKey;
          if (rel && !isPrivateChatMediaPath(rel)) {
            entries.push({ path: rel, cloudVersion: r.cloudVersion });
          }
        }
        if (batch.length < 1000) break;
      }
    }

    const stageDir = resolveNginxStageDir();
    const res = await writeNginxMediaConfigsAndSignal({
      targetDir: stageDir,
      canary: {
        servingMode: settings.servingMode,
        canaryPercent: settings.canaryPercent,
        teamOnlyServing: settings.teamOnlyServing,
        proxyThroughWebsite: settings.proxyThroughWebsite,
        cloudName: settings.cloudName,
        cloudinaryHealthy: settings.cloudinaryHealthy,
        teamIpAllowlist: settings.teamIpAllowlist,
      },
      offloadedEntries: entries,
      writeOffloadedMap: includeOffloadedMap,
    });

    if (coreRedis.status === 'ready' || coreRedis.status === 'connect') {
      await coreRedis
        .set(MEDIA_CIRCUIT_STATE_KEY, settings.cloudinaryHealthy ? '1' : '0')
        .catch(() => {});
    }

    return { ...res, offloadedCount: entries.length };
  }

  /**
   * Emergency kill switch: sets canaryPercent=0, servingMode='disk', teamOnlyServing=false,
   * rewrites canary.conf to `* "disk";`, touches signal watcher, and trips Redis circuit breaker.
   */
  static async triggerKillSwitch(params: {
    actorUserId?: string;
    reason?: string;
    ipAddress?: string;
    markUnhealthy?: boolean;
  }) {
    const now = new Date();
    await prisma.mediaSettings.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        servingMode: 'disk',
        canaryPercent: 0,
        teamOnlyServing: false,
        proxyThroughWebsite: true,
        cloudinaryHealthy: params.markUnhealthy ? false : true,
        lastHealthCheckAt: params.markUnhealthy ? now : null,
        lastHealthError: params.markUnhealthy ? (params.reason || 'Auto-rollback').slice(0, 250) : null,
        updatedBy: params.actorUserId ?? null,
      },
      update: {
        servingMode: 'disk',
        canaryPercent: 0,
        teamOnlyServing: false,
        proxyThroughWebsite: true,
        ...(params.markUnhealthy
          ? {
              cloudinaryHealthy: false,
              lastHealthCheckAt: now,
              lastHealthError: (params.reason || 'Auto-rollback').slice(0, 250),
            }
          : {}),
        updatedBy: params.actorUserId ?? null,
      },
    });

    if (coreRedis.status === 'ready' || coreRedis.status === 'connect') {
      await coreRedis.set(MEDIA_CIRCUIT_STATE_KEY, '0').catch(() => {});
    }

    MediaSettingsService.invalidateCache();
    const sync = await this.syncNginxConfig(false);

    await MediaSettingsService.recordAuditLog({
      actorUserId: params.actorUserId,
      action: params.markUnhealthy ? 'MEDIA_AUTO_ROLLBACK_TRIGGERED' : 'MEDIA_KILL_SWITCH_TRIGGERED',
      targetType: 'MEDIA_CANARY',
      targetId: 'default',
      details: {
        reason: params.reason || 'Manual emergency kill switch',
        signalPath: sync.signalPath,
      },
      ipAddress: params.ipAddress,
    });

    return {
      servingMode: 'disk' as const,
      canaryPercent: 0,
      teamOnlyServing: false,
      signalPath: sync.signalPath,
    };
  }

  /**
   * Records browser-side <img> failure reports for Cloudinary-redirected assets
   * and auto-rolls back to disk if failures exceed threshold within 5 minutes.
   */
  static async recordBrowserErrorBeacon(input: {
    path: string;
    status?: number;
    error?: string;
    ipAddress?: string;
  }): Promise<{ recorded: boolean; errorCountInWindow: number; rolledBack: boolean }> {
    const now = Date.now();
    this.recentBrowserErrors = this.recentBrowserErrors.filter(
      (item) => now - item.ts <= BROWSER_ERROR_WINDOW_MS
    );
    this.recentBrowserErrors.push({ ts: now, path: input.path, status: input.status });

    const errorCountInWindow = this.recentBrowserErrors.length;
    const settings = await MediaSettingsService.getSettings();
    const isCanaryActive =
      settings.servingMode === 'cloudinary' ||
      settings.canaryPercent > 0 ||
      settings.teamOnlyServing;

    let rolledBack = false;
    if (isCanaryActive && errorCountInWindow >= BROWSER_ERROR_ROLLBACK_THRESHOLD) {
      await this.triggerKillSwitch({
        reason: `BROWSER_ERROR_THRESHOLD_EXCEEDED (${errorCountInWindow} failures in 5m; sample=${input.path})`,
        ipAddress: input.ipAddress,
        markUnhealthy: true,
      });
      await OffloadedPathsCacheService.syncFromDatabase().catch(() => {});
      rolledBack = true;
    }

    return { recorded: true, errorCountInWindow, rolledBack };
  }
}
