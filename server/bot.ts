import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { db, getSetting, UPLOADS_DIR } from './db.ts';
import type {
  BotReminderStatsDTO,
  BotRemindResponseDTO,
  PollStatus,
  PollType,
} from '../src/types.ts';

interface TelegramApiUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramApiUser;
  chat: { id: number; type?: string };
  text?: string;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramApiUser;
  message?: {
    message_id: number;
    chat: { id: number };
  };
  data?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface DbPollRow {
  id: number;
  slug: string;
  title: string;
  description: string | null;
  type: PollType;
  status: PollStatus;
  is_public_in_feed: number;
  allow_vote_change: number;
  max_choices: number;
  rating_scale: number;
  created_at: string;
}

interface DbPollOptionRow {
  id: number;
  display_number: string;
  label: string;
  subtitle: string | null;
  image_url: string | null;
}

type PollListFilter = 'unvoted' | 'all' | 'voted' | 'ended';

type InlineKeyboard = Array<Array<{ text: string; callback_data: string }>>;

interface BotScreenPayload {
  text: string;
  reply_markup: { inline_keyboard: InlineKeyboard };
}

let cachedBotUsername: string | null = null;
let pollingStarted = false;
let reminderTimerStarted = false;

// Ephemeral per-user draft state for multi-step bot voting (multiple_choice, rating, ranked)
const multiDrafts = new Map<string, Set<number>>();
const ratingDrafts = new Map<string, Map<number, number>>();
const rankDrafts = new Map<string, Map<number, number>>();

const MAIN_REPLY_KEYBOARD = {
  keyboard: [
    [{ text: '🔥 Не пройденные' }, { text: '🗳 Все опросы' }],
    [{ text: '📊 Мои голоса' }, { text: '🔔 Напоминания' }],
    [{ text: '🏠 Меню' }, { text: '❓ Помощь' }],
  ],
  resize_keyboard: true,
  is_persistent: true,
};

function draftKey(telegramId: string, pollId: number): string {
  return `${telegramId}:${pollId}`;
}

export function getBotToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN || '').trim();
}

export function getDiscoveredBotUsername(): string | null {
  const envName = (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '');
  return cachedBotUsername || envName || null;
}

export function isTelegramBotReady(): boolean {
  return Boolean(getBotToken() && getDiscoveredBotUsername());
}

async function callTelegramApi<T>(method: string, body?: Record<string, unknown>): Promise<T | null> {
  const token = getBotToken();
  if (!token) return null;

  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Telegram API ${method} HTTP ${res.status}: ${errText}`);
  }

  const json = (await res.json()) as { ok: boolean; result?: T };
  return json.ok && json.result !== undefined ? json.result : null;
}

async function callTelegramFormData<T>(method: string, formData: FormData): Promise<T | null> {
  const token = getBotToken();
  if (!token) return null;

  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    body: formData,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Telegram API ${method} HTTP ${res.status}: ${errText}`);
  }

  const json = (await res.json()) as { ok: boolean; result?: T };
  return json.ok && json.result !== undefined ? json.result : null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

function renderProgressBar(pct: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
}

function renderStarBar(avg: number, scale: number): string {
  const starsCount = Math.max(0, Math.min(scale, Math.round(avg)));
  return `${'★'.repeat(starsCount)}${'☆'.repeat(Math.max(0, scale - starsCount))}`;
}

export interface TelegramChatProfile {
  reachable: boolean;
  telegramId: string;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  bio: string | null;
  hasPrivateForwards: boolean;
  errorMessage?: string;
}

export async function ensureBotIdentity(): Promise<string | null> {
  if (cachedBotUsername) return cachedBotUsername;
  const token = getBotToken();
  if (!token) return null;
  try {
    const me = await callTelegramApi<TelegramApiUser>('getMe');
    if (me?.username) {
      cachedBotUsername = me.username;
    }
  } catch {
    // fallback to env if transient error
  }
  return getDiscoveredBotUsername();
}

export async function fetchTelegramChatProfile(telegramId: string): Promise<TelegramChatProfile> {
  const token = getBotToken();
  if (!token) {
    return {
      reachable: false,
      telegramId,
      username: null,
      firstName: null,
      lastName: null,
      bio: null,
      hasPrivateForwards: false,
      errorMessage: 'TELEGRAM_BOT_TOKEN не настроен на сервере',
    };
  }

  try {
    const chat = await callTelegramApi<{
      id: number;
      username?: string;
      first_name?: string;
      last_name?: string;
      bio?: string;
      has_private_forwards?: boolean;
    }>('getChat', { chat_id: Number(telegramId) });

    if (!chat) {
      return {
        reachable: false,
        telegramId,
        username: null,
        firstName: null,
        lastName: null,
        bio: null,
        hasPrivateForwards: false,
        errorMessage: 'Telegram не вернул данные профиля',
      };
    }

    return {
      reachable: true,
      telegramId: String(chat.id),
      username: chat.username || null,
      firstName: chat.first_name || null,
      lastName: chat.last_name || null,
      bio: chat.bio || null,
      hasPrivateForwards: Boolean(chat.has_private_forwards),
    };
  } catch (err: unknown) {
    return {
      reachable: false,
      telegramId,
      username: null,
      firstName: null,
      lastName: null,
      bio: null,
      hasPrivateForwards: false,
      errorMessage:
        err instanceof Error
          ? `Не удалось получить профиль из Telegram (${err.message})`
          : 'Пользователь недоступен для бота',
    };
  }
}

function upsertBotUser(from: TelegramApiUser, privateChatId?: number): string {
  const telegramId = String(from.id);
  const now = new Date().toISOString();
  const validChatId =
    typeof privateChatId === 'number' && Number.isInteger(privateChatId) && privateChatId > 0
      ? privateChatId
      : null;

  db.transaction(() => {
    db.prepare(
      `INSERT INTO users (telegram_id, username, first_name, last_name, photo_url, created_at, last_login_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT(telegram_id) DO UPDATE SET
         username = excluded.username,
         first_name = excluded.first_name,
         last_name = excluded.last_name,
         last_login_at = excluded.last_login_at`
    ).run(
      telegramId,
      from.username || null,
      from.first_name || 'User',
      from.last_name || null,
      now,
      now
    );

    db.prepare(
      `INSERT INTO bot_user_prefs (telegram_id, bot_chat_id, reminders_enabled, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(telegram_id) DO UPDATE SET
         bot_chat_id = COALESCE(excluded.bot_chat_id, bot_user_prefs.bot_chat_id),
         updated_at = excluded.updated_at`
    ).run(telegramId, validChatId, now);
  })();

  return telegramId;
}

function isUserRemindersEnabled(telegramId: string): boolean {
  const row = db
    .prepare('SELECT reminders_enabled FROM bot_user_prefs WHERE telegram_id = ?')
    .get(telegramId) as { reminders_enabled: number } | undefined;
  return row ? row.reminders_enabled === 1 : true;
}

