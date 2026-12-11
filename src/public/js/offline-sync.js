(function (global) {
  'use strict';

  var DB_NAME = 'ruangusaha_offline_db';
  var DB_VERSION = 1;
  var STORE_OUTBOX = 'outbox';
  var SNAPSHOT_KEY = 'ruangusaha_admin_offline_snapshot_v1';
  var SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam

  var isFlushing = false;
  var syncTimer = null;

  function makeUuid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'off-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB not supported'));
        return;
      }
      var req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: 'clientMutationId' });
        }
      };
      req.onsuccess = function (e) {
        resolve(e.target.result);
      };
      req.onerror = function (e) {
        reject(e.target.error || new Error('IndexedDB open failed'));
      };
    });
  }

  function putOutboxItem(item) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_OUTBOX, 'readwrite');
        tx.objectStore(STORE_OUTBOX).put(item);
        tx.oncomplete = function () { resolve(item); };
        tx.onerror = function (e) { reject(e.target.error || new Error('Write failed')); };
      });
    });
  }

  function getAllOutboxItems() {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_OUTBOX, 'readonly');
        var req = tx.objectStore(STORE_OUTBOX).getAll();
        req.onsuccess = function () {
          var list = Array.isArray(req.result) ? req.result : [];
          list.sort(function (a, b) {
            return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
          });
          resolve(list);
        };
        req.onerror = function (e) { reject(e.target.error || new Error('Read failed')); };
      });
    }).catch(function () { return []; });
  }

  function deleteOutboxItem(clientMutationId) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_OUTBOX, 'readwrite');
        tx.objectStore(STORE_OUTBOX).delete(clientMutationId);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function (e) { reject(e.target.error || new Error('Delete failed')); };
      });
    });
  }

  function getSnapshot() {
    try {
      var raw = global.localStorage.getItem(SNAPSHOT_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_e) {
      return null;
    }
  }

  function saveSnapshot(snap) {
    try {
      global.localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snap));
    } catch (_e) {}
  }

  function clearAdminLocalData() {
    try {
      global.localStorage.removeItem(SNAPSHOT_KEY);
    } catch (_e) {}
    if (global.navigator && global.navigator.serviceWorker && global.navigator.serviceWorker.controller) {
      global.navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_ADMIN_CACHE' });
    }
  }

  function fetchWithTimeout(url, opts, timeoutMs) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;
    var merged = Object.assign({}, opts || {}, controller ? { signal: controller.signal } : {});
    return fetch(url, merged).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function refreshSnapshotIfStale(force) {
    if (!global.__IS_ADMIN__) return Promise.resolve(null);
    if (global.navigator && global.navigator.onLine === false) return Promise.resolve(getSnapshot());

    var existing = getSnapshot();
    var ageMs = existing && existing.updatedAt ? (Date.now() - Date.parse(existing.updatedAt)) : Infinity;
    if (!force && existing && !isNaN(ageMs) && ageMs < SNAPSHOT_TTL_MS) {
      return Promise.resolve(existing);
    }

    return fetchWithTimeout('/api/admin/offline-snapshot', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    }, 6000)
      .then(function (res) {
        if (!res.ok) return existing;
        return res.json();
      })
      .then(function (data) {
        if (data && data.ok && Array.isArray(data.products)) {
          saveSnapshot(data);
          return data;
        }
        return existing;
      })
      .catch(function () {
        return existing;
      });
  }

  function showToast(message, variant) {
    if (!global.document || !global.document.body) return;
    var id = 'ru-offline-toast';
    var existing = global.document.getElementById(id);
    if (existing) existing.remove();

    var bg = variant === 'warn' ? '#92400e' : '#15803d';
    var el = global.document.createElement('div');
    el.id = id;
    el.setAttribute('role', 'status');
    el.style.cssText = [
      'position:fixed',
      'right:16px',
      'bottom:16px',
      'z-index:9999',
      'max-width:min(360px, calc(100vw - 32px))',
      'background:' + bg,
      'color:#ffffff',
      'padding:12px 16px',
      'border-radius:10px',
      'font-size:13px',
      'font-weight:600',
      'line-height:1.45',
      'box-shadow:0 12px 28px rgba(15,23,42,0.28)',
    ].join(';');
    el.textContent = message;
    global.document.body.appendChild(el);
    setTimeout(function () {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }, 4500);
  }

  function checkServerHealthy() {
    if (global.navigator && global.navigator.onLine === false) {
      return Promise.resolve(false);
    }
    return fetchWithTimeout('/health', {
      method: 'GET',
      cache: 'no-store',
    }, 4000)
      .then(function (res) { return res && res.ok; })
      .catch(function () { return false; });
  }

  function schedulePeriodicCheck() {
    if (syncTimer) return;
    syncTimer = setInterval(function () {
      flushOutbox();
    }, 20000);
  }

  function stopPeriodicCheckIfEmpty(remainingCount) {
    if (remainingCount === 0 && syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
  }

  function flushOutbox() {
    if (!global.__IS_ADMIN__ || isFlushing) return Promise.resolve();

    return getAllOutboxItems().then(function (items) {
      if (!items || items.length === 0) {
        stopPeriodicCheckIfEmpty(0);
        return;
      }

      schedulePeriodicCheck();
      isFlushing = true;

      return checkServerHealthy()
        .then(function (healthy) {
          if (!healthy) return;

          var syncedNumbers = [];
          var chain = Promise.resolve();
          var aborted = false;

          items.forEach(function (item) {
            chain = chain.then(function () {
              if (aborted) return;
              return fetchWithTimeout('/api/admin/offline-sync', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                  'Content-Type': 'application/json',
                  Accept: 'application/json',
                },
                body: JSON.stringify(item),
              }, 12000)
                .then(function (res) {
                  if (res.status === 401 || res.status === 403 || res.status >= 500) {
                    aborted = true;
                    return null;
                  }
                  return res.json().then(function (data) {
                    if (res.ok && data && data.ok) {
                      if (data.number) syncedNumbers.push('#' + data.number);
                      return deleteOutboxItem(item.clientMutationId);
                    }
                    // Bad payload (400): remove so it doesn't block future queue forever
                    if (res.status >= 400 && res.status < 500) {
                      return deleteOutboxItem(item.clientMutationId);
                    }
                  });
                })
                .catch(function () {
                  aborted = true;
                });
            });
          });

          return chain.then(function () {
            if (syncedNumbers.length > 0) {
              showToast('Auto-sinkron selesai (' + syncedNumbers.join(', ') + '). Notifikasi WA diproses.', 'ok');
              refreshSnapshotIfStale(true);
            }
            return getAllOutboxItems().then(function (left) {
              stopPeriodicCheckIfEmpty(left.length);
            });
          });
        })
        .finally(function () {
          isFlushing = false;
        });
    });
  }

  function enqueue(type, payload) {
    var record = {
      clientMutationId: makeUuid(),
      type: type,
      payload: payload,
      createdAt: new Date().toISOString(),
    };
    return putOutboxItem(record).then(function () {
      schedulePeriodicCheck();
      return record;
    });
  }

  function warmAdminPagesOnce() {
    if (!global.__IS_ADMIN__) return;
    if (global.navigator && global.navigator.onLine === false) return;
    try {
      var warmedAt = Number(global.sessionStorage.getItem('ruangusaha_sw_warmed_at') || '0');
      if (warmedAt && (Date.now() - warmedAt) < 10 * 60 * 1000) return;
      global.sessionStorage.setItem('ruangusaha_sw_warmed_at', String(Date.now()));
    } catch (_e) {}

    if (global.navigator && global.navigator.serviceWorker) {
      global.navigator.serviceWorker.register('/sw.js', { scope: '/' })
        .then(function () { return global.navigator.serviceWorker.ready; })
        .then(function (reg) {
          var sw = (reg && reg.active) || global.navigator.serviceWorker.controller;
          if (sw) sw.postMessage({ type: 'WARM_ADMIN_PAGES' });
        })
        .catch(function () {});
    }
  }

  function init() {
    if (global.__IS_ADMIN__) {
      refreshSnapshotIfStale(false);
      warmAdminPagesOnce();
      flushOutbox();
      global.addEventListener('online', function () {
        setTimeout(function () {
          flushOutbox();
          refreshSnapshotIfStale(false);
          warmAdminPagesOnce();
        }, 1500);
      });
      global.addEventListener('focus', function () {
        flushOutbox();
      });
      global.document.addEventListener('visibilitychange', function () {
        if (global.document.visibilityState === 'visible') {
          flushOutbox();
        }
      });
    }

    global.document.addEventListener('click', function (e) {
      var link = e.target && e.target.closest ? e.target.closest('a[href="/auth/logout"]') : null;
      if (link) clearAdminLocalData();
    });
    global.document.addEventListener('submit', function (e) {
      var form = e.target;
      if (form && form.action && String(form.action).indexOf('/auth/logout') !== -1) {
        clearAdminLocalData();
      }
    });
  }

  if (global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  global.RuangUsahaOffline = {
    getSnapshot: getSnapshot,
    refreshSnapshotIfStale: refreshSnapshotIfStale,
    enqueue: enqueue,
    flushOutbox: flushOutbox,
    checkServerHealthy: checkServerHealthy,
    getAllOutboxItems: getAllOutboxItems,
    clearAdminLocalData: clearAdminLocalData,
  };
})(window);
