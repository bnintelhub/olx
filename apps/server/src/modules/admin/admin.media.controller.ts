import { FastifyReply, FastifyRequest } from 'fastify';
import { AdminMediaService } from './admin.media.service';
import { MediaSettingsService } from '../media/media-settings.service';
import { MediaCredentialsService } from '../media/media-credentials.service';
import { MediaOffloadService } from '../media/media-offload.service';
import { MediaCanaryService } from '../media/media-canary.service';
import { generateMediaTransformPreview } from '../media/media-transform-preview.service';
import {
  adminMediaQuerySchema,
  updateMediaMetadataSchema,
  updateMediaSettingsSchema,
  saveCloudinaryCredentialsSchema,
  testCloudinaryConnectionSchema,
  rotateCloudinaryCredentialsSchema,
  migrationJobPreviewSchema,
  startMigrationJobSchema,
  controlMigrationJobSchema,
  moveMediaPathSchema,
  bulkMediaActionSchema,
  folderBrowseQuerySchema,
  folderAssetsQuerySchema,
  killSwitchSchema,
  transformPreviewSchema,
} from './admin.media.schema';

export class AdminMediaController {
  // Returns storage metrics, file counts, S3 sync status, and WebP optimization analytics
  static async getOverview(_request: FastifyRequest, reply: FastifyReply) {
    const overview = await AdminMediaService.getOverview();
    return reply.status(200).send({
      success: true,
      data: overview,
    });
  }

  // Lists all media records with filtering by status, scope, search, pagination, and sorting
  static async getAllMedia(request: FastifyRequest, reply: FastifyReply) {
    const query = adminMediaQuerySchema.parse(request.query);
    const result = await AdminMediaService.getAllMedia(query);
    return reply.status(200).send({
      success: true,
      data: result.items,
      pagination: result.pagination,
    });
  }

  // Retrieves detailed metadata for a single media item by ID
  static async getMediaById(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const media = await AdminMediaService.getMediaById(id);
    return reply.status(200).send({
      success: true,
      data: media,
    });
  }

  // Updates media metadata or replaces image file with immediate old-file purge
  static async updateMedia(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const actorUserId = request.user?.id;

    // Check if request is multipart/form-data for file replacement
    if (request.isMultipart()) {
      const part = await request.file();
      const baseUrl = `${request.protocol}://${request.hostname}`;
      const result = await AdminMediaService.replaceMediaFile(id, part, baseUrl, actorUserId);
      return reply.status(200).send({
        success: true,
        data: result,
      });
    }

    // JSON metadata update
    const input = updateMediaMetadataSchema.parse(request.body);
    const updated = await AdminMediaService.updateMediaMetadata(id, input, actorUserId);
    return reply.status(200).send({
      success: true,
      data: updated,
    });
  }

  // Permanently deletes media record and removes all physical files & variants from storage
  static async deleteMedia(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const actorUserId = request.user?.id;

    const result = await AdminMediaService.deleteMedia(id, actorUserId);
    return reply.status(200).send({
      ...result,
      data: result,
    });
  }

  // Purges unattached orphan files to reclaim disk/S3 space (gracePeriodHours = 0 means purge all unattached)
  static async cleanupOrphanedMedia(request: FastifyRequest, reply: FastifyReply) {
    const query = request.query as { hours?: string };
    const parsedHours = query?.hours !== undefined ? Number(query.hours) : 0;
    const gracePeriodHours = isNaN(parsedHours) ? 0 : Math.max(0, parsedHours);
    const actorUserId = request.user?.id;

    const result = await AdminMediaService.cleanupOrphanedMedia(gracePeriodHours, actorUserId);
    return reply.status(200).send({
      ...result,
      data: result,
    });
  }

  // Returns physical disk audit (total files on disk, disk usage, orphan/junk files, ghosts)
  static async getDiskAudit(_request: FastifyRequest, reply: FastifyReply) {
    const audit = await AdminMediaService.getDiskAudit();
    return reply.status(200).send({
      success: true,
      data: audit,
    });
  }

  // Synchronizes and indexes banner images from disk into media catalog
  static async syncBannerMedia(_request: FastifyRequest, reply: FastifyReply) {
    const result = await AdminMediaService.syncBannerMediaAssets();
    return reply.status(200).send({
      success: true,
      data: result,
    });
  }

