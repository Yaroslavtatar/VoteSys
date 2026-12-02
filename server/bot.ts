import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { db, UPLOADS_DIR } from './db.ts';
import type { PollStatus, PollType } from '../src/types.ts';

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
  chat: { id: number };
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
}

interface DbPollOptionRow {
  id: number;
  display_number: string;
  label: string;
  subtitle: string | null;
  image_url: string | null;
}

let cachedBotUsername: string | null = null;
let pollingStarted = false;

// Ephemeral per-user draft state for multi-step bot voting (multiple_choice, rating, ranked)
const multiDrafts = new Map<string, Set<number>>();
const ratingDrafts = new Map<string, Map<number, number>>();
const rankDrafts = new Map<string, Map<number, number>>();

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

function upsertBotUser(from: TelegramApiUser): string {
  const telegramId = String(from.id);
  const now = new Date().toISOString();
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
  return telegramId;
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

  const byCode = !byToken && /^\d{6}$/.test(clean)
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
  // Telegram sendPhoto/sendMediaGroup expects JPEG/PNG; convert WebP/other formats on the fly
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

async function sendPollOptionPhotos(chatId: number, pollTitle: string, options: DbPollOptionRow[]): Promise<void> {
  const withPhotos = options.filter((o) => Boolean(o.image_url));
  if (withPhotos.length === 0) return;

  // Telegram sendMediaGroup allows 2..10 items; single photo uses sendPhoto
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

function buildPollListPayload(telegramId: string, page = 0): {
  text: string;
  reply_markup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const polls = db
    .prepare(
      `SELECT id, title, type, status
       FROM polls
       WHERE is_public_in_feed = 1
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, id DESC`
    )
    .all() as Array<{ id: number; title: string; type: PollType; status: PollStatus }>;

  if (polls.length === 0) {
    return {
      text: '<b>PulseVote</b>\n\nАктивных голосований пока нет. Загляните чуть позже.',
      reply_markup: {
        inline_keyboard: [[{ text: '🔄 Обновить', callback_data: 'polls:0' }]],
      },
    };
  }

  const votedPollIds = new Set(
    (
      db
        .prepare('SELECT DISTINCT poll_id FROM votes WHERE telegram_id = ?')
        .all(telegramId) as Array<{ poll_id: number }>
    ).map((r) => r.poll_id)
  );

  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(polls.length / pageSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = polls.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = slice.map((p) => {
    const statusIcon = p.status === 'active' ? '🟢' : p.status === 'paused' ? '⏸' : '🏁';
    const votedIcon = votedPollIds.has(p.id) ? ' ✅' : '';
    return [
      {
        text: truncateText(`${statusIcon} ${p.title}${votedIcon}`, 58),
        callback_data: `poll:${p.id}`,
      },
    ];
  });

  if (totalPages > 1) {
    const navRow: Array<{ text: string; callback_data: string }> = [];
    if (safePage > 0) navRow.push({ text: '⬅️ Назад', callback_data: `polls:${safePage - 1}` });
    navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `polls:${safePage}` });
    if (safePage < totalPages - 1) navRow.push({ text: 'Вперёд ➡️', callback_data: `polls:${safePage + 1}` });
    keyboard.push(navRow);
  }

  keyboard.push([{ text: '🔄 Обновить список', callback_data: `polls:${safePage}` }]);

  return {
    text:
      `<b>PulseVote — Голосования</b>\n` +
      `Вы автоматически зарегистрированы в системе.\n` +
      `Выберите опрос ниже, чтобы проголосовать прямо здесь:`,
    reply_markup: { inline_keyboard: keyboard },
  };
}

function getPollAndOptions(pollId: number): { poll: DbPollRow; options: DbPollOptionRow[] } | null {
  const poll = db
    .prepare(
      `SELECT id, slug, title, description, type, status, is_public_in_feed, allow_vote_change, max_choices, rating_scale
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
): {
  text: string;
  reply_markup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} | null {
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

  const statusLine =
    poll.status === 'active'
      ? '🟢 Идёт голосование'
      : poll.status === 'paused'
        ? '⏸ Приостановлено администратором'
        : '🏁 Завершено (итоги открыты)';

  const lines: string[] = [
    `<b>${escapeHtml(poll.title)}</b>`,
    `${BOT_TYPE_LABELS[poll.type]} · ${statusLine}`,
  ];

  if (poll.description) {
    lines.push(`\n${escapeHtml(poll.description)}`);
  }

  lines.push('');

  const multiSet = poll.type === 'multiple_choice' ? ensureMultiDraft(telegramId, pollId) : null;
  const rtMap = poll.type === 'rating' ? ensureRatingDraft(telegramId, pollId) : null;
  const rkMap = poll.type === 'ranked' ? ensureRankDraft(telegramId, pollId) : null;

  for (const opt of options) {
    const agg = aggMap.get(opt.id);
    const cnt = agg?.cnt ?? 0;
    let statText = '';
    if (resultsRevealed) {
      if (poll.type === 'rating') {
        const scale = poll.rating_scale === 10 ? 10 : 5;
        statText = ` — ⭐ ${(agg?.avg_val ?? 0).toFixed(1)}/${scale} (${cnt})`;
      } else if (poll.type === 'ranked') {
        const pts = agg?.ranked_points ?? 0;
        const pct = totalPoints > 0 ? Math.round((pts / totalPoints) * 100) : 0;
        statText = ` — ${pts} б. (${pct}%)`;
      } else {
        const pct = totalVotes > 0 ? Math.round((cnt / totalVotes) * 100) : 0;
        statText = ` — ${cnt} (${pct}%)`;
      }
    }

    const mark = savedMap.has(opt.id) ? '✅ ' : '';
    const sub = opt.subtitle ? ` <i>(${escapeHtml(opt.subtitle)})</i>` : '';
    lines.push(`${mark}<b>#${escapeHtml(opt.display_number)}</b> ${escapeHtml(opt.label)}${sub}${statText}`);
  }

  lines.push('');
  lines.push(
    resultsRevealed
      ? `Участников: ${totalVotersRow.cnt}`
      : 'Результаты откроются сразу после вашего голоса.'
  );

  if (hasVoted && poll.status === 'active' && poll.allow_vote_change !== 1) {
    lines.push('🔒 Вы уже проголосовали (изменение отключено).');
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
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
              text: `${rtMap?.get(focusOpt.id) === s ? '✅ ' : ''}${s}`,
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

  // Main option buttons when voting is permitted
  if (canVote) {
    if (poll.type === 'photo_gallery' || poll.type === 'standard' || poll.type === 'battle') {
      for (const opt of options) {
        const selected = savedMap.has(opt.id);
        const pct = resultsRevealed && totalVotes > 0 ? Math.round(((aggMap.get(opt.id)?.cnt ?? 0) / totalVotes) * 100) : null;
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
      lines.push(`\nМожно выбрать до ${poll.max_choices} вариантов (выбрано ${multiSet.size}).`);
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
          text: `💾 Сохранить выбор (${multiSet.size}/${poll.max_choices})`,
          callback_data: `mc_save:${poll.id}`,
        },
      ]);
      if (hasVoted) {
        keyboard.push([{ text: '🗑 Снять голос', callback_data: `unvote:${poll.id}` }]);
      }
    } else if (poll.type === 'rating' && rtMap) {
      lines.push(`\nНажмите на вариант, чтобы поставить оценку от 1 до ${poll.rating_scale === 10 ? 10 : 5}.`);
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
        const badge = r === 1 ? ' · 🥇 1м' : r === 2 ? ' · 🥈 2м' : r === 3 ? ' · 🥉 3м' : ' · выбрать место';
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

  const navRow: Array<{ text: string; callback_data: string }> = [];
  if (hasAnyPhotos) {
    navRow.push({ text: '🖼 Показать фото', callback_data: `photos:${poll.id}` });
  }
  navRow.push({ text: '⬅️ Все опросы', callback_data: 'polls:0' });
  keyboard.push(navRow);

  return { text: lines.join('\n'), reply_markup: { inline_keyboard: keyboard } };
}

async function sendOrEditMessage(
  chatId: number,
  messageId: number | undefined,
  payload: {
    text: string;
    reply_markup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
  }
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
      // Fallback to sending new message if message cannot be edited
    }
  }

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text: payload.text,
    parse_mode: 'HTML',
    reply_markup: payload.reply_markup,
  });
}

