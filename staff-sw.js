// Videsi Orders — push alerts. Shows the newest alert even when the app is closed.
var API = 'https://videsi-pay.videsibargrill.workers.dev';
var APP = '/staff-alerts.html';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

function getSaved(key) {
  return caches.open('vs-staff').then(function (c) { return c.match(key); })
    .then(function (r) { return r ? r.text() : ''; }).catch(function () { return ''; });
}

self.addEventListener('push', function (event) {
  event.waitUntil((async function () {
    // If the app is open on screen it is already ringing — no extra notification
    var wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some(function (w) { return w.visibilityState === 'visible' && w.url.indexOf(APP) >= 0; })) return;
    var title = '🔔 New Videsi alert', body = 'Open Videsi Orders to see it.', count = 0;
    try {
      var pin = await getSaved('/__pin'), dev = await getSaved('/__dev');
      var r = await fetch(API + '/staff/feed', { headers: { 'X-Staff-Pin': pin, 'X-Staff-Dev': dev } });
      var j = await r.json();
      var un = (j.events || []).filter(function (e) { return !e.ack; });
      count = un.length;
      if (un[0]) {
        var late = un.filter(function (e) { return Date.now() - e.ts >= 5 * 60000; });
        title = un[0].title;
        if (late.length) title = '⏰ NOBODY ANSWERED · ' + Math.round((Date.now() - late[late.length - 1].ts) / 60000) + ' min — ' + late[late.length - 1].title;
        body = [un[0].name, (un[0].lines || []).slice(0, 4).join(' · ')].filter(Boolean).join(' — ');
        if (count > 1) body = count + ' new · ' + body;
      }
    } catch (e) {}
    return self.registration.showNotification(title, {
      body: body.slice(0, 240),
      icon: '/staff-icon-192.png',
      badge: '/staff-icon-192.png',
      tag: 'videsi-alert',
      renotify: true,
      requireInteraction: true,
      vibrate: [500, 200, 500, 200, 800],
      data: { url: APP }
    });
  })());
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (wins) {
    for (var i = 0; i < wins.length; i++) if (wins[i].url.indexOf(APP) >= 0) return wins[i].focus();
    return self.clients.openWindow(APP);
  }));
});
