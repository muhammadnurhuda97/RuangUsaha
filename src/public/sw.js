var STATIC_CACHE = 'ruangusaha-static-v3';
var PAGE_CACHE = 'ruangusaha-pages-v3';
var CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam
var PRECACHE_ASSETS = [
  '/static/css/app.css',
  '/static/css/pages.css',
  '/static/css/storefront.css',
  '/static/css/admin.css',
  '/static/js/realtime-client.js',
  '/static/js/offline-sync.js',
  '/static/js/thermal-printer.js',
];
var PRECACHE_PUBLIC_PAGES = [
  '/',
  '/products',
  '/service',
  '/about',
];
var ADMIN_WARM_PAGES = [
  '/admin',
  '/admin/services',
  '/admin/services/new',
  '/admin/services/new?type=outlet',
  '/admin/services/new?type=booking',
  '/admin/orders',
  '/admin/orders/new',
  '/admin/products',
];

function shouldBypassUrl(url) {
  var path = url.pathname || '';
  if (path === '/health' || path === '/sw.js') return true;
  if (path.indexOf('/api/') === 0) return true;
  if (path.indexOf('/auth/') === 0) return true;
  if (path.indexOf('/xendit/') === 0) return true;
  if (path.indexOf('/cart') === 0 || path.indexOf('/checkout') === 0 || path.indexOf('/payment') === 0) return true;
  if (path.indexOf('/invoice/') === 0) return true;
  return false;
}

function isCacheFirstPage(url) {
  var path = url.pathname || '/';
  if (path === '/' || path === '/about' || path === '/service' || path === '/services') return true;
  if (path === '/products' || path.indexOf('/product/') === 0) return true;
  if (path === '/admin/services/new' || path === '/admin/orders/new') return true;
  return false;
}

function isStaticAsset(url) {
  var path = url.pathname || '';
  return path.indexOf('/static/') === 0 || path.indexOf('/uploads/') === 0;
}

function stampResponse(res) {
  return res.clone().arrayBuffer().then(function (buf) {
    var headers = new Headers(res.headers);
    headers.set('x-sw-cached-at', String(Date.now()));
    return new Response(buf, {
      status: res.status,
      statusText: res.statusText,
      headers: headers,
    });
  });
}

function isResponseFresh(res, ttlMs) {
  if (!res) return false;
  var ts = Number(res.headers.get('x-sw-cached-at') || '0');
  if (!ts || isNaN(ts)) return false;
  return (Date.now() - ts) < ttlMs;
}

function fetchWithTimeout(request, ms) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      reject(new Error('network-timeout'));
    }, ms);
    fetch(request).then(
      function (res) {
        clearTimeout(timer);
        resolve(res);
      },
      function (err) {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function findCachedPage(cache, req, url) {
  var fullPath = (url.pathname || '/') + (url.search || '');
  var cleanPath = url.pathname || '/';
  return cache.match(fullPath, { ignoreVary: true }).then(function (exact) {
    if (exact) return exact;
    return cache.match(cleanPath, { ignoreSearch: true, ignoreVary: true }).then(function (noSearch) {
      if (noSearch) return noSearch;
      return cache.match(req, { ignoreSearch: true, ignoreVary: true }).then(function (reqMatch) {
        if (reqMatch) return reqMatch;
        var path = cleanPath;
        var fallbacks = [];
        if (path.indexOf('/admin/services') === 0) {
          fallbacks.push('/admin/services/new', '/admin/services', '/admin');
        } else if (path.indexOf('/admin/orders') === 0) {
          fallbacks.push('/admin/orders/new', '/admin/orders', '/admin');
        } else if (path.indexOf('/admin') === 0) {
          fallbacks.push('/admin');
        } else if (path.indexOf('/product') === 0) {
          fallbacks.push('/products', '/');
        } else {
          fallbacks.push('/');
        }
        var chain = Promise.resolve(null);
        fallbacks.forEach(function (fbPath) {
          chain = chain.then(function (found) {
            if (found) return found;
            return cache.match(fbPath, { ignoreSearch: true, ignoreVary: true });
          });
        });
        return chain;
      });
    });
  });
}

function putStampedPage(cache, key, res) {
  return stampResponse(res).then(function (stamped) {
    return cache.put(key, stamped);
  });
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    Promise.all([
      caches.open(STATIC_CACHE).then(function (cache) {
        return Promise.all(
          PRECACHE_ASSETS.map(function (assetUrl) {
            return cache.add(assetUrl).catch(function () { return null; });
          }),
        );
      }),
      caches.open(PAGE_CACHE).then(function (cache) {
        return Promise.all(
          PRECACHE_PUBLIC_PAGES.map(function (pageUrl) {
            return fetch(pageUrl, { credentials: 'same-origin' })
              .then(function (res) {
                if (res && res.ok && res.status === 200) {
                  return putStampedPage(cache, pageUrl, res);
                }
              })
              .catch(function () { return null; });
          }),
        );
      }),
    ]).then(function () {
      return self.skipWaiting();
    }),
  );
});

