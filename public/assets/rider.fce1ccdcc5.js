/*
 * BHUMSHANKAR PAHADI ORGANIK — rider delivery desk
 * Gated by RIDER_TOKEN held in sessionStorage. A rider claims dispatched
 * orders and marks them delivered (collecting COD at handover) or returned.
 */
(function () {
  'use strict';

  var KEY = 'bpo.rider.v1';
  var gate = document.getElementById('rider-gate');
  var desk = document.getElementById('rider-desk');
  var form = document.getElementById('rider-form');
  var input = document.getElementById('rider-token');
  var errorNode = document.getElementById('rider-error');
  var statusNode = document.getElementById('rider-status');
  var listNode = document.getElementById('rider-list');
  var countNode = document.getElementById('rider-count');
  var emptyNode = document.getElementById('rider-empty');
  var moreNode = document.getElementById('rider-refresh');
  var lockNode = document.getElementById('rider-lock');

  if (!gate || !desk || !form) return;

  var STATUSES = ['delivered', 'returned'];

  function money(paisa) {
    return 'Rs. ' + (paisa / 100).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function token() {
    try { return window.sessionStorage.getItem(KEY) || ''; } catch (err) { return memoryToken; }
  }
  var memoryToken = '';
  function setToken(value) {
    memoryToken = value;
    try {
      if (value) window.sessionStorage.setItem(KEY, value);
      else window.sessionStorage.removeItem(KEY);
    } catch (err) { /* private mode: keep it in memory only */ }
  }

  var gateField = input ? input.closest('.field') : null;
  function setGateError(message) {
    if (gateField) gateField.classList.toggle('has-error', Boolean(message));
    if (errorNode) errorNode.textContent = message || '';
    if (input) input.setAttribute('aria-invalid', message ? 'true' : 'false');
  }
  function showGate(message) {
    gate.hidden = false;
    desk.hidden = true;
    setGateError(message || '');
    input.focus();
  }
  function showDesk() {
    gate.hidden = true;
    desk.hidden = false;
    setGateError('');
  }

  function when(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleString('en-GB', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }

  function api(method, body, query) {
    return window.fetch('/api/rider/orders' + (query || ''), {
      method: method,
      headers: Object.assign(
        { Authorization: 'Bearer ' + token(), Accept: 'application/json' },
        body ? { 'Content-Type': 'application/json' } : {}
      ),
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) {
        return { status: response.status, ok: response.ok, data: data };
      });
    });
  }

  function orderCard(order) {
    var items = order.items.map(function (item) {
      return '<li><span>' + esc(item.name) + '</span><span>' + item.qty + ' &times; ' + money(item.price) + '</span></li>';
    }).join('');
    var paid = order.paymentStatus === 'paid';
    var cod = order.payment === 'cod';
    var statusLabel = {
      dispatched: 'Dispatched',
      delivered: 'Delivered',
      returned: 'Returned'
    }[order.status] || order.status;

    var actions = '';
    if (order.status === 'dispatched') {
      actions += '<button class="btn btn-primary btn-sm" type="button" data-action="deliver" data-ref="' + esc(order.ref) + '">Mark delivered</button>';
      actions += '<button class="btn btn-outline btn-sm" type="button" data-action="return" data-ref="' + esc(order.ref) + '">Mark returned</button>';
    } else {
      actions += '<span class="status-pill status-pill--' + esc(order.status) + '">' + esc(statusLabel) + '</span>';
    }
    if (cod && order.status === 'delivered' && paid) {
      actions += ' <span class="status-pill status-pill--done" style="font-size:0.68rem">COD collected &middot; paid</span>';
    }

    return '' +
      '<article class="order-card">' +
        '<header class="order-card__head">' +
          '<div>' +
            '<strong>' + esc(order.ref) + '</strong>' +
            '<span class="order-card__when">' + esc(when(order.createdAt)) + ' &middot; ' + esc(order.payment === 'cod' ? 'Cash on delivery' : order.payment) + '</span>' +
          '</div>' +
          '<span class="status-pill status-pill--dispatched">To deliver</span>' +
        '</header>' +
        '<div class="order-card__body">' +
          '<div class="order-card__who">' +
            '<strong>' + esc(order.customer.name) + '</strong>' +
            '<a href="tel:' + esc(order.customer.phone) + '">' + esc(order.customer.phone) + '</a>' +
            '<span>' + esc(order.customer.address) + ', ' + esc(order.customer.city) + '</span>' +
            (order.customer.notes ? '<span class="order-card__notes">Note: ' + esc(order.customer.notes) + '</span>' : '') +
          '</div>' +
          '<ul class="order-card__items">' + items + '</ul>' +
        '</div>' +
        '<footer class="order-card__foot">' +
          '<span class="order-card__total">' + money(order.total) + '</span>' +
          (cod ? '<span class="order-card__pay ' + (paid ? 'is-paid' : 'is-unpaid') + '">COD &middot; ' + (paid ? 'paid' : 'collect on handover') + '</span>' : '<span class="order-card__pay">Prepaid</span>') +
          '<div class="order-card__actions">' + actions + '</div>' +
        '</footer>' +
      '</article>';
  }

  function render(data, message) {
    var orders = data && Array.isArray(data.orders) ? data.orders : [];
    countNode.textContent = orders.length === 0
      ? 'No deliveries'
      : orders.length + (orders.length === 1 ? ' delivery' : ' deliveries');
    listNode.innerHTML = orders.map(orderCard).join('');
    emptyNode.hidden = orders.length !== 0;
    if (statusNode) statusNode.textContent = message || '';
  }

  var loading = false;
  function load(message) {
    if (loading) return Promise.resolve();
    loading = true;
    if (statusNode) statusNode.textContent = '';
    return api('GET', null, '?limit=50').then(function (result) {
      if (result.status === 401) {
        setToken('');
        showGate('That password was not accepted.');
        return;
      }
      if (result.status === 429) {
        showGate('Too many attempts. Wait ten minutes and try again.');
        return;
      }
      if (result.status === 503) {
        var reason = result.data && result.data.error;
        showGate(reason === 'rider_not_configured'
          ? 'The rider desk has not been set up on this site yet.'
          : 'The delivery database is unavailable right now.');
        return;
      }
      if (!result.ok || !result.data || !result.data.ok) {
        if (statusNode) statusNode.textContent = 'Could not load deliveries. Try again.';
        return;
      }
      showDesk();
      render(result.data, message);
    }).catch(function () {
      if (statusNode) statusNode.textContent = 'Could not reach the delivery desk. Check the connection and try again.';
    }).then(function () {
      loading = false;
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var value = input.value.trim();
    if (!value) {
      setGateError('Enter the desk password.');
      return;
    }
    setGateError('');
    setToken(value);
    load();
  });

  listNode.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-action]');
    if (!button) return;
    var action = button.getAttribute('data-action');
    var ref = button.getAttribute('data-ref');
    var status = action === 'deliver' ? 'delivered' : 'returned';
    button.disabled = true;
    api('PATCH', { ref: ref, status: status }).then(function (result) {
      if (result.ok) {
        load(ref + ' marked ' + status + '.');
      } else {
        if (statusNode) statusNode.textContent = 'Could not update ' + ref + '.';
      }
    }).catch(function () {
      if (statusNode) statusNode.textContent = 'Could not reach the delivery desk.';
    }).then(function () {
      button.disabled = false;
    });
  });

  if (moreNode) moreNode.addEventListener('click', function () { load(); });
  if (lockNode) {
    lockNode.addEventListener('click', function () {
      setToken('');
      input.value = '';
      showGate('');
    });
  }

  if (token()) load();
})();
