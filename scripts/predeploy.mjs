#!/usr/bin/env node
/*
 * Pre-deploy assertion for Bhumshankar Pahadi Organik production.
 *
 *   node scripts/predeploy.mjs [wrangler config]
 *
 * Rejects deploys that would ship the local test token, missing production
 * secrets, or no cron. Exits non-zero on any failure so it can gate a release.
 * Run before `wrangler deploy --config wrangler.production.jsonc`.
 */

import fs from 'node:fs';
import path from 'node:path';

const CONFIG = process.argv[2] || 'wrangler.production.jsonc';
const failures = [];

function fail(message) {
  failures.push(message);
  console.log('  FAIL ' + message);
}
function ok(message) {
  console.log('  ok   ' + message);
}

console.log('\npre-deploy checks against ' + CONFIG + '\n');

if (!fs.existsSync(CONFIG)) {
  fail(CONFIG + ' does not exist. Copy wrangler.production.example.jsonc and fill in production values.');
  console.log('\n' + failures.length + ' failed\n');
  process.exit(1);
}

let config;
try {
  // Strip // comments so JSONC parses as JSON.
  const text = fs.readFileSync(CONFIG, 'utf8').replace(/\/\/[^\n]*/g, '');
  config = JSON.parse(text);
} catch (err) {
  fail(CONFIG + ' is not valid JSONC: ' + err.message);
  console.log('\n1 failed\n');
  process.exit(1);
}

/* ---------- D1 binding ---------- */

const db = (config.d1_databases || []).find((b) => b.binding === 'DB');
if (!db) {
  fail('no D1 database binding named DB');
} else {
  ok('D1 binding DB present (' + db.database_name + ')');
  if (db.database_id === '00000000-0000-0000-0000-000000000000') {
    fail('D1 database_id is still the placeholder; set your real production database id');
  } else {
    ok('D1 database_id is a real value');
  }
}

/* ---------- cron ---------- */
const crons = (config.triggers && config.triggers.crons) || [];
if (crons.length === 0) {
  fail('no triggers.crons configured; the 12-month retention job will never run');
} else {
  ok('cron configured: ' + crons.join(', '));
}

/* ---------- vars / secrets ---------- */
const vars = config.vars || {};
if (vars.ADMIN_TOKEN === 'test-desk-token-1234567890') {
  fail('ADMIN_TOKEN is still the local test token; set a long random production value');
} else if (!vars.ADMIN_TOKEN) {
  fail('ADMIN_TOKEN is not set');
} else {
  ok('ADMIN_TOKEN is set');
}

if (!vars.ORDER_IP_SALT || vars.ORDER_IP_SALT === 'local-dev-salt') {
  fail('ORDER_IP_SALT is missing or still the local dev salt; orders and admin traffic return 503 without it');
} else {
  ok('ORDER_IP_SALT is set');
}

if (!vars.ORDER_NOTIFY_EMAIL) {
  fail('ORDER_NOTIFY_EMAIL is not set; owner will not receive order alerts');
} else {
  ok('ORDER_NOTIFY_EMAIL is set');
}

/* ---------- summary ---------- */
console.log('\n' + (failures.length ? failures.length + ' failed' : 'all checks passed') + '\n');
if (failures.length) {
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
