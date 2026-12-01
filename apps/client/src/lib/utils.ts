import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Format number into INR currency format
export function formatCurrency(amount: number | string): string {
  const num = Number(amount);
  if (isNaN(num)) return '₹ --';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(num);
}

// Format date into human-readable Indian format
export function formatDate(date: string | Date): string {
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(date));
}

// Format relative time: "Just now", "2 hr ago", "3 days ago"
export function formatRelativeTime(dateStr: string): string {
  try {
    const diffMs = Date.now() - new Date(dateStr).getTime();
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    if (diffHours < 1) return 'Just now';
    if (diffHours < 24) return `${diffHours} hr ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return '1 day ago';
    if (diffDays < 30) return `${diffDays} days ago`;
    return new Date(dateStr).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
  } catch {
    return 'Recently';
  }
}

// Format posting date for product specs e.g. "09-OCT-26"
export function formatPostingDate(dateString?: string): string {
  if (!dateString) return 'Today';
  const date = new Date(dateString);
  const day = date.getDate().toString().padStart(2, '0');
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const month = months[date.getMonth()];
  const year = date.getFullYear().toString().slice(-2);
  return `${day}-${month}-${year}`;
}

// Normalize local-only or tunnel media origins so images work across localhost, tunnels, and production domains
export function formatMediaUrl(url?: string | null): string {
  if (!url) return '';
  let clean = url.trim();
  if (clean.startsWith('blob:') || clean.startsWith('data:')) {
    return clean;
  }

  clean = clean.replace(
    /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|server|backend|[^/]+\.trycloudflare\.com)(?::\d+)?(\/(?:media|uploads|olx-media)\/.*)$/i,
    '$1'
  );

  if (/^\/olx-media\//i.test(clean)) {
    clean = clean.replace(/^\/olx-media\//i, '/media/');
  }

  if (clean.startsWith('/') || /^https?:\/\//i.test(clean)) {
    return clean;
  }
  return `/media/${clean.replace(/^[/\\]+/, '')}`;
}

// Resolve category image or legacy icon URL and normalize origin for tunnels/local dev
export function resolveCategoryImageUrl(
  category?: { image?: { url?: string | null } | null; iconUrl?: string | null } | null
): string | null {
  if (!category) return null;
  if (category.image?.url) {
    const formatted = formatMediaUrl(category.image.url);
    return formatted || null;
  }
  if (category.iconUrl) {
    const raw = category.iconUrl.trim();
    const looksLikeMedia =
      /^https?:\/\//i.test(raw) ||
      /^\/?(media|uploads|olx-media)\//i.test(raw) ||
      /[/?#]/.test(raw) ||
      /\.(avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(raw);
    if (looksLikeMedia) {
      const formatted = formatMediaUrl(raw);
      return formatted || null;
    }
  }
  return null;
}