function setUserRemindersEnabled(telegramId: string, enabled: boolean): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO bot_user_prefs (telegram_id, bot_chat_id, reminders_enabled, updated_at)
     VALUES (?, NULL, ?, ?)
     ON CONFLICT(telegram_id) DO UPDATE SET
       reminders_enabled = excluded.reminders_enabled,
       updated_at = excluded.updated_at`
  ).run(telegramId, enabled ? 1 : 0, now);
}

function confirmAuthRequestByTokenOrCode(secretInput: string, from: TelegramApiUser): boolean {
  const nowIso = new Date().toISOString();
  const clean = secretInput.trim();
  if (!clean) return false;

  const byToken = db
    .prepare(
      `SELECT token FROM auth_requests
       WHERE token = ? AND status = 'pending' AND expires_at > ?`
    )
    .get(clean, nowIso) as { token: string } | undefined;

  const byCode =
    !byToken && /^\d{6}$/.test(clean)
      ? (db
          .prepare(
            `SELECT token FROM auth_requests
             WHERE code = ? AND status = 'pending' AND expires_at > ?
             ORDER BY created_at DESC LIMIT 1`
          )
          .get(clean, nowIso) as { token: string } | undefined)
      : undefined;

  const targetToken = byToken?.token || byCode?.token;
  if (!targetToken) return false;

  const info = db
    .prepare(
      `UPDATE auth_requests
       SET status = 'confirmed',
           telegram_id = ?,
           username = ?,
           first_name = ?,
           last_name = ?
       WHERE token = ? AND status = 'pending'`
    )
    .run(
      String(from.id),
      from.username || null,
      from.first_name || 'User',
      from.last_name || null,
      targetToken
    );

  return info.changes > 0;
}

const BOT_TYPE_LABELS: Record<PollType, string> = {
  photo_gallery: 'Фото-галерея',
  battle: 'Баттл 1 на 1',
  standard: 'Обычный опрос',
  multiple_choice: 'Множественный выбор',
  rating: 'Рейтинг',
  ranked: 'Топ-3 по местам',
};

const BOT_TYPE_ICONS: Record<PollType, string> = {
  photo_gallery: '🖼',
  battle: '⚔️',
  standard: '📊',
  multiple_choice: '☑️',
  rating: '⭐',
  ranked: '🏆',
};

function resolveLocalAssetFile(url: string): string | null {
  if (url.startsWith('/media/')) {
    const safeName = path.basename(url);
    const resolved = path.resolve(UPLOADS_DIR, safeName);
    if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
      return resolved;
    }
    return null;
  }
  if (url.startsWith('/src/assets/')) {
    const assetsRoot = path.resolve(process.cwd(), 'src', 'assets');
    const resolved = path.resolve(process.cwd(), url.slice(1));
    if (resolved.startsWith(assetsRoot + path.sep) && fs.existsSync(resolved)) {
      return resolved;
    }
    return null;
  }
  return null;
}

async function readPhotoForTelegram(localPath: string): Promise<{ blob: Blob; filename: string }> {
  const ext = path.extname(localPath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.gif') {
    return {
      blob: new Blob([fs.readFileSync(localPath)]),
      filename: path.basename(localPath),
    };
  }
  const jpegBuf = await sharp(localPath)
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 86 })
    .toBuffer();
  const base = path.basename(localPath, ext);
  return {
    blob: new Blob([new Uint8Array(jpegBuf)], { type: 'image/jpeg' }),
    filename: `${base}.jpg`,
  };
}

async function sendPollOptionPhotos(
  chatId: number,
  pollTitle: string,
  options: DbPollOptionRow[]
): Promise<void> {
  const withPhotos = options.filter((o) => Boolean(o.image_url));
  if (withPhotos.length === 0) return;

  for (let start = 0; start < withPhotos.length; start += 10) {
    const chunk = withPhotos.slice(start, start + 10);

    if (chunk.length === 1) {
      const opt = chunk[0];
      const imgUrl = opt.image_url!;
      const caption = `${pollTitle}\n#${opt.display_number} — ${opt.label}${opt.subtitle ? `\n${opt.subtitle}` : ''}`;
      const localPath = resolveLocalAssetFile(imgUrl);

      try {
        if (localPath) {
          const { blob, filename } = await readPhotoForTelegram(localPath);
          const fd = new FormData();
          fd.append('chat_id', String(chatId));
          fd.append('caption', truncateText(caption, 1000));
          fd.append('photo', blob, filename);
          await callTelegramFormData('sendPhoto', fd);
        } else if (imgUrl.startsWith('https://') || imgUrl.startsWith('http://')) {
          await callTelegramApi('sendPhoto', {
            chat_id: chatId,
            photo: imgUrl,
            caption: truncateText(caption, 1000),
          });
        }
      } catch {
        // Non-fatal: poll voting card still renders
      }
      continue;
    }

    try {
      const fd = new FormData();
      fd.append('chat_id', String(chatId));
      const mediaItems: Array<Record<string, string>> = [];

      for (let idx = 0; idx < chunk.length; idx++) {
        const opt = chunk[idx];
        const imgUrl = opt.image_url!;
        const caption = `#${opt.display_number} — ${opt.label}${opt.subtitle ? ` (${opt.subtitle})` : ''}`;
        const localPath = resolveLocalAssetFile(imgUrl);

        if (localPath) {
          const { blob, filename } = await readPhotoForTelegram(localPath);
          const attachName = `file_${idx}`;
          fd.append(attachName, blob, filename);
          mediaItems.push({
            type: 'photo',
            media: `attach://${attachName}`,
            caption: truncateText(caption, 1000),
          });
        } else if (imgUrl.startsWith('https://') || imgUrl.startsWith('http://')) {
          mediaItems.push({
            type: 'photo',
            media: imgUrl,
            caption: truncateText(caption, 1000),
          });
        }
      }

      if (mediaItems.length === 1) {
        await sendPollOptionPhotos(chatId, pollTitle, [chunk[0]]);
      } else if (mediaItems.length >= 2) {
        fd.append('media', JSON.stringify(mediaItems));
        await callTelegramFormData('sendMediaGroup', fd);
      }
    } catch {
      // Non-fatal: continue to poll voting card
    }
  }
}

function getPublicFeedPolls(): Array<{
  id: number;
  title: string;
  type: PollType;
  status: PollStatus;
  created_at: string;
}> {
  return db
    .prepare(
      `SELECT id, title, type, status, created_at
       FROM polls
       WHERE is_public_in_feed = 1
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, id DESC`
    )
    .all() as Array<{
    id: number;
    title: string;
    type: PollType;
    status: PollStatus;
    created_at: string;
  }>;
}

function getUserVotedPollIds(telegramId: string): Set<number> {
  return new Set(
    (
      db
        .prepare('SELECT DISTINCT poll_id FROM votes WHERE telegram_id = ?')
        .all(telegramId) as Array<{ poll_id: number }>
    ).map((r) => r.poll_id)
  );
}

function getUnvotedActivePollIds(telegramId: string, excludePollId?: number): number[] {
  const rows = db
    .prepare(
      `SELECT p.id
       FROM polls p
       WHERE p.is_public_in_feed = 1
         AND p.status = 'active'
         AND NOT EXISTS (
           SELECT 1 FROM votes v WHERE v.poll_id = p.id AND v.telegram_id = ?
         )
       ORDER BY p.id DESC`
    )
    .all(telegramId) as Array<{ id: number }>;

  return rows.map((r) => r.id).filter((id) => id !== excludePollId);
}

function buildHomeDashboardPayload(telegramId: string, firstName: string, username?: string | null): BotScreenPayload {
  const allPolls = getPublicFeedPolls();
  const votedIds = getUserVotedPollIds(telegramId);
  const activePolls = allPolls.filter((p) => p.status === 'active');
  const unvotedActive = activePolls.filter((p) => !votedIds.has(p.id));
  const endedPolls = allPolls.filter((p) => p.status === 'ended');
  const remindersOn = isUserRemindersEnabled(telegramId);

  const votesCountRow = db
    .prepare('SELECT COUNT(*) as cnt FROM votes WHERE telegram_id = ?')
    .get(telegramId) as { cnt: number };

  const identityLine = username
    ? `${escapeHtml(firstName)} (@${escapeHtml(username)})`
    : escapeHtml(firstName);

  const lines: string[] = [
    `<b>PulseVote — Панель голосований</b>`,
    `Привет, <b>${identityLine}</b>! Вы зарегистрированы в системе.`,
    '',
    `🟢 Активных опросов: <b>${activePolls.length}</b>`,
    `⏳ Не пройдено вами: <b>${unvotedActive.length}</b>`,
    `✅ Пройдено опросов: <b>${votedIds.size}</b> (отметок: ${votesCountRow.cnt})`,
    `🔔 Напоминания: <b>${remindersOn ? 'Включены' : 'Отключены'}</b>`,
    '',
  ];

  if (unvotedActive.length > 0) {
    lines.push(`🔥 <b>Ждут вашего голоса:</b>`);
    unvotedActive.slice(0, 4).forEach((p, idx) => {
      lines.push(`${idx + 1}. ${BOT_TYPE_ICONS[p.type]} ${escapeHtml(p.title)}`);
    });
    if (unvotedActive.length > 4) {
      lines.push(`<i>…и ещё ${unvotedActive.length - 4}</i>`);
    }
  } else if (activePolls.length > 0) {
    lines.push('🎉 Вы уже проголосовали во всех активных опросах!');
  } else {
    lines.push('Активных голосований сейчас нет — включите напоминания, чтобы не пропустить новые.');
  }

  const keyboard: InlineKeyboard = [];

  if (unvotedActive.length > 0) {
    keyboard.push([
      {
        text: `⚡ Пройти непройденный (${unvotedActive.length})`,
        callback_data: 'next_unvoted:0',
      },
    ]);
    keyboard.push([
      { text: `⏳ Не пройденные (${unvotedActive.length})`, callback_data: 'polls:unvoted:0' },
      { text: `🗳 Все опросы (${allPolls.length})`, callback_data: 'polls:all:0' },
    ]);
  } else {
    keyboard.push([
      { text: `🗳 Все опросы (${allPolls.length})`, callback_data: 'polls:all:0' },
      { text: `🏁 Итоги (${endedPolls.length})`, callback_data: 'polls:ended:0' },
    ]);
  }

  keyboard.push([
    { text: `📊 Мои голоса (${votedIds.size})`, callback_data: 'myvotes:0' },
    {
      text: remindersOn ? '🔔 Напоминания: ВКЛ' : '🔕 Напоминания: ВЫКЛ',
      callback_data: 'rem_view',
    },
  ]);

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: keyboard },
  };
}

