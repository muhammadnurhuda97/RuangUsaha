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
              renderPendingRowsInAdminTables();
              var p = global.location ? global.location.pathname : '';
              if (p === '/admin/orders' || p === '/admin/services') {
                setTimeout(function () { global.location.reload(); }, 900);
              }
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

  function makeTempNumber() {
    var d = new Date();
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    var ss = String(d.getSeconds()).padStart(2, '0');
    return 'OFFLINE-' + hh + mm + ss;
  }

  function formatRp(num) {
    return 'Rp ' + new Intl.NumberFormat('id-ID').format(Math.round(Number(num) || 0));
  }

  function formatLocalDateTime(iso) {
    var d = iso ? new Date(iso) : new Date();
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' }) +
      ', ' +
      d.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function createCell(text, styleText) {
    var td = global.document.createElement('td');
    if (styleText) td.style.cssText = styleText;
    if (text !== undefined && text !== null) td.textContent = String(text);
    return td;
  }

  function renderPendingRowsInAdminTables() {
    if (!global.__IS_ADMIN__ || !global.document) return Promise.resolve();
    var path = global.location ? global.location.pathname : '';
    var isOrdersPage = path === '/admin/orders';
    var isServicesPage = path === '/admin/services';
    if (!isOrdersPage && !isServicesPage) return Promise.resolve();

    return getAllOutboxItems().then(function (items) {
      var targetType = isOrdersPage ? 'in_store_order' : 'service_create';
      var matching = items.filter(function (it) { return it && it.type === targetType; });

      var tbody = global.document.querySelector('.admin-table tbody');
      if (!tbody && matching.length > 0) {
        var emptyCard = global.document.querySelector('.admin-empty-state');
        if (emptyCard && emptyCard.parentNode) {
          var card = emptyCard.parentNode;
          emptyCard.style.display = 'none';
          var wrap = global.document.createElement('div');
          wrap.className = 'admin-table-wrap';
          var tbl = global.document.createElement('table');
          tbl.className = 'admin-table';
          var thead = global.document.createElement('thead');
          var headRow = global.document.createElement('tr');
          var headers = isOrdersPage
            ? ['No. Order', 'Pelanggan', 'Total', 'Pembayaran', 'Status', 'Tanggal', '']
            : ['No. Invoice', 'Pelanggan', 'Biaya Service', 'Sparepart', 'Total', 'Status', 'Tanggal', 'Aksi'];
          headers.forEach(function (h) {
            var th = global.document.createElement('th');
            th.textContent = h;
            headRow.appendChild(th);
          });
          thead.appendChild(headRow);
          tbody = global.document.createElement('tbody');
          tbl.appendChild(thead);
          tbl.appendChild(tbody);
          wrap.appendChild(tbl);
          card.appendChild(wrap);
        }
      }
      if (!tbody) return;

      var oldRows = tbody.querySelectorAll('tr.js-offline-outbox-row');
      Array.prototype.forEach.call(oldRows, function (r) { r.remove(); });
      if (matching.length === 0) return;

      matching.slice().reverse().forEach(function (item) {
        var meta = item.displayMeta || {};
        var payload = item.payload || {};
        var tr = global.document.createElement('tr');
        tr.className = 'js-offline-outbox-row';
        tr.style.cssText = 'background: rgba(220, 38, 38, 0.06); box-shadow: inset 3px 0 0 #dc2626;';

        var tempNum = meta.tempNumber || makeTempNumber();
        var custName = meta.customerName || payload.customerName || 'Pelanggan';
        var custPhone = meta.customerPhone || payload.customerPhone || '';

        if (isOrdersPage) {
          var tdNum = global.document.createElement('td');
          var numSpan = global.document.createElement('span');
          numSpan.className = 'admin-order-num';
          numSpan.style.color = '#dc2626';
          numSpan.textContent = '#' + tempNum;
          var subOffline = global.document.createElement('div');
          subOffline.style.cssText = 'font-size:11px;color:#dc2626;font-weight:700;margin-top:2px;';
          subOffline.textContent = 'BELUM SINKRON';
          tdNum.appendChild(numSpan);
          tdNum.appendChild(subOffline);
          tr.appendChild(tdNum);

          var tdCust = global.document.createElement('td');
          var cNameP = global.document.createElement('p');
          cNameP.className = 'admin-customer-name';
          cNameP.style.color = '#dc2626';
          cNameP.textContent = custName;
          tdCust.appendChild(cNameP);
          if (custPhone) {
            var cPhoneP = global.document.createElement('p');
            cPhoneP.className = 'admin-customer-email';
            cPhoneP.textContent = custPhone;
            tdCust.appendChild(cPhoneP);
          }
          tr.appendChild(tdCust);

          var tdTot = global.document.createElement('td');
          var totSpan = global.document.createElement('span');
          totSpan.className = 'admin-amount';
          totSpan.style.color = '#dc2626';
          totSpan.textContent = formatRp(meta.total || 0);
          tdTot.appendChild(totSpan);
          tr.appendChild(tdTot);

          var tdPay = global.document.createElement('td');
          var payBadge = global.document.createElement('span');
          payBadge.className = 'admin-badge';
          payBadge.style.cssText = 'background:#fee2e2;color:#b91c1c;';
          payBadge.textContent = meta.paymentLabel || payload.paymentLabel || 'Tunai';
          tdPay.appendChild(payBadge);
          tr.appendChild(tdPay);

          var tdStatus = global.document.createElement('td');
          var stBadge = global.document.createElement('span');
          stBadge.className = 'admin-badge';
          stBadge.style.cssText = 'background:#fee2e2;color:#dc2626;border:1px solid #fecaca;font-weight:700;';
          stBadge.textContent = 'Offline · Menunggu Sinkron';
          tdStatus.appendChild(stBadge);
          tr.appendChild(tdStatus);

          tr.appendChild(createCell(formatLocalDateTime(item.createdAt), 'color:#dc2626;font-size:12.5px;font-weight:600;'));
          tr.appendChild(createCell('Auto-sync saat online', 'color:#dc2626;font-size:12px;font-weight:600;'));
        } else {
          var tdSNum = global.document.createElement('td');
          var sNumSpan = global.document.createElement('span');
          sNumSpan.className = 'admin-order-num';
          sNumSpan.style.color = '#dc2626';
          sNumSpan.textContent = '#' + tempNum;
          var sSub = global.document.createElement('div');
          sSub.style.cssText = 'font-size:11px;color:#dc2626;font-weight:700;margin-top:2px;';
          sSub.textContent = 'OFFLINE (BELUM SINKRON)';
          tdSNum.appendChild(sNumSpan);
          tdSNum.appendChild(sSub);
          tr.appendChild(tdSNum);

          var tdSCust = global.document.createElement('td');
          var sNameP = global.document.createElement('p');
          sNameP.className = 'admin-customer-name';
          sNameP.style.color = '#dc2626';
          sNameP.textContent = custName;
          tdSCust.appendChild(sNameP);
          if (custPhone) {
            var sPhoneP = global.document.createElement('p');
            sPhoneP.className = 'admin-customer-email';
            sPhoneP.textContent = custPhone;
            tdSCust.appendChild(sPhoneP);
          }
          if (meta.machineType || payload.machineType) {
            var sMachP = global.document.createElement('p');
            sMachP.className = 'admin-customer-email';
            sMachP.style.cssText = 'color:#dc2626;font-weight:600;margin-top:2px;';
            sMachP.textContent = 'Mesin: ' + (meta.machineType || payload.machineType);
            tdSCust.appendChild(sMachP);
          }
          tr.appendChild(tdSCust);

          tr.appendChild(createCell(formatRp(meta.servicePrice || payload.servicePrice || 0)));
          tr.appendChild(createCell(String(meta.partsCount || 0) + ' item'));

          var tdSTot = global.document.createElement('td');
          var sTotSpan = global.document.createElement('span');
          sTotSpan.className = 'admin-amount';
          sTotSpan.style.color = '#dc2626';
          sTotSpan.textContent = formatRp(meta.total || 0);
          tdSTot.appendChild(sTotSpan);
          tr.appendChild(tdSTot);

          var tdSStatus = global.document.createElement('td');
          var sBadge = global.document.createElement('span');
          sBadge.className = 'admin-badge';
          sBadge.style.cssText = 'background:#fee2e2;color:#dc2626;border:1px solid #fecaca;font-weight:700;';
          sBadge.textContent = 'Offline · Menunggu Sinkron';
          tdSStatus.appendChild(sBadge);
          tr.appendChild(tdSStatus);

          tr.appendChild(createCell(formatLocalDateTime(item.createdAt), 'color:#dc2626;font-size:12.5px;font-weight:600;'));
          tr.appendChild(createCell('Auto-sync saat online', 'color:#dc2626;font-size:12px;font-weight:600;'));
        }

        tbody.insertBefore(tr, tbody.firstChild);
      });
    });
  }

  function enqueue(type, payload, displayMeta) {
    var meta = Object.assign({ tempNumber: makeTempNumber() }, displayMeta || {});
    var record = {
      clientMutationId: makeUuid(),
      type: type,
      payload: payload,
      displayMeta: meta,
      createdAt: new Date().toISOString(),
    };
    return putOutboxItem(record).then(function () {
      schedulePeriodicCheck();
      renderPendingRowsInAdminTables();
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
      renderPendingRowsInAdminTables();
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
    renderPendingRowsInAdminTables: renderPendingRowsInAdminTables,
    clearAdminLocalData: clearAdminLocalData,
  };
})(window);
