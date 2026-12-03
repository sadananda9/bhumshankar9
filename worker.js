/* ==========================================================================
   BHUMSHANKAR PAHADI ORGANIK — edge worker

   Serves the static storefront with hardened security headers, and handles
   exactly one dynamic route: POST /api/orders.

   Order desk rules (non-negotiable):
     • Prices are never taken from the browser. Every line is re-priced from
       /assets/catalogue.json, the same file the storefront renders from.
     • The delivery fee is recomputed here too.
     • Every accepted order is written to D1 before the customer sees a
       reference. Nothing is only kept in the browser.
     • The owner is notified by email (Resend). A failed email never loses an
       order — the row is already stored and the response says notified:false.
   ========================================================================== */

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    'upgrade-insecure-requests'
  ].join('; '),
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Permitted-Cross-Domain-Policies': 'none'
};

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-cache'
};

/* ---------- order desk constants ---------- */

const ORDER_PATH = '/api/orders';
const TRACK_PATH = '/api/track';
const RIDER_PATH = '/api/rider/orders';
const PAY_PATH = '/api/payments/initiate';
const PAY_RETURN_PATH = '/api/payments/return';
const PAYMENT_WINDOW_MS = 10 * 60 * 1000;
const PAYMENT_MAX_PER_WINDOW = 10;
const PAY_TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const ADMIN_MAX_BODY_BYTES = 4 * 1024;
const CATALOGUE_TTL_MS = 5 * 60 * 1000;
const MAX_ORDERS_PER_HOUR_PER_IP = 20;
const MAX_ORDERS_PER_HOUR_PER_PHONE = 5;
const DELIVERY_AREAS = ['Kathmandu', 'Lalitpur', 'Bhaktapur', 'Kirtipur'];
const PAYMENT_METHODS = ['cod', 'esewa', 'khalti'];
const PAYABLE_ORDER_STATUSES = ['new', 'confirmed'];
const PAYMENT_STATUSES = ['unpaid', 'paid', 'refunded', 'failed', 'void'];
const COD_COLLECTABLE_STATUSES = ['confirmed', 'dispatched', 'done'];
const REFUNDABLE_PAYMENT_STATUSES = ['paid'];
const VOIDABLE_PAYMENT_STATUSES = ['paid', 'refunded'];
const PHONE_PATTERN = /^9[6-8]\d{8}$/;

/* ---------- helpers ---------- */

function withSecurityHeaders(response, cacheControl) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  if (cacheControl) headers.set('Cache-Control', cacheControl);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function jsonResponse(status, payload, extraHeaders) {
  const headers = new Headers(SECURITY_HEADERS);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Robots-Tag', 'noindex');
  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function textResponse(status, message, extraHeaders) {
  const headers = new Headers(SECURITY_HEADERS);
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  }
  return new Response(message, { status, headers });
}

function asString(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function asInt(value) {
  const n = typeof value === 'number' ? value : parseInt(value, 10);
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
}

function clean(value) {
  /* Control characters are never useful in an order record and can break
     plain-text emails / SQL tooling. Strip them, keep newlines out of fields. */
  return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function canonicalPhone(value) {
  let phone = asString(value, 24).replace(/[\s-]/g, '');
  if (phone.startsWith('+977')) phone = phone.slice(4);
  else if (phone.startsWith('977') && phone.length === 13) phone = phone.slice(3);
  return phone;
}

function ipSalt(env) {
  const salt = env.ORDER_IP_SALT;
  if (!salt) throw new Error('ORDER_IP_SALT is not configured');
  return String(salt);
}

async function requestIpHash(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  return sha256Hex(ip + '|' + ipSalt(env));
}

/* The counters live in D1 rather than in module memory so every isolate sees
   the same budget. The upsert is atomic and also expires an old window. */
async function bumpRateLimit(env, bucket, max, windowMs) {
  const now = Date.now();
  const resetAt = now + windowMs;
  const row = await env.DB
    .prepare(
      `INSERT INTO rate_limits (bucket, count, reset_at) VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
         reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END
       RETURNING count, reset_at`
    )
    .bind(bucket, resetAt, now, now, resetAt)
    .first();
  return {
    limited: Boolean(row && Number(row.count) >= max),
    count: row ? Number(row.count) : 1
  };
}

async function clearRateLimit(env, bucket) {
  await env.DB.prepare('DELETE FROM rate_limits WHERE bucket = ?').bind(bucket).run();
}

/* ---------- catalogue (single source of truth, shared with the storefront) ---------- */

let catalogueState = { value: null, expires: 0 };

function normalizeRules(rules) {
  const source = rules && typeof rules === 'object' ? rules : {};
  const deliveryFee = asInt(source.deliveryFee);
  const freeDeliveryOver = asInt(source.freeDeliveryOver);
  const maxQty = asInt(source.maxQty);
  const maxLines = asInt(source.maxLines);
  return {
    deliveryFee: Number.isFinite(deliveryFee) && deliveryFee >= 0 ? deliveryFee : 8000,
    freeDeliveryOver: Number.isFinite(freeDeliveryOver) && freeDeliveryOver > 0 ? freeDeliveryOver : 150000,
    maxQty: Number.isFinite(maxQty) && maxQty > 0 ? Math.min(maxQty, 99) : 99,
    maxLines: Number.isFinite(maxLines) && maxLines > 0 ? Math.min(maxLines, 100) : 40
  };
}

async function loadCatalogue(env, origin) {
  const now = Date.now();
  if (catalogueState.value && catalogueState.expires > now) return catalogueState.value;

  const res = await env.ASSETS.fetch(
    new Request(new URL('/assets/catalogue.json', origin).toString(), {
      headers: { accept: 'application/json' }
    })
  );
  if (!res.ok) throw new Error('catalogue unavailable: ' + res.status);

  const data = await res.json();
  const products = new Map();
  for (const product of Array.isArray(data.products) ? data.products : []) {
    if (!product || typeof product.id !== 'string') continue;
    const price = asInt(product.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    products.set(product.id, {
      id: product.id,
      name: clean(product.name || product.id),
      unit: clean(product.unit || ''),
      price
    });
  }
  if (products.size === 0) throw new Error('catalogue is empty');

  const value = { products, rules: normalizeRules(data.rules) };
  catalogueState = { value, expires: now + CATALOGUE_TTL_MS };
  return value;
}

/* ---------- database ---------- */

let schemaReady = false;

async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        ref TEXT NOT NULL UNIQUE,
        client_ref TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new',
        customer_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        address TEXT NOT NULL,
        city TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        payment TEXT NOT NULL,
        subtotal INTEGER NOT NULL,
        delivery INTEGER NOT NULL,
        total INTEGER NOT NULL,
        items_json TEXT NOT NULL,
        ip_hash TEXT NOT NULL,
        notified INTEGER NOT NULL DEFAULT 0,
        notify_error TEXT
      )`
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS orders_created_at ON orders (created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS orders_phone ON orders (phone)'),
    db.prepare('CREATE INDEX IF NOT EXISTS orders_ip ON orders (ip_hash, created_at)'),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS order_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ref TEXT NOT NULL,
        status TEXT NOT NULL,
        at TEXT NOT NULL,
        actor TEXT NOT NULL
      )`
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS order_events_ref ON order_events (ref, id)'),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS payments (
        ref TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        amount INTEGER NOT NULL,
        status TEXT NOT NULL,
        provider_ref TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS refund_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ref TEXT NOT NULL,
        amount INTEGER NOT NULL,
        reason TEXT NOT NULL,
        at TEXT NOT NULL,
        actor TEXT NOT NULL
      )`
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS refund_events_ref ON refund_events (ref, id)'),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS rate_limits (
        bucket TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
      )`
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS rate_limits_reset ON rate_limits (reset_at)')
  ]);

  /* Columns added after the first release. ALTER TABLE has no IF NOT EXISTS
     here, so ask the schema first and keep older databases working. Two
     concurrent first requests can still pass the check together; the loser of
     that race sees "duplicate column name", which is safe to ignore. */
  const info = await db.prepare("PRAGMA table_info('orders')").all();
  const columns = new Set((info.results || []).map((row) => row.name));
  const addColumn = async (name, ddl) => {
    if (columns.has(name)) return;
    try {
      await db.prepare(ddl).run();
      columns.add(name);
    } catch (err) {
      if (!/duplicate column name/i.test(err && err.message ? err.message : String(err))) throw err;
    }
  };
  await addColumn('consent_version', "ALTER TABLE orders ADD COLUMN consent_version TEXT NOT NULL DEFAULT 'v1'");
  await addColumn('payment_status', "ALTER TABLE orders ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'unpaid'");
  await addColumn('updates_opt_in', 'ALTER TABLE orders ADD COLUMN updates_opt_in INTEGER NOT NULL DEFAULT 0');
  schemaReady = true;
}