function buildPollListPayload(
  telegramId: string,
  filter: PollListFilter = 'all',
  page = 0
): BotScreenPayload {
  const allPolls = getPublicFeedPolls();
  const votedIds = getUserVotedPollIds(telegramId);

  const unvotedCount = allPolls.filter((p) => p.status === 'active' && !votedIds.has(p.id)).length;
  const votedCount = allPolls.filter((p) => votedIds.has(p.id)).length;
  const endedCount = allPolls.filter((p) => p.status === 'ended').length;

  const filtered = allPolls.filter((p) => {
    if (filter === 'unvoted') return p.status === 'active' && !votedIds.has(p.id);
    if (filter === 'voted') return votedIds.has(p.id);
    if (filter === 'ended') return p.status === 'ended';
    return true;
  });

  const filterRow: Array<{ text: string; callback_data: string }> = [
    {
      text: `${filter === 'unvoted' ? '• ' : ''}⏳ ${unvotedCount}`,
      callback_data: 'polls:unvoted:0',
    },
    {
      text: `${filter === 'all' ? '• ' : ''}🗳 Все (${allPolls.length})`,
      callback_data: 'polls:all:0',
    },
    {
      text: `${filter === 'voted' ? '• ' : ''}✅ ${votedCount}`,
      callback_data: 'polls:voted:0',
    },
    {
      text: `${filter === 'ended' ? '• ' : ''}🏁 ${endedCount}`,
      callback_data: 'polls:ended:0',
    },
  ];

  const filterTitle =
    filter === 'unvoted'
      ? 'Не пройденные опросы'
      : filter === 'voted'
        ? 'Опросы с вашим голосом'
        : filter === 'ended'
          ? 'Завершённые опросы (итоги)'
          : 'Все голосования';

  if (filtered.length === 0) {
    const emptyMsg =
      filter === 'unvoted'
        ? '🎉 Вы прошли все активные голосования!'
        : filter === 'voted'
          ? 'Вы ещё не проголосовали ни в одном опросе.'
          : filter === 'ended'
            ? 'Завершённых опросов пока нет.'
            : 'Опросов пока нет. Загляните чуть позже.';

    const kb: InlineKeyboard = [filterRow];
    if (filter !== 'all' && allPolls.length > 0) {
      kb.push([{ text: '🗳 Показать все опросы', callback_data: 'polls:all:0' }]);
    }
    kb.push([{ text: '🏠 Главное меню', callback_data: 'home' }]);

    return {
      text: `<b>${filterTitle}</b>\n\n${emptyMsg}`,
      reply_markup: { inline_keyboard: kb },
    };
  }

  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = filtered.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const keyboard: InlineKeyboard = [filterRow];

  for (const p of slice) {
    const statusIcon = p.status === 'active' ? (votedIds.has(p.id) ? '✅' : '⏳') : p.status === 'paused' ? '⏸' : '🏁';
    const typeIcon = BOT_TYPE_ICONS[p.type];
    keyboard.push([
      {
        text: truncateText(`${statusIcon} ${typeIcon} ${p.title}`, 58),
        callback_data: `poll:${p.id}`,
      },
    ]);
  }

  if (totalPages > 1) {
    const navRow: Array<{ text: string; callback_data: string }> = [];
    if (safePage > 0) navRow.push({ text: '⬅️ Назад', callback_data: `polls:${filter}:${safePage - 1}` });
    navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `polls:${filter}:${safePage}` });
    if (safePage < totalPages - 1) navRow.push({ text: 'Вперёд ➡️', callback_data: `polls:${filter}:${safePage + 1}` });
    keyboard.push(navRow);
  }

  keyboard.push([
    { text: '🔄 Обновить', callback_data: `polls:${filter}:${safePage}` },
    { text: '🏠 Меню', callback_data: 'home' },
  ]);

  return {
    text:
      `<b>${filterTitle}</b>\n` +
      `Найдено: <b>${filtered.length}</b> · Выберите опрос ниже:`,
    reply_markup: { inline_keyboard: keyboard },
  };
}

function buildMyVotesPayload(telegramId: string, page = 0): BotScreenPayload {
  const rows = db
    .prepare(
      `SELECT
         p.id as pollId,
         p.title as pollTitle,
         p.type as pollType,
         p.status as pollStatus,
         p.rating_scale as ratingScale,
         o.display_number as displayNumber,
         o.label as optionLabel,
         v.value as voteValue
       FROM votes v
       JOIN polls p ON p.id = v.poll_id
       JOIN poll_options o ON o.id = v.option_id
       WHERE v.telegram_id = ?
       ORDER BY v.updated_at DESC, v.id DESC`
    )
    .all(telegramId) as Array<{
    pollId: number;
    pollTitle: string;
    pollType: PollType;
    pollStatus: PollStatus;
    ratingScale: number;
    displayNumber: string;
    optionLabel: string;
    voteValue: number;
  }>;

  if (rows.length === 0) {
    const unvoted = getUnvotedActivePollIds(telegramId);
    const kb: InlineKeyboard = [];
    if (unvoted.length > 0) {
      kb.push([{ text: `⚡ Пройти первый опрос (${unvoted.length})`, callback_data: 'next_unvoted:0' }]);
    }
    kb.push([{ text: '🏠 Главное меню', callback_data: 'home' }]);

    return {
      text: `<b>📊 Мои голоса</b>\n\nВы ещё не голосовали ни в одном опросе.`,
      reply_markup: { inline_keyboard: kb },
    };
  }

  const grouped = new Map<
    number,
    {
      pollId: number;
      pollTitle: string;
      pollType: PollType;
      pollStatus: PollStatus;
      ratingScale: number;
      choices: string[];
    }
  >();

  for (const r of rows) {
    let entry = grouped.get(r.pollId);
    if (!entry) {
      entry = {
        pollId: r.pollId,
        pollTitle: r.pollTitle,
        pollType: r.pollType,
        pollStatus: r.pollStatus,
        ratingScale: r.ratingScale,
        choices: [],
      };
      grouped.set(r.pollId, entry);
    }

    let suffix = '';
    if (r.pollType === 'rating') suffix = ` (⭐ ${r.voteValue}/${r.ratingScale})`;
    else if (r.pollType === 'ranked') {
      const medal = r.voteValue === 1 ? '🥇 1м' : r.voteValue === 2 ? '🥈 2м' : '🥉 3м';
      suffix = ` (${medal})`;
    }
    entry.choices.push(`#${r.displayNumber} ${r.optionLabel}${suffix}`);
  }

  const entries = Array.from(grouped.values());
  const pageSize = 5;
  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = entries.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const lines: string[] = [
    `<b>📊 Мои голоса (${entries.length})</b>`,
    `Нажмите на любой опрос ниже, чтобы посмотреть итоги или изменить выбор:`,
    '',
  ];

  const keyboard: InlineKeyboard = [];

  slice.forEach((item) => {
    const statusIcon = item.pollStatus === 'active' ? '🟢' : item.pollStatus === 'paused' ? '⏸' : '🏁';
    lines.push(`${statusIcon} <b>${escapeHtml(item.pollTitle)}</b>`);
    lines.push(`   ↳ ${escapeHtml(item.choices.join(', '))}`);
    lines.push('');

    keyboard.push([
      {
        text: truncateText(`${BOT_TYPE_ICONS[item.pollType]} ${item.pollTitle}`, 56),
        callback_data: `poll:${item.pollId}`,
      },
    ]);
  });

  if (totalPages > 1) {
    const nav: Array<{ text: string; callback_data: string }> = [];
    if (safePage > 0) nav.push({ text: '⬅️ Назад', callback_data: `myvotes:${safePage - 1}` });
    nav.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `myvotes:${safePage}` });
    if (safePage < totalPages - 1) nav.push({ text: 'Вперёд ➡️', callback_data: `myvotes:${safePage + 1}` });
    keyboard.push(nav);
  }

  keyboard.push([{ text: '🏠 Главное меню', callback_data: 'home' }]);

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: keyboard },
  };
}

