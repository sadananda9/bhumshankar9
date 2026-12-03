/*
 * End-to-end checks for the storefront worker.
 *
 *   node scripts/test-api.mjs [base-url]
 *
 * Defaults to a local `wrangler dev` on http://127.0.0.1:8788. Exits non-zero
 * if any check fails, so it can gate a release.
 */

const BASE = (process.argv[2] || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'test-desk-token-1234567890';

let pass = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    pass += 1;
    console.log('  ok   ' + name);
  } else {
    failures.push(name + (detail ? ' — ' + detail : ''));
    console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
  }
}

async function req(path, options = {}) {
  const res = await fetch(BASE + path, options);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (err) { json = null; }
  return { status: res.status, headers: res.headers, text, json };
}

function orderPayload(overrides = {}) {
  return JSON.stringify({
    clientRef: 'test-' + Math.random().toString(16).slice(2).padEnd(24, '0'),
    name: 'Sita Gurung',
    phone: '9801234567',
    address: 'Ward 4, Jhamsikhel, near the school gate',
    city: 'Lalitpur',
    payment: 'cod',
    notes: 'Call before arriving',
    consent: true,
    items: [{ id: 'honey', qty: 2, price: 1 }, { id: 'rice', qty: 1, price: 1 }],
    ...overrides
  });
}

function post(body, extraHeaders = {}) {
  return req('/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body
  });
}

console.log('\nstorefront checks against ' + BASE + '\n');

/* ---------- static pages and headers ---------- */

const paths = ['/', '/shop', '/about', '/cart', '/admin', '/product?id=honey', '/privacy', '/payment'];
for (const path of paths) {
  const res = await req(path);
  check('page ' + path + ' serves 200', res.status === 200, 'got ' + res.status);
}

const home = await req('/');
check('CSP present', (home.headers.get('content-security-policy') || '').includes("default-src 'self'"));
check('HSTS present', (home.headers.get('strict-transport-security') || '').includes('max-age='));
check('frame ancestors denied', (home.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));
check('nosniff present', home.headers.get('x-content-type-options') === 'nosniff');

const adminPage = await req('/admin');
check('/admin is noindex', (adminPage.headers.get('x-robots-tag') || '').includes('noindex'));
check('/admin is not cached', (adminPage.headers.get('cache-control') || '').includes('no-store'));

const cssPath = home.text.match(/\/assets\/styles\.[0-9a-f]{10}\.css/);
check('html points at a fingerprinted stylesheet', Boolean(cssPath), 'no /assets/styles.<hash>.css reference found');
const css = await req(cssPath ? cssPath[0] : '/assets/styles.css');
check('fingerprinted css is cached a year', (css.headers.get('cache-control') || '').includes('immutable'), css.headers.get('cache-control'));
const jsPath = home.text.match(/\/assets\/app\.[0-9a-f]{10}\.js/);
check('html points at a fingerprinted script', Boolean(jsPath), 'no /assets/app.<hash>.js reference found');
const img = await req('/assets/img/honey-480.webp');
check('webp derivative serves', img.status === 200 && (img.headers.get('content-type') || '').includes('image/webp'), 'got ' + img.status);

const missing = await req('/definitely-not-here');
check('unknown page is 404', missing.status === 404, 'got ' + missing.status);

/* ---------- order creation ---------- */

const catalogue = await req('/assets/catalogue.json');
const products = new Map(catalogue.json.products.map((p) => [p.id, p]));
const rules = catalogue.json.rules;
const expectedSubtotal = products.get('honey').price * 2 + products.get('rice').price * 1;
const expectedDelivery = expectedSubtotal >= rules.freeDeliveryOver ? 0 : rules.deliveryFee;

const ref = 'test-' + Date.now().toString(16) + Math.random().toString(16).slice(2, 10);
const created = await post(orderPayload({ clientRef: ref }));
check('order accepted', created.status === 201, 'got ' + created.status + ' ' + created.text.slice(0, 120));
check('server repriced the basket', created.json && created.json.subtotal === expectedSubtotal,
  created.json ? 'got ' + created.json.subtotal + ', wanted ' + expectedSubtotal : 'no json');
check('delivery fee computed server-side', created.json && created.json.delivery === expectedDelivery);
check('total is subtotal + delivery', created.json && created.json.total === expectedSubtotal + expectedDelivery);
check('reference looks like BPO-…', created.json && /^BPO-\d{8}-[0-9A-F]{4,12}$/.test(created.json.ref || ''), created.json && created.json.ref);
check('no diagnostic fields leak', created.json && !('notifyReason' in created.json) && !('notified_reason' in created.json));

const replay = await post(orderPayload({ clientRef: ref }));
check('replay is idempotent (200 duplicate)', replay.status === 200 && replay.json && replay.json.duplicate === true,
  'got ' + replay.status);

/* ---------- validation ---------- */

const badPhone = await post(orderPayload({ phone: '12345' }));
check('bad phone rejected', badPhone.status === 400 && badPhone.json.fields && badPhone.json.fields.phone);

const badCity = await post(orderPayload({ city: 'Pokhara' }));
check('outside delivery area rejected', badCity.status === 400 && badCity.json.fields && badCity.json.fields.city);

const badItem = await post(orderPayload({ items: [{ id: 'unicorn', qty: 1 }] }));
check('unknown product rejected', badItem.status === 400);

const emptyBasket = await post(orderPayload({ items: [] }));
check('empty basket rejected', emptyBasket.status === 400);