self.addEventListener('activate', function (event) {
  var keep = [STATIC_CACHE, PAGE_CACHE];
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(
        names.map(function (name) {
          if (keep.indexOf(name) === -1) {
            return caches.delete(name);
          }
          return null;
        }),
      );
    }).then(function () {
      return self.clients.claim();
    }),
  );
});

self.addEventListener('message', function (event) {
  var data = event.data || {};
  if (data.type === 'WARM_ADMIN_PAGES') {
    event.waitUntil(
      caches.open(PAGE_CACHE).then(function (cache) {
        return Promise.all(
          ADMIN_WARM_PAGES.map(function (pageUrl) {
            return fetch(pageUrl, { credentials: 'same-origin' })
              .then(function (res) {
                if (res && res.ok && res.status === 200 && !res.redirected) {
                  return putStampedPage(cache, pageUrl, res);
                }
              })
              .catch(function () { return null; });
          }),
        );
      }),
    );
    return;
  }

  if (data.type === 'CLEAR_ADMIN_CACHE') {
    event.waitUntil(
      caches.open(PAGE_CACHE).then(function (cache) {
        return cache.keys().then(function (keys) {
          return Promise.all(
            keys.map(function (req) {
              try {
                var u = new URL(req.url);
                if (u.pathname.indexOf('/admin') === 0 || u.pathname.indexOf('/dashboard') === 0) {
                  return cache.delete(req);
                }
              } catch (e) {}
              return null;
            }),
          );
        });
      }),
    );
  }
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (!req || req.method !== 'GET') return;

  var url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (shouldBypassUrl(url)) return;

  if (isStaticAsset(url)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(function (cache) {
        return cache.match(req, { ignoreSearch: true }).then(function (cached) {
          if (cached && isResponseFresh(cached, CACHE_TTL_MS)) {
            return cached;
          }
          var networkFetch = fetch(req).then(function (res) {
            if (res && res.ok && res.status === 200) {
              putStampedPage(cache, req, res.clone());
            }
            return res;
          }).catch(function () {
            return cached;
          });
          return cached || networkFetch;
        });
      }),
    );
    return;
  }

  var accept = req.headers.get('accept') || '';
  if (req.mode === 'navigate' || accept.indexOf('text/html') !== -1) {
    var cacheKey = (url.pathname || '/') + (url.search || '');
    event.respondWith(
      caches.open(PAGE_CACHE).then(function (cache) {
        if (isCacheFirstPage(url)) {
          return cache.match(cacheKey, { ignoreVary: true }).then(function (exactCached) {
            if (exactCached && isResponseFresh(exactCached, CACHE_TTL_MS)) {
              return exactCached;
            }
            return fetchWithTimeout(req, 2800)
              .then(function (res) {
                if (res && res.ok && res.status === 200) {
                  putStampedPage(cache, cacheKey, res.clone());
                  return res;
                }
                if (res && res.status >= 500) {
                  return findCachedPage(cache, req, url).then(function (fb) { return fb || res; });
                }
                return res;
              })
              .catch(function () {
                return findCachedPage(cache, req, url).then(function (fb) {
                  if (fb) return fb;
                  return offlineFallbackResponse();
                });
              });
          });
        }

        return fetchWithTimeout(req, 2800)
          .then(function (res) {
            if (res && res.ok && res.status === 200) {
              putStampedPage(cache, cacheKey, res.clone());
              return res;
            }
            if (res && res.status >= 500) {
              return findCachedPage(cache, req, url).then(function (cached) {
                return cached || res;
              });
            }
            return res;
          })
          .catch(function () {
            return findCachedPage(cache, req, url).then(function (cached) {
              if (cached) return cached;
              return offlineFallbackResponse();
            });
          });
      }),
    );
  }
});

function offlineFallbackResponse() {
  return new Response(
    '<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title><style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}.card{max-width:420px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;text-align:center;box-shadow:0 8px 24px rgba(15,23,42,.06)}h1{font-size:18px;margin:0 0 8px}p{font-size:14px;color:#475569;margin:0 0 16px;line-height:1.5}button{background:#2563eb;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-weight:600;cursor:pointer}</style></head><body><div class="card"><h1>Sedang Offline / Server Tidak Terjangkau</h1><p>Halaman ini belum tersimpan di cache lokal. Periksa koneksi Anda atau coba muat ulang beberapa saat lagi.</p><button onclick="location.reload()">Muat Ulang</button></div></body></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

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
