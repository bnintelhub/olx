const DEDUP_TTL_MS = 15_000;
const TAB_STORAGE_TTL_MS = 8_000;
const recentNotifiedKeys = new Map<string, number>();

function pruneExpiredKeys(now: number) {
  for (const [key, expiresAt] of recentNotifiedKeys.entries()) {
    if (expiresAt <= now) {
      recentNotifiedKeys.delete(key);
    }
  }
}

function claimSiblingTabLock(storageKey: string): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return true;
  try {
    const now = Date.now();
    const raw = window.localStorage.getItem(storageKey);
    if (raw) {
      const expiresAt = Number(raw);
      if (Number.isFinite(expiresAt) && expiresAt > now) {
        return false;
      }
    }
    window.localStorage.setItem(storageKey, String(now + TAB_STORAGE_TTL_MS));
    setTimeout(() => {
      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // Ignore storage errors
      }
    }, TAB_STORAGE_TTL_MS);
    return true;
  } catch {
    return true;
  }
}

export function getChatNotificationTag(conversationId: string): string {
  return `chat-${conversationId}`;
}

export function claimChatNotification(params: {
  messageId?: string | null;
  conversationId?: string | null;
  text?: string | null;
}): { allowed: boolean; toastId: string } {
  const { messageId, conversationId, text } = params;
  const convKey = conversationId || 'global';
  const toastId = `chat-conv-${convKey}`;
  const now = Date.now();
  pruneExpiredKeys(now);

  const normalizedText = (text || '').trim().slice(0, 60);
  const msgKey = messageId ? `msg:${messageId}` : null;
  const textKey = conversationId && normalizedText ? `txt:${conversationId}:${normalizedText}` : null;

  if (msgKey) {
    const existing = recentNotifiedKeys.get(msgKey);
    if (existing && existing > now) {
      return { allowed: false, toastId };
    }
  } else if (textKey) {
    const existing = recentNotifiedKeys.get(textKey);
    if (existing && existing > now) {
      return { allowed: false, toastId };
    }
  }

  const lockKey = `blx_chat_notif_${msgKey || textKey || convKey}`;
  if (!claimSiblingTabLock(lockKey)) {
    return { allowed: false, toastId };
  }

  if (msgKey) recentNotifiedKeys.set(msgKey, now + DEDUP_TTL_MS);
  if (textKey) recentNotifiedKeys.set(textKey, now + DEDUP_TTL_MS);

  return { allowed: true, toastId };
}