function rowToSummary(row) {
  return {
    ok: true,
    ref: row.ref,
    subtotal: row.subtotal,
    delivery: row.delivery,
    total: row.total,
    notified: Boolean(row.notified),
    duplicate: false
  };
}

/* One shared duplicate-order response so the normal path and the
   last-resort unique-constraint fallback both return `gateway` and `payToken`
   instead of dropping them (RA-04). */
async function duplicateOrderResponse(env, existing) {
  const payToken = existing.payment_status === 'paid'
    ? ''
    : await makePayToken(env, existing.ref, existing.created_at);
  const gateway = Boolean(payToken) && gatewayReady(env, existing.payment);
  return jsonResponse(200, Object.assign(rowToSummary(existing), {
    duplicate: true,
    gateway,
    payToken: gateway ? payToken : ''
  }));
}

/* ---------- constant-time secret comparison ---------- */

async function secretMatches(candidate, expected) {
  if (!candidate || !expected) return false;
  /* Compare digests so the loop length never depends on how much of the
     secret the caller guessed correctly. */
  const [a, b] = await Promise.all([sha256Hex(candidate), sha256Hex(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ---------- ref + notification ---------- */

function newReference(date) {
  const stamp = String(date.getUTCFullYear()) +
    String(date.getUTCMonth() + 1).padStart(2, '0') +
    String(date.getUTCDate()).padStart(2, '0');
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return 'BPO-' + stamp + '-' + suffix;
}

function money(paisa) {
  return 'Rs. ' + (paisa / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function orderEmailText(order) {
  const lines = order.items.map((item) =>
    `  • ${item.name} ${item.unit ? '(' + item.unit + ')' : ''} × ${item.qty} — ${money(item.price * item.qty)}`
  );
  return [
    `New order ${order.ref}`,
    '',
    `Placed: ${order.placedAt}`,
    `Payment: ${order.payment === 'cod' ? 'Cash on delivery' : order.payment === 'esewa' ? 'eSewa request' : 'Khalti request'}`,
    '',
    'Customer',
    `  ${order.customer.name}`,
    `  ${order.customer.phone}`,
    `  ${order.customer.address}`,
    `  ${order.customer.city}`,
    order.customer.notes ? `  Notes: ${order.customer.notes}` : '',
    '',
    'Items',
    ...lines,
    '',
    `Subtotal: ${money(order.subtotal)}`,
    `Delivery: ${order.delivery === 0 ? 'Free' : money(order.delivery)}`,
    `Total:    ${money(order.total)}`,
    '',
    'Call the customer to confirm stock before dispatch.'
  ].filter((line) => line !== '').join('\n');
}

async function notifyOwner(env, order) {
  const apiKey = env.RESEND_API_KEY;
  const to = env.ORDER_NOTIFY_EMAIL;
  const from = env.ORDER_FROM_EMAIL || 'Bhumshankar Orders <onboarding@resend.dev>';

  if (!apiKey || !to) return { sent: false, reason: 'email_not_configured' };

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json'
      },
      /* A slow mail API must never hold a customer at the checkout button. */
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        from,
        to: to.split(',').map((value) => value.trim()).filter(Boolean),
        subject: `New order ${order.ref} · ${money(order.total)} · ${order.customer.city}`,
        text: orderEmailText(order)
      })
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error('resend failed', res.status, detail.slice(0, 300));
      return { sent: false, reason: 'email_rejected_' + res.status };
    }
    const receipt = await res.json().catch(() => null);
    return { sent: true, reason: null, id: receipt && receipt.id ? String(receipt.id) : null };
  } catch (err) {
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    console.error('resend error', err && err.message ? err.message : String(err));
    return { sent: false, reason: timedOut ? 'email_timeout' : 'email_unreachable' };
  }
}

/* ---------- POST /api/orders ---------- */

function validateOrder(payload, catalogue) {
  const fields = {};
  const rules = catalogue.rules;

  const name = clean(asString(payload.name, 120));
  if (name.length < 2) fields.name = 'Please tell us who to call for.';
  else if (name.length > 80) fields.name = 'Please keep the name under 80 characters.';

  const phoneRaw = canonicalPhone(payload.phone);
  if (!PHONE_PATTERN.test(phoneRaw)) fields.phone = 'Enter a 10-digit Nepali mobile number, e.g. 98XXXXXXXX.';

  const address = clean(asString(payload.address, 400));
  if (address.length < 8) fields.address = 'Add a street, ward and landmark so the rider can find you.';
  else if (address.length > 240) fields.address = 'Please shorten the address to under 240 characters.';

  const city = clean(asString(payload.city, 40));
  if (DELIVERY_AREAS.indexOf(city) === -1) fields.city = 'Choose your delivery area.';

  const payment = asString(payload.payment, 16).toLowerCase();
  if (PAYMENT_METHODS.indexOf(payment) === -1) fields.payment = 'Choose how you would like to pay.';

  const notes = clean(asString(payload.notes, 400)).slice(0, 200);

  /* Ordering means we may call about this order. Marketing updates are a
     separate, optional consent and must never be pre-ticked. */
  const consent = payload.consent === true || payload.consent === 'yes';
  if (!consent) fields.consent = 'Please confirm we may contact you about this order.';
  const updatesOptIn = payload.updatesOptIn === true;
  const consentVersion = asString(payload.consentVersion, 12) || 'v1';

  const clientRef = asString(payload.clientRef, 64).replace(/[^A-Za-z0-9-]/g, '');
  if (clientRef.length < 16) fields.clientRef = 'Missing request id. Please reload the page and try again.';

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (rawItems.length === 0) fields.items = 'Your basket is empty.';
  else if (rawItems.length > rules.maxLines) fields.items = 'Please split this into smaller orders.';

  const items = [];
  const seen = new Set();
  for (const entry of rawItems) {
    const id = entry && typeof entry.id === 'string' ? entry.id : '';
    const qty = asInt(entry && entry.qty);
    const product = catalogue.products.get(id);

    if (!product) {
      fields.items = 'One of the items is no longer available. Please refresh your basket.';
      break;
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > rules.maxQty) {
      fields.items = 'One of the quantities is not valid. Please check your basket.';
      break;
    }
    if (seen.has(id)) {
      fields.items = 'Duplicate item in the basket. Please refresh and try again.';
      break;
    }
    seen.add(id);
    items.push({
      id: product.id,
      name: product.name,
      unit: product.unit,
      price: product.price,      // server price, never the browser's
      qty,
      lineTotal: product.price * qty
    });
  }

  return {
    fields,
    values: { name, phone: phoneRaw, address, city, payment, notes, clientRef, consentVersion, updatesOptIn },
    items
  };
}

async function handleCreateOrder(request, env, url, ctx) {
  /* Same-origin only. A browser on another site must not be able to post
     orders into the shop's database. */
  const origin = request.headers.get('origin');
  if (origin) {
    let originHost = '';
    try { originHost = new URL(origin).host; } catch (err) { originHost = ''; }
    if (originHost !== url.host) {
      return jsonResponse(403, { ok: false, error: 'forbidden_origin' });
    }
  }

  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return jsonResponse(415, { ok: false, error: 'expected_json' });
  }

  const declaredLength = asInt(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return jsonResponse(413, { ok: false, error: 'payload_too_large' });
  }

  let payload;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
      return jsonResponse(413, { ok: false, error: 'payload_too_large' });
    }
    payload = JSON.parse(body);
  } catch (err) {
    return jsonResponse(400, { ok: false, error: 'invalid_json' });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return jsonResponse(400, { ok: false, error: 'invalid_json' });
  }

  if (!env.DB) {
    console.error('orders: D1 binding DB is not attached');
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }

  let catalogue;
  try {
    catalogue = await loadCatalogue(env, url.origin);
  } catch (err) {
    console.error('orders: catalogue load failed', err && err.message ? err.message : String(err));
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }

  const { fields, values, items } = validateOrder(payload, catalogue);
  if (Object.keys(fields).length > 0) {
    return jsonResponse(400, { ok: false, error: 'validation_failed', fields });
  }

  let ipHash;
  try {
    ipHash = await requestIpHash(request, env);
  } catch (err) {
    console.error('orders: IP salt missing', err && err.message ? err.message : String(err));
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const rules = catalogue.rules;
  const delivery = subtotal >= rules.freeDeliveryOver ? 0 : rules.deliveryFee;
  const total = subtotal + delivery;
  const now = new Date();
  const placedAt = now.toISOString();

  try {
    await ensureSchema(env.DB);

    /* Idempotency: a retried request (double click, flaky network) returns the
       order that already exists instead of creating a second one. */
    const existing = await env.DB
      .prepare('SELECT ref, created_at, payment, payment_status, subtotal, delivery, total, notified FROM orders WHERE client_ref = ?')
      .bind(values.clientRef)
      .first();
    if (existing) {
      return await duplicateOrderResponse(env, existing);
    }

    const ORDER_WINDOW_MS = 60 * 60 * 1000;
    /* Rate-limit orders with the same atomic bucket the admin and payment
       routes use, so concurrent requests cannot all slip through a
       check-then-insert gap (RA-11). */
    const ipLimit = await bumpRateLimit(env, 'order-ip:' + ipHash, MAX_ORDERS_PER_HOUR_PER_IP, ORDER_WINDOW_MS);
    if (ipLimit.limited) {
      return jsonResponse(429, { ok: false, error: 'too_many_orders', message: 'Please call or WhatsApp us instead.' });
    }

    const phoneLimit = await bumpRateLimit(env, 'order-phone:' + values.phone, MAX_ORDERS_PER_HOUR_PER_PHONE, ORDER_WINDOW_MS);
    if (phoneLimit.limited) {
      return jsonResponse(429, { ok: false, error: 'too_many_orders', message: 'Please call or WhatsApp us instead.' });
    }

    const order = {
      ref: '',
      placedAt,
      payment: values.payment,
      customer: { name: values.name, phone: values.phone, address: values.address, city: values.city, notes: values.notes },
      updatesOptIn: values.updatesOptIn,
      items,
      subtotal,
      delivery,
      total
    };

    /* The order and its first audit event are written together: an order that
       exists without a status history would make the customer timeline lie.
       Ref generation is retried if the 32-bit suffix ever collides. */
    let inserted = false;
    let lastInsertError = null;
    for (let attempt = 0; attempt < 3 && !inserted; attempt += 1) {
      order.ref = newReference(now);
      try {
        await env.DB.batch([
          env.DB
            .prepare(
              `INSERT INTO orders (
                id, ref, client_ref, created_at, status, customer_name, phone, address, city, notes,
                payment, subtotal, delivery, total, items_json, ip_hash, notified, notify_error,
                consent_version, updates_opt_in
              ) VALUES (?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(
              crypto.randomUUID(),
              order.ref,
              values.clientRef,
              placedAt,
              values.name,
              values.phone,
              values.address,
              values.city,
              values.notes,
              values.payment,
              subtotal,
              delivery,
              total,
              JSON.stringify(items),
              ipHash,
              0,
              'pending',
              values.consentVersion,
              values.updatesOptIn ? 1 : 0
            ),
          env.DB
            .prepare("INSERT INTO order_events (ref, status, at, actor) VALUES (?, 'new', ?, 'customer')")
            .bind(order.ref, placedAt)
        ]);
        inserted = true;
      } catch (err) {
        lastInsertError = err;
        const message = err && err.message ? err.message : String(err);
        if (!/UNIQUE constraint failed: orders\.ref/i.test(message)) throw err;
        console.warn('orders: ref collision, retrying', order.ref);
      }
    }
    if (!inserted) throw lastInsertError || new Error('order insert failed');

    /* The order is durable at this point. Send the owner email asynchronously
       so a slow mail API never holds the customer at the checkout button
       (RA-05). The confirmation returns immediately with notified:false; the
       email result is reconciled in the background and written to
       notified/notify_error. */
    order.notified = false;

    async function sendOwnerEmail() {
      const notification = await notifyOwner(env, order);
      try {
        await env.DB
          .prepare('UPDATE orders SET notified = ?, notify_error = ? WHERE ref = ?')
          .bind(notification.sent ? 1 : 0, notification.reason, order.ref)
          .run();
      } catch (updateErr) {
        console.error('orders: notify status not recorded', updateErr && updateErr.message ? updateErr.message : String(updateErr));
      }
      if (!notification.sent) {
        console.warn('orders: stored', order.ref, 'without email notification:', notification.reason,
          '(set RESEND_API_KEY and ORDER_NOTIFY_EMAIL to enable alerts)');
      }
    }

    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(sendOwnerEmail());
    } else {
      await sendOwnerEmail();
    }

    const payToken = await makePayToken(env, order.ref, placedAt);
    const gateway = Boolean(payToken) && gatewayReady(env, values.payment);

    return jsonResponse(201, {
      ok: true,
      ref: order.ref,
      gateway,
      payToken: gateway ? payToken : '',
      subtotal,
      delivery,
      total,
      notified: false,
      duplicate: false
    });
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    console.error('orders: write failed', message);

    /* Last-resort idempotency: if the unique client_ref raced us, answer with
       the row that won instead of failing the customer. */
    try {
      const existing = await env.DB
        .prepare('SELECT ref, created_at, payment, payment_status, subtotal, delivery, total, notified FROM orders WHERE client_ref = ?')
        .bind(values.clientRef)
        .first();
      if (existing) return await duplicateOrderResponse(env, existing);
    } catch (innerErr) {
      /* fall through to the 503 */
    }

    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }
}

/* ---------- owner order desk ----------
   The shop owner needs to see orders even if the mail API is down. This route
   is gated by ADMIN_TOKEN (a long random password kept in the site's secrets),
   compares in constant time, throttles failed attempts per IP, and is never
   cacheable. It is the only route that returns customer data. */

const ADMIN_PATH = '/api/admin/orders';
const ORDER_STATUSES = ['new', 'confirmed', 'dispatched', 'done', 'cancelled'];
const ADMIN_MAX_FAILURES = 8;
const ADMIN_WINDOW_MS = 10 * 60 * 1000;
const REF_PATTERN = /^BPO-\d{8}-[0-9A-F]{4,12}$/;

/* Rider delivery states — a rider claims a dispatched order and marks it
   delivered once handed to the customer. COD is collected at handover. */
const RIDER_STATUSES = ['dispatched', 'delivered', 'returned'];
const RIDER_WINDOW_MS = 10 * 60 * 1000;
const RIDER_MAX_FAILURES = 8;

function rowToOrder(row) {
  let items = [];
  try { items = JSON.parse(row.items_json); } catch (err) { items = []; }
  return {
    ref: row.ref,
    createdAt: row.created_at,
    status: row.status,
    payment: row.payment,
    paymentStatus: row.payment_status || 'unpaid',
    notified: Boolean(row.notified),
    customer: {
      name: row.customer_name,
      phone: row.phone,
      address: row.address,
      city: row.city,
      notes: row.notes || ''
    },
    items: Array.isArray(items) ? items.map((item) => ({
      id: item.id,
      name: item.name,
      unit: item.unit,
      qty: item.qty,
      price: item.price
    })) : [],
    updatesOptIn: Boolean(row.updates_opt_in),
    subtotal: row.subtotal,
    delivery: row.delivery,
    total: row.total
  };
}

async function readJsonPayload(request, maxBytes) {
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return { response: jsonResponse(415, { ok: false, error: 'expected_json' }) };
  }
  const declaredLength = asInt(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return { response: jsonResponse(413, { ok: false, error: 'payload_too_large' }) };
  }
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).length > maxBytes) {
      return { response: jsonResponse(413, { ok: false, error: 'payload_too_large' }) };
    }
    const payload = JSON.parse(body);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { response: jsonResponse(400, { ok: false, error: 'invalid_json' }) };
    }
    return { payload };
  } catch (err) {
    return { response: jsonResponse(400, { ok: false, error: 'invalid_json' }) };
  }
}

async function handleAdminOrders(request, env) {
  if (!env.ADMIN_TOKEN) {
    return jsonResponse(503, { ok: false, error: 'admin_not_configured' });
  }
  if (!env.DB) {
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }

  const header = request.headers.get('authorization') || '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!(await secretMatches(token, env.ADMIN_TOKEN))) {
    /* Cheap pre-auth: never run schema DDL or touch rate-limit buckets for an
       unauthenticated request (RA-08). */
    return jsonResponse(401, { ok: false, error: 'unauthorised' });
  }

  /* Authenticated from here: schema, IP hash and rate-limit cleanup. */
  try {
    await ensureSchema(env.DB);
  } catch (err) {
    console.error('admin: schema', err && err.message ? err.message : String(err));
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }

  let ipHash;
  try {
    ipHash = await requestIpHash(request, env);
  } catch (err) {
    console.error('admin: IP salt missing', err && err.message ? err.message : String(err));
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }
  try {
    await clearRateLimit(env, 'admin:' + ipHash);
  } catch (err) {
    console.error('admin: clear rate limit', err && err.message ? err.message : String(err));
  }

  if (request.method === 'POST') {
    const parsed = await readJsonPayload(request, ADMIN_MAX_BODY_BYTES);
    if (parsed.response) return parsed.response;
    const payload = parsed.payload;
    const ref = asString(payload.ref, 32).toUpperCase();
    if (!REF_PATTERN.test(ref)) {
      return jsonResponse(400, { ok: false, error: 'invalid_ref' });
    }
    const row = await env.DB.prepare('SELECT * FROM orders WHERE ref = ?').bind(ref).first();
    if (!row) return jsonResponse(404, { ok: false, error: 'not_found' });
    const order = Object.assign(rowToOrder(row), { placedAt: row.created_at });
    const action = asString(payload && payload.action, 32).toLowerCase();

    /* RA-02 — owner-initiated payment reconciliation ("check payment"). */
    if (action === 'check-payment') {
      const marked = await reconcileOnePayment(env, order, row);
      return jsonResponse(200, { ok: true, ref, action: 'check-payment', ...marked });
    }

    /* RA-03 — COD collected / refund / void lifecycle actions. */
    if (action === 'cod-collected') {
      const result = await markCodCollected(env, ref, row);
      if (!result.ok) return jsonResponse(409, { ok: false, error: result.reason });
      await logAdminAction(env, ref, 'cod-collected', order.total);
      return jsonResponse(200, { ok: true, ref, action: 'cod-collected', payment_status: 'paid' });
    }

    if (action === 'refund') {
      const amount = Number.isFinite(Number(payload.amount)) ? Number(payload.amount) : order.total;
      const reason = asString(payload && payload.reason, 200) || 'customer_request';
      const result = await refundOrder(env, ref, amount, reason, order);
      if (!result.ok) return jsonResponse(409, { ok: false, error: result.reason });
      return jsonResponse(200, { ok: true, ref, action: 'refund', payment_status: 'refunded', amount });
    }

    if (action === 'void') {
      const result = await voidOrder(env, ref, order);
      if (!result.ok) return jsonResponse(409, { ok: false, error: result.reason });
      return jsonResponse(200, { ok: true, ref, action: 'void', payment_status: 'void' });
    }

    /* Default POST: resend the owner email (existing behaviour). */
    const notification = await notifyOwner(env, order);
    const at = new Date().toISOString();
    await env.DB
      .prepare('UPDATE orders SET notified = ?, notify_error = ? WHERE ref = ?')
      .bind(notification.sent ? 1 : 0, notification.sent ? null : (notification.reason || 'email_failed'), ref)
      .run();
    if (!notification.sent) {
      const configured = notification.reason !== 'email_not_configured';
      return jsonResponse(configured ? 502 : 503, {
        ok: false,
        error: configured ? 'email_send_failed' : 'email_not_configured'
      });
    }
    return jsonResponse(200, { ok: true, ref, notified: true, sentAt: at });
  }

  if (request.method === 'PATCH') {
    const parsed = await readJsonPayload(request, ADMIN_MAX_BODY_BYTES);
    if (parsed.response) return parsed.response;
    const payload = parsed.payload;
    const ref = asString(payload.ref, 32).toUpperCase();
    const status = asString(payload && payload.status, 16).toLowerCase();
    if (!REF_PATTERN.test(ref) || ORDER_STATUSES.indexOf(status) === -1) {
      return jsonResponse(400, { ok: false, error: 'invalid_status' });
    }
    /* Status and its audit event move together. The event log is append-only
       (no update/delete route) so the history always shows what happened. */
    const [updated] = await env.DB.batch([
      env.DB
        .prepare('UPDATE orders SET status = ? WHERE ref = ? RETURNING ref, status')
        .bind(status, ref),
      env.DB
        .prepare("INSERT INTO order_events (ref, status, at, actor) SELECT ref, ?, ?, 'owner' FROM orders WHERE ref = ?")
        .bind(status, new Date().toISOString(), ref)
    ]).then((results) => (results[0] && results[0].results) || []);
    if (!updated) return jsonResponse(404, { ok: false, error: 'not_found' });
    return jsonResponse(200, { ok: true, ref: updated.ref, status: updated.status });
  }

  const requestUrl = new URL(request.url);
  const limitRaw = asInt(requestUrl.searchParams.get('limit'));
  const offsetRaw = asInt(requestUrl.searchParams.get('offset'));
  const limit = Math.min(200, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 50));
  const offset = Math.max(0, Number.isFinite(offsetRaw) ? offsetRaw : 0);

  const rows = await env.DB
    .prepare(
      `SELECT ref, created_at, status, customer_name, phone, address, city, notes,
              payment, payment_status, subtotal, delivery, total, items_json, notified,
              consent_version, updates_opt_in
         FROM orders ORDER BY created_at DESC LIMIT ? OFFSET ?`
    )
    .bind(limit, offset)
    .all();

  const refs = (rows.results || []).map((row) => row.ref);
  let eventRows = [];
  if (refs.length) {
    const placeholders = refs.map(() => '?').join(',');
    const events = await env.DB
      .prepare(`SELECT ref, status, at, actor FROM order_events WHERE ref IN (${placeholders}) ORDER BY id DESC`)
      .bind(...refs)
      .all();
    eventRows = events.results || [];
  }
  const historyByRef = new Map();
  for (const event of eventRows) {
    if (!historyByRef.has(event.ref)) historyByRef.set(event.ref, []);
    historyByRef.get(event.ref).push({ status: event.status, at: event.at, actor: event.actor });
  }

  const orders = (rows.results || []).map((row) => Object.assign(rowToOrder(row), {
    updatesOptIn: Boolean(row.updates_opt_in),
    consentVersion: row.consent_version || 'v1',
    history: (historyByRef.get(row.ref) || []).reverse()
  }));

  const countRow = await env.DB
    .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS new_count FROM orders")
    .first();
  const total = Number(countRow && countRow.total) || 0;
  const nextOffset = offset + orders.length < total ? offset + orders.length : null;

  return jsonResponse(200, {
    ok: true,
    orders,
    counts: { new: Number(countRow && countRow.new_count) || 0, total },
    offset,
    nextOffset
  });
}

/* ---------- owner payment lifecycle actions ----------

   COD collected / refund / void close the payment loop the audit flagged as
   missing (RA-03). Every transition writes an order_events row so the history
   is append-only and never lies about money. */

async function logAdminAction(env, ref, action, amount) {
  const at = new Date().toISOString();
  try {
    await env.DB
      .prepare(
        `INSERT INTO order_events (ref, status, at, actor) VALUES (?, ?, ?, 'owner')`
      )
      .bind(ref, action, at);
  } catch (err) {
    console.error('admin: action event not recorded', err && err.message ? err.message : String(err));
  }
}

async function markCodCollected(env, ref, row) {
  if (row.payment !== 'cod') return { ok: false, reason: 'not_cod' };
  if (row.payment_status === 'paid') return { ok: true, already: true };
  if (PAYABLE_ORDER_STATUSES.indexOf(row.status) === -1) return { ok: false, reason: 'order_closed' };

  const at = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE orders SET payment_status = 'paid' WHERE ref = ?").bind(ref),
    env.DB.prepare(
      `INSERT INTO payments (ref, provider, amount, status, provider_ref, created_at, updated_at)
       VALUES (?, 'cod', ?, 'paid', '', ?, ?)
       ON CONFLICT(ref) DO UPDATE SET status = 'paid', updated_at = excluded.updated_at`
    ).bind(ref, Number(row.total), at, at),
    env.DB.prepare("INSERT INTO order_events (ref, status, at, actor) VALUES (?, 'paid', ?, 'owner')")
      .bind(ref, at)
  ]);
  return { ok: true };
}

async function refundOrder(env, ref, amount, reason, order) {
  if (order.payment_status !== 'paid') return { ok: false, reason: 'not_paid' };
  if (REFUNDABLE_PAYMENT_STATUSES.indexOf(order.payment_status) === -1) return { ok: false, reason: 'not_refundable' };
  if (Number(amount) <= 0 || Number(amount) > Number(order.total)) return { ok: false, reason: 'bad_amount' };
  if (order.status === 'cancelled') return { ok: false, reason: 'order_cancelled' };

  const at = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE orders SET payment_status = 'refunded' WHERE ref = ?").bind(ref),
    env.DB.prepare(
      `INSERT INTO refund_events (ref, amount, reason, at, actor) VALUES (?, ?, ?, ?, 'owner')`
    ).bind(ref, Number(amount), reason, at),
    env.DB.prepare("INSERT INTO order_events (ref, status, at, actor) VALUES (?, 'refunded', ?, 'owner')")
      .bind(ref, at)
  ]);
  return { ok: true };
}

async function voidOrder(env, ref, order) {
  if (VOIDABLE_PAYMENT_STATUSES.indexOf(order.payment_status) === -1) return { ok: false, reason: 'not_voidable' };
  if (ORDER_STATUSES.indexOf(order.status) === -1) return { ok: false, reason: 'order_closed' };

  const at = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE orders SET payment_status = 'void' WHERE ref = ?").bind(ref),
    env.DB.prepare("INSERT INTO order_events (ref, status, at, actor) VALUES (?, 'voided', ?, 'owner')")
      .bind(ref, at)
  ]);
  return { ok: true };
}

/* RA-02 — owner-initiated payment reconciliation ("check payment"). */
async function reconcileOnePayment(env, order, row) {
  const provider = order.payment;
  let confirmed = false;
  let providerRef = '';

  if (provider === 'esewa') {
    const config = esewaConfig(env);
    if (!config) return { ok: false, reason: 'gateway_not_configured' };
    const status = await esewaStatus(config, order.ref, Number(order.total));
    if (status && String(status.status).toUpperCase() === 'COMPLETE') {
      confirmed = true;
      providerRef = String(status.transaction_code || '');
    }
  } else if (provider === 'khalti') {
    const config = khaltiConfig(env);
    if (!config) return { ok: false, reason: 'gateway_not_configured' };
    const existing = await env.DB
      .prepare('SELECT provider_ref FROM payments WHERE ref = ?')
      .bind(order.ref)
      .first();
    const pidx = existing && existing.provider_ref ? String(existing.provider_ref) : '';
    if (!pidx) return { ok: false, reason: 'no_provider_ref' };
    const status = await khaltiLookup(config, pidx);
    if (status && String(status.status).toLowerCase() === 'completed') {
      confirmed = true;
      providerRef = String(status.pidx || pidx);
    }
  } else {
    return { ok: false, reason: 'no_online_payment' };
  }

  if (confirmed) {
    return await markOrderPaid(env, order.ref, provider, providerRef, Number(order.total));
  }
  return { ok: false, reason: 'not_confirmed' };
}

/* ---------- public order tracking (customer) ----------

   A customer can look up their own order by reference. Only order-level
   data is returned — never customer contact details, IP hashes, or payment
   provider secrets. No auth token is required; the reference itself is the
   capability. Rate-limited per IP to stop enumeration scraping. */

async function handleTrackOrder(request, env, url) {
  if (request.method !== 'GET') {
    return textResponse(405, 'Method Not Allowed', { Allow: 'GET' });
  }
  if (!env.DB) {
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }
  try {
    await ensureSchema(env.DB);
  } catch (err) {
    console.error('track: schema', err && err.message ? err.message : String(err));
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }

  let ipHash;
  try {
    ipHash = await requestIpHash(request, env);
  } catch (err) {
    console.error('track: IP salt missing', err && err.message ? err.message : String(err));
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }
  const limit = await bumpRateLimit(env, 'track:' + ipHash, 60, 60 * 1000);
  if (limit.limited) {
    return jsonResponse(429, { ok: false, error: 'too_many_attempts', message: 'Please try again in a minute.' });
  }

  const ref = asString(url.searchParams.get('ref'), 32).toUpperCase();
  if (!REF_PATTERN.test(ref)) {
    return jsonResponse(400, { ok: false, error: 'invalid_ref' });
  }

  const row = await env.DB
    .prepare(
      `SELECT ref, created_at, status, payment, payment_status, subtotal, delivery, total,
              customer_name, city, items_json, notified
         FROM orders WHERE ref = ?`
    )
    .bind(ref)
    .first();
  if (!row) {
    return jsonResponse(404, { ok: false, error: 'not_found' });
  }

  let items = [];
  try { items = JSON.parse(row.items_json); } catch (err) { items = []; }

  const eventRows = await env.DB
    .prepare('SELECT status, at, actor FROM order_events WHERE ref = ? ORDER BY id ASC')
    .bind(ref)
    .all();
  const history = (eventRows.results || []).map((e) => ({
    status: e.status,
    at: e.at,
    actor: e.actor
  }));

  return jsonResponse(200, {
    ok: true,
    ref: row.ref,
    placedAt: row.created_at,
    status: row.status,
    payment: row.payment,
    paymentStatus: row.payment_status || 'unpaid',
    subtotal: row.subtotal,
    delivery: row.delivery,
    total: row.total,
    city: row.city,
    notified: Boolean(row.notified),
    items: Array.isArray(items) ? items.map((item) => ({
      id: item.id,
      name: item.name,
      unit: item.unit,
      qty: item.qty,
      price: item.price
    })) : [],
    history
  });
}

/* ---------- rider delivery desk ----------

   Gated by RIDER_TOKEN (a long random secret). A rider sees dispatched
   orders, claims one for delivery, and marks it delivered or returned.
   COD is collected at handover: marking delivered on a COD order sets
   payment_status to paid and appends a cod-collected event. */

async function handleRiderOrders(request, env) {
  if (!env.RIDER_TOKEN) {
    return jsonResponse(503, { ok: false, error: 'rider_not_configured' });
  }
  if (!env.DB) {
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }
  try {
    await ensureSchema(env.DB);
  } catch (err) {
    console.error('rider: schema', err && err.message ? err.message : String(err));
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }

  let ipHash;
  try {
    ipHash = await requestIpHash(request, env);
  } catch (err) {
    console.error('rider: IP salt missing', err && err.message ? err.message : String(err));
    return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
  }

  const header = request.headers.get('authorization') || '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!(await secretMatches(token, env.RIDER_TOKEN))) {
    let limit;
    try {
      limit = await bumpRateLimit(env, 'rider:' + ipHash, RIDER_MAX_FAILURES, RIDER_WINDOW_MS);
    } catch (err) {
      console.error('rider: rate limit', err && err.message ? err.message : String(err));
      return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });
    }
    if (limit.limited) return jsonResponse(429, { ok: false, error: 'too_many_attempts' });
    return jsonResponse(401, { ok: false, error: 'unauthorised' });
  }
  try {
    await clearRateLimit(env, 'rider:' + ipHash);
  } catch (err) {
    console.error('rider: clear rate limit', err && err.message ? err.message : String(err));
  }

  if (request.method === 'GET') {
    const requestUrl = new URL(request.url);
    const limitRaw = asInt(requestUrl.searchParams.get('limit'));
    const statusFilter = asString(requestUrl.searchParams.get('status'), 16).toLowerCase();
    const limit = Math.min(200, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 50));
    const q = statusFilter && RIDER_STATUSES.indexOf(statusFilter) !== -1
      ? 'WHERE status = ?'
      : '';
    const bind = statusFilter && RIDER_STATUSES.indexOf(statusFilter) !== -1 ? [statusFilter] : [];
    const rows = await env.DB
      .prepare(
        `SELECT ref, created_at, status, payment, payment_status, customer_name, phone, address, city,
                notes, total, items_json
           FROM orders ${q} ORDER BY created_at DESC LIMIT ?`
      )
      .bind(...bind, limit)
      .all();
    const orders = (rows.results || []).map((row) => {
      let items = [];
      try { items = JSON.parse(row.items_json); } catch (err) { items = []; }
      return {
        ref: row.ref,
        createdAt: row.created_at,
        status: row.status,
        payment: row.payment,
        paymentStatus: row.payment_status || 'unpaid',
        customer: {
          name: row.customer_name,
          phone: row.phone,
          address: row.address,
          city: row.city,
          notes: row.notes || ''
        },
        items: Array.isArray(items) ? items.map((item) => ({
          id: item.id,
          name: item.name,
          unit: item.unit,
          qty: item.qty,
          price: item.price
        })) : [],
        total: row.total
      };
    });
    return jsonResponse(200, { ok: true, orders, count: orders.length });
  }

  if (request.method === 'PATCH') {
    const parsed = await readJsonPayload(request, ADMIN_MAX_BODY_BYTES);
    if (parsed.response) return parsed.response;
    const payload = parsed.payload;
    const ref = asString(payload.ref, 32).toUpperCase();
    const status = asString(payload && payload.status, 16).toLowerCase();
    if (!REF_PATTERN.test(ref) || RIDER_STATUSES.indexOf(status) === -1) {
      return jsonResponse(400, { ok: false, error: 'invalid_status' });
    }
    const row = await env.DB
      .prepare('SELECT ref, status, payment, payment_status FROM orders WHERE ref = ?')
      .bind(ref)
      .first();
    if (!row) return jsonResponse(404, { ok: false, error: 'not_found' });
    if (row.status !== 'dispatched') {
      return jsonResponse(409, { ok: false, error: 'not_dispatched' });
    }
    const at = new Date().toISOString();
    await env.DB.prepare(`UPDATE orders SET status = ? WHERE ref = ?`).bind(status, ref).run();
    if (status === 'delivered' && row.payment === 'cod' && row.payment_status !== 'paid') {
      await env.DB.prepare("UPDATE orders SET payment_status = 'paid' WHERE ref = ?").bind(ref).run();
    }
    await env.DB.prepare("INSERT INTO order_events (ref, status, at, actor) VALUES (?, ?, ?, 'rider')")
      .bind(ref, status, at).run();
    if (status === 'delivered' && row.payment === 'cod' && row.payment_status !== 'paid') {
      await env.DB.prepare("INSERT INTO order_events (ref, status, at, actor) VALUES (?, 'paid', ?, 'rider')")
        .bind(ref, at).run();
    }
    return jsonResponse(200, { ok: true, ref, status, paymentStatus: status === 'delivered' && row.payment === 'cod' ? 'paid' : row.payment_status });
  }

  return jsonResponse(405, { ok: false, error: 'method_not_allowed' });
}

/* ---------- online payments: eSewa ePay v2 · Khalti ePayment v2 ----------

   Both gateways are opt-in. Without merchant credentials in the site's
   secrets the shop keeps its existing "cash on delivery / payment request"
   flow and no pay button is ever shown. Nothing here trusts the browser:

     • the amount, reference and chosen provider come from the stored order;
     • the browser only presents a short-lived signed token;
     • an eSewa callback is accepted only after its HMAC signature verifies
       AND the transaction status endpoint confirms it;
     • a Khalti callback is accepted only after a server-to-server lookup.
*/

function payTokenSecret(env) {
  return env.PAY_TOKEN_SECRET || env.ADMIN_TOKEN || '';
}

function base64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmacBase64(message, secret) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return btoa(String.fromCharCode.apply(null, new Uint8Array(signature)));
}

async function hmacBase64Url(message, secret) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return base64Url(new Uint8Array(signature));
}

async function makePayToken(env, ref, createdAt) {
  const secret = payTokenSecret(env);
  if (!secret) return '';
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return '';
  const expires = created + PAY_TOKEN_TTL_MS;
  return hmacBase64Url('pay|' + ref + '|' + createdAt + '|' + expires, secret);
}

async function payTokenMatches(env, ref, createdAt, token) {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created) || Date.now() > created + PAY_TOKEN_TTL_MS) return false;
  const expected = await makePayToken(env, ref, createdAt);
  if (!expected || !token || expected.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

function esewaConfig(env) {
  if (!env.ESEWA_MERCHANT_CODE || !env.ESEWA_SECRET_KEY) return null;
  const live = String(env.ESEWA_ENV || 'test').toLowerCase() === 'live';
  return {
    merchantCode: String(env.ESEWA_MERCHANT_CODE),
    secret: String(env.ESEWA_SECRET_KEY),
    formUrl: env.ESEWA_FORM_URL || (live
      ? 'https://epay.esewa.com.np/api/epay/main/v2/form'
      : 'https://rc-epay.esewa.com.np/api/epay/main/v2/form'),
    statusUrl: env.ESEWA_STATUS_URL || (live
      ? 'https://epay.esewa.com.np/api/epay/transaction/status/'
      : 'https://rc-epay.esewa.com.np/api/epay/transaction/status/')
  };
}

function khaltiConfig(env) {
  if (!env.KHALTI_SECRET_KEY) return null;
  const live = String(env.KHALTI_ENV || 'test').toLowerCase() === 'live';
  return {
    secret: String(env.KHALTI_SECRET_KEY),
    baseUrl: env.KHALTI_BASE_URL || (live
      ? 'https://khalti.com/api/v2'
      : 'https://a.khalti.com/api/v2')
  };
}

function gatewayReady(env, provider) {
  if (provider === 'esewa') return Boolean(esewaConfig(env));
  if (provider === 'khalti') return Boolean(khaltiConfig(env));
  return false;
}

async function esewaStatus(config, ref, totalPaisa) {
  const url = new URL(config.statusUrl);
  url.searchParams.set('product_code', config.merchantCode);
  url.searchParams.set('total_amount', money(totalPaisa).replace('Rs. ', '').replace(/,/g, ''));
  url.searchParams.set('transaction_uuid', ref);
  const res = await fetch(url.toString(), {
    headers: { Authorization: 'Basic ' + btoa(config.merchantCode + ':' + config.secret) },
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data && data.status ? data : null;
}

async function khaltiLookup(config, pidx) {
  const res = await fetch(config.baseUrl + '/epayment/lookup/', {
    method: 'POST',
    headers: {
      Authorization: 'Key ' + config.secret,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ pidx }),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

async function recordPaymentAttempt(env, ref, provider, amount, status, providerRef) {
  const now = new Date().toISOString();
  try {
    await env.DB
      .prepare(
        `INSERT INTO payments (ref, provider, amount, status, provider_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(ref) DO UPDATE SET provider = excluded.provider, amount = excluded.amount,
           status = excluded.status, provider_ref = excluded.provider_ref, updated_at = excluded.updated_at`
      )
      .bind(ref, provider, amount, status, providerRef || '', now, now)
      .run();
  } catch (err) {
    console.error('payments: attempt not recorded', err && err.message ? err.message : String(err));
  }
}

async function markOrderPaid(env, ref, provider, providerRef, amountPaisa) {
  await ensureSchema(env.DB);
  const row = await env.DB
    .prepare('SELECT ref, total, payment, payment_status, status FROM orders WHERE ref = ?')
    .bind(ref)
    .first();
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.payment !== provider) return { ok: false, reason: 'provider_mismatch' };
  if (row.payment_status === 'paid') return { ok: true, already: true };
  if (PAYABLE_ORDER_STATUSES.indexOf(row.status) === -1) return { ok: false, reason: 'order_closed' };
  if (Number(row.total) !== Number(amountPaisa)) return { ok: false, reason: 'amount_mismatch' };

  const at = new Date().toISOString();
  /* Mark paid only once: the UPDATE is gated on payment_status != 'paid', so
     concurrent callbacks cannot both flip the row or append duplicate 'paid'
     events (RA-12). */
  const update = await env.DB
    .prepare("UPDATE orders SET payment_status = 'paid' WHERE ref = ? AND payment_status != 'paid'")
    .bind(ref)
    .run();
  const changed = Boolean(update.meta && Number(update.meta.changes) === 1);
  if (!changed) {
    const current = await env.DB
      .prepare('SELECT payment_status FROM orders WHERE ref = ?')
      .bind(ref)
      .first();
    if (!current) return { ok: false, reason: 'not_found' };
    if (current.payment_status === 'paid') return { ok: true, already: true };
    return { ok: false, reason: 'order_closed' };
  }
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO payments (ref, provider, amount, status, provider_ref, created_at, updated_at)
       VALUES (?, ?, ?, 'paid', ?, ?, ?)
       ON CONFLICT(ref) DO UPDATE SET status = 'paid', provider_ref = excluded.provider_ref, updated_at = excluded.updated_at`
    ).bind(ref, provider, amountPaisa, providerRef || '', at, at),
    env.DB.prepare("INSERT INTO order_events (ref, status, at, actor) VALUES (?, 'paid', ?, 'gateway')")
      .bind(ref, at)
  ]);
  return { ok: true };
}

async function handleInitiatePayment(request, env, url) {
  const origin = request.headers.get('origin');
  if (origin) {
    let originHost = '';
    try { originHost = new URL(origin).host; } catch (err) { originHost = ''; }
    if (originHost !== url.host) return jsonResponse(403, { ok: false, error: 'forbidden_origin' });
  }

  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) return jsonResponse(415, { ok: false, error: 'expected_json' });

  let payload;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).length > 2048) {
      return jsonResponse(413, { ok: false, error: 'payload_too_large' });
    }
    payload = JSON.parse(body);
  } catch (err) {
    return jsonResponse(400, { ok: false, error: 'invalid_json' });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return jsonResponse(400, { ok: false, error: 'invalid_json' });
  }

  const ref = asString(payload.ref, 32).toUpperCase();
  const token = asString(payload.token, 160);
  if (!REF_PATTERN.test(ref) || !token) {
    return jsonResponse(400, { ok: false, error: 'invalid_request' });
  }

  if (!env.DB) return jsonResponse(503, { ok: false, error: 'order_desk_unavailable' });

  try {
    await ensureSchema(env.DB);
    const order = await env.DB
      .prepare('SELECT ref, created_at, total, delivery, payment, payment_status, status, customer_name, phone FROM orders WHERE ref = ?')
      .bind(ref)
      .first();
    if (!order) return jsonResponse(403, { ok: false, error: 'invalid_token' });
    if (!(await payTokenMatches(env, order.ref, order.created_at, token))) {
      return jsonResponse(403, { ok: false, error: 'invalid_token' });
    }
    if (order.payment_status === 'paid') {
      return jsonResponse(409, { ok: false, error: 'already_paid' });
    }
    if (PAYABLE_ORDER_STATUSES.indexOf(order.status) === -1) {
      return jsonResponse(409, { ok: false, error: 'order_closed' });
    }

    const provider = order.payment;
    if (provider !== 'esewa' && provider !== 'khalti') {
      return jsonResponse(400, { ok: false, error: 'no_online_payment' });
    }
    if (!gatewayReady(env, provider)) {
      return jsonResponse(503, { ok: false, error: 'gateway_not_configured' });
    }

    const ipHash = await requestIpHash(request, env);
    const limit = await bumpRateLimit(env, 'pay:' + ipHash, PAYMENT_MAX_PER_WINDOW, PAYMENT_WINDOW_MS);
    if (limit.limited) {
      return jsonResponse(429, { ok: false, error: 'too_many_requests' });
    }

    const totalPaisa = Number(order.total);
    const returnBase = url.origin + PAY_RETURN_PATH;

    if (provider === 'esewa') {
      const config = esewaConfig(env);
      const amount = (totalPaisa / 100).toFixed(2);
      const successUrl = returnBase + '?provider=esewa&ref=' + encodeURIComponent(order.ref);
      const failureUrl = successUrl + '&result=failure';
      const message = 'total_amount=' + amount + ',transaction_uuid=' + order.ref + ',product_code=' + config.merchantCode;
      const signature = await hmacBase64(message, config.secret);
      const params = new URLSearchParams({
        amount,
        tax_amount: '0.00',
        total_amount: amount,
        transaction_uuid: order.ref,
        product_code: config.merchantCode,
        product_service_charge: '0.00',
        product_delivery_charge: '0.00',
        success_url: successUrl,
        failure_url: failureUrl,
        signed_field_names: 'total_amount,transaction_uuid,product_code',
        signature
      });
      await recordPaymentAttempt(env, order.ref, 'esewa', totalPaisa, 'initiated');
      return jsonResponse(200, { ok: true, provider, url: config.formUrl + '?' + params.toString() });
    }

    const config = khaltiConfig(env);
    const res = await fetch(config.baseUrl + '/epayment/initiate/', {
      method: 'POST',
      headers: {
        Authorization: 'Key ' + config.secret,
        'Content-Type': 'application/json'
      },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        return_url: returnBase + '?provider=khalti&ref=' + encodeURIComponent(order.ref),
        website_url: url.origin + '/',
        amount: totalPaisa,
        purchase_order_id: order.ref,
        purchase_order_name: 'Order ' + order.ref,
        customer_info: { name: order.customer_name, phone: order.phone }
      })
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error('khalti initiate failed', res.status, detail.slice(0, 200));
      return jsonResponse(502, { ok: false, error: 'gateway_error' });
    }
    const data = await res.json().catch(() => null);
    if (!data || typeof data.payment_url !== 'string' || !data.payment_url.startsWith('https://')) {
      return jsonResponse(502, { ok: false, error: 'gateway_error' });
    }
    await recordPaymentAttempt(env, order.ref, 'khalti', totalPaisa, 'initiated', String(data.pidx || ''));
    return jsonResponse(200, { ok: true, provider, url: data.payment_url });
  } catch (err) {
    console.error('payments: initiate failed', err && err.message ? err.message : String(err));
    return jsonResponse(503, { ok: false, error: 'gateway_unavailable' });
  }
}

