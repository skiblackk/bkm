/**
 * BKM service worker — desktop notifications.
 *
 * This file is intentionally small and has no build step: it is served from
 * /sw.js verbatim. Its only jobs are to receive a push while BKM is closed,
 * show it through the operating system, and open the right screen when the
 * alert is clicked.
 */

/**
 * The app must be installable for iOS to allow push at all, and a browser stops
 * treating a site as installable if its service worker does not answer a
 * navigation while offline. This is deliberately a single cached page — the
 * shell itself is server-rendered and must never be stale, so nothing else is
 * cached and nothing else is intercepted.
 */
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open('bkm-shell-v1').then((cache) => cache.add('/').catch(() => undefined)).catch(() => undefined));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;
  event.respondWith(
    fetch(request).catch(async () => {
      const cached = await caches.match('/');
      return cached || new Response('<h1>BKM is offline</h1><p>Reconnect to continue.</p>', { headers: { 'Content-Type': 'text/html' } });
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = { body: event.data ? event.data.text() : '' }; }

  const title = payload.title || 'BKM Associates';
  const options = {
    body: payload.body || 'You have a new notification in BKM.',
    icon: '/brand/bkm-icon-192.png',
    badge: '/brand/bkm-icon-192.png',
    tag: payload.tag || undefined,
    renotify: Boolean(payload.tag),
    data: { linkPath: payload.linkPath || '/' },
    // A mail that needs a reply is worth interrupting for; it is the one
    // category where the whole point is that the employee stops what they are
    // doing. Everything else can fade.
    requireInteraction: payload.category === 'leave' || payload.category === 'access' || payload.category === 'mail_reply_needed',
    // Colour accent per platform where supported, so mail is distinguishable
    // from attendance at a glance on the lock screen.
    silent: false,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const linkPath = (event.notification.data && event.notification.data.linkPath) || '/';
  const target = new URL(linkPath, self.location.origin).href;

  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if (client.url.startsWith(self.location.origin)) {
        await client.focus();
        if ('navigate' in client) await client.navigate(target).catch(() => undefined);
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
