import { useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import type { Socket } from 'socket.io-client';
import { toast } from 'sonner';
import { useAuthStore } from '@/features/auth/stores/useAuthStore';
import {
  claimChatNotification,
  getChatNotificationTag,
} from '@/features/notifications/notificationDeduplicator';
import { useChatUnreadStore } from '../stores/useChatUnreadStore';
import { playNotificationSound } from '@/lib/soundService';
import { getChatSocket } from '../services/chatSocket.service';

export function useChatNotificationListener(): void {
  const navigate = useNavigate();
  const location = useLocation();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const { user } = useAuthStore();
  const socketRef = useRef<Socket | null>(null);

  // Sync unread badge count whenever navigating away from chat or back to pages
  useEffect(() => {
    if (!user) return;
    if (!location.pathname.startsWith('/chat')) {
      void useChatUnreadStore.getState().fetchUnreadCount();
    }
  }, [location.pathname, user?.id]);

  useEffect(() => {
    let isCancelled = false;

    if (!user) {
      useChatUnreadStore.getState().reset();
      return;
    }

    // Fetch initial badge count on login (skip if already on Chat page which loads inbox directly)
    if (!window.location.pathname.startsWith('/chat')) {
      void useChatUnreadStore.getState().fetchUnreadCount();
    }

    const clientBurstMap = new Map<string, { count: number; time: number }>();

    const handleConnect = () => {
      if (!window.location.pathname.startsWith('/chat')) {
        void useChatUnreadStore.getState().fetchUnreadCount();
      }
    };

    const handleMessageNew = (msg: any) => {
      // Rule: Never notify for self-sent messages
      if (!msg || msg.senderId === user.id) return;

      // Rule: Never notify if user is actively viewing this same chat thread
      const currentActiveChatId = useChatUnreadStore.getState().activeConversationId;
      const isTabVisible = document.visibilityState === 'visible';
      if (currentActiveChatId === msg.conversationId && isTabVisible) {
        return;
      }

      const senderName = msg.sender?.profile?.name || 'New Message';
      const text = msg.content || (msg.attachmentUrl ? '📷 Photo' : 'Sent an attachment');
      const clickUrl = `/chat?conversationId=${msg.conversationId}`;

      const { allowed, toastId } = claimChatNotification({
        messageId: msg.id,
        conversationId: msg.conversationId,
        text,
      });

      useChatUnreadStore.getState().incrementUnread(1);
      if (!allowed) return;

      playNotificationSound();

      // Bundling: Track rapid messages within 10 seconds
      const now = Date.now();
      const prevBurst = clientBurstMap.get(msg.conversationId);
      const burstCount = prevBurst && now - prevBurst.time < 10000 ? prevBurst.count + 1 : 1;
      clientBurstMap.set(msg.conversationId, { count: burstCount, time: now });

      const notificationBody =
        burstCount > 1 ? `${burstCount} new messages: "${text.slice(0, 50)}"` : text;

      // Only trigger OS desktop popup when tab is backgrounded so active users aren't double-notified
      if (!isTabVisible && typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        try {
          const notif = new Notification(senderName, {
            body: notificationBody,
            icon: msg.sender?.profile?.avatarUrl || '/icon-192.svg',
            badge: '/icon-192.svg',
            tag: getChatNotificationTag(msg.conversationId),
          });
          notif.onclick = () => {
            window.focus();
            navigateRef.current(clickUrl);
          };
        } catch (e) {
          console.warn('[Notification] Native push display error:', e);
        }
      }

      // Single deduplicated In-App Sonner Toast (replaces in-place per conversation)
      toast(senderName, {
        id: toastId,
        description: notificationBody,
        duration: 4000,
        action: {
          label: 'Reply',
          onClick: () => {
            navigateRef.current(clickUrl);
          },
        },
      });
    };

    const handleConvUpdated = () => {
      // Local badge counts are maintained by message.new and active chat read events
    };

    const handleMessageRead = () => {
      // Read receipts update status ticks without altering recipient badge count
    };

    void getChatSocket(user.id).then((sock) => {
      if (isCancelled || !sock) return;
      socketRef.current = sock;

      sock.on('connect', handleConnect);
      sock.on('message.new', handleMessageNew);
      sock.on('conversation.updated', handleConvUpdated);
      sock.on('message.read', handleMessageRead);

      if (sock.connected) {
        handleConnect();
      }
    });

    return () => {
      isCancelled = true;
      const sock = socketRef.current;
      if (sock) {
        sock.off('connect', handleConnect);
        sock.off('message.new', handleMessageNew);
        sock.off('conversation.updated', handleConvUpdated);
        sock.off('message.read', handleMessageRead);
        socketRef.current = null;
      }
    };
  }, [user?.id]);
}
