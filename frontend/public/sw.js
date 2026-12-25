/* eslint-disable no-restricted-globals */

const CACHE_VERSION = 'v1';
const SHELL_CACHE = `krikbuzz-shell-${CACHE_VERSION}`;
const STATIC_CACHE = `krikbuzz-static-${CACHE_VERSION}`;
const API_CACHE = `krikbuzz-api-${CACHE_VERSION}`;
const OWNED_CACHES = new Set([SHELL_CACHE, STATIC_CACHE, API_CACHE]);
const MAX_API_CACHE_ENTRIES = 30;
const MAX_STATIC_CACHE_ENTRIES = 60;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/offline.html',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
];

function isCacheablePublicMatchApi(url, request) {
  if (request.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false;
  if (request.headers.get('authorization')) return false;

  const p = url.pathname;
  if (!p.startsWith('/api/matches')) return false;

  // Strictly EXCLUDE auth, admin, push, predictions, chat, and Ask Match endpoints
  if (
    p.startsWith('/api/auth') ||
    p.startsWith('/api/admin') ||
    p.startsWith('/api/push') ||
    p.includes('/predictions') ||
    p.includes('/chat') ||
    p.includes('/ask')
  ) {
    return false;
  }

  // Allow ONLY public read endpoints:
  //   GET /api/matches
  //   GET /api/matches/:id
  //   GET /api/matches/:id/balls
  //   GET /api/matches/:id/commentaries
  //   GET /api/matches/:id/summary
  return (
    p === '/api/matches' ||
    /^\/api\/matches\/[^/]+$/.test(p) ||
    /^\/api\/matches\/[^/]+\/(balls|commentaries|summary)$/.test(p)
  );
}

function isStaticAsset(url, request) {
  if (request.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/ws')) return false;
  return /\.(?:js|css|png|jpg|jpeg|svg|webp|ico|woff2?|webmanifest)$/i.test(url.pathname);
}

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const removeCount = keys.length - maxEntries;
    for (let i = 0; i < removeCount; i += 1) {
      await cache.delete(keys[i]);
    }
  } catch (_err) {
    // ignore cache trim errors
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled(
          SHELL_ASSETS.map((asset) =>
            cache.add(new Request(asset, { cache: 'reload' })).catch(() => {})
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith('krikbuzz-') && !OWNED_CACHES.has(name))
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_err) {
    return;
  }

  // Never intercept cross-origin requests, WebSockets, or sensitive endpoints
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/ws')) return;
  if (
    url.pathname.startsWith('/api/auth') ||
    url.pathname.startsWith('/api/admin') ||
    url.pathname.startsWith('/api/push') ||
    url.pathname.includes('/predictions') ||
    url.pathname.includes('/chat') ||
    url.pathname.includes('/ask')
  ) {
    return;
  }

  // 1. Navigation requests: network-first -> cached index.html -> offline.html
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.status === 200) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((c) => c.put('/index.html', copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cachedIndex = await caches.match('/index.html');
          if (cachedIndex) return cachedIndex;
          const offlineFallback = await caches.match('/offline.html');
          return offlineFallback || new Response('Offline', { status: 503 });
        })
    );
    return;
  }

  // 2. Public GET match/scorecard/ball/commentary/summary API: network-first + bounded fallback cache
  if (isCacheablePublicMatchApi(url, request)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.status === 200) {
            const copy = response.clone();
            caches
              .open(API_CACHE)
              .then((c) => c.put(request, copy))
              .then(() => trimCache(API_CACHE, MAX_API_CACHE_ENTRIES))
              .catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          return new Response(JSON.stringify({ error: 'Offline and no cached data available' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        })
    );
    return;
  }

  // 3. Same-origin static assets: stale-while-revalidate
  if (isStaticAsset(url, request)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response && response.ok && response.status === 200) {
              const copy = response.clone();
              caches
                .open(STATIC_CACHE)
                .then((c) => c.put(request, copy))
                .then(() => trimCache(STATIC_CACHE, MAX_STATIC_CACHE_ENTRIES))
                .catch(() => {});
            }
            return response;
          })
          .catch(() => cached || new Response('', { status: 504 }));

        return cached || networkFetch;
      })
    );
  }
});

// ============================================================
// PRESERVED: Bonus Feature 1 — Wicket Push Notification Handlers
// ============================================================

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch (_err) {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title || 'WICKET! Krikbuzz Live';
  const options = {
    body: payload.body || 'A wicket has fallen in the match.',
    tag: payload.tag || (payload.matchId && payload.seq ? `wicket-${payload.matchId}-${payload.seq}` : 'krikbuzz-wicket'),
    renotify: false,
    data: {
      url: payload.url || (payload.matchId ? `/matches/${encodeURIComponent(payload.matchId)}` : '/'),
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetPath = (event.notification.data && event.notification.data.url) || '/';
  const targetUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          if ('navigate' in client) {
            return client.navigate(targetUrl).then((navClient) => (navClient || client).focus());
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
