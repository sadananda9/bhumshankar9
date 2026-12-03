/*
 * BHUMSHANKAR PAHADI ORGANIK — asset fingerprinting
 *
 * CSS and JS are served with a one-year immutable cache, so their URLs must
 * change whenever their bytes change. A query string is not enough: some caches
 * key on the path alone and keep serving the old body. This script writes
 * `<name>.<hash>.css|js` next to each source file and rewrites every HTML
 * reference to it, then deletes fingerprints that are no longer current.
 *
 * Run after editing styles.css, app.js, data.js or admin.js:
 *   node scripts/build-assets.mjs
 */

import { readFile, writeFile, readdir, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const ROOT = process.cwd();
const ASSET_DIR = path.join(ROOT, 'public', 'assets');
const HTML_DIR = path.join(ROOT, 'public');

const SOURCES = [
  { file: 'styles.css', ref: 'styles' },
  { file: 'app.js', ref: 'app' },
  { file: 'data.js', ref: 'data' },
  { file: 'admin.js', ref: 'admin' },
  { file: 'payment.js', ref: 'payment' },
  { file: 'track.js', ref: 'track' },
  { file: 'rider.js', ref: 'rider' }
];

const written = new Map(); // ref -> fingerprinted filename

for (const { file, ref } of SOURCES) {
  const full = path.join(ASSET_DIR, file);
  const bytes = await readFile(full);
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 10);
  const ext = path.extname(file);
  const out = `${path.basename(file, ext)}.${hash}${ext}`;
  const outPath = path.join(ASSET_DIR, out);
  let existing = null;
  try { existing = await readFile(outPath); } catch (err) { existing = null; }
  if (!existing || !existing.equals(bytes)) {
    await writeFile(outPath, bytes);
    console.log(`${file} -> ${out}`);
  }
  written.set(ref, out);
}

const htmlFiles = (await readdir(HTML_DIR)).filter((name) => name.endsWith('.html'));

for (const name of htmlFiles) {
  const full = path.join(HTML_DIR, name);
  let html = await readFile(full, 'utf8');
  let changed = false;

  for (const { ref } of SOURCES) {
    const target = written.get(ref);
    const pattern = new RegExp(`/assets/${ref}\\.(?:[0-9a-f]{10}\\.)?(css|js)(?:\\?v=\\d+)?`, 'g');
    html = html.replace(pattern, (match) => {
      const next = `/assets/${target}`;
      if (next !== match) changed = true;
      return next;
    });
  }

  if (changed) {
    await writeFile(full, html);
    console.log(`updated ${name}`);
  }
}

/* Remove fingerprints from earlier builds so the directory does not grow. */
const keep = new Set(written.values());
for (const name of await readdir(ASSET_DIR)) {
  const match = name.match(/^(.+)\.([0-9a-f]{10})\.(css|js)$/);
  if (!match) continue;
  if (keep.has(name)) continue;
  await unlink(path.join(ASSET_DIR, name));
  console.log(`pruned ${name}`);
}