  // Purges orphaned and junk files directly from persistent disk
  static async cleanupDiskOrphans(request: FastifyRequest, reply: FastifyReply) {
    const actorUserId = request.user?.id;
    const result = await AdminMediaService.cleanupDiskOrphans(actorUserId);
    return reply.status(200).send({
      success: true,
      data: result,
    });
  }

  // GET /admin/media/settings - Public storage & offload settings (all secrets stripped)
  static async getSettings(_request: FastifyRequest, reply: FastifyReply) {
    const data = await MediaSettingsService.getPublicSettings();
    return reply.status(200).send({ success: true, data });
  }

  // PATCH /admin/media/settings - Update non-secret storage/serving flags with audit logging
  static async updateSettings(request: FastifyRequest, reply: FastifyReply) {
    const input = updateMediaSettingsSchema.parse(request.body || {});
    if (
      (input.localDiskCapGb !== undefined || input.localDiskCapBytes !== undefined) &&
      request.user?.role !== 'SUPER_ADMIN'
    ) {
      return reply.status(403).send({
        success: false,
        error: {
          code: 'SUPER_ADMIN_REQUIRED',
          message: 'Only SUPER_ADMIN can modify the local media disk capacity cap.',
        },
      });
    }
    const data = await MediaSettingsService.updateSettings(input, request.user?.id, request.ip);
    // Keep nginx canary/team configs in sync automatically when serving flags change
    if (
      input.servingMode !== undefined ||
      input.canaryPercent !== undefined ||
      input.teamOnlyServing !== undefined ||
      input.teamIpAllowlist !== undefined ||
      input.proxyThroughWebsite !== undefined
    ) {
      await MediaCanaryService.syncNginxConfig(false).catch(() => {});
    }
    return reply.status(200).send({ success: true, data });
  }

  // GET /admin/media/credentials - Masked Cloudinary credential metadata (••••last4 only)
  static async getCredentials(_request: FastifyRequest, reply: FastifyReply) {
    const data = await MediaCredentialsService.getMaskedCredentials();
    return reply.status(200).send({ success: true, data });
  }

  // PUT /admin/media/credentials - Encrypts (AES-256-GCM) and stores Cloudinary credentials
  static async saveCredentials(request: FastifyRequest, reply: FastifyReply) {
    const input = saveCloudinaryCredentialsSchema.parse(request.body || {});
    const data = await MediaCredentialsService.saveCredentials(input, request.user?.id, request.ip);
    return reply.status(200).send({ success: true, data });
  }

  // POST /admin/media/credentials/test - Tests provided or saved Cloudinary credentials
  static async testCredentialsConnection(request: FastifyRequest, reply: FastifyReply) {
    const input = testCloudinaryConnectionSchema.parse(request.body || {});
    const data = await MediaCredentialsService.testConnection(input, request.user?.id, request.ip);
    return reply.status(200).send({ success: true, data });
  }

  // POST /admin/media/credentials/rotate - Re-encrypts with active master key or rotates API secret
  static async rotateCredentials(request: FastifyRequest, reply: FastifyReply) {
    const input = rotateCloudinaryCredentialsSchema.parse(request.body || {});
    const data = await MediaCredentialsService.rotateCredentials(input, request.user?.id, request.ip);
    return reply.status(200).send({ success: true, data });
  }

  // GET /admin/media/offload/health - Unified disk + Cloudinary quota + canary circuit health
  static async getOffloadHealth(_request: FastifyRequest, reply: FastifyReply) {
    const data = await MediaOffloadService.getHealthDashboard();
    return reply.status(200).send({ success: true, data });
  }

  // POST /admin/media/offload/jobs/preview - Pre-flight "N files, X GB" estimate
  static async previewMigrationJob(request: FastifyRequest, reply: FastifyReply) {
    const input = migrationJobPreviewSchema.parse(request.body || {});
    const data = await MediaOffloadService.previewMigration(input.jobType);
    return reply.status(200).send({ success: true, data });
  }

  // GET /admin/media/offload/jobs - Paginated migration job history & live counters
  static async listMigrationJobs(request: FastifyRequest, reply: FastifyReply) {
    const q = request.query as { page?: string; limit?: string };
    const page = Math.max(1, Number(q?.page || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(q?.limit || 20) || 20));
    const result = await MediaOffloadService.listJobs(page, limit);
    return reply.status(200).send({ success: true, data: result.items, pagination: result.pagination });
  }

