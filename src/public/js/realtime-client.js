(function () {
  var PERM_DISMISSED_KEY = 'ruangusaha_perm_dismissed';
  var COORDS_KEY = 'ruangusaha_user_coords';

  function hasNotificationApi() {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  function hasGeolocationApi() {
    return typeof navigator !== 'undefined' && 'geolocation' in navigator;
  }

  function saveCoords(pos) {
    if (!pos || !pos.coords) return;
    try {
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

  function requestLocationOnce() {
    if (!hasGeolocationApi()) return;
    try {
      navigator.geolocation.getCurrentPosition(
        saveCoords,
        function () {},
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
      );
    } catch (e) {}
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

  function requestAllPermissions() {
    requestLocationOnce();
    if (hasNotificationApi() && Notification.permission === 'default') {
      try {
        var res = Notification.requestPermission();
        if (res && typeof res.then === 'function') {
          res.then(function () {
            updateBellState();
            removePermissionBar();
          }).catch(function () {});
        }
      } catch (e) {}
    } else {
      removePermissionBar();
    }
  }

  function removePermissionBar() {
    var bar = document.getElementById('ruPermPromptBar');
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  }

  function showPermissionBarIfNeeded() {
    var path = window.location.pathname || '/';
    var isEntryPage = path === '/' || path === '/admin' || path === '/admin/';
    if (!isEntryPage) return;

    var notifNeedsPrompt = hasNotificationApi() && Notification.permission === 'default';
    var hasStoredCoords = false;
    try {
      hasStoredCoords = Boolean(localStorage.getItem(COORDS_KEY));
    } catch (e) {}

    // Always try silent/native request on entry page load if not dismissed
    var dismissed = false;
    try {
      dismissed = sessionStorage.getItem(PERM_DISMISSED_KEY) === '1';
    } catch (e) {}
    if (dismissed) return;

    if (!hasStoredCoords) {
      requestLocationOnce();
    }
    if (notifNeedsPrompt) {
      try {
        var req = Notification.requestPermission();
        if (req && typeof req.then === 'function') {
          req.then(function () {
            updateBellState();
            if (!hasNotificationApi() || Notification.permission !== 'default') {
              removePermissionBar();
            }
          }).catch(function () {});
        }
      } catch (e) {}
    }

    if (!notifNeedsPrompt && hasStoredCoords) return;

    if (document.getElementById('ruPermPromptBar')) return;
    var bar = document.createElement('div');
    bar.id = 'ruPermPromptBar';
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', 'Izin Lokasi dan Notifikasi');
    bar.style.cssText = [
      'position:fixed',
      'left:16px',
      'right:16px',
      'bottom:16px',
      'max-width:440px',
      'margin:0 auto',
      'z-index:9990',
      'background:#0f172a',
      'color:#f8fafc',
      'border:1px solid rgba(255,255,255,0.14)',
      'border-radius:14px',
      'padding:14px 16px',
      'box-shadow:0 14px 34px rgba(15,23,42,0.32)',
      'display:flex',
      'align-items:center',
      'justify-content:space-between',
      'gap:12px',
      'flex-wrap:wrap',
      'font-family:inherit',
    ].join(';');

    var textWrap = document.createElement('div');
    textWrap.style.cssText = 'flex:1 1 220px;min-width:0;';
    var titleEl = document.createElement('div');
    titleEl.style.cssText = 'font-size:13.5px;font-weight:700;margin-bottom:2px;';
    titleEl.textContent = 'Aktifkan Izin Lokasi & Notifikasi';
    var descEl = document.createElement('div');
    descEl.style.cssText = 'font-size:12px;color:#cbd5e1;line-height:1.4;';
    descEl.textContent = 'Agar jarak ongkir otomatis terdeteksi dan pemberitahuan pesanan masuk secara real-time.';
    textWrap.appendChild(titleEl);
    textWrap.appendChild(descEl);

    var btnWrap = document.createElement('div');
    btnWrap.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;';

    var allowBtn = document.createElement('button');
    allowBtn.type = 'button';
    allowBtn.textContent = 'Izinkan';
    allowBtn.style.cssText = 'border:none;border-radius:9px;padding:8px 14px;font-size:12.5px;font-weight:700;background:#2563eb;color:#fff;cursor:pointer;';
    allowBtn.addEventListener('click', function () {
      requestAllPermissions();
    });

    var laterBtn = document.createElement('button');
    laterBtn.type = 'button';
    laterBtn.textContent = 'Nanti';
    laterBtn.style.cssText = 'border:1px solid rgba(255,255,255,0.22);border-radius:9px;padding:7px 11px;font-size:12.5px;font-weight:600;background:transparent;color:#e2e8f0;cursor:pointer;';
    laterBtn.addEventListener('click', function () {
      try { sessionStorage.setItem(PERM_DISMISSED_KEY, '1'); } catch (e) {}
      removePermissionBar();
    });

    btnWrap.appendChild(allowBtn);
    btnWrap.appendChild(laterBtn);
    bar.appendChild(textWrap);
    bar.appendChild(btnWrap);
    document.body.appendChild(bar);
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
    requestPermissions: requestAllPermissions,
  };

  document.addEventListener('DOMContentLoaded', function () {
    updateBellState();
    var bell = document.getElementById('adminNotifBtn');
    if (bell) {
      bell.addEventListener('click', function () {
        requestAllPermissions();
      });
    }
    showPermissionBarIfNeeded();
    connectAdminEventStream();
  });
})();
