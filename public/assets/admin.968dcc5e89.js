/*
 * Order desk (owner only). Talks to /api/admin/orders with the desk password.
 * The password is held in sessionStorage, never in a cookie or the URL.
 */
(function () {
  'use strict';

  var KEY = 'bpo.admin.v1';
  var gate = document.getElementById('admin-gate');
  var desk = document.getElementById('admin-desk');
  var form = document.getElementById('admin-form');
  var input = document.getElementById('admin-token');
  var errorNode = document.getElementById('admin-error');
  var statusNode = document.getElementById('desk-status');
  var listNode = document.getElementById('order-list');
  var countNode = document.getElementById('desk-count');
  var emptyNode = document.getElementById('desk-empty');
  var moreNode = document.getElementById('admin-more');

  if (!gate || !desk || !form) return;

  var STATUSES = ['confirmed', 'dispatched', 'done', 'cancelled'];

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

  function when(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleString('en-GB', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
    });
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

  function api(method, body, query) {
    return window.fetch('/api/admin/orders' + (query || ''), {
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

    var actions = STATUSES.filter(function (status) {
      return status !== order.status;
    }).map(function (status) {
      return '<button class="btn btn-outline btn-sm" type="button" data-ref="' + esc(order.ref) + '" data-status="' + status + '">' + status + '</button>';
    }).join('');
    var emailAction = order.notified
      ? ''
      : '<button class="btn btn-ghost btn-sm" type="button" data-action="email" data-ref="' + esc(order.ref) + '">Send email</button>';

    /* Payment lifecycle actions (RA-03 closed): COD collected, refund, void,
       and “check payment” reconciliation. Shown only when relevant. */
    var paid = order.paymentStatus === 'paid';
    var isCod = order.payment === 'cod';
    var codAction = isCod && !paid && order.status === 'confirmed'
      ? '<button class="btn btn-outline btn-sm" type="button" data-action="cod-collected" data-ref="' + esc(order.ref) + '">COD collected</button>'
      : '';
    var checkAction = (order.payment === 'esewa' || order.payment === 'khalti') && !paid
      ? '<button class="btn btn-ghost btn-sm" type="button" data-action="check-payment" data-ref="' + esc(order.ref) + '">Check payment</button>'
      : '';
    var refundAction = paid && order.status !== 'cancelled'
      ? '<button class="btn btn-outline btn-sm" type="button" data-action="refund" data-ref="' + esc(order.ref) + '">Refund</button>'
      : '';
    var voidAction = paid && order.status !== 'cancelled'
      ? '<button class="btn btn-outline btn-sm" type="button" data-action="void" data-ref="' + esc(order.ref) + '">Void</button>'
      : '';

    var history = Array.isArray(order.history) ? order.history : [];
    var historyHtml = history.length
      ? '<details class="order-card__history"><summary>History (' + history.length + ')</summary><ol>' +
        history.map(function (event) {
          return '<li><span>' + esc(event.status) + '</span><span>' + esc(when(event.at)) + ' &middot; ' + esc(event.actor) + '</span></li>';
        }).join('') +
        '</ol></details>'
      : '';
    var paid = order.paymentStatus === 'paid';
    var payLabel = order.payment === 'cod' ? 'COD' : order.payment;

    return '' +
      '<article class="order-card">' +
        '<header class="order-card__head">' +
          '<div>' +
            '<strong>' + esc(order.ref) + '</strong>' +
            '<span class="order-card__when">' + esc(when(order.createdAt)) + ' &middot; ' + esc(order.payment === 'cod' ? 'Cash on delivery' : order.payment) + '</span>' +
          '</div>' +
          '<span class="status-pill status-pill--' + esc(order.status) + '">' + esc(order.status) + '</span>' +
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
        historyHtml +
        '<footer class="order-card__foot">' +
          '<span class="order-card__total">' + money(order.total) + '</span>' +
          '<span class="order-card__pay ' + (paid ? 'is-paid' : 'is-unpaid') + '">' + esc(payLabel) + ' &middot; ' + (paid ? 'paid' : 'unpaid') + '</span>' +
          '<span class="order-card__notified">' + (order.notified ? 'Email sent' : 'Email not sent') + '</span>' +
          '<div class="order-card__actions">' + emailAction + codAction + checkAction + refundAction + voidAction + actions + '</div>' +
        '</footer>' +
      '</article>';
  }

  var loadedOrders = [];
  var nextOffset = null;
  var loading = false;

  function updateMore() {
    if (!moreNode) return;
    moreNode.hidden = nextOffset == null;
    moreNode.disabled = loading;
  }

function render(data, message) {
  var orders = data && Array.isArray(data.orders) ? data.orders : [];
  var counts = data && data.counts ? data.counts : null;
  var total = counts && Number.isFinite(counts.total) ? counts.total : orders.length;
  countNode.textContent = total === 0
    ? 'No orders'
    : orders.length + (total !== orders.length ? ' of ' + total : (orders.length === 1 ? ' order' : ' orders')) +
      (counts ? ' · ' + counts.new + ' waiting to confirm' : '');
  listNode.innerHTML = orders.map(orderCard).join('');
  emptyNode.hidden = orders.length !== 0;
  updateMore();
  if (statusNode) statusNode.textContent = message || '';
}

function load(more, message) {
  if (loading) return Promise.resolve();
  loading = true;
  if (statusNode) statusNode.textContent = '';
  var offset = more ? (nextOffset || 0) : 0;
  updateMore();
  return api('GET', null, '?limit=50&offset=' + offset).then(function (result) {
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
      showGate(reason === 'admin_not_configured'
        ? 'The desk password has not been set on this site yet.'
        : 'The order database is unavailable right now.');
      return;
    }
    if (!result.ok || !result.data || !result.data.ok) {
      if (statusNode) statusNode.textContent = 'Could not load orders. Try again.';
      return;
    }
    var page = Array.isArray(result.data.orders) ? result.data.orders : [];
    loadedOrders = more ? loadedOrders.concat(page) : page;
    nextOffset = result.data.nextOffset;
    showDesk();
    render({ orders: loadedOrders, counts: result.data.counts || { new: 0, total: loadedOrders.length } }, message);
  }).catch(function () {
    if (statusNode) statusNode.textContent = 'Could not reach the order desk. Check the connection and try again.';
  }).then(function () {
    loading = false;
    updateMore();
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
    load(false);
  });

  listNode.addEventListener('click', function (event) {
    var emailButton = event.target.closest('button[data-action="email"]');
    if (emailButton) {
      var emailRef = emailButton.getAttribute('data-ref');
      emailButton.disabled = true;
      api('POST', { ref: emailRef }).then(function (result) {
        if (statusNode) {
          statusNode.textContent = result.ok
            ? 'Owner email sent for ' + emailRef + '.'
            : 'Could not send email for ' + emailRef + '.';
        }
        if (result.ok) load(false, 'Owner email sent for ' + emailRef + '.');
      }).catch(function () {
        if (statusNode) statusNode.textContent = 'Could not reach the order desk.';
      }).then(function () {
        emailButton.disabled = false;
      });
      return;
    }
    var payButton = event.target.closest('button[data-action]');
    if (payButton) {
      var action = payButton.getAttribute('data-action');
      var payRef = payButton.getAttribute('data-ref');
      payButton.disabled = true;
      var amount = null;
      if (action === 'refund') {
        amount = window.prompt('Enter refund amount (Rs.):', '');
        if (amount === null || amount === '') {
          payButton.disabled = false;
          return;
        }
        amount = Number(amount.replace(/[^0-9.]/g, ''));
        if (!Number.isFinite(amount) || amount <= 0) {
          if (statusNode) statusNode.textContent = 'Enter a valid refund amount.';
          payButton.disabled = false;
          return;
        }
        amount = Math.round(amount * 100);
      }
      api('POST', { ref: payRef, action: action, amount: amount }).then(function (result) {
        if (result.ok) {
          var msg = action === 'check-payment' ? 'Payment checked: ' + (result.payment_status || 'updated')
            : action + ' done for ' + payRef + '.';
          load(false, msg);
        } else {
          if (statusNode) statusNode.textContent = 'Could not ' + action + ' ' + payRef + ': ' + (result.error || 'failed.');
        }
      }).catch(function () {
        if (statusNode) statusNode.textContent = 'Could not reach the order desk.';
      }).then(function () {
        payButton.disabled = false;
      });
      return;
    }
    var button = event.target.closest('button[data-status]');
    if (!button) return;
    var ref = button.getAttribute('data-ref');
    var status = button.getAttribute('data-status');
    button.disabled = true;
    api('PATCH', { ref: ref, status: status }).then(function (result) {
      if (result.ok) {
        load(false, ref + ' marked ' + status + '.');
      } else {
        if (statusNode) statusNode.textContent = 'Could not update ' + ref + '.';
      }
    }).catch(function () {
      if (statusNode) statusNode.textContent = 'Could not reach the order desk.';
    }).then(function () {
      button.disabled = false;
    });
  });
  if (refresh) refresh.addEventListener('click', function () { load(false); });
  if (moreNode) moreNode.addEventListener('click', function () { load(true); });

  var lock = document.getElementById('admin-lock');
  if (lock) {
    lock.addEventListener('click', function () {
      setToken('');
      input.value = '';
      showGate('');
    });
  }

  if (token()) load(false);
})();