async function answerCallback(callbackId: string, text?: string, showAlert = false): Promise<void> {
  await callTelegramApi('answerCallbackQuery', {
    callback_query_id: callbackId,
    text,
    show_alert: showAlert,
  }).catch(() => {});
}

async function handleIncomingMessage(msg: TelegramMessage): Promise<void> {
  if (!msg.from || msg.from.is_bot || !msg.text) return;
  const telegramId = upsertBotUser(msg.from);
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
    if (ok) {
      await callTelegramApi('sendMessage', {
        chat_id: chatId,
        text: 'Вы успешно авторизовались на сайте PulseVote. Вернитесь в браузер — страница обновится автоматически.\n\nВы также можете голосовать прямо здесь в боте:',
        reply_markup: {
          inline_keyboard: [[{ text: '🗳 Открыть голосования в боте', callback_data: 'polls:0' }]],
        },
      });
    } else {
      await callTelegramApi('sendMessage', {
        chat_id: chatId,
        text: 'Код авторизации не найден или устарел. Запросите новый код на сайте, либо голосуйте прямо в боте:',
        reply_markup: {
          inline_keyboard: [[{ text: '🗳 Открыть голосования в боте', callback_data: 'polls:0' }]],
        },
      });
    }
    return;
  }

  if (pollSlugArg) {
    const row = db.prepare('SELECT id FROM polls WHERE slug = ?').get(pollSlugArg) as
      | { id: number }
      | undefined;
    if (row) {
      const data = getPollAndOptions(row.id);
      if (data && (data.poll.type === 'photo_gallery' || data.poll.type === 'battle')) {
        await sendPollOptionPhotos(chatId, data.poll.title, data.options);
      }
      const payload = buildPollViewPayload(row.id, telegramId);
      if (payload) {
        await sendOrEditMessage(chatId, undefined, payload);
        return;
      }
    }
  }

  if (
    text.startsWith('/start') ||
    text.startsWith('/polls') ||
    text.startsWith('/vote')
  ) {
    const listPayload = buildPollListPayload(telegramId, 0);
    await sendOrEditMessage(chatId, undefined, listPayload);
    return;
  }

  await callTelegramApi('sendMessage', {
    chat_id: chatId,
    text: 'Используйте команду /polls, чтобы проголосовать прямо в боте, или отправьте 6-значный код с сайта для входа в браузере.',
    reply_markup: {
      inline_keyboard: [[{ text: '🗳 Список голосований', callback_data: 'polls:0' }]],
    },
  });
}

