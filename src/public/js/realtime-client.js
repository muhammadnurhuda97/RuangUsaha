(function () {
  var COORDS_KEY = 'ruangusaha_user_coords';
  var GEO_ACTED_KEY = 'ruangusaha_geo_acted';
  var PWA_DISMISS_KEY = 'ruangusaha_pwa_dismiss_at';
  var PWA_DISMISS_TTL = 7 * 24 * 60 * 60 * 1000;
  var geoInFlight = false;
  var notifInFlight = false;
  var swRegPromise = null;
  var pushSubscribed = false;
  var pushSubscribing = false;
  var deferredInstallPrompt = null;

  function hasNotificationApi() {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  function hasGeolocationApi() {
    return typeof navigator !== 'undefined' && 'geolocation' in navigator;
  }

  function getCsrfCookie() {
    try {
      var m = document.cookie.match(/(?:^|;\s*)_csrf=([^;]+)/);
      return m ? decodeURIComponent(m[1]) : '';
    } catch (e) {
      return '';
    }
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = window.atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; i++) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function ensureServiceWorkerRegistered() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return Promise.resolve(null);
    }
    if (!swRegPromise) {
      swRegPromise = navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .catch(function (err) {
          console.warn('[RuangUsahaRealtime] SW registration failed:', err && err.message ? err.message : err);
          return null;
        });
    }
    return swRegPromise;
  }

  function uint8ArrayToBase64Url(buf) {
    if (!buf) return '';
    var bytes = new Uint8Array(buf);
    var bin = '';
    for (var i = 0; i < bytes.byteLength; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return window.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function isAdminSession() {
    var path = window.location.pathname || '';
    return Boolean(window.__IS_ADMIN__) || path.indexOf('/admin') === 0;
  }

  function subscribeAdminWebPush() {
    if (!isAdminSession()) return Promise.resolve(false);
    if (!hasNotificationApi() || Notification.permission !== 'granted') return Promise.resolve(false);
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      return Promise.resolve(false);
    }
    if (pushSubscribing) return Promise.resolve(pushSubscribed);

    pushSubscribing = true;
    return ensureServiceWorkerRegistered()
      .then(function () {
        return navigator.serviceWorker.ready;
      })
      .then(function (reg) {
        if (!reg || !reg.pushManager) return null;
        return fetch('/admin/push/vapid-public-key', { credentials: 'same-origin' })
          .then(function (r) {
            return r.ok ? r.json() : null;
          })
          .then(function (data) {
            if (!data || !data.publicKey) return null;
            return reg.pushManager.getSubscription().then(function (existing) {
              if (existing) {
                var existingKey = existing.options && existing.options.applicationServerKey
                  ? uint8ArrayToBase64Url(existing.options.applicationServerKey)
                  : '';
                if (!existingKey || existingKey === data.publicKey) {
                  return existing;
                }
                return existing.unsubscribe().then(function () {
                  return reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: urlBase64ToUint8Array(data.publicKey),
                  });
                });
              }
              return reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(data.publicKey),
              });
            });
          });
      })
      .then(function (subscription) {
        if (!subscription) return false;
        var payload = typeof subscription.toJSON === 'function' ? subscription.toJSON() : subscription;
        payload._csrf = getCsrfCookie();
        return fetch('/admin/push/subscribe', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }).then(function (res) {
          if (res && res.ok) {
            pushSubscribed = true;
            return true;
          }
          console.warn('[RuangUsahaRealtime] Push subscribe rejected:', res ? res.status : 'unknown');
          return false;
        });
      })
      .catch(function (err) {
        console.warn('[RuangUsahaRealtime] Push subscribe error:', err && err.message ? err.message : err);
        return false;
      })
      .finally(function () {
        pushSubscribing = false;
      });
  }

  function sendTestWebPush() {
    if (!isAdminSession()) return Promise.resolve(null);
    return subscribeAdminWebPush().then(function () {
      return fetch('/admin/push/test', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ _csrf: getCsrfCookie() }),
      })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; });
    });
  }

  function saveCoords(pos) {
    if (!pos || !pos.coords) return;
    try {
      localStorage.setItem(GEO_ACTED_KEY, '1');
      localStorage.setItem(
        COORDS_KEY,
        JSON.stringify({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          ts: Date.now(),
        }),
      );
    } catch (e) {}
  }

  function markGeoActed() {
    try {
      localStorage.setItem(GEO_ACTED_KEY, '1');
    } catch (e) {}
  }

  function triggerGeolocation(onDone) {
    if (!hasGeolocationApi() || geoInFlight) {
      if (typeof onDone === 'function') onDone();
      return;
    }
    geoInFlight = true;
    var settled = false;
    function finish() {
      if (settled) return;
      settled = true;
      geoInFlight = false;
      if (typeof onDone === 'function') {
        setTimeout(onDone, 250);
      }
    }
    try {
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          saveCoords(pos);
          finish();
        },
        function () {
          markGeoActed();
          finish();
        },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
      );
    } catch (e) {
      finish();
    }
  }

  function requestLocationIfPending(onDone) {
    if (!hasGeolocationApi()) {
      if (typeof onDone === 'function') onDone();
      return;
    }
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      try {
        navigator.permissions
          .query({ name: 'geolocation' })
          .then(function (status) {
            if (!status) {
              if (typeof onDone === 'function') onDone();
              return;
            }
            if (status.state === 'prompt') {
              triggerGeolocation(onDone);
            } else if (status.state === 'granted') {
              var hasStored = false;
              try { hasStored = Boolean(localStorage.getItem(COORDS_KEY)); } catch (e) {}
              if (!hasStored) {
                triggerGeolocation(onDone);
              } else if (typeof onDone === 'function') {
                onDone();
              }
            } else if (typeof onDone === 'function') {
              onDone();
            }
          })
          .catch(function () {
            if (typeof onDone === 'function') onDone();
          });
        return;
      } catch (e) {}
    }

    var acted = false;
    try { acted = localStorage.getItem(GEO_ACTED_KEY) === '1'; } catch (e) {}
    if (!acted) {
      triggerGeolocation(onDone);
    } else if (typeof onDone === 'function') {
      onDone();
    }
  }

  function requestNotificationIfPending(onDone) {
    function finish() {
      if (typeof onDone === 'function') {
        setTimeout(onDone, 250);
      }
    }
    if (!hasNotificationApi()) {
      finish();
      return;
    }
    if (Notification.permission !== 'default') {
      updateBellState();
      if (Notification.permission === 'granted') {
        subscribeAdminWebPush();
      }
      finish();
      return;
    }
    if (notifInFlight) return;
    notifInFlight = true;
    try {
      var res = Notification.requestPermission();
      if (res && typeof res.then === 'function') {
        res
          .then(function (perm) {
            notifInFlight = false;
            updateBellState();
            if (perm === 'granted' || Notification.permission === 'granted') {
              subscribeAdminWebPush();
            }
            finish();
          })
          .catch(function () {
            notifInFlight = false;
            finish();
          });
      } else {
        notifInFlight = false;
        finish();
      }
    } catch (e) {
      notifInFlight = false;
      finish();
    }
  }

  function updateBellState() {
    var btn = document.getElementById('adminNotifBtn');
    if (!btn || !hasNotificationApi()) return;
    var perm = Notification.permission;
    btn.setAttribute('data-perm', perm);
    if (perm === 'granted') {
      btn.title = 'Notifikasi real-time aktif';
      btn.classList.add('is-granted');
    } else if (perm === 'denied') {
      btn.title = 'Notifikasi diblokir di pengaturan browser';
      btn.classList.remove('is-granted');
    } else {
      btn.title = 'Klik untuk mengaktifkan notifikasi browser';
      btn.classList.remove('is-granted');
    }
  }

  function requestNativePermissionsSequentially() {
    requestNotificationIfPending(function () {
      requestLocationIfPending();
    });
  }

  function attachGesturePermissionListener() {
    var promptedThisPage = false;
    function onUserGesture(e) {
      var notifDone = !hasNotificationApi() || Notification.permission !== 'default';
      var geoActed = false;
      try { geoActed = localStorage.getItem(GEO_ACTED_KEY) === '1'; } catch (err) {}
      if (notifDone && geoActed) {
        window.removeEventListener('click', onUserGesture, false);
        window.removeEventListener('keydown', onUserGesture, false);
        return;
      }
      if (promptedThisPage) return;
      var target = e && e.target && e.target.closest ? e.target.closest('a[href], button[type="submit"]') : null;
      if (target) return;
      promptedThisPage = true;
      requestNativePermissionsSequentially();
    }
    window.addEventListener('click', onUserGesture, { passive: true });
    window.addEventListener('keydown', onUserGesture, { passive: true });
  }

  function showRealtimeToast(ev) {
    var stack = document.getElementById('ruRealtimeToastStack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'ruRealtimeToastStack';
      stack.style.cssText = [
        'position:fixed',
        'right:16px',
        'bottom:16px',
        'z-index:9995',
        'display:flex',
        'flex-direction:column',
        'gap:10px',
        'max-width:340px',
        'width:calc(100vw - 32px)',
        'pointer-events:none',
      ].join(';');
      document.body.appendChild(stack);
    }

    var card = document.createElement('a');
    card.href = ev.url || '/admin';
    card.style.cssText = [
      'pointer-events:auto',
      'display:block',
      'text-decoration:none',
      'background:#0f172a',
      'color:#f8fafc',
      'border:1px solid rgba(59,130,246,0.45)',
      'border-left:4px solid #3b82f6',
      'border-radius:12px',
      'padding:12px 14px',
      'box-shadow:0 12px 28px rgba(15,23,42,0.28)',
      'font-family:inherit',
    ].join(';');

    var t = document.createElement('div');
    t.style.cssText = 'font-size:13px;font-weight:700;margin-bottom:3px;color:#fff;';
    t.textContent = ev.title || 'Notifikasi Baru';
    var b = document.createElement('div');
    b.style.cssText = 'font-size:12px;color:#cbd5e1;line-height:1.4;';
    b.textContent = ev.body || '';
    card.appendChild(t);
    card.appendChild(b);
    stack.appendChild(card);

    setTimeout(function () {
      if (card.parentNode) card.parentNode.removeChild(card);
    }, 7000);
  }

  function showBrowserNotification(ev) {
    if (!hasNotificationApi() || Notification.permission !== 'granted') return;
    if (pushSubscribed) return;

    var title = ev.title || 'RuangUsaha';
    var icon = window.__STORE_NOTIF_ICON__ || '/static/images/icon-192.png';
    var options = {
      body: ev.body || '',
      icon: icon,
      badge: '/static/images/icon-192.png',
      tag: ev.id || 'ruangusaha-notif',
      renotify: true,
      silent: false,
      vibrate: [200, 100, 200],
      data: { url: ev.url || '/admin' },
    };

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      ensureServiceWorkerRegistered()
        .then(function () {
          return navigator.serviceWorker.ready;
        })
        .then(function (reg) {
          if (reg && typeof reg.showNotification === 'function') {
            return reg.showNotification(title, options);
          }
          throw new Error('No SW showNotification');
        })
        .catch(function () {
          try {
            var notif = new Notification(title, options);
            notif.onclick = function () {
              try { window.focus(); } catch (e) {}
              if (ev.url) window.location.href = ev.url;
              notif.close();
            };
          } catch (err) {}
        });
      return;
    }

    try {
      var notif = new Notification(title, options);
      notif.onclick = function () {
        try { window.focus(); } catch (e) {}
        if (ev.url) window.location.href = ev.url;
        notif.close();
      };
    } catch (e) {}
  }

  function connectAdminEventStream() {
    var path = window.location.pathname || '';
    if (path.indexOf('/admin') !== 0) return;

    var POLL_MS = 15000;
    var lastSince = new Date().toISOString();
    var seenIds = {};
    var timer = null;
    var activeController = null;
    var stopped = false;

    function pollOnce() {
      if (stopped) return;
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      if (activeController) return;

      try {
        activeController = typeof AbortController !== 'undefined' ? new AbortController() : null;
      } catch (e) {
        activeController = null;
      }

      var url = '/admin/events/recent?since=' + encodeURIComponent(lastSince);
      fetch(url, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: activeController ? activeController.signal : undefined,
      })
        .then(function (r) {
          return r && r.ok ? r.json() : null;
        })
        .then(function (data) {
          if (!data || !data.ok) return;
          if (data.serverTime) lastSince = data.serverTime;
          var list = Array.isArray(data.events) ? data.events : [];
          for (var i = 0; i < list.length; i++) {
            var ev = list[i];
            if (!ev || !ev.id || seenIds[ev.id]) continue;
            seenIds[ev.id] = true;
            showBrowserNotification(ev);
            showRealtimeToast(ev);
            window.dispatchEvent(new CustomEvent('ruangusaha:realtime', { detail: ev }));
          }
        })
        .catch(function () {})
        .finally(function () {
          activeController = null;
        });
    }

    function stopPolling() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (activeController) {
        try { activeController.abort(); } catch (e) {}
        activeController = null;
      }
    }

    function startPolling() {
      if (timer) return;
      stopped = false;
      timer = setInterval(pollOnce, POLL_MS);
    }

    window.addEventListener('pagehide', stopPolling);
    window.addEventListener('beforeunload', stopPolling);
    window.addEventListener('pageshow', function (e) {
      if (e && e.persisted) {
        startPolling();
      }
    });
    document.addEventListener('visibilitychange', function () {
      if (!stopped && document.visibilityState === 'visible') {
        pollOnce();
      }
    });

    startPolling();
  }

  function setupSmoothPwaNavigation() {
    function isInternalNavLink(a) {
      if (!a || !a.getAttribute) return false;
      var href = a.getAttribute('href');
      if (!href || href.charAt(0) === '#' || href.indexOf('javascript:') === 0 || href.indexOf('mailto:') === 0 || href.indexOf('tel:') === 0) return false;
      if (a.target === '_blank' || a.hasAttribute('download')) return false;
      try {
        var u = new URL(a.href, window.location.origin);
        return u.origin === window.location.origin && u.pathname !== window.location.pathname;
      } catch (e) {
        return false;
      }
    }

    function showNavProgress() {
      var bar = document.getElementById('ruPwaNavProgress');
      if (!bar && document.body) {
        bar = document.createElement('div');
        bar.id = 'ruPwaNavProgress';
        bar.style.cssText = 'position:fixed;top:0;left:0;height:3px;width:0;background:linear-gradient(90deg,#2563eb,#38bdf8);z-index:99999;pointer-events:none;transition:width 0.35s ease,opacity 0.2s ease;opacity:0;';
        document.body.appendChild(bar);
      }
      if (!bar) return;
      bar.style.opacity = '1';
      bar.style.width = '72%';
    }

    function hideNavProgress() {
      var bar = document.getElementById('ruPwaNavProgress');
      if (!bar) return;
      bar.style.opacity = '0';
      bar.style.width = '0';
    }

    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!isInternalNavLink(a)) return;
      showNavProgress();
    }, { passive: true });

    window.addEventListener('pageshow', hideNavProgress);
  }

  function isStandalonePwa() {
    return Boolean(
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true,
    );
  }

  function isMobileOrTabletDevice() {
    var ua = (window.navigator && window.navigator.userAgent) || '';
    var isMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet|Silk|Kindle/i.test(ua);
    var isIpadOs = /Macintosh/i.test(ua) && Number(window.navigator.maxTouchPoints || 0) > 1;
    var isCoarseTouch = Boolean(
      window.matchMedia &&
      window.matchMedia('(pointer: coarse)').matches &&
      window.innerWidth <= 1024,
    );
    return isMobileUa || isIpadOs || isCoarseTouch;
  }

  function isIosSafari() {
    var ua = (window.navigator && window.navigator.userAgent) || '';
    var isIos = /iPad|iPhone|iPod/.test(ua) || (ua.indexOf('Mac') !== -1 && 'ontouchend' in document);
    var isWebkit = /WebKit/i.test(ua);
    var isOtherBrowser = /CriOS|FxiOS|EdgiOS/i.test(ua);
    return isIos && isWebkit && !isOtherBrowser;
  }

  function isPwaBannerDismissed() {
    try {
      var ts = parseInt(localStorage.getItem(PWA_DISMISS_KEY) || '0', 10);
      return ts > 0 && (Date.now() - ts) < PWA_DISMISS_TTL;
    } catch (e) {
      return false;
    }
  }

  function dismissPwaBanner() {
    try { localStorage.setItem(PWA_DISMISS_KEY, String(Date.now())); } catch (e) {}
    var el = document.getElementById('ruPwaInstallBanner');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function triggerPwaInstall() {
    if (!deferredInstallPrompt) return Promise.resolve(false);
    var promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    try {
      promptEvent.prompt();
      return promptEvent.userChoice.then(function (choice) {
        if (choice && choice.outcome === 'accepted') {
          var el = document.getElementById('ruPwaInstallBanner');
          if (el && el.parentNode) el.parentNode.removeChild(el);
          return true;
        }
        dismissPwaBanner();
        return false;
      });
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  function renderPwaInstallBanner(mode) {
    if (!isMobileOrTabletDevice() || isStandalonePwa() || isPwaBannerDismissed()) return;
    if (document.getElementById('ruPwaInstallBanner') || !document.body) return;

    var storeName = window.__STORE_NAME__ || 'RuangUsaha';
    var icon = window.__STORE_FAVICON__ || window.__STORE_NOTIF_ICON__ || '/favicon.ico';

    var wrap = document.createElement('div');
    wrap.id = 'ruPwaInstallBanner';
    wrap.style.cssText = [
      'position:fixed',
      'left:12px',
      'right:12px',
      'bottom:max(12px, env(safe-area-inset-bottom, 12px))',
      'max-width:min(440px, calc(100vw - 24px))',
      'max-height:calc(100dvh - 32px)',
      'overflow-y:auto',
      'margin:0 auto',
      'z-index:9994',
      'background:#0f172a',
      'color:#f8fafc',
      'border:1px solid rgba(148,163,184,0.25)',
      'border-radius:14px',
      'padding:12px 14px',
      'box-shadow:0 16px 36px rgba(15,23,42,0.34)',
      'display:flex',
      'align-items:center',
      'gap:12px',
      'font-family:inherit',
    ].join(';');

    var img = document.createElement('img');
    img.src = icon;
    img.onerror = function () {
      this.onerror = null;
      this.src = '/static/images/icon-192.png';
    };
    img.alt = storeName;
    img.style.cssText = 'width:40px;height:40px;border-radius:10px;object-fit:cover;flex-shrink:0;background:#fff;';
    wrap.appendChild(img);

    var textBox = document.createElement('div');
    textBox.style.cssText = 'flex:1;min-width:0;';
    var titleEl = document.createElement('div');
    titleEl.style.cssText = 'font-size:13px;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    titleEl.textContent = 'Pasang Aplikasi ' + storeName;
    var descEl = document.createElement('div');
    descEl.style.cssText = 'font-size:11.5px;color:#cbd5e1;line-height:1.35;margin-top:2px;';
    descEl.textContent = mode === 'ios'
      ? 'Ketuk tombol Share (kotak panah) lalu pilih "Tambahkan ke Layar Utama" agar notifikasi aktif.'
      : 'Lebih cepat diakses, mudah digunakan, dan selalu siap menemani aktivitas Anda.';
    textBox.appendChild(titleEl);
    textBox.appendChild(descEl);
    wrap.appendChild(textBox);

    var actions = document.createElement('div');
    actions.style.cssText = 'display:flex;align-items:center;gap:6px;flex-shrink:0;';

    if (mode === 'android') {
      var installBtn = document.createElement('button');
      installBtn.type = 'button';
      installBtn.textContent = 'Pasang';
      installBtn.style.cssText = 'background:#2563eb;color:#fff;border:none;border-radius:8px;padding:7px 12px;font-size:12px;font-weight:700;cursor:pointer;';
      installBtn.addEventListener('click', function () {
        triggerPwaInstall();
      });
      actions.appendChild(installBtn);
    }

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = 'Nanti';
    closeBtn.style.cssText = 'background:transparent;color:#94a3b8;border:1px solid rgba(148,163,184,0.3);border-radius:8px;padding:7px 9px;font-size:11.5px;font-weight:600;cursor:pointer;';
    closeBtn.addEventListener('click', dismissPwaBanner);
    actions.appendChild(closeBtn);

    wrap.appendChild(actions);
    document.body.appendChild(wrap);
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    if (!isMobileOrTabletDevice()) return;
    e.preventDefault();
    deferredInstallPrompt = e;
    renderPwaInstallBanner('android');
  });

  window.addEventListener('appinstalled', function () {
    deferredInstallPrompt = null;
    var el = document.getElementById('ruPwaInstallBanner');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  });

  window.RuangUsahaRealtime = {
    requestPermissions: requestNativePermissionsSequentially,
    testPush: sendTestWebPush,
    installApp: triggerPwaInstall,
  };

  document.addEventListener('DOMContentLoaded', function () {
    ensureServiceWorkerRegistered();
    updateBellState();
    subscribeAdminWebPush();
    if (isIosSafari() && !isStandalonePwa()) {
      renderPwaInstallBanner('ios');
    }
    var bell = document.getElementById('adminNotifBtn');
    if (bell) {
      bell.addEventListener('click', function () {
        if (hasNotificationApi() && Notification.permission === 'granted') {
          sendTestWebPush();
          return;
        }
        requestNativePermissionsSequentially();
        subscribeAdminWebPush();
      });
    }
    requestNativePermissionsSequentially();
    attachGesturePermissionListener();
    connectAdminEventStream();
    setupSmoothPwaNavigation();
  });
})();
