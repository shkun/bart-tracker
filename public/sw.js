// Runs in the browser even when the map is closed, only to show a reminder's message that the feed sends.
// It keeps no files and sees none of the map's requests.
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch { /* a message has to be shown anyway */ }
  e.waitUntil(self.registration.showNotification(m.title || 'BART map', { body: m.body || 'Open the map to see your train.', icon: 'icons/icon-192.png', tag: m.tag || 'leave', renotify: true }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(all => {
    const open = all.find(w => w.url.startsWith(self.registration.scope));
    return open ? open.focus() : self.clients.openWindow('./');
  }));
});
self.addEventListener('install', () => self.skipWaiting());
