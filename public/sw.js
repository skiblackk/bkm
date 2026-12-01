/**
 * BKM service worker — desktop notifications.
 *
 * This file is intentionally small and has no build step: it is served from
 * /sw.js verbatim. Its only jobs are to receive a push while BKM is closed,
 * show it through the operating system, and open the right screen when the
 * alert is clicked.
 */

self.addEventListener('install', () => { self.skipWaiting(); });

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
    requireInteraction: payload.category === 'leave' || payload.category === 'access',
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
