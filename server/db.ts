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

const CYRILLIC_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh',
  з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

export function slugify(input: string, fallback = 'poll'): string {
  const lower = input.toLowerCase().trim();
  let out = '';
  for (const ch of lower) {
    if (CYRILLIC_MAP[ch] !== undefined) {
      out += CYRILLIC_MAP[ch];
    } else if (/[a-z0-9]/.test(ch)) {
      out += ch;
    } else {
      out += '-';
    }
  }
  const cleaned = out.replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
  return cleaned || fallback;
}

export function generateUniqueSlug(desired: string, excludePollId?: number): string {
  const base = slugify(desired, 'poll');
  let candidate = base;
  let counter = 2;

  while (true) {
    const existing = excludePollId
      ? (db.prepare('SELECT id FROM polls WHERE slug = ? AND id != ?').get(candidate, excludePollId) as
          | { id: number }
          | undefined)
      : (db.prepare('SELECT id FROM polls WHERE slug = ?').get(candidate) as { id: number } | undefined);
    if (!existing) return candidate;
    candidate = `${base}-${counter}`;
    counter += 1;
  }
}

function migrateLegacySchemaIfNeeded(): void {
  const pollsMeta = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'polls'")
    .get() as { sql: string } | undefined;

  if (!pollsMeta) return;

  const needsMigration =
    !pollsMeta.sql.includes("'multiple_choice'") ||
    !pollsMeta.sql.includes('slug') ||
    !pollsMeta.sql.includes('is_public_in_feed');

  if (!needsMigration) return;

  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`
      BEGIN TRANSACTION;

      ALTER TABLE votes RENAME TO votes_legacy;
      ALTER TABLE poll_options RENAME TO poll_options_legacy;
      ALTER TABLE polls RENAME TO polls_legacy;

      CREATE TABLE polls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        description TEXT,
        type TEXT NOT NULL CHECK(type IN ('photo_gallery', 'standard', 'multiple_choice', 'rating', 'battle', 'ranked')),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'ended')),
        is_public_in_feed INTEGER NOT NULL DEFAULT 1,
        allow_vote_change INTEGER NOT NULL DEFAULT 1,
        max_choices INTEGER NOT NULL DEFAULT 3,
        rating_scale INTEGER NOT NULL DEFAULT 5,
        created_at TEXT NOT NULL
      );

      CREATE TABLE poll_options (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        display_number TEXT NOT NULL,
        label TEXT NOT NULL,
        subtitle TEXT,
        image_url TEXT
      );

      CREATE TABLE votes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
        option_id INTEGER NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
        telegram_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
        value INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(poll_id, telegram_id, option_id)
      );
    `);

    const legacyPolls = db
      .prepare('SELECT id, title, description, type, is_active, allow_vote_change, created_at FROM polls_legacy')
      .all() as Array<{
      id: number;
      title: string;
      description: string | null;
      type: string;
      is_active: number;
      allow_vote_change: number;
      created_at: string;
    }>;

    const usedSlugs = new Set<string>();
    const insertPoll = db.prepare(
      `INSERT INTO polls (id, slug, title, description, type, status, is_public_in_feed, allow_vote_change, max_choices, rating_scale, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, 3, 5, ?)`
    );

    for (const p of legacyPolls) {
      let s = slugify(p.title, `poll-${p.id}`);
      let c = 2;
      while (usedSlugs.has(s)) {
        s = `${slugify(p.title, `poll-${p.id}`)}-${c}`;
        c += 1;
      }
      usedSlugs.add(s);
      const status = p.is_active === 1 ? 'active' : 'ended';
      insertPoll.run(p.id, s, p.title, p.description, p.type, status, p.allow_vote_change, p.created_at);
    }

    db.exec(`
      INSERT INTO poll_options (id, poll_id, sort_order, display_number, label, subtitle, image_url)
      SELECT id, poll_id, sort_order, display_number, label, subtitle, image_url FROM poll_options_legacy;

      INSERT INTO votes (id, poll_id, option_id, telegram_id, value, created_at, updated_at)
      SELECT id, poll_id, option_id, telegram_id, 1, created_at, updated_at FROM votes_legacy;

      DROP TABLE votes_legacy;
      DROP TABLE poll_options_legacy;
      DROP TABLE polls_legacy;

      COMMIT;
    `);
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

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
  `);

  migrateLegacySchemaIfNeeded();

  db.exec(`
    CREATE TABLE IF NOT EXISTS polls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT,
      type TEXT NOT NULL CHECK(type IN ('photo_gallery', 'standard', 'multiple_choice', 'rating', 'battle', 'ranked')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'ended')),
      is_public_in_feed INTEGER NOT NULL DEFAULT 1,
      allow_vote_change INTEGER NOT NULL DEFAULT 1,
      max_choices INTEGER NOT NULL DEFAULT 3,
      rating_scale INTEGER NOT NULL DEFAULT 5,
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
      value INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(poll_id, telegram_id, option_id)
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

    CREATE TABLE IF NOT EXISTS bot_user_prefs (
      telegram_id TEXT PRIMARY KEY REFERENCES users(telegram_id) ON DELETE CASCADE,
      bot_chat_id INTEGER,
      reminders_enabled INTEGER NOT NULL DEFAULT 1,
      last_reminded_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_reminder_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
      poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'auto',
      sent_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bot_reminder_lookup
      ON bot_reminder_log(telegram_id, poll_id, sent_at);
  `);

  const setSettingIfMissing = db.prepare(
    'INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)'
  );
  setSettingIfMissing.run('music_enabled', 'true');
  setSettingIfMissing.run('music_autoplay', 'true');
  setSettingIfMissing.run('music_loop', 'true');
  setSettingIfMissing.run('music_volume', '0.10');
  setSettingIfMissing.run('bot_auto_remind_enabled', 'true');
  setSettingIfMissing.run('bot_remind_interval_hours', '24');

  const pollCountRow = db.prepare('SELECT COUNT(*) as cnt FROM polls').get() as { cnt: number };
  if (pollCountRow.cnt === 0) {
    const now = new Date().toISOString();
    const insertPoll = db.prepare(
      `INSERT INTO polls (slug, title, description, type, status, is_public_in_feed, allow_vote_change, max_choices, rating_scale, created_at)
       VALUES (?, ?, ?, ?, 'active', 1, 1, ?, ?, ?)`
    );
    const insertOption = db.prepare(
      'INSERT INTO poll_options (poll_id, sort_order, display_number, label, subtitle, image_url) VALUES (?, ?, ?, ?, ?, ?)'
    );

    const seedAll = db.transaction(() => {
      const galleryRes = insertPoll.run(
        'cry-bios-season-04',
        'Лучший визуал профиля · Сезон 04',
        'Оцените оформление и атмосферу работ участников. Нажмите на фото для увеличения, затем выберите плашку варианта ниже.',
        'photo_gallery',
        1,
        5,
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

      const battleRes = insertPoll.run(
        'night-vs-studio-battle',
        'Баттл атмосфер · Ночной город vs Студия',
        'Сравните две работы лицом к лицу и выберите ту, что передаёт настроение точнее.',
        'battle',
        1,
        5,
        now
      );
      const battleId = Number(battleRes.lastInsertRowid);
      insertOption.run(
        battleId,
        0,
        'A',
        'Midnight Skyline',
        'Архитектурный минимализм под дождём',
        '/src/assets/images/contest_midnight_skyline_1796057141838.jpg'
      );
      insertOption.run(
        battleId,
        1,
        'B',
        'Analog Nocturne',
        'Полумрак аналоговой студии',
        '/src/assets/images/contest_studio_synth_1796057142800.jpg'
      );

      const standardRes = insertPoll.run(
        'next-battle-theme',
        'Тематика следующего фото-баттла',
        'Выберите направление, которое откроет следующий раунд голосований сообщества.',
        'standard',
        1,
        5,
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