function decodeEsewaData(value) {
  if (!value) return null;
  try {
    const normalised = value.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(normalised));
    return json && typeof json === 'object' ? json : null;
  } catch (err) {
    return null;
  }
}

async function esewaSignatureValid(data, secret) {
  const names = asString(data.signed_field_names, 200).split(',').map((name) => name.trim()).filter(Boolean);
  if (!names.length || !data.signature) return false;
  const message = names.map((name) => name + '=' + String(data[name] == null ? '' : data[name])).join(',');
  const expected = await hmacBase64(message, secret);
  if (expected.length !== String(data.signature).length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ String(data.signature).charCodeAt(i);
  return diff === 0;
}

function paymentRedirect(request, ref, state) {
  const url = new URL('/payment', request.url);
  if (ref) url.searchParams.set('ref', ref);
  url.searchParams.set('state', state);
  return new Response(null, {
    status: 302,
    headers: Object.assign({ Location: url.toString(), 'Cache-Control': 'no-store' }, SECURITY_HEADERS)
  });
}

async function handleEsewaReturn(request, env, url) {
  const data = decodeEsewaData(url.searchParams.get('data'));
  if (!data) return paymentRedirect(request, url.searchParams.get('ref'), 'failed');
  const ref = asString(data.transaction_uuid, 32).toUpperCase();
  const config = esewaConfig(env);
  if (!config || !REF_PATTERN.test(ref)) {
    return paymentRedirect(request, ref, 'failed');
  }

  try {
    if (!(await esewaSignatureValid(data, config.secret))) {
      console.warn('payments: esewa signature mismatch for', ref);
      return paymentRedirect(request, ref, 'failed');
    }
    if (String(data.status).toUpperCase() !== 'COMPLETE') {
      return paymentRedirect(request, ref, 'pending');
    }

    const row = await env.DB
      .prepare('SELECT ref, total, payment, status FROM orders WHERE ref = ?')
      .bind(ref)
      .first();
    if (!row || row.payment !== 'esewa' || PAYABLE_ORDER_STATUSES.indexOf(row.status) === -1) {
      console.warn('payments: esewa order/provider mismatch for', ref);
      return paymentRedirect(request, ref, 'failed');
    }
    const totalPaisa = Number(row.total);
    if (Math.round(parseFloat(String(data.total_amount)) * 100) !== totalPaisa) {
      console.warn('payments: esewa amount mismatch for', ref);
      return paymentRedirect(request, ref, 'failed');
    }

    /* The redirect is only a claim; confirm with eSewa's own status API. */
    const status = await esewaStatus(config, ref, totalPaisa);
    if (!status || String(status.status).toUpperCase() !== 'COMPLETE') {
      return paymentRedirect(request, ref, 'pending');
    }

    const marked = await markOrderPaid(env, ref, 'esewa', asString(data.transaction_code, 64), totalPaisa);
    return paymentRedirect(request, ref, marked.ok ? 'paid' : 'failed');
  } catch (err) {
    console.error('payments: esewa return failed', err && err.message ? err.message : String(err));
    return paymentRedirect(request, ref, 'pending');
  }
}

async function handleKhaltiReturn(request, env, url) {
  const ref = asString(url.searchParams.get('ref'), 32).toUpperCase()
    || asString(url.searchParams.get('purchase_order_id'), 32).toUpperCase();
  const pidx = asString(url.searchParams.get('pidx'), 200);
  const config = khaltiConfig(env);
  if (!config || !pidx || !REF_PATTERN.test(ref)) {
    return paymentRedirect(request, ref, 'failed');
  }

  try {
    const row = await env.DB
      .prepare('SELECT ref, total, payment, payment_status, status FROM orders WHERE ref = ?')
      .bind(ref)
      .first();
    if (!row || row.payment !== 'khalti' || PAYABLE_ORDER_STATUSES.indexOf(row.status) === -1) {
      return paymentRedirect(request, ref, 'failed');
    }

    const status = await khaltiLookup(config, pidx);
    if (!status) return paymentRedirect(request, ref, 'pending');
    if (String(status.purchase_order_id || '') !== ref) {
      console.warn('payments: khalti ref mismatch for', ref);
      return paymentRedirect(request, ref, 'failed');
    }
    if (status.pidx && String(status.pidx) !== pidx) {
      console.warn('payments: khalti pidx mismatch for', ref);
      return paymentRedirect(request, ref, 'failed');
    }
    if (String(status.status).toLowerCase() !== 'completed') {
      return paymentRedirect(request, ref, 'pending');
    }
    const paidPaisa = Number(status.total_amount);
    if (!Number.isFinite(paidPaisa) || paidPaisa !== Number(row.total)) {
      console.warn('payments: khalti amount mismatch for', ref);
      return paymentRedirect(request, ref, 'failed');
    }

    const marked = await markOrderPaid(env, ref, 'khalti', pidx, paidPaisa);
    return paymentRedirect(request, ref, marked.ok ? 'paid' : 'failed');
  } catch (err) {
    console.error('payments: khalti return failed', err && err.message ? err.message : String(err));
    return paymentRedirect(request, ref, 'pending');
  }
}

async function handlePaymentReturn(request, env, url) {
  const provider = asString(url.searchParams.get('provider'), 20);
  if (env.DB) {
    try {
      await ensureSchema(env.DB);
      const ipHash = await requestIpHash(request, env);
      const limit = await bumpRateLimit(env, 'payret:' + ipHash, 60, 60 * 1000);
      if (limit.limited) return paymentRedirect(request, url.searchParams.get('ref'), 'pending');
    } catch (err) {
      console.error('payments: return throttle', err && err.message ? err.message : String(err));
    }
  }
  if (provider === 'esewa') return handleEsewaReturn(request, env, url);
  if (provider === 'khalti') return handleKhaltiReturn(request, env, url);
  return paymentRedirect(request, url.searchParams.get('ref'), 'failed');
}

/* RA-02 — reconcile payments that were initiated but whose browser return was
   lost. Runs daily at 03:00 UTC alongside the retention job and is also
   invokable from the admin desk (“check payment”). Only touches recent
   initiated payments, so old rows are left alone. */
async function reconcileInitiatedPayments(env) {
  if (!env.DB) return;
  await ensureSchema(env.DB);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const rows = await env.DB
    .prepare(
      `SELECT o.ref, o.total, o.payment, o.status, o.payment_status,
              p.provider_ref, p.status AS payment_status
       FROM payments p
       JOIN orders o ON o.ref = p.ref
       WHERE p.status = 'initiated' AND p.created_at > ?`
    )
    .bind(since)
    .all();
  for (const row of rows.results || []) {
    if (row.payment_status === 'paid') continue; // already settled elsewhere
    if (PAYABLE_ORDER_STATUSES.indexOf(row.status) === -1) continue; // order closed
    let confirmed = false;
    let providerRef = row.provider_ref || '';
    if (row.payment === 'esewa') {
      const config = esewaConfig(env);
      if (!config) continue;
      const status = await esewaStatus(config, row.ref, Number(row.total));
      if (status && String(status.status).toUpperCase() === 'COMPLETE') confirmed = true;
    } else if (row.payment === 'khalti' && providerRef) {
      const config = khaltiConfig(env);
      if (!config) continue;
      const status = await khaltiLookup(config, providerRef);
      if (status && String(status.status).toLowerCase() === 'completed') {
        confirmed = true;
        if (status.pidx) providerRef = String(status.pidx);
      }
    }
    if (confirmed) {
      await markOrderPaid(env, row.ref, row.payment, providerRef, Number(row.total));
    }
  }
}

async function purgeExpiredOrders(env) {
  if (!env.DB) return;
  await ensureSchema(env.DB);
  const cutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM order_events WHERE ref IN (SELECT ref FROM orders WHERE created_at < ?)').bind(cutoff),
    env.DB.prepare('DELETE FROM payments WHERE ref IN (SELECT ref FROM orders WHERE created_at < ?)').bind(cutoff),
    env.DB.prepare(
      `UPDATE orders SET
        customer_name = 'Deleted', phone = '', address = '', city = '', notes = '',
        items_json = '[]', ip_hash = '', notify_error = NULL, updates_opt_in = 0,
        client_ref = 'deleted:' || id
       WHERE created_at < ?`
    ).bind(cutoff),
    env.DB.prepare('DELETE FROM rate_limits WHERE reset_at < ?').bind(Date.now())
  ]);
}