function buildRemindersPayload(telegramId: string): BotScreenPayload {
  const enabled = isUserRemindersEnabled(telegramId);
  const unvotedIds = getUnvotedActivePollIds(telegramId);
  const intervalHours = Math.max(1, Number(getSetting('bot_remind_interval_hours') || '24') || 24);
  const serverAutoOn = getSetting('bot_auto_remind_enabled') !== 'false';

  const lines = [
    `<b>🔔 Напоминания об опросах</b>`,
    '',
    `Ваш статус: <b>${enabled ? '🔔 Включены' : '🔕 Выключены'}</b>`,
    `Непройденных активных опросов сейчас: <b>${unvotedIds.length}</b>`,
    `Частота авто-напоминаний: не чаще 1 раза в <b>${intervalHours} ч.</b>${serverAutoOn ? '' : ' (сейчас глобально на паузе)'}`,
    '',
    enabled
      ? 'Когда появляются новые голосования или остаются непройденные опросы, бот напомнит вам со ссылками в один тап.'
      : 'Вы не будете получать автоматические напоминания. Включить их обратно можно в любой момент.',
  ];

  const keyboard: InlineKeyboard = [
    [
      {
        text: enabled ? '🔕 Отключить напоминания' : '🔔 Включить напоминания',
        callback_data: 'rem_toggle',
      },
    ],
  ];

  if (unvotedIds.length > 0) {
    keyboard.push([
      {
        text: `⚡ Пройти непройденные (${unvotedIds.length})`,
        callback_data: 'polls:unvoted:0',
      },
    ]);
  }

  keyboard.push([{ text: '🏠 Главное меню', callback_data: 'home' }]);

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: keyboard },
  };
}

function buildHelpPayload(): BotScreenPayload {
  return {
    text:
      `<b>❓ Возможности бота PulseVote</b>\n\n` +
      `• <b>Авторегистрация</b> — запускаете бота и сразу участвуете в голосованиях.\n` +
      `• <b>Все 6 форматов</b> — фото-галереи, баттлы 1 на 1, обычные опросы, множественный выбор, рейтинги (звёзды/10-балльная шкала) и топ-3 по местам.\n` +
      `• <b>Просмотр фото</b> — альбомы и карточки участников открываются прямо в чате.\n` +
      `• <b>Смена и снятие голоса</b> — можно переголосовать или снять голос, если автор не запретил изменение.\n` +
      `• <b>Напоминания</b> — бот подскажет, какие опросы ещё не пройдены.\n\n` +
      `<b>Команды:</b>\n` +
      `/start — Главное меню\n` +
      `/unvoted — Не пройденные опросы\n` +
      `/polls — Все голосования\n` +
      `/myvotes — Ваши голоса\n` +
      `/reminders — Настройка напоминаний`,
    reply_markup: {
      inline_keyboard: [
        [{ text: '🔥 Открыть непройденные', callback_data: 'polls:unvoted:0' }],
        [{ text: '🏠 Главное меню', callback_data: 'home' }],
      ],
    },
  };
}

function getPollAndOptions(pollId: number): { poll: DbPollRow; options: DbPollOptionRow[] } | null {
  const poll = db
    .prepare(
      `SELECT id, slug, title, description, type, status, is_public_in_feed, allow_vote_change, max_choices, rating_scale, created_at
       FROM polls WHERE id = ?`
    )
    .get(pollId) as DbPollRow | undefined;
  if (!poll) return null;

  const options = db
    .prepare(
      'SELECT id, display_number, label, subtitle, image_url FROM poll_options WHERE poll_id = ? ORDER BY sort_order ASC, id ASC'
    )
    .all(pollId) as DbPollOptionRow[];

  return { poll, options };
}

function getSavedVotesMap(pollId: number, telegramId: string): Map<number, number> {
  const rows = db
    .prepare('SELECT option_id, value FROM votes WHERE poll_id = ? AND telegram_id = ?')
    .all(pollId, telegramId) as Array<{ option_id: number; value: number }>;
  const map = new Map<number, number>();
  for (const r of rows) map.set(r.option_id, r.value);
  return map;
}

function ensureMultiDraft(telegramId: string, pollId: number): Set<number> {
  const key = draftKey(telegramId, pollId);
  let set = multiDrafts.get(key);
  if (!set) {
    set = new Set(getSavedVotesMap(pollId, telegramId).keys());
    multiDrafts.set(key, set);
  }
  return set;
}

function ensureRatingDraft(telegramId: string, pollId: number): Map<number, number> {
  const key = draftKey(telegramId, pollId);
  let map = ratingDrafts.get(key);
  if (!map) {
    map = getSavedVotesMap(pollId, telegramId);
    ratingDrafts.set(key, map);
  }
  return map;
}

function ensureRankDraft(telegramId: string, pollId: number): Map<number, number> {
  const key = draftKey(telegramId, pollId);
  let map = rankDrafts.get(key);
  if (!map) {
    map = getSavedVotesMap(pollId, telegramId);
    rankDrafts.set(key, map);
  }
  return map;
}

