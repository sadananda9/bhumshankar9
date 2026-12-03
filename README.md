# Bhumshankar Pahadi Organik

A storefront and order desk for a small Nepali organic grocer. Static pages, one
edge worker, one SQL database. No framework, no build step for the site itself.

* Live preview: https://bhumshankar-pahadi-organik-fogio6-preview.freebuff.site
* Production: https://bhumshankar-pahadi-organik-fogio6.freebuff.site

## What is in the box

```
public/                 the whole storefront (HTML, CSS, JS, images)
  assets/catalogue.json products and delivery rules — the single source of truth
  assets/data.js        generated from catalogue.json for the browser
  assets/app.js         cart, catalogue rendering, checkout, showcase motion
  assets/admin.js       order desk client
  assets/img/           originals plus generated WebP derivatives
  admin.html            owner order desk (noindex, no-store)
  rider.html            rider delivery desk (noindex, no-store)
  track.html            customer order lookup by reference (noindex, no-store)
  sitemap.xml           static indexable pages
worker.js               static serving + POST /api/orders + GET /api/track +
                        /api/rider/orders + /api/admin/orders + payments
manifest.json           deployment manifest
scripts/build-catalogue.mjs   regenerate data.js from catalogue.json
scripts/build-images.mjs      regenerate the WebP ladder
scripts/build-assets.mjs      fingerprint CSS/JS filenames and rewrite the HTML
scripts/test-api.mjs          end-to-end checks
wrangler.local.jsonc    local dev config (local D1, test desk password)
audit/                  audit report, harness, POCs and regression checks
```

## Running it locally

```bash
npm install
npm run build        # catalogue data + image derivatives
npm run dev          # wrangler dev on http://127.0.0.1:8788

# in a second terminal
npm test             # 55 checks against the local worker

# where workerd cannot run, use the Node harness instead
node audit/harness/server.mjs 8788
npm test
node audit/poc/regression.mjs
```

`npm test` creates a handful of orders in the local database; delete
`.wrangler/state` to start clean.

## Deploying

The site is deployed as a prebuilt worker: `worker.js` plus `public/` as static
assets, with a D1 database bound as `DB`.

```bash
# after changing anything in public/ or worker.js
wrangler deploy --config <deploy config with your D1 binding>
```

After editing `styles.css`, `app.js`, `data.js` or `admin.js`, run
`npm run build:assets`. It writes `name.<hash>.css|js` and rewrites every HTML
reference, so the one-year immutable cache can never serve a stale file. A
query string is deliberately not used: some caches key on the path alone.

## Secrets the worker reads

| Name | Purpose |
| --- | --- |
| `RESEND_API_KEY` | sends the owner an email for every order |
| `ORDER_NOTIFY_EMAIL` | where those emails go (comma-separated for several) |
| `ORDER_FROM_EMAIL` | sender, e.g. `Bhumshankar Orders <orders@yourdomain.com>` |
| `ADMIN_TOKEN` | password for `/admin`; set a long random value |
| `ORDER_IP_SALT` | **required** salt for hashing customer IPs in the database |
| `PAY_TOKEN_SECRET` | optional HMAC key for 30-minute payment tokens (falls back to `ADMIN_TOKEN`) |
| `RIDER_TOKEN` | password for `/api/rider/orders` rider desk; set a long random value |

None of these belong in the repository.

## How an order actually works

1. The browser posts only product ids and quantities. Prices, delivery fee and
   totals are recomputed on the server from `catalogue.json`; anything the
   browser claims about price is ignored.
2. The order is written to D1 first, then the owner is emailed. A mail outage
   never loses an order — the response reports `notified: false`.
3. Retries are safe: each submission carries a `clientRef`, and a repeat returns
   the original order instead of creating a second one.
4. Rate limits: 20 orders per hour per IP, 5 per hour per phone number.
5. The owner can see and move orders at `/admin` (needs `ADMIN_TOKEN`), load
   older pages, resend a failed order email, and see payment status/history.
6. A scheduled job (cron `0 3 * * *`) anonymises order records older than 12
   months. Keep the same `triggers` entry in the deploy config.
7. Customers can track an order at `/track?ref=BPO-…` (public lookup by
   reference, rate-limited per IP).
8. Riders can claim dispatched orders at `/rider` (needs `RIDER_TOKEN`),
   marking them delivered — which collects COD and sets `payment_status` to
   paid — or returned.

## Notes for whoever maintains this

* `public/assets/data.js` is generated. Edit `catalogue.json`, then run
  `npm run build:catalogue`.
* The homepage turntable only animates while it is on screen and the tab is
  visible, and it falls back to a static grid on 2G/3G, data-saver or reduced
  motion. Do not remove that guard — it is the difference between smooth and
  janky on a budget phone.
* Payment is cash on delivery, a manual eSewa/Khalti request after a
  confirmation call, or optional online checkout when merchant credentials are
  configured.
* `ORDER_IP_SALT` is required in production. Without it the worker refuses
  order/admin traffic rather than storing weakly hashed IPs.
* The security policy forbids inline scripts and styles. Set CSS custom
  properties through the CSSOM (`el.style.setProperty(...)`), never through
  `style="..."` attributes.

## Online payments (optional)

Cash on delivery and the manual eSewa/Khalti request flow work with no
configuration. Real gateway checkout switches on only when merchant
credentials are present, and both gateways are verified server-side.

| Secret | Purpose |
| --- | --- |
| `ESEWA_MERCHANT_CODE` | eSewa ePay v2 product code (e.g. EPAYTEST in sandbox) |
| `ESEWA_SECRET_KEY` | eSewa HMAC secret used to sign and verify |
| `ESEWA_ENV` | `test` (default) or `live` |
| `KHALTI_SECRET_KEY` | Khalti ePayment v2 secret key |
| `KHALTI_ENV` | `test` (default) or `live` |
| `ADMIN_TOKEN` | Order desk password, and the fallback pay-token key |

Flow: the order is stored first, the browser receives a signed token valid for
30 minutes, `POST /api/payments/initiate` re-reads the amount from the database,
then eSewa/Khalti sends the customer back to `/api/payments/return`. That
return is accepted only after its signature verifies and the provider's own
status endpoint confirms the transaction; only then is the order marked paid.
Amounts and references always come from the stored order, never the browser.
