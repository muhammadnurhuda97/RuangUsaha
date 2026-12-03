self.addEventListener('install', function (event) {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', function (event) {
  var payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch (e) {
      payload = { title: 'RuangUsaha', body: event.data.text() };
    }
  }

  var title = payload.title || 'RuangUsaha';
  var defaultIcon = '/static/images/icon-192.png';
  var options = {
    body: payload.body || '',
    icon: payload.icon || defaultIcon,
    badge: payload.badge || defaultIcon,
    tag: payload.tag || payload.id || 'ruangusaha-notif',
    renotify: true,
    silent: false,
    vibrate: [200, 100, 200],
    timestamp: Date.now(),
    data: {
      url: payload.url || '/admin',
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var targetPath = (event.notification && event.notification.data && event.notification.data.url) || '/admin';
  var targetUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        try {
          var clientOrigin = new URL(client.url).origin;
          if (clientOrigin === self.location.origin) {
            if ('navigate' in client) {
              client.navigate(targetUrl);
            }
            if ('focus' in client) {
              return client.focus();
            }
          }
        } catch (e) {}
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    }),
  );
});
