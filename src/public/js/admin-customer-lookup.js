(function () {
  var TIER_LABELS = {
    wholesale: 'Grosir',
    member: 'Member',
    customer: 'Pelanggan',
  };

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  window.initAdminCustomerLookup = function initAdminCustomerLookup(opts) {
    var phoneInput = document.getElementById(opts.phoneInputId || 'customerPhone');
    var nameInput = document.getElementById(opts.nameInputId || 'customerName');
    var badgeEl = document.getElementById(opts.badgeId || 'customerLookupBadge');
    var addressInput = opts.addressInputId ? document.getElementById(opts.addressInputId) : null;
    if (!phoneInput || !badgeEl) return;

    var debounceTimer = null;
    var lastQueriedDigits = '';
    var activeController = null;

    function hideBadge() {
      badgeEl.hidden = true;
      badgeEl.innerHTML = '';
    }

    function applyCustomerName(name) {
      if (!nameInput || !name) return;
      nameInput.value = name;
      nameInput.dataset.autofilled = '1';
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function applyCustomerAddress(address) {
      if (!addressInput || !address) return;
      addressInput.value = address;
      addressInput.dataset.autofilled = '1';
      addressInput.dispatchEvent(new Event('input', { bubbles: true }));
    }

    if (nameInput) {
      nameInput.addEventListener('input', function (ev) {
        if (ev && ev.isTrusted) {
          delete nameInput.dataset.autofilled;
        }
      });
    }
    if (addressInput) {
      addressInput.addEventListener('input', function (ev) {
        if (ev && ev.isTrusted) {
          delete addressInput.dataset.autofilled;
        }
      });
    }

    function renderMatchedCustomer(customer) {
      var tier = TIER_LABELS[customer.customerType] || 'Pelanggan';
      var currentName = nameInput ? String(nameInput.value || '').trim() : '';
      var shouldAutoFillName = Boolean(
        nameInput && customer.name && (!currentName || nameInput.dataset.autofilled === '1')
      );

      if (shouldAutoFillName) {
        applyCustomerName(customer.name);
      }

      if (addressInput && customer.address) {
        var curAddr = String(addressInput.value || '').trim();
        if (!curAddr || addressInput.dataset.autofilled === '1') {
          applyCustomerAddress(customer.address);
        }
      }

      var showUseNameBtn = Boolean(
        nameInput &&
        customer.name &&
        !shouldAutoFillName &&
        currentName.toLowerCase() !== String(customer.name).trim().toLowerCase()
      );

      badgeEl.innerHTML =
        '<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
          '<span style="display:inline-block;width:7px;height:7px;border-radius:999px;background:#16a34a;"></span>' +
          '<span>Pelanggan terdaftar: <strong>' + escapeHtml(customer.name) + '</strong> (' + escapeHtml(tier) + ')</span>' +
          (showUseNameBtn
            ? '<button type="button" data-use-lookup-name style="padding:2px 8px;border-radius:6px;border:1px solid #86efac;background:#dcfce7;color:#166534;font-size:11.5px;font-weight:600;cursor:pointer;">Pakai nama ini</button>'
            : '') +
        '</span>';
      badgeEl.hidden = false;

      if (showUseNameBtn) {
        var btn = badgeEl.querySelector('[data-use-lookup-name]');
        if (btn) {
          btn.addEventListener('click', function () {
            applyCustomerName(customer.name);
            renderMatchedCustomer(customer);
          });
        }
      }
    }

    function runLookup(force) {
      var raw = String(phoneInput.value || '').trim();
      var digits = raw.replace(/\D/g, '');
      if (digits.length < 8) {
        lastQueriedDigits = '';
        hideBadge();
        return;
      }
      if (!force && digits === lastQueriedDigits) return;
      lastQueriedDigits = digits;

      if (activeController && typeof activeController.abort === 'function') {
        activeController.abort();
      }
      activeController = typeof AbortController !== 'undefined' ? new AbortController() : null;

      fetch('/admin/customers/lookup?phone=' + encodeURIComponent(raw), {
        credentials: 'same-origin',
        signal: activeController ? activeController.signal : undefined,
      })
        .then(function (res) {
          if (!res.ok) return null;
          return res.json();
        })
        .then(function (data) {
          if (data && data.found && data.customer) {
            renderMatchedCustomer(data.customer);
          } else {
            hideBadge();
          }
        })
        .catch(function () {
          // Silent fail saat offline atau request dibatalkan
        });
    }

    phoneInput.addEventListener('input', function () {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function () {
        runLookup(false);
      }, 320);
    });

    phoneInput.addEventListener('blur', function () {
      clearTimeout(debounceTimer);
      runLookup(false);
    });

    if (String(phoneInput.value || '').replace(/\D/g, '').length >= 8) {
      runLookup(true);
    }
  };
})();