  // POST /admin/media/offload/jobs - Enqueue a resumable low-priority background job
  static async startMigrationJob(request: FastifyRequest, reply: FastifyReply) {
    const input = startMigrationJobSchema.parse(request.body || {});
    const data = await MediaOffloadService.startMigrationJob(input, request.user?.id, request.ip);
    return reply.status(201).send({ success: true, data });
  }

  // POST /admin/media/offload/jobs/:id/control - Pause, cancel, or retry/resume a migration job
  static async controlMigrationJob(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const input = controlMigrationJobSchema.parse(request.body || {});
    const data = await MediaOffloadService.controlJob(id, input.action, request.user?.id, request.ip);
    return reply.status(200).send({ success: true, data });
  }

  // GET /admin/media/offload/folders - Folder tree grouped across disk & cloud storages
  static async getFolders(_request: FastifyRequest, reply: FastifyReply) {
    const data = await MediaOffloadService.getFolderTree();
    return reply.status(200).send({ success: true, data });
  }

  // GET /admin/media/offload/explorer - Hierarchical DAM folder & file explorer across disk & cloud
  static async getExplorer(request: FastifyRequest, reply: FastifyReply) {
    const query = folderBrowseQuerySchema.parse(request.query || {});
    const data = await MediaOffloadService.browseFileSystem(query);
    return reply.status(200).send({ success: true, data });
  }

  // GET /admin/media/offload/folders/assets - Paginated lightweight thumbnails inside a folder
  static async getFolderAssets(request: FastifyRequest, reply: FastifyReply) {
    const query = folderAssetsQuerySchema.parse(request.query);
    const data = await MediaOffloadService.getFolderAssets(query);
    return reply.status(200).send({ success: true, data });
  }

  // POST /admin/media/offload/folders/move - Synced rename/move across both disk and Cloudinary
  static async moveFolderOrFile(request: FastifyRequest, reply: FastifyReply) {
    const input = moveMediaPathSchema.parse(request.body || {});
    const data = await MediaOffloadService.movePathAcrossStorages(input, request.user?.id, request.ip);
    return reply.status(200).send({ success: true, data });
  }

  // POST /admin/media/offload/assets/bulk - Bulk copy-to-cloud, restore-to-disk, or delete
  static async bulkAssetAction(request: FastifyRequest, reply: FastifyReply) {
    const input = bulkMediaActionSchema.parse(request.body || {});
    const data = await MediaOffloadService.bulkAssetAction(input, request.user?.id, request.ip);
    return reply.status(200).send({ success: true, data });
  }

  // POST /admin/media/offload/canary/sync - Regenerates offloaded.map + canary.conf + signal
  static async syncCanaryConfig(_request: FastifyRequest, reply: FastifyReply) {
    const data = await MediaCanaryService.syncNginxConfig(true);
    return reply.status(200).send({ success: true, data });
  }

  // POST /admin/media/offload/canary/kill-switch - Instant rollback to 100% disk serving
  static async triggerKillSwitch(request: FastifyRequest, reply: FastifyReply) {
    const input = killSwitchSchema.parse(request.body || {});
    const data = await MediaCanaryService.triggerKillSwitch({
      actorUserId: request.user?.id,
      reason: input.reason || 'Admin dashboard kill switch triggered',
      ipAddress: request.ip,
      markUnhealthy: false,
    });
    return reply.status(200).send({ success: true, data });
  }

  // POST /admin/media/offload/transform-preview - Live decoupled Sharp & Cloudinary transform preview
  static async previewTransformations(request: FastifyRequest, reply: FastifyReply) {
    const input = transformPreviewSchema.parse(request.body || {});
    const data = await generateMediaTransformPreview(input);
    return reply.status(200).send({ success: true, data });
  }

  // GET /admin/media/offload/audit-logs - Secret-free media offload & settings activity log
  static async getOffloadAuditLogs(request: FastifyRequest, reply: FastifyReply) {
    const q = request.query as { page?: string; limit?: string };
    const page = Math.max(1, Number(q?.page || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(q?.limit || 30) || 30));
    const result = await MediaOffloadService.getAuditLogs(page, limit);
    return reply.status(200).send({ success: true, data: result.items, pagination: result.pagination });
  }
}
