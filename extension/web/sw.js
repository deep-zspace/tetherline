/* Tetherline service worker: wakes the web app when a computer needs you (Web Push).
 *
 * Pushes arrive with no payload: the relay never has anything to put in them. The notification
 * says only that Claude needs you; tapping it opens the app, which fetches the details from your
 * computer, end-to-end encrypted. There is no offline cache: the app always loads fresh. */
'use strict';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  e.waitUntil(self.registration.showNotification('Claude needs you', {
    body: 'Open Tetherline to see what is waiting.',
    tag: 'tetherline',
    renotify: true,
    icon: 'icon.svg',
    badge: 'icon.svg',
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) if ('focus' in c) return c.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});
