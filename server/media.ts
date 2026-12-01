import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const MAX_SIDE = 2000;
const THUMB_WIDTH = 480;

export function thumbFilename(filename: string): string {
  return `${path.basename(filename, path.extname(filename))}.thumb.webp`;
}

/**
 * Оптимизирует загруженное изображение: поворот по EXIF, удаление метаданных,
 * ограничение размера, конвертация в WebP + миниатюра. GIF остаётся как есть
 * (анимация), для него создаётся только миниатюра первого кадра.
 * Возвращает имя итогового файла в той же папке. При любой ошибке — исходное имя.
 */
export async function optimizeUploadedImage(filePath: string): Promise<string> {
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const stem = path.basename(filePath, ext);

  try {
    if (ext === '.gif') {
      await sharp(filePath)
        .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
        .webp({ quality: 76 })
        .toFile(path.join(dir, `${stem}.thumb.webp`));
      return path.basename(filePath);
    }

    const finalName = `${stem}.webp`;
    const finalPath = path.join(dir, finalName);
    const tmpPath = `${finalPath}.tmp`;

    await sharp(filePath)
      .rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82, effort: 5 })
      .toFile(tmpPath);
    await sharp(tmpPath)
      .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
      .webp({ quality: 76, effort: 5 })
      .toFile(path.join(dir, `${stem}.thumb.webp`));

    fs.renameSync(tmpPath, finalPath);
    if (finalPath !== filePath) fs.rmSync(filePath, { force: true });
    return finalName;
  } catch (err) {
    console.warn('Image optimization failed, keeping original:', err instanceof Error ? err.message : err);
    return path.basename(filePath);
  }
}

let ffmpegAvailable: Promise<boolean> | null = null;

function hasFfmpeg(): Promise<boolean> {
  if (!ffmpegAvailable) {
    ffmpegAvailable = new Promise((resolve) => {
      const p = spawn('ffmpeg', ['-version'], { stdio: 'ignore' });
      p.on('error', () => resolve(false));
      p.on('exit', (code) => resolve(code === 0));
    });
  }
  return ffmpegAvailable;
}

/**
 * Несжатый WAV (десятки МБ) перекодируется в MP3 128 kbps, если установлен ffmpeg.
 * Остальные форматы уже сжаты и не трогаются. Возвращает имя итогового файла.
 */
export async function optimizeUploadedAudio(filePath: string): Promise<string> {
  if (path.extname(filePath).toLowerCase() !== '.wav' || !(await hasFfmpeg())) {
    return path.basename(filePath);
  }
  const outPath = path.join(path.dirname(filePath), `${path.basename(filePath, '.wav')}.mp3`);
  const ok = await new Promise<boolean>((resolve) => {
    const p = spawn(
      'ffmpeg',
      ['-y', '-v', 'error', '-i', filePath, '-vn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '128k', outPath],
      { stdio: 'ignore' }
    );
    p.on('error', () => resolve(false));
    p.on('exit', (code) => resolve(code === 0));
  });
  if (!ok || !fs.existsSync(outPath)) {
    fs.rmSync(outPath, { force: true });
    return path.basename(filePath);
  }
  fs.rmSync(filePath, { force: true });
  return path.basename(outPath);
}
