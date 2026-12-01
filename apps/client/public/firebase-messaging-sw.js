/* eslint-disable no-undef */
// Firebase Messaging Service Worker for Background Push Notifications (Loaded dynamically from env)
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

const swParams = new URLSearchParams(self.location.search);
const swConfig = {
  apiKey: swParams.get('apiKey'),
  authDomain: swParams.get('authDomain'),
  projectId: swParams.get('projectId'),
  storageBucket: swParams.get('storageBucket'),
  messagingSenderId: swParams.get('messagingSenderId'),
  appId: swParams.get('appId'),
};

const setupMessaging = (config) => {
  if (!config || !config.apiKey || !config.projectId || !config.appId) return;
  try {
    if (!firebase.apps.length) {
      firebase.initializeApp(config);
    }
    const messaging = firebase.messaging();

    // Background push notification handler
    messaging.onBackgroundMessage((payload) => {
      console.log('[SW] Received background push message:', payload);

      const data = payload.data || {};
      const notification = payload.notification || {};

      const title = notification.title || data.title || data.senderName || 'New Message';
      const body = notification.body || data.body || data.messageText || 'Sent a new message';
      const conversationId = data.conversationId || 'default';
      const clickAction =
        data.click_action ||
        data.clickUrl ||
        data.url ||
        (conversationId !== 'default' ? `/chat?conversationId=${encodeURIComponent(conversationId)}` : '/chat');

      const notificationOptions = {
        body,
        icon: notification.icon || data.senderAvatar || '/icon-192.svg',
        badge: '/icon-192.svg',
        tag: data.tag || `conv_${conversationId}`,
        renotify: true,
        data: {
          click_action: clickAction,
          conversationId,
        },
        vibrate: [200, 100, 200],
        actions: [{ action: 'open_chat', title: 'Open Chat' }],
      };

      self.registration.showNotification(title, notificationOptions);
    });
  } catch (err) {
    console.warn('[SW] Messaging init error:', err);
  }
};

if (swConfig.apiKey && swConfig.projectId && swConfig.appId) {
  setupMessaging(swConfig);
} else {
  fetch('/api/v1/notifications/firebase-client-config')
    .then((res) => (res.ok ? res.json() : null))
    .then((cfg) => {
      if (cfg) setupMessaging(cfg);
    })
    .catch(() => {});
}

function resolveClickAction(notificationData) {
  const d = notificationData || {};
  const fcmData = (d.FCM_MSG && d.FCM_MSG.data) || {};
  const fcmLink = d.FCM_MSG && d.FCM_MSG.fcmOptions && d.FCM_MSG.fcmOptions.link;
  const convId = d.conversationId || fcmData.conversationId;
  return (
    d.click_action ||
    d.clickUrl ||
    d.url ||
    fcmLink ||
    fcmData.click_action ||
    fcmData.clickUrl ||
    fcmData.url ||
    (convId && convId !== 'default' ? `/chat?conversationId=${encodeURIComponent(convId)}` : '/chat')
  );
}

// Click notification to focus existing tab or open chat window
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const clickAction = resolveClickAction(event.notification.data);
  const targetUrl = new URL(clickAction, self.location.origin).href;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      // 1. If any tab on our origin is open, navigate it to targetUrl and focus
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          const navigated = 'navigate' in client ? await client.navigate(targetUrl).catch(() => null) : null;
          return (navigated || client).focus();
        }
      }
      // 2. Otherwise open a new window
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});