async function handleCallbackQuery(cq: TelegramCallbackQuery): Promise<void> {
  if (!cq.from || cq.from.is_bot || !cq.data || !cq.message) return;
  const telegramId = upsertBotUser(cq.from);
  const chatId = cq.message.chat.id;
  const messageId = cq.message.message_id;
  const parts = cq.data.split(':');
  const action = parts[0];

  if (action === 'polls') {
    const page = Number(parts[1] || '0');
    const payload = buildPollListPayload(telegramId, Number.isInteger(page) ? page : 0);
    await sendOrEditMessage(chatId, messageId, payload);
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
    // Reset any stale drafts when opening fresh from list
    multiDrafts.delete(draftKey(telegramId, pollId));
    ratingDrafts.delete(draftKey(telegramId, pollId));
    rankDrafts.delete(draftKey(telegramId, pollId));

    if (poll.type === 'photo_gallery' || poll.type === 'battle') {
      const hasPhotos = options.some((o) => Boolean(o.image_url));
      if (hasPhotos) {
        await sendPollOptionPhotos(chatId, poll.title, options);
        const payload = buildPollViewPayload(pollId, telegramId);
        if (payload) await sendOrEditMessage(chatId, undefined, payload);
        await answerCallback(cq.id);
        return;
      }
    }

    const payload = buildPollViewPayload(pollId, telegramId);
    if (payload) await sendOrEditMessage(chatId, messageId, payload);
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
    const payload = buildPollViewPayload(pollId, telegramId, validOptionIds.has(optionId) ? optionId : undefined);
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
    const payload = buildPollViewPayload(pollId, telegramId, validOptionIds.has(optionId) ? optionId : undefined);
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
        { command: 'polls', description: 'Список голосований' },
        { command: 'start', description: 'Регистрация и вход' },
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
}