function buildPollViewPayload(
  pollId: number,
  telegramId: string,
  focusOptionId?: number
): BotScreenPayload | null {
  const data = getPollAndOptions(pollId);
  if (!data) return null;
  const { poll, options } = data;

  const savedMap = getSavedVotesMap(pollId, telegramId);
  const hasVoted = savedMap.size > 0;
  const resultsRevealed = poll.status === 'ended' || hasVoted;
  const canVote = poll.status === 'active' && (!hasVoted || poll.allow_vote_change === 1);

  const aggRows = db
    .prepare(
      `SELECT
         option_id,
         COUNT(*) as cnt,
         COALESCE(AVG(value), 0) as avg_val,
         COALESCE(SUM(CASE WHEN value = 1 THEN 3 WHEN value = 2 THEN 2 WHEN value = 3 THEN 1 ELSE 0 END), 0) as ranked_points
       FROM votes WHERE poll_id = ? GROUP BY option_id`
    )
    .all(pollId) as Array<{
    option_id: number;
    cnt: number;
    avg_val: number;
    ranked_points: number;
  }>;

  const aggMap = new Map(aggRows.map((r) => [r.option_id, r]));
  const totalVotes = aggRows.reduce((sum, r) => sum + r.cnt, 0);
  const totalPoints = aggRows.reduce((sum, r) => sum + r.ranked_points, 0);
  const totalVotersRow = db
    .prepare('SELECT COUNT(DISTINCT telegram_id) as cnt FROM votes WHERE poll_id = ?')
    .get(pollId) as { cnt: number };

  let maxMetric = 0;
  if (resultsRevealed && totalVotes > 0) {
    for (const opt of options) {
      const agg = aggMap.get(opt.id);
      const val =
        poll.type === 'rating'
          ? agg?.avg_val ?? 0
          : poll.type === 'ranked'
            ? agg?.ranked_points ?? 0
            : agg?.cnt ?? 0;
      if (val > maxMetric) maxMetric = val;
    }
  }

  const statusLine =
    poll.status === 'active'
      ? '🟢 Идёт голосование'
      : poll.status === 'paused'
        ? '⏸ На паузе'
        : '🏁 Завершён (итоги открыты)';

  const lines: string[] = [
    `${BOT_TYPE_ICONS[poll.type]} <b>${escapeHtml(poll.title)}</b>`,
    `<i>${BOT_TYPE_LABELS[poll.type]}</i> · ${statusLine}`,
  ];

  if (poll.description) {
    lines.push(`\n${escapeHtml(poll.description)}`);
  }

  if (poll.type === 'battle' && options.length === 2) {
    lines.push(
      `\n⚔️ <b>#${escapeHtml(options[0].display_number)} ${escapeHtml(options[0].label)}</b>  <i>vs</i>  <b>#${escapeHtml(options[1].display_number)} ${escapeHtml(options[1].label)}</b>`
    );
  }

  lines.push('');

  const multiSet = poll.type === 'multiple_choice' ? ensureMultiDraft(telegramId, pollId) : null;
  const rtMap = poll.type === 'rating' ? ensureRatingDraft(telegramId, pollId) : null;
  const rkMap = poll.type === 'ranked' ? ensureRankDraft(telegramId, pollId) : null;

  for (const opt of options) {
    const agg = aggMap.get(opt.id);
    const cnt = agg?.cnt ?? 0;
    const savedVal = savedMap.get(opt.id);
    const isUserPick = savedVal !== undefined;

    let userBadge = '';
    if (isUserPick) {
      if (poll.type === 'rating') userBadge = ` [⭐ ${savedVal}]`;
      else if (poll.type === 'ranked') {
        userBadge = savedVal === 1 ? ' [🥇]' : savedVal === 2 ? ' [🥈]' : ' [🥉]';
      } else {
        userBadge = ' ✅';
      }
    }

    const metric =
      poll.type === 'rating'
        ? agg?.avg_val ?? 0
        : poll.type === 'ranked'
          ? agg?.ranked_points ?? 0
          : cnt;
    const isLeader = resultsRevealed && maxMetric > 0 && metric === maxMetric;
    const crown = isLeader ? '👑 ' : '';

    const sub = opt.subtitle ? ` <i>(${escapeHtml(opt.subtitle)})</i>` : '';
    lines.push(`${crown}<b>#${escapeHtml(opt.display_number)}</b> ${escapeHtml(opt.label)}${sub}${userBadge}`);

    if (resultsRevealed) {
      if (poll.type === 'rating') {
        const scale = poll.rating_scale === 10 ? 10 : 5;
        const avg = agg?.avg_val ?? 0;
        const pct = scale > 0 ? Math.round((avg / scale) * 100) : 0;
        lines.push(`   <code>${renderProgressBar(pct)}</code> <b>${avg.toFixed(1)}/${scale}</b> (${cnt} оц.) · ${renderStarBar(avg, Math.min(5, scale))}`);
      } else if (poll.type === 'ranked') {
        const pts = agg?.ranked_points ?? 0;
        const pct = totalPoints > 0 ? Math.round((pts / totalPoints) * 100) : 0;
        lines.push(`   <code>${renderProgressBar(pct)}</code> <b>${pct}%</b> · ${pts} б.`);
      } else {
        const pct = totalVotes > 0 ? Math.round((cnt / totalVotes) * 100) : 0;
        lines.push(`   <code>${renderProgressBar(pct)}</code> <b>${pct}%</b> (${cnt})`);
      }
    }
  }

  lines.push('');
  lines.push(
    resultsRevealed
      ? `👥 Участников: <b>${totalVotersRow.cnt}</b>`
      : '🔒 Результаты откроются сразу после вашего голоса.'
  );

  if (hasVoted && poll.status === 'active' && poll.allow_vote_change !== 1) {
    lines.push('🔐 Изменение выбора в этом опросе отключено.');
  }

  const keyboard: InlineKeyboard = [];
  const hasAnyPhotos = options.some((o) => Boolean(o.image_url));

  // Sub-picker view for rating or ranked option
  if (canVote && focusOptionId && (poll.type === 'rating' || poll.type === 'ranked')) {
    const focusOpt = options.find((o) => o.id === focusOptionId);
    if (focusOpt) {
      lines.push('');
      if (poll.type === 'rating') {
        const scale = poll.rating_scale === 10 ? 10 : 5;
        lines.push(`<b>Выберите оценку для #${escapeHtml(focusOpt.display_number)} ${escapeHtml(focusOpt.label)}:</b>`);
        const scores = Array.from({ length: scale }, (_, i) => i + 1);
        for (let i = 0; i < scores.length; i += 5) {
          keyboard.push(
            scores.slice(i, i + 5).map((s) => ({
              text: `${rtMap?.get(focusOpt.id) === s ? '✅ ' : '⭐ '}${s}`,
              callback_data: `rt_s:${poll.id}:${focusOpt.id}:${s}`,
            }))
          );
        }
      } else {
        const maxRank = Math.min(3, options.length);
        const currentRank = rkMap?.get(focusOpt.id);
        lines.push(`<b>Назначьте место для #${escapeHtml(focusOpt.display_number)} ${escapeHtml(focusOpt.label)}:</b>`);
        const rankRow: Array<{ text: string; callback_data: string }> = [];
        for (let r = 1; r <= maxRank; r++) {
          const medal = r === 1 ? '🥇 1м' : r === 2 ? '🥈 2м' : '🥉 3м';
          rankRow.push({
            text: currentRank === r ? `✅ ${medal}` : medal,
            callback_data: `rk_s:${poll.id}:${focusOpt.id}:${r}`,
          });
        }
        if (currentRank) {
          rankRow.push({ text: '✖ Убрать', callback_data: `rk_s:${poll.id}:${focusOpt.id}:0` });
        }
        keyboard.push(rankRow);
      }

      keyboard.push([{ text: '⬅️ Назад к вариантам', callback_data: `poll:${poll.id}` }]);
      return { text: lines.join('\n'), reply_markup: { inline_keyboard: keyboard } };
    }
  }

  // Main voting buttons when voting is allowed
  if (canVote) {
    if (poll.type === 'battle' && options.length === 2) {
      keyboard.push(
        options.map((opt) => {
          const selected = savedMap.has(opt.id);
          return {
            text: truncateText(`${selected ? '✅ ' : '🥊 '}#${opt.display_number} ${opt.label}`, 28),
            callback_data: `v:${poll.id}:${opt.id}`,
          };
        })
      );
      if (hasVoted) {
        keyboard.push([{ text: '🗑 Снять голос', callback_data: `unvote:${poll.id}` }]);
      }
    } else if (poll.type === 'photo_gallery' || poll.type === 'standard' || poll.type === 'battle') {
      for (const opt of options) {
        const selected = savedMap.has(opt.id);
        const pct =
          resultsRevealed && totalVotes > 0
            ? Math.round(((aggMap.get(opt.id)?.cnt ?? 0) / totalVotes) * 100)
            : null;
        const suffix = pct !== null ? ` · ${pct}%` : '';
        keyboard.push([
          {
            text: truncateText(`${selected ? '✅ ' : ''}#${opt.display_number} ${opt.label}${suffix}`, 58),
            callback_data: `v:${poll.id}:${opt.id}`,
          },
        ]);
      }
      if (hasVoted) {
        keyboard.push([{ text: '🗑 Снять голос', callback_data: `unvote:${poll.id}` }]);
      }
    } else if (poll.type === 'multiple_choice' && multiSet) {
      lines.push(`\nМожно выбрать до <b>${poll.max_choices}</b> вариантов (выбрано ${multiSet.size}).`);
      for (const opt of options) {
        const checked = multiSet.has(opt.id);
        keyboard.push([
          {
            text: truncateText(`${checked ? '☑️' : '⬜️'} #${opt.display_number} ${opt.label}`, 58),
            callback_data: `mc_t:${poll.id}:${opt.id}`,
          },
        ]);
      }
      keyboard.push([
        {
          text: `💾 Подтвердить выбор (${multiSet.size}/${poll.max_choices})`,
          callback_data: `mc_save:${poll.id}`,
        },
      ]);
      if (hasVoted) {
        keyboard.push([{ text: '🗑 Снять голос', callback_data: `unvote:${poll.id}` }]);
      }
    } else if (poll.type === 'rating' && rtMap) {
      lines.push(`\nНажмите на вариант, чтобы оценить от 1 до ${poll.rating_scale === 10 ? 10 : 5}.`);
      for (const opt of options) {
        const draftScore = rtMap.get(opt.id);
        keyboard.push([
          {
            text: truncateText(
              `#${opt.display_number} ${opt.label}${draftScore ? ` · ⭐ ${draftScore}` : ' · оценить'}`,
              58
            ),
            callback_data: `rt_o:${poll.id}:${opt.id}`,
          },
        ]);
      }
      if (rtMap.size > 0) {
        keyboard.push([
          {
            text: `💾 Сохранить оценки (${rtMap.size}/${options.length})`,
            callback_data: `rt_save:${poll.id}`,
          },
        ]);
      }
      if (hasVoted) {
        keyboard.push([{ text: '🗑 Снять оценки', callback_data: `unvote:${poll.id}` }]);
      }
    } else if (poll.type === 'ranked' && rkMap) {
      lines.push('\nНажмите на вариант, чтобы назначить 1, 2 или 3 место.');
      for (const opt of options) {
        const r = rkMap.get(opt.id);
        const badge = r === 1 ? ' · 🥇 1м' : r === 2 ? ' · 🥈 2м' : r === 3 ? ' · 🥉 3м' : ' · место';
        keyboard.push([
          {
            text: truncateText(`#${opt.display_number} ${opt.label}${badge}`, 58),
            callback_data: `rk_o:${poll.id}:${opt.id}`,
          },
        ]);
      }
      if (rkMap.size > 0) {
        keyboard.push([
          {
            text: `💾 Подтвердить места (${rkMap.size}/${Math.min(3, options.length)})`,
            callback_data: `rk_save:${poll.id}`,
          },
        ]);
      }
      if (hasVoted) {
        keyboard.push([{ text: '🗑 Снять голос', callback_data: `unvote:${poll.id}` }]);
      }
    }
  }

  // Next unvoted poll CTA when user already voted here
  if (hasVoted) {
    const remainingUnvoted = getUnvotedActivePollIds(telegramId, poll.id);
    if (remainingUnvoted.length > 0) {
      keyboard.push([
        {
          text: `➡️ Следующий непройденный (${remainingUnvoted.length})`,
          callback_data: `next_unvoted:${poll.id}`,
        },
      ]);
    }
  }

  const navRow: Array<{ text: string; callback_data: string }> = [];
  if (hasAnyPhotos) {
    navRow.push({ text: '🖼 Показать фото', callback_data: `photos:${poll.id}` });
  }
  navRow.push({ text: '⬅️ К опросам', callback_data: 'polls:all:0' });
  navRow.push({ text: '🏠 Меню', callback_data: 'home' });
  keyboard.push(navRow);

  return { text: lines.join('\n'), reply_markup: { inline_keyboard: keyboard } };
}

