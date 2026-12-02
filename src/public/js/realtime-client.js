(function () {
  var COORDS_KEY = 'ruangusaha_user_coords';
  var GEO_ACTED_KEY = 'ruangusaha_geo_acted';
  var geoInFlight = false;
  var notifInFlight = false;

  function hasNotificationApi() {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  function hasGeolocationApi() {
    return typeof navigator !== 'undefined' && 'geolocation' in navigator;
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

  function requestNotificationIfPending() {
    if (!hasNotificationApi()) return;
    if (Notification.permission !== 'default') {
      updateBellState();
      return;
    }
    if (notifInFlight || geoInFlight) return;
    notifInFlight = true;
    try {
      var res = Notification.requestPermission();
      if (res && typeof res.then === 'function') {
        res
          .then(function () {
            notifInFlight = false;
            updateBellState();
          })
          .catch(function () {
            notifInFlight = false;
          });
      } else {
        notifInFlight = false;
      }
    } catch (e) {
      notifInFlight = false;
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
    requestLocationIfPending(function () {
      requestNotificationIfPending();
    });
  }

  function attachGesturePermissionListener() {
    function onUserGesture() {
      if (hasNotificationApi() && Notification.permission !== 'default') {
        window.removeEventListener('pointerdown', onUserGesture, true);
        window.removeEventListener('keydown', onUserGesture, true);
        return;
      }
      requestNativePermissionsSequentially();
    }
    window.addEventListener('pointerdown', onUserGesture, { capture: true });
    window.addEventListener('keydown', onUserGesture, { capture: true });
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
    try {
      var icon = window.__STORE_FAVICON__ || '/favicon.ico';
      var notif = new Notification(ev.title || 'RuangUsaha', {
        body: ev.body || '',
        icon: icon,
        tag: ev.id || undefined,
      });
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
    if (typeof EventSource === 'undefined') return;

    var es = null;
    var retryMs = 2000;

    function openStream() {
      try {
        es = new EventSource('/admin/events/stream');
      } catch (e) {
        return;
      }
      es.addEventListener('connected', function () {
        retryMs = 2000;
      });
      es.addEventListener('notification', function (msg) {
        if (!msg || !msg.data) return;
        try {
          var ev = JSON.parse(msg.data);
          showBrowserNotification(ev);
          showRealtimeToast(ev);
          window.dispatchEvent(new CustomEvent('ruangusaha:realtime', { detail: ev }));
        } catch (e) {}
      });
      es.onerror = function () {
        if (es) {
          try { es.close(); } catch (e) {}
          es = null;
        }
        setTimeout(openStream, Math.min(retryMs, 15000));
        retryMs = Math.min(retryMs * 2, 15000);
      };
    }

    openStream();
  }

  window.RuangUsahaRealtime = {
    requestPermissions: requestNativePermissionsSequentially,
  };

  document.addEventListener('DOMContentLoaded', function () {
    updateBellState();
    var bell = document.getElementById('adminNotifBtn');
    if (bell) {
      bell.addEventListener('click', function () {
        requestNativePermissionsSequentially();
      });
    }
    requestNativePermissionsSequentially();
    attachGesturePermissionListener();
    connectAdminEventStream();
  });
})();
