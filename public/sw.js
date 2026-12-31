'use strict';

/* Security-hardened Service Worker for PWA installability & real background Web Push notifications.
 * Strictly NEVER caches /api/*, /admin*, /js/admin*, /qr-approve*, /reset-password*, or auth cookies.
 */
const STATIC_CACHE = 'amar-sarathi-static-v2';
const SAFE_STATIC_ASSETS = [
  '/manifest.webmanifest',
  '/logo.png',
  '/favicon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
];

const NEVER_CACHE_RE = /^\/(?:api|admin|qr-approve|reset-password)(?:\/|$|\.)|^\/js\/admin/i;

function safeRelativeUrl(raw) {
  const s = String(raw || '/').trim();
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\') || /[\x00-\x1f\x7f]/.test(s)) {
    return '/';
  }
  return s.slice(0, 240);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(SAFE_STATIC_ASSETS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE_RE.test(url.pathname)) return;

  // Serve strictly allowlisted icon/manifest assets cache-first; leave HTML/JS/CSS network-direct.
  if (SAFE_STATIC_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
  }
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Amar Sarathi',
    body: 'You have a new update.',
    url: '/',
    tag: 'sd-alert',
    kind: 'alert',
    urgent: false,
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: String(parsed.title || 'Amar Sarathi').slice(0, 90),
          body: String(parsed.body || 'You have a new update.').slice(0, 220),
          url: safeRelativeUrl(parsed.url || '/'),
          tag: String(parsed.tag || 'sd-alert').replace(/[^a-zA-Z0-9:_-]/g, '-').slice(0, 64) || 'sd-alert',
          kind: String(parsed.kind || 'alert').slice(0, 32),
          urgent: Boolean(parsed.urgent),
        };
      }
    } catch {
      try {
        payload.body = String(event.data.text() || payload.body).slice(0, 220);
      } catch {
        // Keep safe defaults.
      }
    }
  }

  const options = {
    body: payload.body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: payload.tag,
    renotify: true,
    requireInteraction: payload.urgent,
    vibrate: payload.urgent ? [180, 80, 180, 80, 260] : [120, 60, 120],
    silent: false,
    data: {
      url: payload.url,
      kind: payload.kind,
      tag: payload.tag,
    },
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(payload.title, options),
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clientList) => {
          for (const client of clientList) {
            try {
              client.postMessage({
                type: 'sd-push-event',
                kind: payload.kind,
                title: payload.title,
                body: payload.body,
                url: payload.url,
                tag: payload.tag,
              });
            } catch {
              // Ignore disconnected tab.
            }
          }
        })
        .catch(() => {}),
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = safeRelativeUrl(event.notification?.data?.url || '/');
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      const targetIsAdmin = /^\/admin(?:\/|$|\?)/i.test(targetUrl);
      for (const client of clientList) {
        try {
          const clientUrl = new URL(client.url);
          if (clientUrl.origin !== self.location.origin) continue;
          const clientIsAdmin = /^\/admin(?:\/|$|\?)/i.test(clientUrl.pathname);
          if (clientIsAdmin === targetIsAdmin) {
            client.postMessage({ type: 'sd-push-navigate', url: targetUrl });
            if ('focus' in client) return client.focus();
          }
        } catch {
          // Ignore malformed URL.
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return undefined;
    })
  );
});