async function sendOrEditMessage(
  chatId: number,
  messageId: number | undefined,
  payload: BotScreenPayload,
  withReplyKeyboard = false
): Promise<void> {
  if (messageId) {
    try {
      await callTelegramApi('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: payload.text,
        parse_mode: 'HTML',
        reply_markup: payload.reply_markup,
      });
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('message is not modified')) return;
    }
  }

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text: payload.text,
    parse_mode: 'HTML',
    reply_markup: withReplyKeyboard
      ? { ...payload.reply_markup, ...MAIN_REPLY_KEYBOARD }
      : payload.reply_markup,
  });
}

async function sendPersistentMenuBar(chatId: number, text: string): Promise<void> {
  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    reply_markup: MAIN_REPLY_KEYBOARD,
  }).catch(() => {});
}

async function answerCallback(callbackId: string, text?: string, showAlert = false): Promise<void> {
  await callTelegramApi('answerCallbackQuery', {
    callback_query_id: callbackId,
    text,
    show_alert: showAlert,
  }).catch(() => {});
}

async function openPollInChat(chatId: number, telegramId: string, pollId: number, editMessageId?: number): Promise<void> {
  const data = getPollAndOptions(pollId);
  if (!data) return;
  const { poll, options } = data;

  multiDrafts.delete(draftKey(telegramId, pollId));
  ratingDrafts.delete(draftKey(telegramId, pollId));
  rankDrafts.delete(draftKey(telegramId, pollId));

  const hasPhotos = options.some((o) => Boolean(o.image_url));
  if (hasPhotos && (poll.type === 'photo_gallery' || poll.type === 'battle')) {
    await sendPollOptionPhotos(chatId, poll.title, options);
    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, undefined, payload);
    return;
  }

  const payload = buildPollViewPayload(pollId, telegramId);
  if (payload) await sendOrEditMessage(chatId, editMessageId, payload);
}

async function handleIncomingMessage(msg: TelegramMessage): Promise<void> {
  if (!msg.from || msg.from.is_bot || !msg.text) return;
  const privateChatId = msg.chat.id > 0 ? msg.chat.id : undefined;
  const telegramId = upsertBotUser(msg.from, privateChatId);
  const text = msg.text.trim();
  const chatId = msg.chat.id;

  let credential = '';
  let pollSlugArg = '';

  if (text.startsWith('/start')) {
    const parts = text.split(/\s+/);
    const arg = parts[1] || '';
    if (arg.startsWith('p_')) {
      pollSlugArg = arg.slice(2);
    } else {
      credential = arg;
    }
  } else if (/^\d{6}$/.test(text)) {
    credential = text;
  } else if (text.startsWith('/code')) {
    const parts = text.split(/\s+/);
    credential = parts[1] || '';
  }

  if (credential) {
    const ok = confirmAuthRequestByTokenOrCode(credential, msg.from);
    await sendPersistentMenuBar(
      chatId,
      ok
        ? '✅ Вы успешно авторизовались на сайте <b>PulseVote</b>. Вернитесь в браузер — страница обновится автоматически.'
        : '⚠️ Код авторизации не найден или устарел. Запросите новый код на сайте, либо голосуйте прямо здесь в боте.'
    );
    const home = buildHomeDashboardPayload(telegramId, msg.from.first_name, msg.from.username);
    await sendOrEditMessage(chatId, undefined, home);
    return;
  }

  if (pollSlugArg) {
    const row = db.prepare('SELECT id FROM polls WHERE slug = ?').get(pollSlugArg) as
      | { id: number }
      | undefined;
    if (row) {
      await sendPersistentMenuBar(chatId, '🗳 Открываю голосование...');
      await openPollInChat(chatId, telegramId, row.id);
      return;
    }
  }

  if (text === '🔥 Не пройденные' || text.startsWith('/unvoted')) {
    const listPayload = buildPollListPayload(telegramId, 'unvoted', 0);
    await sendOrEditMessage(chatId, undefined, listPayload);
    return;
  }

  if (text === '🗳 Все опросы' || text.startsWith('/polls') || text.startsWith('/vote')) {
    const listPayload = buildPollListPayload(telegramId, 'all', 0);
    await sendOrEditMessage(chatId, undefined, listPayload);
    return;
  }

  if (text === '📊 Мои голоса' || text.startsWith('/myvotes')) {
    const myVotes = buildMyVotesPayload(telegramId, 0);
    await sendOrEditMessage(chatId, undefined, myVotes);
    return;
  }

  if (text === '🔔 Напоминания' || text.startsWith('/reminders')) {
    const remPayload = buildRemindersPayload(telegramId);
    await sendOrEditMessage(chatId, undefined, remPayload);
    return;
  }

  if (text === '❓ Помощь' || text.startsWith('/help')) {
    const help = buildHelpPayload();
    await sendOrEditMessage(chatId, undefined, help);
    return;
  }

  if (text.startsWith('/start') || text.startsWith('/menu') || text === '🏠 Меню') {
    await sendPersistentMenuBar(chatId, '✨ Меню быстрого доступа активировано.');
    const home = buildHomeDashboardPayload(telegramId, msg.from.first_name, msg.from.username);
    await sendOrEditMessage(chatId, undefined, home);
    return;
  }

  // Fallback for arbitrary text
  const home = buildHomeDashboardPayload(telegramId, msg.from.first_name, msg.from.username);
  await sendOrEditMessage(chatId, undefined, home);
}

