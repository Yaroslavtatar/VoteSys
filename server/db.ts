import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const DB_PATH = path.resolve(DATA_DIR, 'app.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      telegram_id TEXT PRIMARY KEY,
      username TEXT,
      first_name TEXT NOT NULL,
      last_name TEXT,
      photo_url TEXT,
      created_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS polls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT,
      type TEXT NOT NULL CHECK(type IN ('photo_gallery', 'standard')),
      is_active INTEGER NOT NULL DEFAULT 1,
      allow_vote_change INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS poll_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      display_number TEXT NOT NULL,
      label TEXT NOT NULL,
      subtitle TEXT,
      image_url TEXT
    );

    CREATE TABLE IF NOT EXISTS votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      option_id INTEGER NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
      telegram_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(poll_id, telegram_id)
    );

    CREATE TABLE IF NOT EXISTS music_tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      artist TEXT,
      audio_url TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_requests (
      token TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      client_secret TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      telegram_id TEXT,
      username TEXT,
      first_name TEXT,
      last_name TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const setSettingIfMissing = db.prepare(
    'INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)'
  );
  setSettingIfMissing.run('music_enabled', 'true');
  setSettingIfMissing.run('music_autoplay', 'true');
  setSettingIfMissing.run('music_loop', 'true');
  setSettingIfMissing.run('music_volume', '0.10');

  const pollCountRow = db.prepare('SELECT COUNT(*) as cnt FROM polls').get() as { cnt: number };
  if (pollCountRow.cnt === 0) {
    const now = new Date().toISOString();
    const insertPoll = db.prepare(
      'INSERT INTO polls (title, description, type, is_active, allow_vote_change, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const insertOption = db.prepare(
      'INSERT INTO poll_options (poll_id, sort_order, display_number, label, subtitle, image_url) VALUES (?, ?, ?, ?, ?, ?)'
    );

    const seedAll = db.transaction(() => {
      const galleryRes = insertPoll.run(
        'Лучший визуал профиля · Сезон 04',
        'Оцените оформление и атмосферу работ участников. Нажмите на фото для увеличения, затем выберите плашку варианта ниже.',
        'photo_gallery',
        1,
        1,
        now
      );
      const galleryId = Number(galleryRes.lastInsertRowid);

      const galleryEntries = [
        {
          num: '5',
          label: 'yungblus | CRY BIOS',
          subtitle: 'Ночной мегаполис и холодный неон',
          imageUrl: '/src/assets/images/contest_midnight_skyline_1796057141838.jpg',
        },
        {
          num: '6',
          label: 'Taksi | Саша | CRY BIOS',
          subtitle: 'Винил и тёмный студийный минимализм',
          imageUrl: '/src/assets/images/contest_monochrome_vinyl_1796057141773.jpg',
        },
        {
          num: '7',
          label: 'kuro | Nocturne',
          subtitle: 'Альпийский сумрак и туман',
          imageUrl: '/src/assets/images/contest_alpine_dusk_1796057142497.jpg',
        },
        {
          num: '8',
          label: 'vortex | Studio',
          subtitle: 'Аналоговый синтез в полумраке',
          imageUrl: '/src/assets/images/contest_studio_synth_1796057142800.jpg',
        },
      ];

      galleryEntries.forEach((entry, idx) => {
        insertOption.run(galleryId, idx, entry.num, entry.label, entry.subtitle, entry.imageUrl);
      });

      const standardRes = insertPoll.run(
        'Тематика следующего фото-баттла',
        'Выберите направление, которое откроет следующий раунд голосований сообщества.',
        'standard',
        1,
        1,
        now
      );
      const standardId = Number(standardRes.lastInsertRowid);

      const standardEntries = [
        { num: '1', label: 'Ночной город и архитектура', subtitle: 'Неоновые отражения, дождь и геометрия улиц' },
        { num: '2', label: 'Минимализм рабочего места', subtitle: 'Сетапы, монохромная периферия и свет' },
        { num: '3', label: 'Студийный портрет и дым', subtitle: 'Контрастный контурный свет и глубина' },
        { num: '4', label: 'Свободная тема', subtitle: 'Любой авторский стиль без ограничений' },
      ];

      standardEntries.forEach((entry, idx) => {
        insertOption.run(standardId, idx, entry.num, entry.label, entry.subtitle, null);
      });
    });

    seedAll();
  }

  const trackCountRow = db.prepare('SELECT COUNT(*) as cnt FROM music_tracks').get() as { cnt: number };
  if (trackCountRow.cnt === 0) {
    db.prepare(
      'INSERT INTO music_tracks (title, artist, audio_url, sort_order, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      'Nocturne Gradient',
      'Ambient Synth (Встроенный)',
      'builtin://ambient-dark-pad',
      0,
      1,
      new Date().toISOString()
    );
  }
}

export function getSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  db.prepare(
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

export function setSettingIfUnset(key: string, value: string): boolean {
  const info = db
    .prepare('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)')
    .run(key, value);
  return info.changes > 0;
}
