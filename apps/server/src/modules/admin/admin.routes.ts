import { FastifyInstance } from 'fastify';
import { AdminController } from './admin.controller';
import { AdminMediaController } from './admin.media.controller';
import { requirePermission, authorizeRoles } from '../../plugins/auth.plugin';
import { Permissions } from '../../shared/auth/rbac';
import { UserRole } from '@prisma/client';

export async function adminRoutes(fastify: FastifyInstance) {
  const auth = { preHandler: [fastify.authenticate] };

  // Analytics & Platform Stats (Accessible to all staff dashboard roles)
  fastify.get(
    '/stats',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(
          UserRole.SUPER_ADMIN,
          UserRole.ADMIN,
          UserRole.MODERATOR,
          UserRole.CUSTOMER_SUPPORT,
          UserRole.FINANCE_ADMIN,
          UserRole.CONTENT_MANAGER,
          UserRole.ANALYST
        ),
      ],
    },
    AdminController.getStats
  );

  // User Management (Super Admin, Admin, Customer Support for Read)
  fastify.get(
    '/users',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.USERS_READ)] },
    AdminController.getUsers
  );
  fastify.get(
    '/users/:id',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.USERS_READ)] },
    AdminController.getUserDetail
  );
  fastify.patch(
    '/users/:id/action',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.USERS_MANAGE)] },
    AdminController.updateUserAction
  );
  fastify.patch(
    '/users/:id/status',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.USERS_MANAGE)] },
    AdminController.updateUserStatus
  );

  // Listing Moderation & Operational Control
  fastify.get(
    '/ads',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.LISTINGS_READ)] },
    AdminController.getAds
  );
  fastify.patch(
    '/ads/:id/status',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MODERATOR),
      ],
    },
    AdminController.updateAdStatus
  );
  fastify.delete(
    '/ads/:id',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.LISTINGS_DELETE)] },
    AdminController.deleteAd
  );

  // Admin Self Profile
  fastify.get('/profile', auth, AdminController.getProfile);
  fastify.put('/profile', auth, AdminController.updateProfile);
  fastify.put('/change-password', auth, AdminController.changePassword);

  // Direct Permanent Staff Provisioning (Super Admin only)
  fastify.post(
    '/staff',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.ADMINS_MANAGE)] },
    AdminController.createDirectStaff
  );

  // Staff Invitations Workflow (Super Admin only)
  fastify.post(
    '/invitations',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.ADMINS_MANAGE)] },
    AdminController.createStaffInvitation
  );
  fastify.get(
    '/invitations',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.ADMINS_MANAGE)] },
    AdminController.getStaffInvitations
  );
  fastify.delete(
    '/invitations/:id',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.ADMINS_MANAGE)] },
    AdminController.revokeStaffInvitation
  );

  // Staff Account Security & Suspension (Super Admin & Admin)
  fastify.patch(
    '/staff/:id/status',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.ADMINS_MANAGE)] },
    AdminController.updateStaffStatus
  );
  fastify.patch(
    '/invitations/:id/status',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.ADMINS_MANAGE)] },
    AdminController.updateStaffStatus
  );

  // Forensic Audit Trail (Immutable, restricted to roles with audit:read permission)
  fastify.get(
    '/audit-logs',
    { preHandler: [fastify.authenticate, requirePermission(Permissions.AUDIT_READ)] },
    AdminController.getAuditLogs
  );

  // Media Management & Storage Observability (Super Admin, Admin)
  fastify.get(
    '/media/overview',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.getOverview
  );
  fastify.get(
    '/media/settings',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_READ),
      ],
    },
    AdminMediaController.getSettings
  );
  fastify.patch(
    '/media/settings',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.updateSettings
  );
  fastify.get(
    '/media/credentials',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_READ),
      ],
    },
    AdminMediaController.getCredentials
  );
  fastify.put(
    '/media/credentials',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.saveCredentials
  );
  fastify.post(
    '/media/credentials/test',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.testCredentialsConnection
  );
  fastify.post(
    '/media/credentials/rotate',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.rotateCredentials
  );
  fastify.get(
    '/media/offload/health',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_READ),
      ],
    },
    AdminMediaController.getOffloadHealth
  );
  fastify.post(
    '/media/offload/jobs/preview',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_READ),
      ],
    },
    AdminMediaController.previewMigrationJob
  );
  fastify.get(
    '/media/offload/jobs',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_READ),
      ],
    },
    AdminMediaController.listMigrationJobs
  );
  fastify.post(
    '/media/offload/jobs',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.startMigrationJob
  );
  fastify.post(
    '/media/offload/jobs/:id/control',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.controlMigrationJob
  );
  fastify.get(
    '/media/offload/folders',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_READ),
      ],
    },
    AdminMediaController.getFolders
  );
  fastify.get(
    '/media/offload/explorer',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_READ),
      ],
    },
    AdminMediaController.getExplorer
  );
  fastify.get(
    '/media/offload/folders/assets',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_READ),
      ],
    },
    AdminMediaController.getFolderAssets
  );
  fastify.post(
    '/media/offload/folders/move',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.moveFolderOrFile
  );
  fastify.post(
    '/media/offload/assets/bulk',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.bulkAssetAction
  );
  fastify.post(
    '/media/offload/canary/sync',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.syncCanaryConfig
  );
  fastify.post(
    '/media/offload/canary/kill-switch',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.triggerKillSwitch
  );
  fastify.post(
    '/media/offload/transform-preview',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.SETTINGS_MANAGE),
      ],
    },
    AdminMediaController.previewTransformations
  );
  fastify.get(
    '/media/offload/audit-logs',
    {
      preHandler: [
        fastify.authenticate,
        authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN),
        requirePermission(Permissions.AUDIT_READ),
      ],
    },
    AdminMediaController.getOffloadAuditLogs
  );
  fastify.get(
    '/media',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.getAllMedia
  );
  fastify.get(
    '/media/:id',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.getMediaById
  );
  fastify.put(
    '/media/:id',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.updateMedia
  );
  fastify.patch(
    '/media/:id',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.updateMedia
  );
  fastify.delete(
    '/media/:id',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.deleteMedia
  );
  fastify.post(
    '/media/cleanup-orphans',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.cleanupOrphanedMedia
  );
  fastify.get(
    '/media/disk-audit',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.getDiskAudit
  );
  fastify.post(
    '/media/sync-banners',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.syncBannerMedia
  );
  fastify.post(
    '/media/cleanup-disk-orphans',
    { preHandler: [fastify.authenticate, authorizeRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)] },
    AdminMediaController.cleanupDiskOrphans
  );
}
