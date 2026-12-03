/*
 * BHUMSHANKAR PAHADI ORGANIK — customer order tracking
 * Public lookup by order reference. No auth token: the reference is the
 * capability. Rate-limited per IP to stop enumeration scraping.
 */
(function () {
  'use strict';

  var form = document.getElementById('track-form');
  var input = document.getElementById('track-ref');
  var errorNode = document.getElementById('track-error');
  var result = document.getElementById('track-result');
  var notFound = document.getElementById('track-notfound');

  var refValue = document.getElementById('track-ref-value');
  var statusPill = document.getElementById('track-status-pill');
  var statusValue = document.getElementById('track-status-value');
  var placedValue = document.getElementById('track-placed-value');
  var cityValue = document.getElementById('track-city-value');
  var paymentValue = document.getElementById('track-payment-value');
  var totalValue = document.getElementById('track-total-value');
  var notifiedValue = document.getElementById('track-notified-value');
  var itemsList = document.getElementById('track-items-list');
  var itemsTotalValue = document.getElementById('track-items-total-value');
  var historyList = document.getElementById('track-history-list');

  var STATUS_LABELS = {
    new: 'New — received, awaiting confirmation',
    confirmed: 'Confirmed — stock checked, ready for dispatch',
    dispatched: 'Dispatched — out for delivery',
    done: 'Delivered — handed to you',
    cancelled: 'Cancelled'
  };

  var PAYMENT_LABELS = {
    cod: 'Cash on delivery',
    esewa: 'eSewa',
    khalti: 'Khalti'
  };

  function money(paisa) {
    return 'Rs. ' + (Number(paisa) / 100).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function when(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '—';
    return date.toLocaleString('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function show(message) {
    if (errorNode) errorNode.textContent = message;
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    result.hidden = true;
    notFound.hidden = true;
  }

  function render(order) {
    refValue.textContent = order.ref;
    var statusLabel = STATUS_LABELS[order.status] || order.status;
    statusValue.textContent = statusLabel;
    statusPill.textContent = order.status;
    statusPill.className = 'status-pill status-pill--' + esc(order.status);
    placedValue.textContent = when(order.placedAt);
    cityValue.textContent = order.city || '—';
    paymentValue.textContent = PAYMENT_LABELS[order.payment] || order.payment;
    totalValue.textContent = money(order.total);
    notifiedValue.textContent = order.notified ? 'Sent' : 'Not yet';

    itemsList.innerHTML = (order.items || []).map(function (item) {
      return '<li><span>' + esc(item.name) + ' &times; ' + item.qty + '</span><span>' + money(item.price * item.qty) + '</span></li>';
    }).join('') || '<li>No items recorded.</li>';
    itemsTotalValue.textContent = money(order.total);

    var history = Array.isArray(order.history) ? order.history : [];
    if (history.length) {
      historyList.innerHTML = history.map(function (event) {
        var actorLabel = { customer: 'You', owner: 'Shop', gateway: 'Payment', rider: 'Rider' }[event.actor] || event.actor;
        return '<li><span>' + esc(event.status) + '</span><span>' + esc(when(event.at)) + ' &middot; ' + esc(actorLabel) + '</span></li>';
      }).join('');
    } else {
      historyList.innerHTML = '<li>No history yet.</li>';
    }

    result.hidden = false;
    notFound.hidden = true;
    show('');
  }

  if (form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      show('');
      var ref = String(input.value || '').trim().toUpperCase();
      if (!/^BPO-\d{8}-[0-9A-F]{4,12}$/.test(ref)) {
        show('Enter a valid order reference, e.g. BPO-20261203-ABCD.');
        input.focus();
        return;
      }
      var submit = form.querySelector('button[type="submit"]');
      if (submit) { submit.disabled = true; submit.textContent = 'Checking…'; }

      fetch('/api/track?ref=' + encodeURIComponent(ref), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      }).then(function (response) {
        return response.json().catch(function () { return null; }).then(function (data) {
          return { status: response.status, ok: response.ok, data: data };
        });
      }).then(function (result_) {
        if (!result_.ok || !result_.data) {
          if (result_.status === 404) {
            notFound.hidden = false;
            result.hidden = true;
            show('No order matches that reference.');
          } else if (result_.status === 429) {
            show('Too many lookups. Please wait a minute and try again.');
          } else {
            show('Could not reach the order desk. Try again shortly.');
          }
          return;
        }
        render(result_.data);
      }).catch(function () {
        show('Could not reach the order desk. Check your connection and try again.');
      }).then(function () {
        if (submit) { submit.disabled = false; submit.textContent = 'Check status'; }
      });
    });
  }
})();