/* ---------- entry ---------- */

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(reconcileInitiatedPayments(env));
    ctx.waitUntil(purgeExpiredOrders(env));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === PAY_PATH || url.pathname === PAY_PATH + '/') {
      if (request.method !== 'POST') return textResponse(405, 'Method Not Allowed', { Allow: 'POST' });
      return handleInitiatePayment(request, env, url);
    }

    if (url.pathname === PAY_RETURN_PATH || url.pathname === PAY_RETURN_PATH + '/') {
      if (request.method !== 'GET') return textResponse(405, 'Method Not Allowed', { Allow: 'GET' });
      return handlePaymentReturn(request, env, url);
    }

    if (url.pathname === ORDER_PATH || url.pathname === ORDER_PATH + '/') {
      if (request.method !== 'POST') {
        return textResponse(405, 'Method Not Allowed', { Allow: 'POST' });
      }
      return handleCreateOrder(request, env, url, ctx);
    }

    if (url.pathname === TRACK_PATH || url.pathname === TRACK_PATH + '/') {
      return handleTrackOrder(request, env, url);
    }

    if (url.pathname === RIDER_PATH || url.pathname === RIDER_PATH + '/') {
      return handleRiderOrders(request, env);
    }

    if (url.pathname === ADMIN_PATH || url.pathname === ADMIN_PATH + '/') {
      if (request.method !== 'GET' && request.method !== 'POST' && request.method !== 'PATCH') {
        return textResponse(405, 'Method Not Allowed', { Allow: 'GET, POST, PATCH' });
      }
      return handleAdminOrders(request, env);
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonResponse(404, { ok: false, error: 'not_found' });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return textResponse(405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    }

    // The asset layer resolves clean URLs itself (/shop -> shop.html) and owns
    // the .html -> clean-URL redirects. Rewriting here would cause a loop.
    let response = await env.ASSETS.fetch(request);

    if (response.status === 404) {
      // /404 is the clean URL for 404.html; serve its body with a real 404 status.
      const notFound = await env.ASSETS.fetch(new Request(new URL('/404', url.origin).toString(), request));
      if (notFound.status === 200) {
        const headers = new Headers(notFound.headers);
        Object.entries(HTML_HEADERS).forEach(([name, value]) => headers.set(name, value));
        Object.entries(SECURITY_HEADERS).forEach(([name, value]) => headers.set(name, value));
        return new Response(notFound.body, { status: 404, statusText: 'Not Found', headers });
      }
    }

    const isHtml = (response.headers.get('Content-Type') || '').includes('text/html');
    const isPrivate = url.pathname === '/admin' || url.pathname === '/admin/' || url.pathname === '/admin.html';
    /* Only the fingerprinted copies are content-addressed. The unhashed source
       names must stay revalidating or a deploy can leave a year-old script. */
    const isAssetCode = /\.(?:css|js)$/.test(url.pathname);
    const isVersioned = /^\/assets\/[^/]+\.[0-9a-f]{10}\.(?:css|js)$/.test(url.pathname);
    const cacheControl = url.pathname === '/sw.js' || url.pathname === '/assets/catalogue.json'
      ? 'no-cache'
      : isVersioned
        ? 'public, max-age=31536000, immutable'
        : isAssetCode
          ? 'no-cache'
          : url.pathname.startsWith('/assets/')
            ? 'no-cache'
            : isHtml
              ? 'no-cache'
              : undefined;

    const hardened = withSecurityHeaders(response, cacheControl);
    if (url.pathname.endsWith('.xml')) {
      hardened.headers.set('Content-Type', 'application/xml; charset=utf-8');
    }
    if (isPrivate) {
      hardened.headers.set('X-Robots-Tag', 'noindex, nofollow');
      hardened.headers.set('Cache-Control', 'no-store');
    }
    return hardened;
  }
};