async function handleCallbackQuery(cq: TelegramCallbackQuery): Promise<void> {
  if (!cq.from || cq.from.is_bot || !cq.data || !cq.message) return;
  const privateChatId = cq.message.chat.id > 0 ? cq.message.chat.id : undefined;
  const telegramId = upsertBotUser(cq.from, privateChatId);
  const chatId = cq.message.chat.id;
  const messageId = cq.message.message_id;
  const parts = cq.data.split(':');
  const action = parts[0];

  if (action === 'home') {
    const home = buildHomeDashboardPayload(telegramId, cq.from.first_name, cq.from.username);
    await sendOrEditMessage(chatId, messageId, home);
    await answerCallback(cq.id);
    return;
  }

  if (action === 'rem_view') {
    const payload = buildRemindersPayload(telegramId);
    await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id);
    return;
  }

  if (action === 'rem_toggle') {
    const next = !isUserRemindersEnabled(telegramId);
    setUserRemindersEnabled(telegramId, next);
    const payload = buildRemindersPayload(telegramId);
    await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id, next ? 'Напоминания включены' : 'Напоминания отключены');
    return;
  }

  if (action === 'rem_off') {
    setUserRemindersEnabled(telegramId, false);
    await sendOrEditMessage(chatId, messageId, buildRemindersPayload(telegramId));
    await answerCallback(cq.id, 'Напоминания отключены');
    return;
  }

  if (action === 'myvotes') {
    const page = Number(parts[1] || '0');
    const payload = buildMyVotesPayload(telegramId, Number.isInteger(page) ? page : 0);
    await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id);
    return;
  }

  if (action === 'polls') {
    // Supports polls:<filter>:<page> or legacy polls:<page>
    let filter: PollListFilter = 'all';
    let page = 0;
    if (parts.length >= 3) {
      const f = parts[1];
      if (f === 'unvoted' || f === 'all' || f === 'voted' || f === 'ended') filter = f;
      page = Number(parts[2] || '0');
    } else {
      page = Number(parts[1] || '0');
    }
    const payload = buildPollListPayload(telegramId, filter, Number.isInteger(page) ? page : 0);
    await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id);
    return;
  }

  if (action === 'next_unvoted') {
    const excludeId = Number(parts[1] || '0') || undefined;
    const unvoted = getUnvotedActivePollIds(telegramId, excludeId);
    if (unvoted.length === 0) {
      const payload = buildPollListPayload(telegramId, 'unvoted', 0);
      await sendOrEditMessage(chatId, messageId, payload);
      await answerCallback(cq.id, 'Все активные опросы пройдены!');
      return;
    }
    await openPollInChat(chatId, telegramId, unvoted[0], messageId);
    await answerCallback(cq.id);
    return;
  }

  const pollId = Number(parts[1]);
  if (!Number.isInteger(pollId) || pollId <= 0) {
    await answerCallback(cq.id, 'Некорректный опрос', true);
    return;
  }

  const data = getPollAndOptions(pollId);
  if (!data) {
    await answerCallback(cq.id, 'Опрос не найден', true);
    return;
  }
  const { poll, options } = data;
  const validOptionIds = new Set(options.map((o) => o.id));

  if (action === 'poll') {
    await openPollInChat(chatId, telegramId, pollId, messageId);
    await answerCallback(cq.id);
    return;
  }

  if (action === 'photos') {
    await sendPollOptionPhotos(chatId, poll.title, options);
    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, undefined, payload);
    await answerCallback(cq.id);
    return;
  }

  // All mutating actions verify status & allow_vote_change
  if (poll.status === 'paused') {
    await answerCallback(cq.id, 'Голосование временно на паузе', true);
    return;
  }
  if (poll.status === 'ended') {
    await answerCallback(cq.id, 'Голосование уже завершено', true);
    return;
  }

  const savedMap = getSavedVotesMap(pollId, telegramId);
  const hasVoted = savedMap.size > 0;
  if (hasVoted && poll.allow_vote_change !== 1) {
    await answerCallback(cq.id, 'Вы уже проголосовали; изменение отключено', true);
    return;
  }

  if (action === 'unvote') {
    db.prepare('DELETE FROM votes WHERE poll_id = ? AND telegram_id = ?').run(pollId, telegramId);
    multiDrafts.delete(draftKey(telegramId, pollId));
    ratingDrafts.delete(draftKey(telegramId, pollId));
    rankDrafts.delete(draftKey(telegramId, pollId));
    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id, 'Голос снят');
    return;
  }

  if (action === 'v') {
    const optionId = Number(parts[2]);
    if (!validOptionIds.has(optionId)) {
      await answerCallback(cq.id, 'Вариант не найден', true);
      return;
    }

    const now = new Date().toISOString();
    let toast = 'Голос принят!';

    if (savedMap.has(optionId)) {
      db.prepare('DELETE FROM votes WHERE poll_id = ? AND telegram_id = ?').run(pollId, telegramId);
      toast = 'Голос снят';
    } else {
      db.transaction(() => {
        db.prepare('DELETE FROM votes WHERE poll_id = ? AND telegram_id = ?').run(pollId, telegramId);
        db.prepare(
          'INSERT INTO votes (poll_id, option_id, telegram_id, value, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
        ).run(pollId, optionId, telegramId, now, now);
      })();
      toast = hasVoted ? 'Выбор обновлён' : 'Голос принят!';
    }

    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id, toast);
    return;
  }

  if (action === 'mc_t') {
    const optionId = Number(parts[2]);
    if (!validOptionIds.has(optionId)) {
      await answerCallback(cq.id, 'Вариант не найден', true);
      return;
    }
    const set = ensureMultiDraft(telegramId, pollId);
    if (set.has(optionId)) {
      set.delete(optionId);
    } else {
      if (set.size >= poll.max_choices) {
        await answerCallback(cq.id, `Можно выбрать не более ${poll.max_choices}`, true);
        return;
      }
      set.add(optionId);
    }
    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id);
    return;
  }

  if (action === 'mc_save') {
    const set = ensureMultiDraft(telegramId, pollId);
    const chosen = Array.from(set).filter((id) => validOptionIds.has(id));
    if (chosen.length === 0) {
      await answerCallback(cq.id, 'Выберите хотя бы один вариант', true);
      return;
    }
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('DELETE FROM votes WHERE poll_id = ? AND telegram_id = ?').run(pollId, telegramId);
      const ins = db.prepare(
        'INSERT INTO votes (poll_id, option_id, telegram_id, value, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
      );
      for (const optId of chosen) {
        ins.run(pollId, optId, telegramId, now, now);
      }
    })();
    multiDrafts.delete(draftKey(telegramId, pollId));
    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id, 'Выбор сохранён!');
    return;
  }

  if (action === 'rt_o') {
    const optionId = Number(parts[2]);
    const payload = buildPollViewPayload(
      pollId,
      telegramId,
      validOptionIds.has(optionId) ? optionId : undefined
    );
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id);
    return;
  }

  if (action === 'rt_s') {
    const optionId = Number(parts[2]);
    const score = Number(parts[3]);
    const scale = poll.rating_scale === 10 ? 10 : 5;
    if (!validOptionIds.has(optionId) || !Number.isInteger(score) || score < 1 || score > scale) {
      await answerCallback(cq.id, 'Некорректная оценка', true);
      return;
    }
    const map = ensureRatingDraft(telegramId, pollId);
    map.set(optionId, score);
    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id, `Оценка ${score} выбрана`);
    return;
  }

  if (action === 'rt_save') {
    const map = ensureRatingDraft(telegramId, pollId);
    if (map.size === 0) {
      await answerCallback(cq.id, 'Поставьте хотя бы одну оценку', true);
      return;
    }
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('DELETE FROM votes WHERE poll_id = ? AND telegram_id = ?').run(pollId, telegramId);
      const ins = db.prepare(
        'INSERT INTO votes (poll_id, option_id, telegram_id, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const [optId, score] of map.entries()) {
        if (validOptionIds.has(optId)) {
          ins.run(pollId, optId, telegramId, score, now, now);
        }
      }
    })();
    ratingDrafts.delete(draftKey(telegramId, pollId));
    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id, 'Оценки сохранены!');
    return;
  }

  if (action === 'rk_o') {
    const optionId = Number(parts[2]);
    const payload = buildPollViewPayload(
      pollId,
      telegramId,
      validOptionIds.has(optionId) ? optionId : undefined
    );
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id);
    return;
  }

  if (action === 'rk_s') {
    const optionId = Number(parts[2]);
    const rank = Number(parts[3]);
    const maxRank = Math.min(3, options.length);
    if (!validOptionIds.has(optionId) || !Number.isInteger(rank) || rank < 0 || rank > maxRank) {
      await answerCallback(cq.id, 'Некорректное место', true);
      return;
    }
    const map = ensureRankDraft(telegramId, pollId);
    if (rank === 0) {
      map.delete(optionId);
    } else {
      for (const [existingOptId, existingRank] of map.entries()) {
        if (existingRank === rank) map.delete(existingOptId);
      }
      map.set(optionId, rank);
    }
    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id, rank === 0 ? 'Место снято' : `Назначено ${rank} место`);
    return;
  }

  if (action === 'rk_save') {
    const map = ensureRankDraft(telegramId, pollId);
    if (map.size === 0) {
      await answerCallback(cq.id, 'Выберите хотя бы одно призовое место', true);
      return;
    }
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('DELETE FROM votes WHERE poll_id = ? AND telegram_id = ?').run(pollId, telegramId);
      const ins = db.prepare(
        'INSERT INTO votes (poll_id, option_id, telegram_id, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const [optId, rank] of map.entries()) {
        if (validOptionIds.has(optId)) {
          ins.run(pollId, optId, telegramId, rank, now, now);
        }
      }
    })();
    rankDrafts.delete(draftKey(telegramId, pollId));
    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
    await answerCallback(cq.id, 'Места сохранены!');
    return;
  }

  await answerCallback(cq.id);
}

