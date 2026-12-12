import path from 'path';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isPrivateChatMediaPath } from '@olx/shared';
import { prisma } from '../../config/prisma';
import { getCoreState } from '../../config/redis';

const CHAT_STAFF_ROLES = new Set([
  'SUPER_ADMIN',
  'ADMIN',
  'MODERATOR',
  'CUSTOMER_SUPPORT',
]);

/**
 * Safely decodes URL sub-paths and normalizes separators to relative POSIX paths.
 * Returns null on malformed percent-encoding or dot-segment traversal attempts.
 */
export function normalizeMediaRequestSubPath(url: string, mountPrefix = '/media'): string | null {
  const pathOnly = url.split('?')[0];
  const escaped = mountPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = pathOnly.replace(new RegExp(`^${escaped}(?:/|$)`, 'i'), '');

  let decoded: string;
  try {
    decoded = decodeURIComponent(stripped);
  } catch {
    return null;
  }

  if (decoded.includes('\0')) return null;
  const normalized = path.posix.normalize(decoded.replace(/\\/g, '/'));
  if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    return null;
  }

  return normalized === '.' ? '' : normalized.replace(/^\/+/, '');
}

/**
 * Sets public CDN/SEO caching on public assets and strict non-cacheable headers on private chats.
 */
export function applyMediaResponseHeaders(reply: FastifyReply, isPrivateChat: boolean): void {
  if (isPrivateChat) {
    reply.header('Cache-Control', 'private, no-store, max-age=0');
    reply.header('Vary', 'Cookie, Authorization');
    if (typeof (reply as any).removeHeader === 'function') {
      (reply as any).removeHeader('Access-Control-Allow-Origin');
    }
    return;
  }

  reply.header('Access-Control-Allow-Origin', '*');
  reply.header('Cache-Control', 'public, max-age=2592000, immutable');
}

async function collectAuthenticatedIdentities(
  app: FastifyInstance,
  req: FastifyRequest,
  reply: FastifyReply
): Promise<Array<{ id: string; role: string }>> {
  const identities: Array<{ id: string; role: string }> = [];

  await app.optionalAuthenticate(req, reply);
  if (req.user?.id) {
    identities.push({ id: req.user.id, role: String(req.user.role) });
  }

  // Browser <img> tags omit custom x-app-context headers, so verify admin_access_token directly for staff review.
  const adminToken = req.cookies?.admin_access_token;
  if (adminToken && !identities.some((u) => CHAT_STAFF_ROLES.has(u.role))) {
    try {
      const decoded = (app as any).jwt?.verify?.(adminToken) as { userId?: string } | undefined;
      if (decoded?.userId) {
        const suspended = await getCoreState<string>(`user:${decoded.userId}:suspended`).catch(() => null);
        if (!suspended) {
          const staff = await prisma.user.findUnique({
            where: { id: decoded.userId },
            select: { id: true, role: true, status: true },
          });
          if (staff && staff.status === 'ACTIVE' && staff.role !== 'USER') {
            identities.push({ id: staff.id, role: String(staff.role) });
          }
        }
      }
    } catch {
      // Expired or malformed admin token is safely ignored
    }
  }

  return identities;
}

/**
 * Verifies user session + staff/participant/owner authorization for private `chats/` assets.
 * Returns true if request may proceed; otherwise writes 401/403 response and returns false.
 */
export async function guardPrivateChatMediaRequest(
  app: FastifyInstance,
  req: FastifyRequest,
  reply: FastifyReply,
  cleanPath: string
): Promise<boolean> {
  if (!isPrivateChatMediaPath(cleanPath)) {
    return true;
  }

  const identities = await collectAuthenticatedIdentities(app, req, reply);
  if (identities.length === 0) {
    reply.code(401).send({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Authentication required to access private chat media.' },
    });
    return false;
  }

  if (identities.some((u) => CHAT_STAFF_ROLES.has(u.role))) {
    return true;
  }

  const userIds = identities.map((u) => u.id);
  const segments = cleanPath.split('/').filter(Boolean);
  const convIdCandidate = segments[0] === 'chats' && segments[1] ? segments[1] : null;

  if (convIdCandidate && typeof prisma.conversation?.findUnique === 'function') {
    const conv = await prisma.conversation
      .findUnique({
        where: { id: convIdCandidate },
        select: { buyerId: true, sellerId: true },
      })
      .catch(() => null);
    if (conv && (userIds.includes(conv.buyerId) || userIds.includes(conv.sellerId))) {
      return true;
    }
  }

  if (typeof prisma.mediaAsset?.findFirst === 'function') {
    const asset = await prisma.mediaAsset
      .findFirst({
        where: {
          OR: [{ path: cleanPath }, { storageKey: cleanPath }],
          deletedAt: null,
        },
        select: { ownerId: true, entityId: true },
      })
      .catch(() => null);

    if (asset) {
      if (userIds.includes(asset.ownerId)) {
        return true;
      }
      if (asset.entityId && asset.entityId !== convIdCandidate && typeof prisma.conversation?.findUnique === 'function') {
        const entityConv = await prisma.conversation
          .findUnique({
            where: { id: asset.entityId },
            select: { buyerId: true, sellerId: true },
          })
          .catch(() => null);
        if (entityConv && (userIds.includes(entityConv.buyerId) || userIds.includes(entityConv.sellerId))) {
          return true;
        }
      }
    }
  }

  reply.code(403).send({
    success: false,
    error: { code: 'FORBIDDEN', message: 'You do not have permission to access this private chat media.' },
  });
  return false;
}
