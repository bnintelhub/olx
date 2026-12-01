import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '@/context/useAuth';
import { useChatUnreadStore } from '@/features/chat/stores/useChatUnreadStore';
import { apiClient } from '@/lib/api-client';
import { playNotificationSound } from '@/lib/soundService';
import {
  isFirebaseConfigured,
  requestAndRegisterPushToken,
  setupForegroundPushListener,
} from './firebaseMessaging';
import { claimChatNotification } from './notificationDeduplicator';

// Module-level singleton guards prevent duplicate listeners under StrictMode or multi-hook mounts
let foregroundUnsubscribe: (() => void) | null = null;
let foregroundSetupPromise: Promise<void> | null = null;
let foregroundListenerRefs = 0;
let activeForegroundCallback: ((payload: any) => void) | null = null;
let lastAutoSyncedUserId: string | null = null;

function attachSingletonForegroundListener(handler: (payload: any) => void): () => void {
  foregroundListenerRefs += 1;
  activeForegroundCallback = handler;

  if (!foregroundUnsubscribe && !foregroundSetupPromise) {
    foregroundSetupPromise = setupForegroundPushListener((payload) => {
      activeForegroundCallback?.(payload);
    })
      .then((unsub) => {
        if (foregroundListenerRefs <= 0) {
          unsub?.();
          return;
        }
        foregroundUnsubscribe = unsub;
      })
      .catch((err) => {
        console.warn('[Push] Foreground listener setup skipped:', err);
      })
      .finally(() => {
        foregroundSetupPromise = null;
      });
  }

  return () => {
    foregroundListenerRefs = Math.max(0, foregroundListenerRefs - 1);
    if (foregroundListenerRefs === 0) {
      activeForegroundCallback = null;
      if (foregroundUnsubscribe) {
        foregroundUnsubscribe();
        foregroundUnsubscribe = null;
      }
    }
  };
}

export function usePushNotifications(options?: { listenForeground?: boolean }) {
  const listenForeground = Boolean(options?.listenForeground);
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const { user } = useAuth();
  const userId = user?.id;
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>('default');
  const [isRegistering, setIsRegistering] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setPermission('unsupported');
    } else {
      setPermission(Notification.permission);
    }
  }, []);

  // Auto-sync token once per logged-in user if permission is already granted
  useEffect(() => {
    if (!userId) {
      lastAutoSyncedUserId = null;
      return;
    }
    if (permission !== 'granted' || !isFirebaseConfigured()) return;
    if (lastAutoSyncedUserId === userId) return;
    lastAutoSyncedUserId = userId;
    void requestAndRegisterPushToken().catch((err) => {
      lastAutoSyncedUserId = null;
      console.warn('[FCM] Token auto-sync skipped:', err);
    });
  }, [userId, permission]);

  // Handle foreground FCM notifications once via singleton listener
  useEffect(() => {
    if (!listenForeground || !userId || !isFirebaseConfigured()) return;

    return attachSingletonForegroundListener((payload) => {
      const conversationId = payload.data?.conversationId;
      const activeChatId = useChatUnreadStore.getState().activeConversationId;
      if (conversationId && activeChatId === conversationId && document.visibilityState === 'visible') {
        return;
      }

      const title = payload.notification?.title || payload.data?.title || payload.data?.senderName || 'New Message';
      const body = payload.notification?.body || payload.data?.body || payload.data?.messageText || 'Sent a new message';

      const { allowed, toastId } = claimChatNotification({
        messageId: payload.data?.messageId,
        conversationId,
        text: body,
      });
      if (!allowed) return;

      playNotificationSound();

      const clickTarget =
        payload.data?.clickUrl ||
        payload.data?.click_action ||
        (conversationId ? `/chat?conversationId=${encodeURIComponent(conversationId)}` : null);

      toast(title, {
        id: toastId,
        description: body,
        duration: 5000,
        action: clickTarget
          ? {
              label: 'View',
              onClick: () => {
                navigateRef.current(clickTarget);
              },
            }
          : undefined,
      });
    });
  }, [listenForeground, userId]);

  const enablePush = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setPermission('unsupported');
      toast.error('Your browser does not support push notifications.');
      return false;
    }

    setIsRegistering(true);
    try {
      const result = await Notification.requestPermission();
      setPermission(result);

      if (result === 'granted') {
        toast.success('Chat notifications enabled!');
        try {
          playNotificationSound();
          new Notification('BLX Orbit — Chat Alerts Active', {
            body: 'Instant notifications enabled! You will be notified of new messages.',
            icon: '/icon-192.svg',
            badge: '/icon-192.svg',
          });
        } catch (e) {
          console.warn('[Push] Welcome notification skipped:', e);
        }

        try {
          await requestAndRegisterPushToken();
        } catch (fcmErr) {
          console.warn('[FCM] Token registration skipped:', fcmErr);
        }
        return true;
      }

      if (result === 'denied') {
        toast.error('Notifications are blocked in your browser. Please allow notifications in your site settings.');
        return false;
      }

      return false;
    } catch (err: any) {
      console.error('[Push] Failed to request notification permission:', err);
      toast.error('Failed to enable notifications.');
      return false;
    } finally {
      setIsRegistering(false);
    }
  }, []);

  const sendTestNotification = useCallback(async () => {
    try {
      const res = await apiClient.post('/notifications/test-push', {});
      return res.data?.success ?? false;
    } catch (err) {
      console.error('Failed sending test push:', err);
      return false;
    }
  }, []);

  return {
    permission,
    isRegistering,
    enablePush,
    sendTestNotification,
  };
}
