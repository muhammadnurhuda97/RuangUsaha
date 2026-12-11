(function (global) {
  'use strict';

  var STORAGE_PAPER_KEY = 'ruangusaha_receipt_paper';
  var BLE_OPTIONAL_SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb',
    '0000ff00-0000-1000-8000-00805f9b34fb',
    'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
    '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    '0000ae30-0000-1000-8000-00805f9b34fb',
    '0000fee7-0000-1000-8000-00805f9b34fb',
  ];

  var state = {
    currentData: null,
    paperMm: getSavedPaperMm(),
    cashReceived: null,
    discountMode: 'rp',
    discountAmount: 0,
    savedDiscountAmount: 0,
    needsReloadOnClose: false,
    bleDevice: null,
    bleCharacteristic: null,
  };

  function getSavedPaperMm() {
    try {
      var v = global.localStorage && global.localStorage.getItem(STORAGE_PAPER_KEY);
      return v === '80' ? 80 : 58;
    } catch (e) {
      return 58;
    }
  }

  function savePaperMm(mm) {
    state.paperMm = mm === 80 ? 80 : 58;
    try {
      if (global.localStorage) {
        global.localStorage.setItem(STORAGE_PAPER_KEY, String(state.paperMm));
      }
    } catch (e) {}
  }

  function getCols(paperMm) {
    return (paperMm === 80 ? 48 : 32);
  }

  function sanitizeAscii(str) {
    return String(str || '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\u2022/g, '*')
      .replace(/\u00A0/g, ' ')
      .replace(/[^\x20-\x7E\n]/g, '');
  }

  function formatRp(amount) {
    var num = Math.round(Number(amount) || 0);
    return 'Rp ' + num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  function formatDateTime(val, timeZone) {
    if (!val) return '-';
    var d = new Date(val);
    if (isNaN(d.getTime())) return sanitizeAscii(String(val));
    var tz = (typeof timeZone === 'string' && timeZone.trim()) ? timeZone.trim() : 'Asia/Jakarta';
    try {
      var parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(d);
      var map = {};
      for (var i = 0; i < parts.length; i++) {
        map[parts[i].type] = parts[i].value;
      }
      if (map.day && map.month && map.year && map.hour && map.minute) {
        return map.day + '/' + map.month + '/' + map.year + ' ' + map.hour + ':' + map.minute;
      }
    } catch (_e) {}
    var dd = String(d.getDate()).padStart(2, '0');
    var mm = String(d.getMonth() + 1).padStart(2, '0');
    var yyyy = d.getFullYear();
    var hh = String(d.getHours()).padStart(2, '0');
    var min = String(d.getMinutes()).padStart(2, '0');
    return dd + '/' + mm + '/' + yyyy + ' ' + hh + ':' + min;
  }

  function wrapText(text, width) {
    var clean = sanitizeAscii(text).trim();
    if (!clean) return [];
    var words = clean.split(/\s+/);
    var lines = [];
    var current = '';
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (!current) {
        if (w.length > width) {
          lines.push(w.slice(0, width));
          current = w.slice(width);
        } else {
          current = w;
        }
      } else if ((current + ' ' + w).length <= width) {
        current += ' ' + w;
      } else {
        lines.push(current);
        if (w.length > width) {
          lines.push(w.slice(0, width));
          current = w.slice(width);
        } else {
          current = w;
        }
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function padLeftRight(leftText, rightText, width) {
    var l = sanitizeAscii(leftText);
    var r = sanitizeAscii(rightText);
    var space = width - l.length - r.length;
    if (space >= 1) {
      return l + ' '.repeat(space) + r;
    }
    var maxLeft = Math.max(4, width - r.length - 1);
    return l.slice(0, maxLeft) + ' ' + r;
  }

  function centerText(text, width) {
    var s = sanitizeAscii(text).trim();
    if (s.length >= width) return s.slice(0, width);
    var pad = Math.floor((width - s.length) / 2);
    return ' '.repeat(pad) + s;
  }

  function divider(width, ch) {
    return (ch || '-').repeat(width);
  }

  function getBaseTotal(data) {
    if (!data) return 0;
    if (data.type === 'service') {
      return Math.max(0, Math.round(Number(data.subtotal || 0)));
    }
    var sum = Number(data.subtotal || 0) + Number(data.taxTotal || 0) + Number(data.shippingCost || 0);
    return sum > 0 ? Math.round(sum) : Math.max(0, Math.round(Number(data.total || 0)));
  }

  function getActiveDiscount(data) {
    var base = getBaseTotal(data);
    var raw = (state.currentData === data)
      ? state.discountAmount
      : Math.round(Number((data && data.discountAmount) || 0));
    return Math.max(0, Math.min(base, raw));
  }

  function getEffectiveTotal(data) {
    return Math.max(0, getBaseTotal(data) - getActiveDiscount(data));
  }

  function buildReceiptModel(data, paperMm) {
    var cols = getCols(paperMm);
    var store = (data && data.store) || {};
    var isService = data && data.type === 'service';
    var isDpOrder = Boolean(data && Number(data.dpAmount || 0) > 0 && (data.isDp || isService));
    var storeName = sanitizeAscii(store.name || 'RuangUsaha');
    var storeAddress = sanitizeAscii(store.address || '');
    var storePhone = sanitizeAscii(store.phone || '');

    var sections = {
      headerTitle: storeName,
      headerSub: [],
      meta: [],
      items: [],
      totals: [],
      footer: [],
    };

    if (storeAddress) {
      wrapText(storeAddress, cols).forEach(function (l) { sections.headerSub.push(l); });
    }
    if (storePhone) {
      sections.headerSub.push('Telp/WA: ' + storePhone);
    }

    sections.meta.push(isService ? 'INVOICE SERVICE' : 'STRUK PEMBELIAN');
    sections.meta.push(padLeftRight('No:', '#' + sanitizeAscii(data.number || '-'), cols));
    sections.meta.push(padLeftRight('Tgl:', formatDateTime(data.date, data.timeZone), cols));
    if (data.statusLabel) {
      sections.meta.push(padLeftRight('Status:', data.statusLabel, cols));
    }
    if (data.customerName) {
      sections.meta.push(padLeftRight('Pelanggan:', data.customerName, cols));
    }
    if (data.customerPhone) {
      sections.meta.push(padLeftRight('Telp:', data.customerPhone, cols));
    }
    if (!isService) {
      if (data.paymentLabel) {
        sections.meta.push(padLeftRight('Bayar:', data.paymentLabel, cols));
      }
      if (isDpOrder) {
        sections.meta.push(padLeftRight('Skema:', data.dpSettled ? 'DP (LUNAS)' : 'DP (Uang Muka)', cols));
      }
      if (data.courierLabel) {
        wrapText('Kurir: ' + data.courierLabel, cols).forEach(function (l) {
          sections.meta.push(l);
        });
      }
    } else {
      if (isDpOrder) {
        sections.meta.push(padLeftRight('Skema:', data.dpSettled ? 'DP (LUNAS)' : 'DP (Uang Muka)', cols));
      }
      if (data.machineType) {
        wrapText('Mesin: ' + data.machineType, cols).forEach(function (l) {
          sections.meta.push(l);
        });
      }
      if (data.notes) {
        wrapText('Keluhan: ' + data.notes, cols).forEach(function (l) {
          sections.meta.push(l);
        });
      }
    }

    var items = Array.isArray(data.items) ? data.items : [];
    var totalDiscount = 0;
    var originalSubtotal = 0;
    items.forEach(function (it) {
      var name = sanitizeAscii(it.name || '-');
      if (it.variant) name += ' (' + sanitizeAscii(it.variant) + ')';
      var qty = Number(it.qty || 1);
      var price = Number(it.price || 0);
      var origPrice = Number(it.originalPrice || 0);
      var hasDiscount = origPrice > price;
      var sub = Number(it.subtotal != null ? it.subtotal : price * qty);
      if (hasDiscount) {
        totalDiscount += (origPrice - price) * qty;
        originalSubtotal += origPrice * qty;
      } else {
        originalSubtotal += sub;
      }

      wrapText(name, cols).forEach(function (l) {
        sections.items.push(l);
      });
      if (hasDiscount) {
        var tag = it.isFlashSale
          ? ('  [Flash Sale' + (it.discountPercent ? ' -' + it.discountPercent + '%' : '') + ']')
          : '  [Diskon]';
        sections.items.push(tag);
        wrapText('  Hemat ' + formatRp((origPrice - price) * qty) + ' (Norm ' + formatRp(origPrice) + ')', cols).forEach(function (l) {
          sections.items.push(l);
        });
      }
      sections.items.push(padLeftRight('  ' + qty + ' x ' + formatRp(price), formatRp(sub), cols));
    });

    if (totalDiscount > 0) {
      sections.totals.push(padLeftRight('Harga Normal', formatRp(originalSubtotal), cols));
      sections.totals.push(padLeftRight('Diskon/Promo', '-' + formatRp(totalDiscount), cols));
    }
    sections.totals.push(padLeftRight('Subtotal', formatRp(data.subtotal || 0), cols));
    var extraDiscount = getActiveDiscount(data);
    if (extraDiscount > 0) {
      sections.totals.push(padLeftRight('Diskon Tambahan', '-' + formatRp(extraDiscount), cols));
    }
    if (Number(data.taxTotal || 0) > 0) {
      sections.totals.push(padLeftRight('Pajak', formatRp(data.taxTotal), cols));
    }
    var shipCost = Math.max(0, Number(data.shippingCost || 0));
    var isPickupCourier = !data.courierLabel || /ambil di (toko|outlet)|pickup/i.test(String(data.courierLabel));
    var hasShippingLine = !isService && (shipCost > 0 || !isPickupCourier);
    var totalVal = getEffectiveTotal(data);
    var productNetTotal = (!isService) ? Math.max(0, totalVal - shipCost) : totalVal;
    if (!isService && (hasShippingLine || isDpOrder)) {
      sections.totals.push(padLeftRight('Total Harga', formatRp(productNetTotal), cols));
    }
    if (hasShippingLine) {
      sections.totals.push(padLeftRight(isDpOrder ? 'Ongkir (Terpisah)' : 'Ongkir', shipCost > 0 ? formatRp(shipCost) : 'Gratis', cols));
    }
    sections.totals.push({
      bold: true,
      line: padLeftRight('TOTAL', formatRp(totalVal), cols),
    });

    var dpAmt = 0;
    if (isDpOrder) {
      dpAmt = Math.max(0, Math.round(Number(data.dpAmount || 0)));
      if (data.dpSettled) {
        var settlementAmt = Math.max(0, productNetTotal - dpAmt);
        sections.totals.push(padLeftRight('DP Awal', formatRp(dpAmt), cols));
        sections.totals.push(padLeftRight('Pelunasan', formatRp(settlementAmt), cols));
        sections.totals.push({
          bold: true,
          line: padLeftRight('Status Bayar', 'LUNAS (Sisa Rp 0)', cols),
        });
      } else {
        var remainAmt = Math.max(0, productNetTotal - dpAmt);
        sections.totals.push(padLeftRight('DP (Dibayar)', formatRp(dpAmt), cols));
        sections.totals.push({
          bold: true,
          line: padLeftRight('Sisa / Kurang', formatRp(remainAmt), cols),
        });
      }
    }

    var payableNow = isDpOrder ? dpAmt : totalVal;
    var cashVal = data && data.cashReceived != null
      ? Number(data.cashReceived)
      : (state.currentData === data && state.cashReceived !== null ? Number(state.cashReceived) : null);
    if (cashVal !== null && isFinite(cashVal) && cashVal >= payableNow) {
      sections.totals.push(padLeftRight('Tunai', formatRp(cashVal), cols));
      sections.totals.push({
        bold: true,
        line: padLeftRight('Kembalian', formatRp(cashVal - payableNow), cols),
      });
    }

    sections.footer.push(isService ? 'Terima kasih atas kepercayaannya' : 'Terima kasih telah berbelanja');
    sections.footer.push(storeName);

    return { cols: cols, sections: sections };
  }

  function buildPreviewText(data, paperMm) {
    var model = buildReceiptModel(data, paperMm);
    var cols = model.cols;
    var s = model.sections;
    var out = [];

    out.push(centerText(s.headerTitle, cols));
    s.headerSub.forEach(function (l) { out.push(centerText(l, cols)); });
    out.push(divider(cols, '='));
    s.meta.forEach(function (l) { out.push(l); });
    out.push(divider(cols, '-'));
    s.items.forEach(function (l) { out.push(l); });
    out.push(divider(cols, '-'));
    s.totals.forEach(function (t) {
      out.push(typeof t === 'string' ? t : t.line);
    });
    out.push(divider(cols, '='));
    s.footer.forEach(function (l) { out.push(centerText(l, cols)); });
    return out.join('\n');
  }

  function buildEscPosBytes(data, paperMm) {
    var model = buildReceiptModel(data, paperMm);
    var cols = model.cols;
    var s = model.sections;
    var bytes = [];

    function pushBytes(arr) {
      for (var i = 0; i < arr.length; i++) bytes.push(arr[i]);
    }
    function pushText(str) {
      var clean = sanitizeAscii(str);
      for (var i = 0; i < clean.length; i++) {
        bytes.push(clean.charCodeAt(i) & 0x7f);
      }
      bytes.push(0x0a);
    }

    // Initialize printer
    pushBytes([0x1b, 0x40]);
    // Center + Bold + Double Height/Width for store name
    pushBytes([0x1b, 0x61, 0x01, 0x1b, 0x45, 0x01, 0x1d, 0x21, 0x01]);
    pushText(s.headerTitle);
    // Normal size + unbold
    pushBytes([0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00]);
    s.headerSub.forEach(function (l) { pushText(l); });

    // Left align
    pushBytes([0x1b, 0x61, 0x00]);
    pushText(divider(cols, '='));
    s.meta.forEach(function (l, idx) {
      if (idx === 0) {
        pushBytes([0x1b, 0x45, 0x01]);
        pushText(l);
        pushBytes([0x1b, 0x45, 0x00]);
      } else {
        pushText(l);
      }
    });
    pushText(divider(cols, '-'));
    s.items.forEach(function (l) { pushText(l); });
    pushText(divider(cols, '-'));

    s.totals.forEach(function (t) {
      if (typeof t === 'string') {
        pushText(t);
      } else {
        if (t.bold) pushBytes([0x1b, 0x45, 0x01]);
        pushText(t.line);
        if (t.bold) pushBytes([0x1b, 0x45, 0x00]);
      }
    });

    pushText(divider(cols, '='));
    pushBytes([0x1b, 0x61, 0x01]);
    s.footer.forEach(function (l) { pushText(l); });
    pushBytes([0x1b, 0x61, 0x00]);

    // Feed 3 lines & partial cut
    pushBytes([0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00]);

    return new Uint8Array(bytes);
  }

  function uint8ToBase64(bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return global.btoa(binary);
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function ensureBluetoothCharacteristic() {
    if (!global.isSecureContext) {
      throw new Error('Web Bluetooth memerlukan koneksi HTTPS atau localhost. Gunakan RawBT (Android) atau Cetak Browser jika masih memakai HTTP.');
    }
    if (!global.navigator || !global.navigator.bluetooth) {
      throw new Error('Browser ini tidak mendukung Web Bluetooth. Gunakan Chrome/Edge di Android atau Windows, atau pilih Android RawBT / Cetak Browser.');
    }

    if (state.bleDevice && state.bleDevice.gatt && state.bleDevice.gatt.connected && state.bleCharacteristic) {
      return state.bleCharacteristic;
    }

    var device = state.bleDevice;
    if (!device) {
      device = await global.navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: BLE_OPTIONAL_SERVICES,
      });
      device.addEventListener('gattserverdisconnected', function () {
        state.bleCharacteristic = null;
        updateBleBadge();
      });
      state.bleDevice = device;
    }

    var server = await device.gatt.connect();
    var services = await server.getPrimaryServices();
    var targetChar = null;

    for (var i = 0; i < services.length; i++) {
      var chars = await services[i].getCharacteristics();
      for (var j = 0; j < chars.length; j++) {
        var props = chars[j].properties;
        if (props && (props.write || props.writeWithoutResponse)) {
          targetChar = chars[j];
          break;
        }
      }
      if (targetChar) break;
    }

    if (!targetChar) {
      throw new Error('Printer terhubung, tetapi tidak ditemukan karakteristik tulis (BLE GATT). Jika printer Anda Bluetooth Classic, gunakan Android RawBT atau USB/Serial.');
    }

    state.bleCharacteristic = targetChar;
    updateBleBadge();
    return targetChar;
  }

  async function printBluetooth(data, paperMm) {
    var char = await ensureBluetoothCharacteristic();
    var payload = buildEscPosBytes(data, paperMm);
    var chunkSize = 100;
    for (var offset = 0; offset < payload.length; offset += chunkSize) {
      var chunk = payload.slice(offset, offset + chunkSize);
      if (char.properties.writeWithoutResponse && typeof char.writeValueWithoutResponse === 'function') {
        await char.writeValueWithoutResponse(chunk);
      } else {
        await char.writeValue(chunk);
      }
      await sleep(25);
    }
  }

  function disconnectBluetooth() {
    try {
      if (state.bleDevice && state.bleDevice.gatt && state.bleDevice.gatt.connected) {
        state.bleDevice.gatt.disconnect();
      }
    } catch (e) {}
    state.bleDevice = null;
    state.bleCharacteristic = null;
    updateBleBadge();
  }

  function printRawBT(data, paperMm) {
    var payload = buildEscPosBytes(data, paperMm);
    var b64 = uint8ToBase64(payload);
    global.location.href = 'rawbt:base64,' + b64;
  }

  async function printSerial(data, paperMm) {
    if (!global.navigator || !global.navigator.serial) {
      throw new Error('Browser ini tidak mendukung Web Serial API. Gunakan Chrome atau Edge di laptop Windows.');
    }
    var port = await global.navigator.serial.requestPort();
    await port.open({ baudRate: 9600 });
    var writer = null;
    try {
      writer = port.writable.getWriter();
      var payload = buildEscPosBytes(data, paperMm);
      await writer.write(payload);
    } finally {
      if (writer) {
        try { writer.releaseLock(); } catch (e) {}
      }
      try { await port.close(); } catch (e) {}
    }
  }

  function printBrowserThermal(data, paperMm) {
    var text = buildPreviewText(data, paperMm);
    var mm = paperMm === 80 ? 80 : 58;
    var fontSize = mm === 80 ? '11px' : '10px';
    var iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    var doc = iframe.contentWindow.document;
    var escaped = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    doc.open();
    doc.write(
      '<!doctype html><html><head><meta charset="utf-8">' +
      '<style>' +
      '@page { size: ' + mm + 'mm auto; margin: 2mm; }' +
      'html, body { margin: 0; padding: 0; background: #fff; color: #000; }' +
      'pre { font-family: "Courier New", Courier, monospace; font-size: ' + fontSize + '; line-height: 1.35; white-space: pre; margin: 0; padding: 2mm; }' +
      '</style></head><body><pre>' + escaped + '</pre></body></html>'
    );
    doc.close();

    setTimeout(function () {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } finally {
        setTimeout(function () {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }, 1500);
      }
    }, 150);
  }

  function setStatus(type, msg) {
    var el = document.getElementById('receiptPrinterStatus');
    if (!el) return;
    if (!msg) {
      el.style.display = 'none';
      el.textContent = '';
      el.className = 'receipt-status';
      return;
    }
    el.style.display = 'block';
    el.className = 'receipt-status receipt-status-' + (type || 'info');
    el.textContent = msg;
  }

  function updateBleBadge() {
    var badge = document.getElementById('receiptBleConnectedBar');
    var nameEl = document.getElementById('receiptBleDeviceName');
    if (!badge || !nameEl) return;
    if (state.bleDevice && state.bleDevice.gatt && state.bleDevice.gatt.connected) {
      nameEl.textContent = state.bleDevice.name || 'Printer Bluetooth';
      badge.style.display = 'flex';
    } else {
      badge.style.display = 'none';
    }
  }

  function generateCashPresets(total) {
    var t = Math.max(0, Math.round(Number(total) || 0));
    var presets = [];
    var seen = {};
    function addPreset(label, val) {
      var v = Math.round(val);
      if (v <= 0 || seen[v]) return;
      seen[v] = true;
      presets.push({ label: label, value: v });
    }

    if (t > 0) {
      addPreset('Uang Pas', t);
    }

    var candidates = [
      Math.ceil((t + 1) / 5000) * 5000,
      Math.ceil((t + 1) / 10000) * 10000,
      20000,
      50000,
      100000,
      150000,
      200000,
      500000,
      Math.ceil((t + 1) / 100000) * 100000,
    ];

    var addedExtra = 0;
    for (var i = 0; i < candidates.length && addedExtra < 4; i++) {
      var c = Math.round(candidates[i]);
      if (c > t && !seen[c]) {
        addPreset(formatRp(c), c);
        addedExtra++;
      }
    }
    return presets;
  }

  function renderCashSection() {
    var box = document.getElementById('receiptCashPresets');
    if (!box || !state.currentData) return;
    var presets = generateCashPresets(getEffectiveTotal(state.currentData));
    box.innerHTML = '';
    presets.forEach(function (p) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'receipt-cash-chip' + (state.cashReceived === p.value ? ' active' : '');
      btn.textContent = p.label;
      btn.setAttribute('data-cash-val', String(p.value));
      btn.addEventListener('click', function () {
        state.cashReceived = p.value;
        var input = document.getElementById('receiptCashInput');
        if (input) input.value = String(p.value);
        setStatus('', '');
        updateChangeUI();
        refreshPreview();
      });
      box.appendChild(btn);
    });
  }

  function updateDiscountModeButtons() {
    var input = document.getElementById('receiptDiscountInput');
    document.querySelectorAll('[data-discount-mode]').forEach(function (btn) {
      var mode = btn.getAttribute('data-discount-mode');
      btn.classList.toggle('active', mode === state.discountMode);
    });
    if (input) {
      input.placeholder = state.discountMode === 'pct'
        ? 'Persen diskon 0-100 (cth. 10)'
        : 'Nominal diskon (cth. 5000)';
      input.step = state.discountMode === 'pct' ? '1' : '500';
      input.max = state.discountMode === 'pct' ? '100' : '';
    }
  }

  function syncDiscountFromInput() {
    if (!state.currentData) return;
    var input = document.getElementById('receiptDiscountInput');
    var base = getBaseTotal(state.currentData);
    var raw = input ? Number(String(input.value || '').trim()) : 0;
    if (!isFinite(raw) || raw <= 0) {
      state.discountAmount = 0;
    } else if (state.discountMode === 'pct') {
      var pct = Math.min(100, Math.max(0, raw));
      state.discountAmount = Math.round(base * (pct / 100));
    } else {
      state.discountAmount = Math.min(base, Math.max(0, Math.round(raw)));
    }
    renderCashSection();
    updateChangeUI();
    refreshPreview();
  }

  async function persistDiscountIfNeeded() {
    if (!state.currentData || !state.currentData.discountSaveUrl) return true;
    if (state.discountAmount === state.savedDiscountAmount) return true;

    var res = await global.fetch(state.currentData.discountSaveUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ discountAmount: state.discountAmount }),
    });
    var json = {};
    try { json = await res.json(); } catch (e) {}
    if (!res.ok || !json.ok) {
      throw new Error((json && json.error) || 'Gagal menyimpan diskon ke invoice.');
    }
    state.savedDiscountAmount = Number(json.discountAmount || 0);
    state.discountAmount = state.savedDiscountAmount;
    state.currentData.discountAmount = state.savedDiscountAmount;
    state.currentData.total = Number(json.total != null ? json.total : getEffectiveTotal(state.currentData));
    state.needsReloadOnClose = true;
    return true;
  }

  function updateChangeUI() {
    var info = document.getElementById('receiptChangeInfo');
    if (!info || !state.currentData) return;
    var total = getEffectiveTotal(state.currentData);

    document.querySelectorAll('#receiptCashPresets .receipt-cash-chip').forEach(function (btn) {
      var v = Number(btn.getAttribute('data-cash-val'));
      if (state.cashReceived !== null && v === state.cashReceived) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    if (state.cashReceived === null) {
      info.className = 'receipt-change-pill muted';
      info.innerHTML = '<span>Total Tagihan</span><span>' + formatRp(total) + '</span>';
      return;
    }

    var diff = state.cashReceived - total;
    if (diff >= 0) {
      info.className = 'receipt-change-pill ok';
      info.innerHTML = '<span>Kembalian</span><span>' + formatRp(diff) + '</span>';
    } else {
      info.className = 'receipt-change-pill warn';
      info.innerHTML = '<span>Kurang Bayar</span><span>' + formatRp(Math.abs(diff)) + '</span>';
    }
  }

  function validateCashBeforePrint() {
    if (!state.currentData || state.cashReceived === null) return true;
    var total = getEffectiveTotal(state.currentData);
    if (state.cashReceived < total) {
      setStatus('error', 'Nominal uang diterima (' + formatRp(state.cashReceived) + ') masih kurang dari total tagihan (' + formatRp(total) + ').');
      return false;
    }
    return true;
  }

  function refreshPreview() {
    if (!state.currentData) return;
    var preview = document.getElementById('receiptPreviewText');
    if (preview) {
      preview.textContent = buildPreviewText(state.currentData, state.paperMm);
    }
    document.querySelectorAll('[data-paper-mm]').forEach(function (btn) {
      var mm = Number(btn.getAttribute('data-paper-mm'));
      if (mm === state.paperMm) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
  }

  function openModal(receiptData) {
    var modal = document.getElementById('receiptPrintModal');
    if (!modal) return;
    state.currentData = receiptData;
    state.cashReceived = null;
    state.discountMode = 'rp';
    state.savedDiscountAmount = Math.max(0, Math.round(Number((receiptData && receiptData.discountAmount) || 0)));
    state.discountAmount = state.savedDiscountAmount;
    state.needsReloadOnClose = false;

    var cashInput = document.getElementById('receiptCashInput');
    if (cashInput) cashInput.value = '';
    var discInput = document.getElementById('receiptDiscountInput');
    if (discInput) discInput.value = state.discountAmount > 0 ? String(state.discountAmount) : '';
    updateDiscountModeButtons();
    setStatus('', '');
    updateBleBadge();
    renderCashSection();
    updateChangeUI();
    refreshPreview();

    var pdfLink = document.getElementById('receiptModalPdfLink');
    if (pdfLink) {
      if (receiptData && receiptData.pdfUrl) {
        pdfLink.href = receiptData.pdfUrl;
        pdfLink.style.display = 'inline-flex';
      } else {
        pdfLink.style.display = 'none';
      }
    }

    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  function closeModal() {
    var modal = document.getElementById('receiptPrintModal');
    if (!modal) return;
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (state.needsReloadOnClose) {
      state.needsReloadOnClose = false;
      global.location.reload();
    }
  }

  function initModalEvents() {
    var modal = document.getElementById('receiptPrintModal');
    if (!modal || modal.dataset.bound === '1') return;
    modal.dataset.bound = '1';

    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeModal();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal.classList.contains('open')) {
        closeModal();
      }
    });

    document.querySelectorAll('[data-receipt-close]').forEach(function (btn) {
      btn.addEventListener('click', closeModal);
    });

    document.querySelectorAll('[data-paper-mm]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var mm = Number(btn.getAttribute('data-paper-mm'));
        savePaperMm(mm);
        refreshPreview();
      });
    });

    var cashInput = document.getElementById('receiptCashInput');
    if (cashInput) {
      cashInput.addEventListener('input', function () {
        var raw = String(cashInput.value || '').trim();
        if (!raw) {
          state.cashReceived = null;
        } else {
          var parsed = Math.max(0, Math.round(Number(raw) || 0));
          state.cashReceived = parsed;
        }
        setStatus('', '');
        updateChangeUI();
        refreshPreview();
      });
    }

    var cashClearBtn = document.getElementById('receiptCashClearBtn');
    if (cashClearBtn) {
      cashClearBtn.addEventListener('click', function () {
        state.cashReceived = null;
        if (cashInput) cashInput.value = '';
        setStatus('', '');
        updateChangeUI();
        refreshPreview();
      });
    }

    var discInput = document.getElementById('receiptDiscountInput');
    if (discInput) {
      discInput.addEventListener('input', function () {
        setStatus('', '');
        syncDiscountFromInput();
      });
    }

    document.querySelectorAll('[data-discount-mode]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var nextMode = btn.getAttribute('data-discount-mode') === 'pct' ? 'pct' : 'rp';
        if (nextMode === state.discountMode) return;
        state.discountMode = nextMode;
        if (discInput) {
          var base = state.currentData ? getBaseTotal(state.currentData) : 0;
          if (state.discountAmount > 0 && base > 0) {
            discInput.value = nextMode === 'pct'
              ? String(Math.round((state.discountAmount / base) * 100))
              : String(state.discountAmount);
          }
        }
        updateDiscountModeButtons();
        syncDiscountFromInput();
      });
    });

    var discSaveBtn = document.getElementById('receiptDiscountSaveBtn');
    if (discSaveBtn) {
      discSaveBtn.addEventListener('click', async function () {
        if (!state.currentData) return;
        discSaveBtn.disabled = true;
        try {
          await persistDiscountIfNeeded();
          setStatus('success', 'Diskon disimpan ke invoice (Total: ' + formatRp(getEffectiveTotal(state.currentData)) + ').');
        } catch (err) {
          setStatus('error', (err && err.message) || 'Gagal menyimpan diskon.');
        } finally {
          discSaveBtn.disabled = false;
        }
      });
    }

    var discClearBtn = document.getElementById('receiptDiscountClearBtn');
    if (discClearBtn) {
      discClearBtn.addEventListener('click', async function () {
        state.discountAmount = 0;
        if (discInput) discInput.value = '';
        renderCashSection();
        updateChangeUI();
        refreshPreview();
        try {
          await persistDiscountIfNeeded();
          setStatus('info', 'Diskon tambahan direset.');
        } catch (err) {
          setStatus('error', (err && err.message) || 'Gagal mereset diskon.');
        }
      });
    }

    var pdfLink = document.getElementById('receiptModalPdfLink');
    if (pdfLink) {
      pdfLink.addEventListener('click', async function (e) {
        if (!state.currentData || !state.currentData.discountSaveUrl) return;
        if (state.discountAmount === state.savedDiscountAmount) return;
        e.preventDefault();
        try {
          await persistDiscountIfNeeded();
          global.location.href = pdfLink.href;
        } catch (err) {
          setStatus('error', (err && err.message) || 'Gagal menyimpan diskon sebelum unduh PDF.');
        }
      });
    }

    var bleBtn = document.getElementById('receiptBtnBle');
    if (bleBtn) {
      bleBtn.addEventListener('click', async function () {
        if (!state.currentData || !validateCashBeforePrint()) return;
        bleBtn.disabled = true;
        setStatus('info', 'Menghubungkan ke printer Bluetooth (BLE) & mengirim struk...');
        try {
          await persistDiscountIfNeeded();
          await printBluetooth(state.currentData, state.paperMm);
          setStatus('success', 'Struk berhasil dikirim ke printer Bluetooth!');
        } catch (err) {
          if (err && err.name === 'NotFoundError') {
            setStatus('info', 'Pemilihan perangkat Bluetooth dibatalkan.');
          } else {
            setStatus('error', (err && err.message) || 'Gagal mencetak via Bluetooth.');
          }
        } finally {
          bleBtn.disabled = false;
        }
      });
    }

    var bleDisconnectBtn = document.getElementById('receiptBleDisconnectBtn');
    if (bleDisconnectBtn) {
      bleDisconnectBtn.addEventListener('click', function () {
        disconnectBluetooth();
        setStatus('info', 'Koneksi printer Bluetooth diputuskan.');
      });
    }

    var rawBtBtn = document.getElementById('receiptBtnRawBt');
    if (rawBtBtn) {
      rawBtBtn.addEventListener('click', async function () {
        if (!state.currentData || !validateCashBeforePrint()) return;
        try {
          await persistDiscountIfNeeded();
          printRawBT(state.currentData, state.paperMm);
          setStatus('success', 'Mengirim struk ke aplikasi RawBT Android...');
        } catch (err) {
          setStatus('error', (err && err.message) || 'Gagal membuka RawBT.');
        }
      });
    }

    var serialBtn = document.getElementById('receiptBtnSerial');
    if (serialBtn) {
      serialBtn.addEventListener('click', async function () {
        if (!state.currentData || !validateCashBeforePrint()) return;
        serialBtn.disabled = true;
        setStatus('info', 'Memilih port USB / Serial printer...');
        try {
          await persistDiscountIfNeeded();
          await printSerial(state.currentData, state.paperMm);
          setStatus('success', 'Struk berhasil dikirim ke printer USB / Serial!');
        } catch (err) {
          if (err && err.name === 'NotFoundError') {
            setStatus('info', 'Pemilihan port Serial dibatalkan.');
          } else {
            setStatus('error', (err && err.message) || 'Gagal mencetak via USB / Serial.');
          }
        } finally {
          serialBtn.disabled = false;
        }
      });
    }

    var browserBtn = document.getElementById('receiptBtnBrowser');
    if (browserBtn) {
      browserBtn.addEventListener('click', async function () {
        if (!state.currentData || !validateCashBeforePrint()) return;
        try {
          await persistDiscountIfNeeded();
          printBrowserThermal(state.currentData, state.paperMm);
          setStatus('success', 'Dialog cetak struk browser dibuka.');
        } catch (err) {
          setStatus('error', (err && err.message) || 'Gagal membuka dialog cetak.');
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initModalEvents);
  } else {
    initModalEvents();
  }

  global.RuangUsahaPrinter = {
    openModal: openModal,
    closeModal: closeModal,
    buildPreviewText: buildPreviewText,
    buildEscPosBytes: buildEscPosBytes,
    printBluetooth: printBluetooth,
    disconnectBluetooth: disconnectBluetooth,
    printRawBT: printRawBT,
    printSerial: printSerial,
    printBrowserThermal: printBrowserThermal,
  };
})(window);
