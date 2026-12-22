// Videsi Kitchen — order alerts. Shows "Mr Prem ordered …" even when the app is closed.
var API = 'https://videsi-kitchen.videsibargrill.workers.dev';
var APP = '/kitchen.html';
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('push', function (event) {
  event.waitUntil((async function () {
    var title = '🛒 New kitchen order', body = 'Open Videsi Kitchen to see the shopping list.';
    try {
      var c = await caches.open('vk'); var t = await c.match('/__tok'); var tok = t ? await t.text() : '';
      var j = await (await fetch(API + '/alerts/latest', { headers: { 'X-Token': tok } })).json();
      if (j.title) { title = j.title; body = j.body || body; }
    } catch (e) {}
    return self.registration.showNotification(title, { body: body, icon: '/kitchen-icon-192.png', badge: '/kitchen-icon-192.png', tag: 'vk-order', renotify: true, vibrate: [300, 150, 300], data: { url: APP } });
  })());
});
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (wins) {
    for (var i = 0; i < wins.length; i++) if (wins[i].url.indexOf(APP) >= 0) return wins[i].focus();
    return self.clients.openWindow(APP);
  }));
});
