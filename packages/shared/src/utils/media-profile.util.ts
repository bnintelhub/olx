export interface MediaImageProfile {
  maxWidth: number;
  maxHeight: number;
  quality: number;
  fit: 'inside' | 'cover';
  preserveTransparency: boolean;
  generateThumb?: boolean;
  thumbMaxWidth?: number;
  thumbQuality?: number;
}

export const MEDIA_IMAGE_PROFILES: Record<string, MediaImageProfile> = {
  CATEGORY: {
    maxWidth: 256,
    maxHeight: 256,
    quality: 80,
    fit: 'inside',
    preserveTransparency: true,
  },
  USER: {
    maxWidth: 320,
    maxHeight: 320,
    quality: 80,
    fit: 'cover',
    preserveTransparency: false,
  },
  BANNER: {
    maxWidth: 1600,
    maxHeight: 900,
    quality: 82,
    fit: 'inside',
    preserveTransparency: true,
  },
  LISTING: {
    maxWidth: 1280,
    maxHeight: 1280,
    quality: 82,
    fit: 'inside',
    preserveTransparency: false,
    generateThumb: true,
    thumbMaxWidth: 480,
    thumbQuality: 75,
  },
  CHAT: {
    maxWidth: 1280,
    maxHeight: 1280,
    quality: 80,
    fit: 'inside',
    preserveTransparency: false,
  },
  DEFAULT: {
    maxWidth: 1280,
    maxHeight: 1280,
    quality: 80,
    fit: 'inside',
    preserveTransparency: false,
  },
};

/**
 * Maps upload resource / entityType names ('ads', 'categories', 'users', etc.) to target optimization profile.
 */
export function resolveMediaImageProfile(scopeOrResource?: string | null): MediaImageProfile {
  const key = (scopeOrResource || '').trim().toUpperCase();
  if (key === 'CATEGORY' || key === 'CATEGORIES') return MEDIA_IMAGE_PROFILES.CATEGORY;
  if (key === 'USER' || key === 'USERS' || key === 'PROFILE') return MEDIA_IMAGE_PROFILES.USER;
  if (key === 'BANNER' || key === 'BANNERS') return MEDIA_IMAGE_PROFILES.BANNER;
  if (key === 'LISTING' || key === 'ADS') return MEDIA_IMAGE_PROFILES.LISTING;
  if (key === 'CHAT' || key === 'CHATS') return MEDIA_IMAGE_PROFILES.CHAT;
  return MEDIA_IMAGE_PROFILES.DEFAULT;
}
