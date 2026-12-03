/*
 * Regenerates public/assets/data.js from public/assets/catalogue.json.
 *
 * catalogue.json is the single source of truth: the storefront script and the
 * edge worker (which re-prices every order server-side) both read it, so a price
 * can never drift between the page and the order desk.
 *
 * Usage: node scripts/build-catalogue.mjs
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const jsonPath = path.join(root, 'public/assets/catalogue.json');
const outPath = path.join(root, 'public/assets/data.js');

const raw = await readFile(jsonPath, 'utf8');
const catalogue = JSON.parse(raw);

function json(value, indent) {
  return JSON.stringify(value, null, indent || 2)
    .split('\n')
    .map((line, index) => (index === 0 ? line : line))
    .join('\n');
}

const body = `/*
 * BHUMSHANKAR PAHADI ORGANIK — catalogue (GENERATED FILE, do not edit)
 *
 * Edit public/assets/catalogue.json and run: node scripts/build-catalogue.mjs
 *
 * Prices are integer minor units (paisa), per ARCHITECTURE.md §9.2.
 * Images are first-party assets served from /assets/img.
 */

window.BPO_RULES = ${json(catalogue.rules, 2)};

window.BPO_CATEGORIES = ${json(catalogue.categories, 2)};

window.BPO_PRODUCTS = ${json(catalogue.products, 2)};
`;

await writeFile(outPath, body, 'utf8');
console.log('wrote', path.relative(root, outPath), body.length, 'bytes;', catalogue.products.length, 'products');
