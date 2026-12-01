// OLX ORBIT Service Worker (PWA)
const CACHE_NAME = 'bharatmarket-v1';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon-192.svg',
  '/icon-512.svg',
];

// Install: pre-cache application shell
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[SW] Pre-caching static app shell');
      return cache.addAll(STATIC_ASSETS);
    })
  );
  self.skipWaiting();
});

// Activate: cleanup stale caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            console.log('[SW] Removing old cache:', key);
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Fetch strategy:
// - Development: bypass caching entirely so Vite dev server, HMR, and proxies work seamlessly
// - Navigation requests (SPA): network-first with /index.html app shell fallback
// - Static assets (production): cache-first with network fallback
// - API calls (/api/v1): network-first with cached response fallback
self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // In local development, Codespaces, or Vite dev server, completely bypass service worker fetch caching
  if (
    url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.hostname.includes('github.dev') ||
    url.hostname.includes('app.github.dev') ||
    url.port === '5173' ||
    url.port === '5174'
  ) {
    return;
  }

  // Skip non-GET requests and WebSocket connections
  if (request.method !== 'GET' || url.pathname.startsWith('/socket.io/')) {
    return;
  }

  // SPA navigation requests (e.g. clicking /chat?conversationId=...): Always serve app shell
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const cachedShell = await caches.match('/index.html');
        return cachedShell || (await caches.match('/')) || new Response('Offline', { status: 503 });
      })
    );
    return;
  }

  // API calls: Network-first
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(async () => {
          const cachedResponse = await caches.match(request);
          if (cachedResponse) {
            return cachedResponse;
          }
          return new Response(
            JSON.stringify({
              success: false,
              error: {
                code: 'OFFLINE',
                message: 'You are currently offline. Check your internet connection.',
              },
            }),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            }
          );
        })
    );
    return;
  }

  // App Shell & Static Assets: Stale-while-revalidate
  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (networkResponse.ok) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return networkResponse;
        })
        .catch(() => cached);

      return cached || fetchPromise;
    })
  );
});

// Push Notification & Firebase Messaging Handler (Configured dynamically from env)
try {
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
      messaging.onBackgroundMessage((payload) => {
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

        self.registration.showNotification(title, {
          body,
          icon: notification.icon || data.senderAvatar || '/icon-192.svg',
          badge: '/icon-192.svg',
          tag: data.tag || `conv_${conversationId}`,
          renotify: true,
          data: { click_action: clickAction, conversationId },
          vibrate: [200, 100, 200],
        });
      });
    } catch (e) {
      console.warn('[SW] Firebase messaging init warning:', e);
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
} catch (err) {
  console.warn('[SW] Firebase messaging initialization skipped or offline:', err);
}

function resolveSwClickAction(notificationData) {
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

// Notification click handler: focuses active tab or opens a new chat window
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const clickAction = resolveSwClickAction(event.notification.data);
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
