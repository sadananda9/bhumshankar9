/*
 * Payment return page. The gateway sends the browser back here after the
 * server has already verified the callback; this page only reports the state
 * it was given. It never decides whether an order is paid.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search);
  var state = params.get('state');
  var ref = params.get('ref');
  var heading = document.getElementById('pay-heading');
  var message = document.getElementById('pay-message');
  var refNode = document.getElementById('pay-ref');
  if (!heading || !message) return;

  var copy = {
    paid: [
      'Payment received',
      'Thank you. We have recorded the payment against your order and will call to confirm dispatch.'
    ],
    pending: [
      'Payment not confirmed yet',
      'The provider has not confirmed this payment yet. If money left your wallet, it will appear shortly — we will also check before dispatch.'
    ],
    failed: [
      'Payment was not completed',
      'Nothing was charged by us. Your order is still saved; you can pay on delivery or we will send a request after confirming stock.'
    ]
  };

  var chosen = copy[state] || [
    'Payment status unknown',
    'We could not read a payment result. Your order is saved — write to us with the reference if you need it checked.'
  ];

  heading.textContent = chosen[0];
  message.textContent = chosen[1];
  if (ref && refNode) refNode.textContent = 'Order reference: ' + ref;
})();
