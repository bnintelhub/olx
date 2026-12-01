import type { Socket } from 'socket.io-client';
import { apiClient } from '@/lib/api-client';
import { ConversationItem } from '../components/ChatConversationList';
import { MessageItem, SendMessageResult } from '../types/chat.types';
import { mapUploadError } from './chatImageUpload';
import { formatAttachmentUrl } from './chatMedia';

const SOCKET_ACK_TIMEOUT_MS = 6000;

export function sortConversationsDesc(list: ConversationItem[]): ConversationItem[] {
  return [...list].sort((a, b) => {
    const aPinned = Boolean(a.isPinned);
    const bPinned = Boolean(b.isPinned);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;

    if (aPinned && bPinned) {
      const pinA = a.pinnedAt ? new Date(a.pinnedAt).getTime() : 0;
      const pinB = b.pinnedAt ? new Date(b.pinnedAt).getTime() : 0;
      if (pinB !== pinA) return pinB - pinA;
    }

    const timeA = new Date(a.lastActivityAt || a.lastMessageAt || 0).getTime();
    const timeB = new Date(b.lastActivityAt || b.lastMessageAt || 0).getTime();
    return timeB - timeA;
  });
}

export function sortMessagesAsc(list: MessageItem[]): MessageItem[] {
  return [...list].sort((a, b) => {
    const timeA = new Date(a.createdAt).getTime();
    const timeB = new Date(b.createdAt).getTime();
    if (timeA !== timeB) return timeA - timeB;
    return (a.id || '').localeCompare(b.id || '');
  });
}

export function mergeLocalPendingMessages(
  serverMessages: MessageItem[],
  localPending: MessageItem[]
): MessageItem[] {
  if (!localPending.length) return sortMessagesAsc(serverMessages);

  const serverIds = new Set(serverMessages.map((m) => m.id));
  const serverClientIds = new Set(
    serverMessages.map((m) => m.clientMessageId).filter((id): id is string => Boolean(id))
  );

  const unresolved = localPending.filter(
    (local) =>
      Boolean(local.uploadStage) &&
      !serverIds.has(local.id) &&
      (!local.clientMessageId || !serverClientIds.has(local.clientMessageId))
  );

  return sortMessagesAsc([...serverMessages, ...unresolved]);
}

export function reconcileIncomingMessage(
  prev: MessageItem[],
  msg: MessageItem
): { next: MessageItem[]; resolvedClientId?: string; pendingSwap?: { id: string; serverUrl: string; blobUrl: string } } {
  const idx = prev.findIndex(
    (m) =>
      m.id === msg.id ||
      (Boolean(m.clientMessageId) && m.clientMessageId === msg.clientMessageId) ||
      (m.id.startsWith('temp-') &&
        m.senderId === msg.senderId &&
        (m.content === msg.content || (Boolean(msg.attachmentUrl) && m.attachmentUrl === msg.attachmentUrl)))
  );

  if (idx !== -1) {
    const existing = prev[idx];
    const next = [...prev];
    const blobUrl = existing.localPreviewUrl || (existing.attachmentUrl?.startsWith('blob:') ? existing.attachmentUrl : undefined);
    const serverUrl = msg.attachmentUrl || undefined;

    next[idx] = {
      ...msg,
      attachmentUrl: blobUrl || msg.attachmentUrl,
      localPreviewUrl: blobUrl,
      uploadStage: undefined,
      uploadProgress: undefined,
      uploadError: undefined,
      uploadRetryable: undefined,
      uploadedServerUrl: undefined,
    };

    const pendingSwap =
      blobUrl && serverUrl && !serverUrl.startsWith('blob:')
        ? { id: msg.id, serverUrl, blobUrl }
        : undefined;

    return {
      next: sortMessagesAsc(next),
      resolvedClientId: existing.clientMessageId || msg.clientMessageId,
      pendingSwap,
    };
  }

  const isDuplicate = prev.some(
    (m) =>
      m.id === msg.id ||
      (m.senderId === msg.senderId &&
        ((Boolean(msg.attachmentUrl) && m.attachmentUrl === msg.attachmentUrl) ||
          (Boolean(msg.content) && m.content === msg.content)) &&
        Math.abs(new Date(m.createdAt).getTime() - new Date(msg.createdAt).getTime()) < 3500)
  );

  if (isDuplicate) return { next: prev };
  return { next: sortMessagesAsc([...prev, msg]) };
}

export function preloadImageUrl(url: string): Promise<boolean> {
  const formatted = formatAttachmentUrl(url);
  if (!formatted || typeof Image === 'undefined') return Promise.resolve(false);

  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      resolve(false);
    }, 15_000);

    img.onload = () => {
      clearTimeout(timer);
      resolve(true);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(false);
    };
    img.src = formatted;
  });
}

function emitMessageViaSocket(
  socket: Socket,
  payload: { conversationId: string; content: string; attachmentUrl?: string; clientMessageId: string }
): Promise<{ timedOut?: boolean; result?: SendMessageResult }> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ timedOut: true });
    }, SOCKET_ACK_TIMEOUT_MS);

    socket.emit('message.send', payload, (res: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (res?.success && res.data) {
        resolve({
          result: {
            ok: true,
            data: res.data,
            safetyNotice: res.safetyNotice,
          },
        });
      } else {
        const errMsg = res?.error || 'Unable to send message';
        const lower = String(errMsg).toLowerCase();
        const nonRetryable = lower.includes('block') || lower.includes('safety') || lower.includes('forbidden');
        resolve({
          result: {
            ok: false,
            error: errMsg,
            retryable: !nonRetryable,
          },
        });
      }
    });
  });
}

export async function sendMessageWithFallback(
  socket: Socket | null,
  payload: { conversationId: string; content: string; attachmentUrl?: string; clientMessageId: string }
): Promise<SendMessageResult> {
  if (socket?.connected) {
    const socketOutcome = await emitMessageViaSocket(socket, payload);
    if (!socketOutcome.timedOut && socketOutcome.result) {
      return socketOutcome.result;
    }
  }

  // Fallback to REST when socket is disconnected or ack timed out (idempotent via clientMessageId)
  try {
    const res = await apiClient.post(`/chat/conversations/${payload.conversationId}/messages`, payload, {
      timeout: 15_000,
    });
    if (res.data?.success && res.data.data) {
      return {
        ok: true,
        data: res.data.data,
        safetyNotice: res.data.safetyNotice,
      };
    }
    return {
      ok: false,
      error: res.data?.message || 'Unable to send message',
      retryable: true,
    };
  } catch (err: any) {
    const mapped = mapUploadError(err);
    return {
      ok: false,
      error: mapped.message,
      retryable: mapped.retryable,
    };
  }
}