export function getBotReminderStats(): BotReminderStatsDTO {
  const reachableRow = db
    .prepare('SELECT COUNT(*) as cnt FROM bot_user_prefs WHERE bot_chat_id IS NOT NULL')
    .get() as { cnt: number };
  const enabledRow = db
    .prepare(
      'SELECT COUNT(*) as cnt FROM bot_user_prefs WHERE bot_chat_id IS NOT NULL AND reminders_enabled = 1'
    )
    .get() as { cnt: number };

  const intervalRaw = Number(getSetting('bot_remind_interval_hours') || '24');
  const remindIntervalHours =
    Number.isFinite(intervalRaw) && intervalRaw >= 1 ? Math.round(intervalRaw) : 24;

  return {
    botReady: isTelegramBotReady(),
    botUsername: getDiscoveredBotUsername(),
    reachableUsersCount: reachableRow.cnt,
    remindersEnabledCount: enabledRow.cnt,
    autoRemindEnabled: getSetting('bot_auto_remind_enabled') !== 'false',
    remindIntervalHours,
  };
}

export async function sendPollRemindersToUnvoted(opts: {
  pollId?: number;
  kind: 'auto' | 'manual';
  minPollAgeMinutes?: number;
}): Promise<BotRemindResponseDTO> {
  if (!getBotToken()) {
    return { sentCount: 0, skippedCount: 0, failedCount: 0, targetUsersCount: 0 };
  }

  const intervalHours = Math.max(1, Number(getSetting('bot_remind_interval_hours') || '24') || 24);
  const cutoffIso = new Date(Date.now() - intervalHours * 3600 * 1000).toISOString();
  const minAgeCutoffIso = opts.minPollAgeMinutes
    ? new Date(Date.now() - opts.minPollAgeMinutes * 60 * 1000).toISOString()
    : null;

  let activePolls: Array<{ id: number; title: string; type: PollType; created_at: string }>;
  if (opts.pollId) {
    const one = db
      .prepare("SELECT id, title, type, created_at FROM polls WHERE id = ? AND status = 'active'")
      .get(opts.pollId) as { id: number; title: string; type: PollType; created_at: string } | undefined;
    activePolls = one ? [one] : [];
  } else {
    activePolls = db
      .prepare(
        "SELECT id, title, type, created_at FROM polls WHERE status = 'active' AND is_public_in_feed = 1 ORDER BY id DESC"
      )
      .all() as Array<{ id: number; title: string; type: PollType; created_at: string }>;
  }

  if (minAgeCutoffIso) {
    activePolls = activePolls.filter((p) => p.created_at <= minAgeCutoffIso);
  }

  if (activePolls.length === 0) {
    return { sentCount: 0, skippedCount: 0, failedCount: 0, targetUsersCount: 0 };
  }

  const recipients = db
    .prepare(
      `SELECT p.telegram_id, p.bot_chat_id, u.first_name
       FROM bot_user_prefs p
       JOIN users u ON u.telegram_id = p.telegram_id
       WHERE p.bot_chat_id IS NOT NULL AND p.reminders_enabled = 1`
    )
    .all() as Array<{ telegram_id: string; bot_chat_id: number; first_name: string }>;

  let sentCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  const hasVoteStmt = db.prepare('SELECT 1 FROM votes WHERE poll_id = ? AND telegram_id = ? LIMIT 1');
  const recentLogStmt = db.prepare(
    'SELECT 1 FROM bot_reminder_log WHERE telegram_id = ? AND poll_id = ? AND sent_at > ? LIMIT 1'
  );
  const insertLogStmt = db.prepare(
    'INSERT INTO bot_reminder_log (telegram_id, poll_id, kind, sent_at) VALUES (?, ?, ?, ?)'
  );
  const updateUserRemindedStmt = db.prepare(
    'UPDATE bot_user_prefs SET last_reminded_at = ?, updated_at = ? WHERE telegram_id = ?'
  );

  for (const user of recipients) {
    const duePolls = activePolls.filter((poll) => {
      if (hasVoteStmt.get(poll.id, user.telegram_id)) return false;
      if (opts.kind === 'auto' && recentLogStmt.get(user.telegram_id, poll.id, cutoffIso)) {
        return false;
      }
      return true;
    });

    if (duePolls.length === 0) {
      skippedCount += 1;
      continue;
    }

    const lines: string[] = [
      `🔔 <b>Напоминание о голосовании</b>`,
      `${escapeHtml(user.first_name)}, у вас ${
        duePolls.length === 1 ? 'есть непройденный опрос' : `есть непройденные опросы (${duePolls.length})`
      }:`,
      '',
    ];

    const keyboard: InlineKeyboard = [];
    duePolls.slice(0, 5).forEach((p, idx) => {
      lines.push(`${idx + 1}. ${BOT_TYPE_ICONS[p.type]} <b>${escapeHtml(p.title)}</b>`);
      keyboard.push([
        {
          text: truncateText(`🗳 Проголосовать: ${p.title}`, 56),
          callback_data: `poll:${p.id}`,
        },
      ]);
    });

    if (duePolls.length > 5) {
      lines.push(`\n<i>…и ещё ${duePolls.length - 5} непройденных опросов.</i>`);
      keyboard.push([
        {
          text: `⏳ Открыть все непройденные (${duePolls.length})`,
          callback_data: 'polls:unvoted:0',
        },
      ]);
    }

    keyboard.push([{ text: '🔕 Отключить напоминания', callback_data: 'rem_off' }]);

    try {
      await callTelegramApi('sendMessage', {
        chat_id: user.bot_chat_id,
        text: lines.join('\n'),
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: keyboard },
      });

      const now = new Date().toISOString();
      db.transaction(() => {
        for (const p of duePolls) {
          insertLogStmt.run(user.telegram_id, p.id, opts.kind, now);
        }
        updateUserRemindedStmt.run(now, now, user.telegram_id);
      })();
      sentCount += 1;
    } catch (err) {
      failedCount += 1;
      const errMsg = err instanceof Error ? err.message : '';
      if (errMsg.includes('403') || errMsg.includes('blocked') || errMsg.includes('deactivated')) {
        setUserRemindersEnabled(user.telegram_id, false);
      }
    }
  }

  return {
    sentCount,
    skippedCount,
    failedCount,
    targetUsersCount: recipients.length,
  };
}

async function runAutoRemindersIfEnabled(): Promise<void> {
  if (getSetting('bot_auto_remind_enabled') === 'false') return;
  await sendPollRemindersToUnvoted({ kind: 'auto', minPollAgeMinutes: 5 }).catch(() => {});
}

export function startTelegramBotPolling(): void {
  if (pollingStarted) return;
  const token = getBotToken();
  if (!token) return;

  pollingStarted = true;
  let offset = 0;

  const loop = async () => {
    await ensureBotIdentity();
    await callTelegramApi('setMyCommands', {
      commands: [
        { command: 'start', description: 'Главное меню и регистрация' },
        { command: 'unvoted', description: 'Не пройденные опросы' },
        { command: 'polls', description: 'Все голосования' },
        { command: 'myvotes', description: 'Мои голоса и статистика' },
        { command: 'reminders', description: 'Настройки напоминаний' },
        { command: 'help', description: 'Справка по боту' },
      ],
    }).catch(() => {});

    while (pollingStarted) {
      try {
        db.prepare('DELETE FROM auth_requests WHERE expires_at <= ?').run(new Date().toISOString());

        const updates = await callTelegramApi<TelegramUpdate[]>('getUpdates', {
          offset,
          timeout: 25,
          allowed_updates: ['message', 'callback_query'],
        });

        if (updates && updates.length > 0) {
          for (const upd of updates) {
            offset = Math.max(offset, upd.update_id + 1);
            if (upd.message) {
              await handleIncomingMessage(upd.message).catch(() => {});
            } else if (upd.callback_query) {
              await handleCallbackQuery(upd.callback_query).catch(() => {});
            }
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('409')) {
          await callTelegramApi('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
        }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  };

  void loop();

  if (!reminderTimerStarted) {
    reminderTimerStarted = true;
    setTimeout(() => {
      void runAutoRemindersIfEnabled();
    }, 60 * 1000);
    setInterval(() => {
      void runAutoRemindersIfEnabled();
    }, 15 * 60 * 1000);
  }
}
