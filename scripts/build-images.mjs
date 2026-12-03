/*
 * BHUMSHANKAR PAHADI ORGANIK — responsive image build
 *
 * The storefront shows photos in slots from 76px (basket line) to ~560px
 * (product page). Shipping the 1024px originals cost ~915 KB and 22 megapixels
 * of decode on the home page. This script writes a WebP derivative ladder next
 * to the originals, which the markup picks from with srcset/sizes.
 *
 * Originals are never modified, and `src` keeps pointing at the JPEG so old
 * browsers still get a picture.
 *
 * Run: node scripts/build-images.mjs
 */

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const IMG_DIR = path.join(process.cwd(), 'public', 'assets', 'img');
const LADDER = [240, 320, 480, 720, 1000, 1300];
const QUALITY = 74;

const files = (await readdir(IMG_DIR)).filter((name) => /\.(jpe?g|png)$/i.test(name)).sort();

let written = 0;
let sourceBytes = 0;
let outputBytes = 0;

for (const name of files) {
  const input = path.join(IMG_DIR, name);
  const base = name.replace(/\.[^.]+$/, '');
  const meta = await sharp(input).metadata();
  const original = meta.width || 0;
  if (!original) {
    console.warn(`skip ${name}: no readable width`);
    continue;
  }

  sourceBytes += (await stat(input)).size;

  for (const width of LADDER) {
    if (width > original) continue;
    const out = path.join(IMG_DIR, `${base}-${width}.webp`);
    const info = await sharp(input)
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: QUALITY, effort: 6, smartSubsample: true })
      .toFile(out);
    written += 1;
    outputBytes += info.size;
    console.log(`${base}-${width}.webp  ${Math.round(info.size / 1024)} KB  ${info.width}x${info.height}`);
  }
}

console.log(
  `\n${written} files · ${Math.round(outputBytes / 1024)} KB total · ` +
  `${files.length} originals were ${Math.round(sourceBytes / 1024)} KB`
);
