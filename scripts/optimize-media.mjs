#!/usr/bin/env node
/**
 * Идемпотентная оптимизация изображений проекта.
 *
 * Для каждого изображения (jpg/png/webp):
 *   1. пережимает оригинал "на месте" (mozjpeg / palette-png / webp), ограничивая
 *      длинную сторону MAX_SIDE; файл заменяется, только если стал меньше;
 *   2. создаёт миниатюру `<имя>.thumb.webp` (ширина THUMB_WIDTH).
 *
 * В каждой папке хранится `.media-optimized.json` (sha1 уже обработанных файлов),
 * поэтому повторный запуск не пережимает файлы второй раз (нет накопления потерь).
 *
 * Использование:
 *   node scripts/optimize-media.mjs                 # src/assets, public/assets, data/uploads
 *   node scripts/optimize-media.mjs path1 path2     # свои папки
 *   node scripts/optimize-media.mjs --force         # игнорировать манифест
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const MAX_SIDE = 2000;
const THUMB_WIDTH = 480;
const MANIFEST = '.media-optimized.json';
const EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

const args = process.argv.slice(2);
const force = args.includes('--force');
const root = process.cwd();
const targets = args.filter((a) => !a.startsWith('--'));
const dirs = (targets.length ? targets : ['src/assets', 'public/assets', 'data/uploads']).map((d) =>
  path.resolve(root, d)
);

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

function encoder(ext, img) {
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return img.jpeg({ quality: 82, mozjpeg: true, progressive: true });
    case '.png':
      return img.png({ compressionLevel: 9, palette: true, quality: 90, effort: 10 });
    default:
      return img.webp({ quality: 82, effort: 5 });
  }
}

let before = 0;
let after = 0;
let thumbs = 0;
let skipped = 0;
let failed = 0;

for (const dir of dirs) {
  if (!fs.existsSync(dir)) continue;

  const manifestByDir = new Map();
  const loadManifest = (d) => {
    if (!manifestByDir.has(d)) {
      const file = path.join(d, MANIFEST);
      let data = {};
      try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        /* нет манифеста */
      }
      manifestByDir.set(d, { file, data, dirty: false });
    }
    return manifestByDir.get(d);
  };

  for (const file of walk(dir)) {
    const base = path.basename(file);
    const ext = path.extname(base).toLowerCase();
    if (!EXTS.has(ext) || base.endsWith('.thumb.webp')) continue;

    const manifest = loadManifest(path.dirname(file));
    const original = fs.readFileSync(file);
    const hash = sha1(original);
    const thumbPath = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.thumb.webp`);

    try {
      let current = original;
      let currentHash = hash;

      if (force || manifest.data[base] !== hash) {
        const meta = await sharp(original).metadata();
        const needsResize = Math.max(meta.width || 0, meta.height || 0) > MAX_SIDE;
        let pipeline = sharp(original).rotate();
        if (needsResize) pipeline = pipeline.resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true });
        const optimized = await encoder(ext, pipeline).toBuffer();

        before += original.length;
        if (optimized.length < original.length * 0.97) {
          fs.writeFileSync(file, optimized);
          current = optimized;
          currentHash = sha1(optimized);
          after += optimized.length;
          console.log(`✓ ${path.relative(root, file)}: ${kb(original.length)} → ${kb(optimized.length)}`);
        } else {
          after += original.length;
        }
        manifest.data[base] = currentHash;
        manifest.dirty = true;
      } else {
        skipped += 1;
      }

      const needThumb =
        force || !fs.existsSync(thumbPath) || fs.statSync(thumbPath).mtimeMs < fs.statSync(file).mtimeMs;
      if (needThumb) {
        await sharp(current)
          .rotate()
          .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
          .webp({ quality: 76, effort: 5 })
          .toFile(thumbPath);
        thumbs += 1;
      }
    } catch (err) {
      failed += 1;
      console.warn(`! ${path.relative(root, file)}: ${err instanceof Error ? err.message : err}`);
    }
  }

  for (const m of manifestByDir.values()) {
    if (m.dirty) fs.writeFileSync(m.file, JSON.stringify(m.data, null, 2) + '\n');
  }
}

const saved = before - after;
console.log(
  `Готово. Сэкономлено: ${kb(Math.max(saved, 0))}, миниатюр создано: ${thumbs}, пропущено (уже оптимизированы): ${skipped}` +
    (failed ? `, ошибок: ${failed}` : '')
);
if (failed) process.exitCode = 1;
