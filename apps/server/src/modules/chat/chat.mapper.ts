import { toPublicMediaUrl } from '../../shared/utils/media-url.util';

export function getAdCoverUrl(adImg?: any): string | null {
  if (!adImg) return null;
  const asset = adImg.mediaAsset;
  if (!asset) return null;
  const variants = (asset.variants as any) || {};
  const rawKey = variants.url || variants.image || asset.storageKey || '';
  return rawKey ? toPublicMediaUrl(rawKey) : null;
}

export const CONV_INCLUDE = {
  ad: {
    select: {
      id: true,
      title: true,
      price: true,
      slug: true,
      status: true,
      images: { take: 1, orderBy: { sortOrder: 'asc' as const }, include: { mediaAsset: true } },
    },
  },
  buyer: { select: { id: true, profile: true } },
  seller: { select: { id: true, profile: true } },
};

export function formatStartConvSummary(
  conv: any,
  userId: string,
  roleOverride?: 'Buyer' | 'Seller',
  online?: boolean
) {
  const isBuyer = conv.buyerId === userId;
  const otherParty = isBuyer ? conv.seller : conv.buyer;
  const role = roleOverride || (isBuyer ? 'Seller' : 'Buyer');

  return {
    id: conv.id,
    adId: conv.adId,
    ad: {
      id: conv.ad.id,
      title: conv.ad.title,
      price: Number(conv.ad.price),
      status: conv.ad.status,
      slug: conv.ad.slug,
      imageUrl: getAdCoverUrl(conv.ad.images[0]),
    },
    otherParty: {
      id: otherParty.id,
      name: otherParty.profile?.name || role,
      avatarUrl: otherParty.profile?.avatarUrl || null,
      role,
      ...(online !== undefined ? { isOnline: online } : {}),
    },
    lastMessageText: conv.lastMessageText,
    lastMessageAt: conv.lastMessageAt,
    lastActivityAt: conv.lastActivityAt || conv.lastMessageAt || conv.createdAt,
    unreadCount: isBuyer ? conv.buyerUnreadCount : conv.sellerUnreadCount,
    isBlocked: conv.isBlocked,
    status: conv.status,
  };
}