const hugeQty = await post(orderPayload({ items: [{ id: 'honey', qty: 9999 }] }));
check('absurd quantity rejected', hugeQty.status === 400);

/* ---------- transport hardening ---------- */

const foreign = await post(orderPayload(), { Origin: 'https://evil.example' });
check('foreign origin blocked', foreign.status === 403, 'got ' + foreign.status);

const wrongType = await req('/api/orders', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'hi' });
check('non-JSON body rejected', wrongType.status === 415, 'got ' + wrongType.status);

const brokenJson = await req('/api/orders', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json'
});
check('broken JSON rejected', brokenJson.status === 400, 'got ' + brokenJson.status);

const tooBig = await post(JSON.stringify({ pad: 'x'.repeat(20 * 1024) }));
check('oversized body rejected', tooBig.status === 413, 'got ' + tooBig.status);

const wrongMethod = await req('/api/orders');
check('GET on order route is 405', wrongMethod.status === 405, 'got ' + wrongMethod.status);

const unknownApi = await req('/api/whatever');
check('unknown api route is 404', unknownApi.status === 404, 'got ' + unknownApi.status);

/* ---------- rate limiting ---------- */

let limited = false;
for (let i = 0; i < 7; i += 1) {
  const res = await post(orderPayload({ phone: '9812345678', clientRef: 'rate-' + Date.now() + '-' + i }));
  if (res.status === 429) { limited = true; break; }
}
check('per-phone rate limit trips', limited);

/* ---------- owner desk ---------- */

const noAuth = await req('/api/admin/orders');
check('admin route refuses anonymous access', noAuth.status === 401, 'got ' + noAuth.status);

const wrongAuth = await req('/api/admin/orders', { headers: { Authorization: 'Bearer nope' } });
check('admin route refuses a wrong password', wrongAuth.status === 401, 'got ' + wrongAuth.status);

const desk = await req('/api/admin/orders', { headers: { Authorization: 'Bearer ' + ADMIN_TOKEN } });
check('admin route opens with the desk password', desk.status === 200, 'got ' + desk.status);
check('admin returns the order we just placed', Boolean(desk.json && desk.json.orders.some((o) => o.ref === (created.json && created.json.ref))));
check('admin response is not cacheable', (desk.headers.get('cache-control') || '').includes('no-store'));
check('admin response never indexed', (desk.headers.get('x-robots-tag') || '').includes('noindex'));

const target = desk.json && desk.json.orders[0];
const patched = await req('/api/admin/orders', {
  method: 'PATCH',
  headers: { Authorization: 'Bearer ' + ADMIN_TOKEN, 'Content-Type': 'application/json' },
  body: JSON.stringify({ ref: target.ref, status: 'confirmed' })
});
check('status can be moved to confirmed', patched.status === 200 && patched.json.status === 'confirmed', 'got ' + patched.status);

const badStatus = await req('/api/admin/orders', {
  method: 'PATCH',
  headers: { Authorization: 'Bearer ' + ADMIN_TOKEN, 'Content-Type': 'application/json' },
  body: JSON.stringify({ ref: target.ref, status: 'teleported' })
});
check('unknown status rejected', badStatus.status === 400, 'got ' + badStatus.status);

const afterPatch = await req('/api/admin/orders', { headers: { Authorization: 'Bearer ' + ADMIN_TOKEN } });
check('status change persisted', afterPatch.json.orders.find((o) => o.ref === target.ref).status === 'confirmed');


/* ---------- consent + payments ---------- */

const noConsent = await post(JSON.stringify(Object.assign(JSON.parse(orderPayload()), { consent: false })));
check('order without consent is rejected', noConsent.status === 400 && noConsent.json && noConsent.json.fields && noConsent.json.fields.consent, 'got ' + noConsent.status);

const payOrder = await post(orderPayload({ payment: 'esewa', clientRef: 'pay-' + Date.now() + '-abcdef' }));
check('online-payment order is accepted', payOrder.status === 201, 'got ' + payOrder.status);
check('gateway stays off without merchant keys', payOrder.json && payOrder.json.gateway === false && payOrder.json.payToken === '');

const payInit = await req('/api/payments/initiate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ ref: payOrder.json.ref, token: payOrder.json.payToken || '' })
});
check('initiate refuses without a signed token', payInit.status === 400 && payInit.json && payInit.json.error === 'invalid_request', 'got ' + payInit.status);

const payBadToken = await req('/api/payments/initiate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ ref: payOrder.json.ref, token: 'x'.repeat(43) })
});
check('initiate refuses a forged token', payBadToken.status === 403 && payBadToken.json.error === 'invalid_token', 'got ' + payBadToken.status);

const payForeign = await req('/api/payments/initiate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
  body: JSON.stringify({ ref: payOrder.json.ref, token: payOrder.json.payToken || '' })
});
check('initiate blocks a foreign origin', payForeign.status === 403, 'got ' + payForeign.status);

const payWrongType = await req('/api/payments/initiate', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'hi' });
check('initiate requires json', payWrongType.status === 415, 'got ' + payWrongType.status);

const esewaReturn = await req('/api/payments/return?provider=esewa&ref=' + (payOrder.json && payOrder.json.ref) + '&data=not-base64', { redirect: 'manual' });
check('a tampered esewa callback is rejected', esewaReturn.status === 302 && (esewaReturn.headers.get('location') || '').includes('state=failed'), 'got ' + esewaReturn.status);

/* ---------- summary ---------- */

console.log('\n' + pass + ' passed, ' + failures.length + ' failed\n');
if (failures.length) {
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
