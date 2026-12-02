import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  db,
  initDatabase,
  UPLOADS_DIR,
  getSetting,
  setSetting,
  setSettingIfUnset,
  generateUniqueSlug,
} from './server/db.ts';
import { optimizeUploadedAudio, optimizeUploadedImage } from './server/media.ts';
import {
  ensureBotIdentity,
  fetchTelegramChatProfile,
  getBotReminderStats,
  getBotToken,
  getDiscoveredBotUsername,
  isTelegramBotReady,
  sendPollRemindersToUnvoted,
  startTelegramBotPolling,
} from './server/bot.ts';
import {
  TG_SESSION_COOKIE,
  ADMIN_SESSION_COOKIE,
  parseCookies,
  signSessionToken,
  verifySessionToken,
  setSecureCookie,
  clearSecureCookie,
  hashAdminPassword,
  verifyScryptPassword,
  verifyPlainSecretEqual,
  getEnvAdminTelegramIds,
  isTelegramUserAllowedAsAdmin,
  verifyMutationOrigin,
} from './server/auth.ts';
import type {
  AdminStatusDTO,
  AdminUserIdentityDTO,
  AdminUserVoteItem,
  AdminVoteAuditRow,
  BotAuthStartDTO,
  MusicSettingsDTO,
  MusicTrackDTO,
  PollDTO,
  PollOptionDTO,
  PollStatus,
  PollType,
  TelegramUser,
  TelegramVerifyResultDTO,
  UserSelectionDTO,
} from './src/types.ts';

initDatabase();
startTelegramBotPolling();

const PORT = Number(process.env.PORT || 3000);
const HOST = (process.env.HOST || '0.0.0.0').trim();
const isProduction = process.env.NODE_ENV === 'production';

const VALID_POLL_TYPES: PollType[] = [
  'photo_gallery',
  'standard',
  'multiple_choice',
  'rating',
  'battle',
  'ranked',
];
const VALID_POLL_STATUSES: PollStatus[] = ['active', 'paused', 'ended'];

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

// Safe URL sanitizer for stored image/audio URLs
function isSafeAssetUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (
    trimmed.startsWith('/media/') ||
    trimmed.startsWith('/src/assets/') ||
    trimmed === 'builtin://ambient-dark-pad'
  ) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function getSessionTelegramUser(req: Request): TelegramUser | null {
  const cookies = parseCookies(req);
  const token = cookies[TG_SESSION_COOKIE];
  const telegramId = verifySessionToken(token, 'tg');
  if (!telegramId) return null;

  const row = db
    .prepare(
      'SELECT telegram_id, username, first_name, last_name, photo_url FROM users WHERE telegram_id = ?'
    )
    .get(telegramId) as
    | {
        telegram_id: string;
        username: string | null;
        first_name: string;
        last_name: string | null;
        photo_url: string | null;
      }
    | undefined;

  if (!row) return null;
  return {
    telegramId: row.telegram_id,
    username: row.username,
    firstName: row.first_name,
    lastName: row.last_name,
    photoUrl: row.photo_url,
  };
}

function upsertTelegramUser(user: TelegramUser): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (telegram_id, username, first_name, last_name, photo_url, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(telegram_id) DO UPDATE SET
       username = excluded.username,
       first_name = excluded.first_name,
       last_name = excluded.last_name,
       photo_url = excluded.photo_url,
       last_login_at = excluded.last_login_at`
  ).run(user.telegramId, user.username, user.firstName, user.lastName, user.photoUrl, now, now);
}

function requireTelegramUser(req: Request, res: Response, next: NextFunction): void {
  const user = getSessionTelegramUser(req);
  if (!user) {
    res.status(401).json({ error: 'Требуется авторизация через Telegram' });
    return;
  }
  (req as Request & { tgUser: TelegramUser }).tgUser = user;
  next();
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const cookies = parseCookies(req);
  const sub = verifySessionToken(cookies[ADMIN_SESSION_COOKIE], 'admin');
  if (!sub) {
    res.status(401).json({ error: 'Требуется авторизация администратора' });
    return;
  }

  const envAdminIds = getEnvAdminTelegramIds();
  const botConfigured = isTelegramBotReady();
  const claimedId = getSetting('claimed_admin_telegram_id');
  const tgUser = getSessionTelegramUser(req);

  if (envAdminIds.length > 0) {
    if (!tgUser || !envAdminIds.includes(tgUser.telegramId)) {
      res.status(403).json({ error: 'Ваш Telegram ID не входит в список администраторов' });
      return;
    }
  } else if (botConfigured && claimedId) {
    if (!tgUser || tgUser.telegramId !== claimedId) {
      res.status(403).json({ error: 'Доступ разрешён только привязанному Telegram ID владельца' });
      return;
    }
  }

  next();
}

function buildMusicSettings(includeInactive: boolean): MusicSettingsDTO {
  const enabled = getSetting('music_enabled') !== 'false';
  const autoplay = getSetting('music_autoplay') !== 'false';
  const loop = getSetting('music_loop') !== 'false';
  const volumeRaw = Number(getSetting('music_volume') || '0.10');
  const volume = Number.isFinite(volumeRaw) ? Math.min(1, Math.max(0, volumeRaw)) : 0.10;

  const query = includeInactive
    ? 'SELECT id, title, artist, audio_url, sort_order, is_active, created_at FROM music_tracks ORDER BY sort_order ASC, id ASC'
    : 'SELECT id, title, artist, audio_url, sort_order, is_active, created_at FROM music_tracks WHERE is_active = 1 ORDER BY sort_order ASC, id ASC';

  const rows = db.prepare(query).all() as Array<{
    id: number;
    title: string;
    artist: string | null;
    audio_url: string;
    sort_order: number;
    is_active: number;
    created_at: string;
  }>;

  const tracks: MusicTrackDTO[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    artist: r.artist,
    audioUrl: r.audio_url,
    sortOrder: r.sort_order,
    isActive: r.is_active === 1,
    createdAt: r.created_at,
  }));

  return { enabled, autoplay, loop, volume, tracks };
}

interface RawPollRow {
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

function buildPollsForUser(
  telegramId: string | null,
  includeHidden: boolean,
  forceRevealResults: boolean,
  slugFilter?: string
): PollDTO[] {
  let pollRows: RawPollRow[];

  if (slugFilter !== undefined) {
    pollRows = db
      .prepare(
        `SELECT id, slug, title, description, type, status, is_public_in_feed, allow_vote_change, max_choices, rating_scale, created_at
         FROM polls WHERE slug = ?`
      )
      .all(slugFilter) as RawPollRow[];
  } else if (includeHidden) {
    pollRows = db
      .prepare(
        `SELECT id, slug, title, description, type, status, is_public_in_feed, allow_vote_change, max_choices, rating_scale, created_at
         FROM polls
         ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, id DESC`
      )
      .all() as RawPollRow[];
  } else {
    pollRows = db
      .prepare(
        `SELECT id, slug, title, description, type, status, is_public_in_feed, allow_vote_change, max_choices, rating_scale, created_at
         FROM polls
         WHERE is_public_in_feed = 1
         ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, id DESC`
      )
      .all() as RawPollRow[];
  }

  const optionStmt = db.prepare(
    'SELECT id, poll_id, sort_order, display_number, label, subtitle, image_url FROM poll_options WHERE poll_id = ? ORDER BY sort_order ASC, id ASC'
  );
  const voteAggStmt = db.prepare(
    `SELECT
       option_id,
       COUNT(*) as cnt,
       COALESCE(SUM(value), 0) as sum_val,
       COALESCE(AVG(value), 0) as avg_val,
       COALESCE(SUM(CASE WHEN value = 1 THEN 1 ELSE 0 END), 0) as rank1_cnt,
       COALESCE(SUM(CASE WHEN value = 1 THEN 3 WHEN value = 2 THEN 2 WHEN value = 3 THEN 1 ELSE 0 END), 0) as ranked_points
     FROM votes
     WHERE poll_id = ?
     GROUP BY option_id`
  );
  const totalVotersStmt = db.prepare(
    'SELECT COUNT(DISTINCT telegram_id) as cnt FROM votes WHERE poll_id = ?'
  );
  const userVotesStmt = db.prepare(
    'SELECT option_id, value FROM votes WHERE poll_id = ? AND telegram_id = ? ORDER BY value ASC, id ASC'
  );

  return pollRows.map((p) => {
    const rawOptions = optionStmt.all(p.id) as Array<{
      id: number;
      poll_id: number;
      sort_order: number;
      display_number: string;
      label: string;
      subtitle: string | null;
      image_url: string | null;
    }>;

    const userVoteRows = telegramId
      ? (userVotesStmt.all(p.id, telegramId) as Array<{ option_id: number; value: number }>)
      : [];

    const userSelections: UserSelectionDTO[] = userVoteRows.map((r) => ({
      optionId: r.option_id,
      value: r.value,
    }));
    const userVoteOptionId = userSelections.length > 0 ? userSelections[0].optionId : null;
    const hasVoted = userSelections.length > 0;
    const resultsRevealed = forceRevealResults || p.status === 'ended' || hasVoted;

    const aggRows = voteAggStmt.all(p.id) as Array<{
      option_id: number;
      cnt: number;
      sum_val: number;
      avg_val: number;
      rank1_cnt: number;
      ranked_points: number;
    }>;

    const aggMap = new Map<
      number,
      { cnt: number; sumVal: number; avgVal: number; rank1Cnt: number; rankedPoints: number }
    >();
    let totalVotes = 0;
    let totalRankedPoints = 0;

    for (const row of aggRows) {
      aggMap.set(row.option_id, {
        cnt: row.cnt,
        sumVal: row.sum_val,
        avgVal: row.avg_val,
        rank1Cnt: row.rank1_cnt,
        rankedPoints: row.ranked_points,
      });
      totalVotes += row.cnt;
      totalRankedPoints += row.ranked_points;
    }

    const votersRow = totalVotersStmt.get(p.id) as { cnt: number } | undefined;
    const totalVoters = votersRow ? votersRow.cnt : 0;
    const ratingScale: 5 | 10 = p.rating_scale === 10 ? 10 : 5;

    const options: PollOptionDTO[] = rawOptions.map((opt) => {
      const base: PollOptionDTO = {
        id: opt.id,
        pollId: opt.poll_id,
        sortOrder: opt.sort_order,
        displayNumber: opt.display_number,
        label: opt.label,
        subtitle: opt.subtitle,
        imageUrl: opt.image_url,
      };

      if (resultsRevealed) {
        const agg = aggMap.get(opt.id);
        const count = agg ? agg.cnt : 0;
        base.voteCount = count;

        if (p.type === 'rating') {
          const avg = agg ? Math.round(agg.avgVal * 100) / 100 : 0;
          base.averageScore = avg;
          base.percentage = ratingScale > 0 ? Math.round((avg / ratingScale) * 100) : 0;
        } else if (p.type === 'ranked') {
          const pts = agg ? agg.rankedPoints : 0;
          base.points = pts;
          base.firstPlaceCount = agg ? agg.rank1Cnt : 0;
          base.percentage = totalRankedPoints > 0 ? Math.round((pts / totalRankedPoints) * 100) : 0;
        } else {
          base.percentage = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
        }
      }

      return base;
    });

    return {
      id: p.id,
      slug: p.slug,
      title: p.title,
      description: p.description,
      type: p.type,
      status: p.status,
      isPublicInFeed: p.is_public_in_feed === 1,
      allowVoteChange: p.allow_vote_change === 1,
      maxChoices: p.max_choices,
      ratingScale,
      createdAt: p.created_at,
      totalVoters: resultsRevealed ? totalVoters : 0,
      totalVotes: resultsRevealed ? totalVotes : 0,
      userVoteOptionId,
      userSelections,
      hasVoted,
      resultsRevealed,
      options,
    };
  });
}

// Safe media serving with strict path confinement
app.get('/media/:filename', (req: Request, res: Response) => {
  const safeName = path.basename(req.params.filename || '');
  if (!safeName || safeName !== req.params.filename) {
    res.status(400).json({ error: 'Некорректное имя файла' });
    return;
  }
  const resolved = path.resolve(UPLOADS_DIR, safeName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    res.status(403).json({ error: 'Доступ запрещён' });
    return;
  }
  if (!fs.existsSync(resolved)) {
    res.status(404).json({ error: 'Файл не найден' });
    return;
  }
  // Имена файлов случайные и неизменяемые, поэтому кэшируем надолго
  res.sendFile(resolved, { maxAge: '365d', immutable: true });
});

// Apply Origin/CSRF protection to all mutating API requests
app.use('/api', verifyMutationOrigin);

// Public config (only public bot username & music config, never secrets)
app.get('/api/config/public', async (_req: Request, res: Response) => {
  const botUsername = (await ensureBotIdentity()) || getDiscoveredBotUsername();
  res.json({
    telegramBotConfigured: Boolean(getBotToken() && botUsername),
    telegramBotUsername: botUsername || null,
    music: buildMusicSettings(false),
  });
});

// Telegram Bot Auth endpoints
app.get('/api/auth/me', (req: Request, res: Response) => {
  const user = getSessionTelegramUser(req);
  res.json({ user });
});

app.post('/api/auth/bot/start', async (_req: Request, res: Response) => {
  const botToken = getBotToken();
  const botUsername = (await ensureBotIdentity()) || getDiscoveredBotUsername();
  if (!botToken || !botUsername) {
    res.status(503).json({ error: 'TELEGRAM_BOT_TOKEN не настроен на сервере' });
    return;
  }

  const token = crypto.randomBytes(12).toString('hex');
  const code = String(crypto.randomInt(100000, 1000000));
  const clientSecret = crypto.randomBytes(16).toString('hex');
  const expiresInSeconds = 300;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiresInSeconds * 1000).toISOString();

  db.prepare(
    `INSERT INTO auth_requests (token, code, client_secret, status, expires_at, created_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`
  ).run(token, code, clientSecret, expiresAt, now.toISOString());

  const payload: BotAuthStartDTO = {
    token,
    code,
    clientSecret,
    botUsername,
    deepLink: `https://t.me/${botUsername}?start=${token}`,
    expiresInSeconds,
  };
  res.json(payload);
});

app.post('/api/auth/bot/poll', (req: Request, res: Response) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const clientSecret = typeof req.body?.clientSecret === 'string' ? req.body.clientSecret.trim() : '';
  if (!token || !clientSecret) {
    res.status(400).json({ error: 'Некорректные параметры проверки авторизации' });
    return;
  }

  const row = db
    .prepare(
      `SELECT token, client_secret, status, telegram_id, username, first_name, last_name, expires_at
       FROM auth_requests WHERE token = ?`
    )
    .get(token) as
    | {
        token: string;
        client_secret: string;
        status: string;
        telegram_id: string | null;
        username: string | null;
        first_name: string | null;
        last_name: string | null;
        expires_at: string;
      }
    | undefined;

  if (!row || !verifyPlainSecretEqual(clientSecret, row.client_secret)) {
    res.status(404).json({ error: 'Запрос авторизации не найден' });
    return;
  }

  if (row.expires_at <= new Date().toISOString()) {
    db.prepare('DELETE FROM auth_requests WHERE token = ?').run(token);
    res.status(410).json({ error: 'Время ожидания входа истекло, запросите новый код' });
    return;
  }

  if (row.status === 'pending') {
    res.json({ status: 'pending' });
    return;
  }

  if (row.status === 'confirmed' && row.telegram_id && row.first_name) {
    const claimed = db
      .prepare("UPDATE auth_requests SET status = 'claimed' WHERE token = ? AND status = 'confirmed'")
      .run(token);
    if (claimed.changes === 0) {
      res.status(409).json({ error: 'Код уже использован' });
      return;
    }

    const verifiedUser: TelegramUser = {
      telegramId: row.telegram_id,
      username: row.username,
      firstName: row.first_name,
      lastName: row.last_name,
      photoUrl: null,
    };

    upsertTelegramUser(verifiedUser);
    const sessionToken = signSessionToken(verifiedUser.telegramId, 'tg', 7 * 24 * 3600);
    setSecureCookie(res, TG_SESSION_COOKIE, sessionToken, 7 * 24 * 3600);
    res.json({ status: 'confirmed', user: verifiedUser });
    return;
  }

  res.status(409).json({ error: 'Сессия авторизации уже завершена' });
});

app.post('/api/auth/logout', (_req: Request, res: Response) => {
  clearSecureCookie(res, TG_SESSION_COOKIE);
  res.json({ ok: true });
});

// Authenticated User Polls & Voting
app.get('/api/polls', requireTelegramUser, (req: Request, res: Response) => {
  const tgUser = (req as Request & { tgUser: TelegramUser }).tgUser;
  const polls = buildPollsForUser(tgUser.telegramId, false, false);
  res.json({ polls });
});

app.get('/api/polls/s/:slug', requireTelegramUser, (req: Request, res: Response) => {
  const tgUser = (req as Request & { tgUser: TelegramUser }).tgUser;
  const slug = typeof req.params.slug === 'string' ? req.params.slug.trim() : '';
  if (!slug) {
    res.status(400).json({ error: 'Некорректная ссылка на опрос' });
    return;
  }
  const found = buildPollsForUser(tgUser.telegramId, true, false, slug);
  if (found.length === 0) {
    res.status(404).json({ error: 'Голосование не найдено' });
    return;
  }
  res.json({ poll: found[0] });
});

app.post('/api/polls/:id/vote', requireTelegramUser, (req: Request, res: Response) => {
  const tgUser = (req as Request & { tgUser: TelegramUser }).tgUser;
  const pollId = Number(req.params.id);

  if (!Number.isInteger(pollId) || pollId <= 0) {
    res.status(400).json({ error: 'Некорректный ID опроса' });
    return;
  }

  const poll = db
    .prepare('SELECT id, type, status, allow_vote_change, max_choices, rating_scale FROM polls WHERE id = ?')
    .get(pollId) as
    | {
        id: number;
        type: PollType;
        status: PollStatus;
        allow_vote_change: number;
        max_choices: number;
        rating_scale: number;
      }
    | undefined;

  if (!poll) {
    res.status(404).json({ error: 'Опрос не найден' });
    return;
  }
  if (poll.status === 'paused') {
    res.status(403).json({ error: 'Голосование временно приостановлено администратором' });
    return;
  }
  if (poll.status === 'ended') {
    res.status(403).json({ error: 'Голосование уже завершено' });
    return;
  }

  const existingVotes = db
    .prepare('SELECT id, created_at FROM votes WHERE poll_id = ? AND telegram_id = ?')
    .all(pollId, tgUser.telegramId) as Array<{ id: number; created_at: string }>;

  if (existingVotes.length > 0 && poll.allow_vote_change !== 1) {
    res.status(409).json({ error: 'Вы уже проголосовали в этом опросе; изменение выбора отключено' });
    return;
  }

  const validOptions = db
    .prepare('SELECT id FROM poll_options WHERE poll_id = ?')
    .all(pollId) as Array<{ id: number }>;
  const validOptionIds = new Set(validOptions.map((o) => o.id));

  let entriesToSave: Array<{ optionId: number; value: number }> = [];

  if (poll.type === 'photo_gallery' || poll.type === 'standard' || poll.type === 'battle') {
    const optionId = Number(req.body?.optionId);
    if (!Number.isInteger(optionId) || !validOptionIds.has(optionId)) {
      res.status(400).json({ error: 'Выберите корректный вариант ответа' });
      return;
    }
    entriesToSave = [{ optionId, value: 1 }];
  } else if (poll.type === 'multiple_choice') {
    const rawIds = Array.isArray(req.body?.optionIds) ? (req.body.optionIds as unknown[]) : [];
    const uniqueIds = Array.from(
      new Set(rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && validOptionIds.has(n)))
    );
    if (uniqueIds.length === 0) {
      res.status(400).json({ error: 'Выберите хотя бы один вариант ответа' });
      return;
    }
    if (uniqueIds.length > poll.max_choices) {
      res.status(400).json({ error: `Можно выбрать не более ${poll.max_choices} вариантов` });
      return;
    }
    entriesToSave = uniqueIds.map((optionId) => ({ optionId, value: 1 }));
  } else if (poll.type === 'rating') {
    const rawRatings = Array.isArray(req.body?.ratings) ? (req.body.ratings as unknown[]) : [];
    const seen = new Set<number>();
    const scale = poll.rating_scale === 10 ? 10 : 5;

    for (const item of rawRatings) {
      if (!item || typeof item !== 'object') continue;
      const optionId = Number((item as { optionId?: unknown }).optionId);
      const score = Number((item as { score?: unknown }).score);
      if (
        !Number.isInteger(optionId) ||
        !validOptionIds.has(optionId) ||
        seen.has(optionId) ||
        !Number.isInteger(score) ||
        score < 1 ||
        score > scale
      ) {
        res.status(400).json({ error: `Укажите корректные оценки от 1 до ${scale}` });
        return;
      }
      seen.add(optionId);
      entriesToSave.push({ optionId, value: score });
    }
    if (entriesToSave.length === 0) {
      res.status(400).json({ error: 'Поставьте оценку хотя бы одному варианту' });
      return;
    }
  } else if (poll.type === 'ranked') {
    const rawRanks = Array.isArray(req.body?.ranks) ? (req.body.ranks as unknown[]) : [];
    const maxRank = Math.min(3, validOptionIds.size);
    const seenOptions = new Set<number>();
    const seenRanks = new Set<number>();

    for (const item of rawRanks) {
      if (!item || typeof item !== 'object') continue;
      const optionId = Number((item as { optionId?: unknown }).optionId);
      const rank = Number((item as { rank?: unknown }).rank);
      if (
        !Number.isInteger(optionId) ||
        !validOptionIds.has(optionId) ||
        seenOptions.has(optionId) ||
        !Number.isInteger(rank) ||
        rank < 1 ||
        rank > maxRank ||
        seenRanks.has(rank)
      ) {
        res.status(400).json({ error: `Распределите уникальные места от 1 до ${maxRank}` });
        return;
      }
      seenOptions.add(optionId);
      seenRanks.add(rank);
      entriesToSave.push({ optionId, value: rank });
    }
    if (entriesToSave.length === 0) {
      res.status(400).json({ error: 'Выберите хотя бы одно призовое место' });
      return;
    }
  }

  const now = new Date().toISOString();
  const originalCreatedAt = existingVotes.length > 0 ? existingVotes[0].created_at : now;

  db.transaction(() => {
    db.prepare('DELETE FROM votes WHERE poll_id = ? AND telegram_id = ?').run(pollId, tgUser.telegramId);
    const insertVote = db.prepare(
      `INSERT INTO votes (poll_id, option_id, telegram_id, value, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const entry of entriesToSave) {
      insertVote.run(pollId, entry.optionId, tgUser.telegramId, entry.value, originalCreatedAt, now);
    }
  })();

  const updated = buildPollsForUser(tgUser.telegramId, true, false).find((p) => p.id === pollId);
  res.json({ poll: updated });
});

app.delete('/api/polls/:id/vote', requireTelegramUser, (req: Request, res: Response) => {
  const tgUser = (req as Request & { tgUser: TelegramUser }).tgUser;
  const pollId = Number(req.params.id);

  if (!Number.isInteger(pollId) || pollId <= 0) {
    res.status(400).json({ error: 'Некорректный ID опроса' });
    return;
  }

  const poll = db
    .prepare('SELECT id, status, allow_vote_change FROM polls WHERE id = ?')
    .get(pollId) as { id: number; status: PollStatus; allow_vote_change: number } | undefined;

  if (!poll) {
    res.status(404).json({ error: 'Опрос не найден' });
    return;
  }
  if (poll.status === 'paused') {
    res.status(403).json({ error: 'Голосование временно приостановлено администратором' });
    return;
  }
  if (poll.status === 'ended') {
    res.status(403).json({ error: 'Голосование уже завершено' });
    return;
  }
  if (poll.allow_vote_change !== 1) {
    res.status(403).json({ error: 'Изменение и отмена голоса отключены в этом опросе' });
    return;
  }

  db.prepare('DELETE FROM votes WHERE poll_id = ? AND telegram_id = ?').run(pollId, tgUser.telegramId);
  const updated = buildPollsForUser(tgUser.telegramId, true, false).find((p) => p.id === pollId);
  res.json({ poll: updated });
});

// Admin Auth & Status
app.get('/api/admin/status', (req: Request, res: Response) => {
  const cookies = parseCookies(req);
  const sub = verifySessionToken(cookies[ADMIN_SESSION_COOKIE], 'admin');
  const envPasswordConfigured = Boolean((process.env.ADMIN_PASSWORD || '').trim());
  const storedHash = getSetting('admin_password_hash');
  const needsPasswordSetup = !envPasswordConfigured && !storedHash;

  const envAdminIds = getEnvAdminTelegramIds();
  const envAdminIdsConfigured = envAdminIds.length > 0;
  const telegramBotConfigured = isTelegramBotReady();
  const tgUser = getSessionTelegramUser(req);
  const claimedAdminTelegramId = getSetting('claimed_admin_telegram_id');
  const telegramAllowedForAdmin = isTelegramUserAllowedAsAdmin(tgUser ? tgUser.telegramId : null);

  let authenticated = Boolean(sub);
  if (authenticated && envAdminIdsConfigured && (!tgUser || !envAdminIds.includes(tgUser.telegramId))) {
    authenticated = false;
  }
  if (authenticated && !envAdminIdsConfigured && telegramBotConfigured && claimedAdminTelegramId) {
    if (!tgUser || tgUser.telegramId !== claimedAdminTelegramId) {
      authenticated = false;
    }
  }

  const status: AdminStatusDTO = {
    authenticated,
    needsPasswordSetup,
    envPasswordConfigured,
    envAdminIdsConfigured,
    telegramBotConfigured,
    telegramUser: tgUser,
    telegramAllowedForAdmin,
    claimedAdminTelegramId,
  };
  res.json(status);
});

app.post('/api/admin/setup', (req: Request, res: Response) => {
  const envPass = (process.env.ADMIN_PASSWORD || '').trim();
  if (envPass || getSetting('admin_password_hash')) {
    res.status(409).json({ error: 'Пароль администратора уже настроен' });
    return;
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'Пароль должен содержать от 6 до 128 символов' });
    return;
  }

  const tgUser = getSessionTelegramUser(req);
  const envAdminIds = getEnvAdminTelegramIds();
  if (envAdminIds.length > 0 && (!tgUser || !envAdminIds.includes(tgUser.telegramId))) {
    res.status(403).json({ error: 'Войдите через Telegram с разрешённым ADMIN_TELEGRAM_IDS' });
    return;
  }

  const hash = hashAdminPassword(password);
  const created = setSettingIfUnset('admin_password_hash', hash);
  if (!created) {
    res.status(409).json({ error: 'Первичная настройка уже выполнена' });
    return;
  }

  const ownerTelegramIdInput =
    typeof req.body?.ownerTelegramId === 'string' ? req.body.ownerTelegramId.trim() : '';
  const bindId = tgUser?.telegramId || (/^\d+$/.test(ownerTelegramIdInput) ? ownerTelegramIdInput : '');
  if (bindId) {
    setSettingIfUnset('claimed_admin_telegram_id', bindId);
  }

  const token = signSessionToken(bindId || 'admin', 'admin', 12 * 3600);
  setSecureCookie(res, ADMIN_SESSION_COOKIE, token, 12 * 3600);
  res.json({ ok: true });
});

app.post('/api/admin/login', (req: Request, res: Response) => {
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const envPass = (process.env.ADMIN_PASSWORD || '').trim();
  const storedHash = getSetting('admin_password_hash');

  if (!envPass && !storedHash) {
    res.status(400).json({ error: 'Сначала задайте первичный пароль администратора' });
    return;
  }

  const passwordValid = envPass
    ? verifyPlainSecretEqual(password, envPass)
    : verifyScryptPassword(password, storedHash || '');

  if (!passwordValid) {
    res.status(401).json({ error: 'Неверный пароль администратора' });
    return;
  }

  const envAdminIds = getEnvAdminTelegramIds();
  const botConfigured = isTelegramBotReady();
  const tgUser = getSessionTelegramUser(req);
  const claimedId = getSetting('claimed_admin_telegram_id');

  if (envAdminIds.length > 0) {
    if (!tgUser || !envAdminIds.includes(tgUser.telegramId)) {
      res.status(403).json({ error: 'Войдите через Telegram с аккаунтом из списка ADMIN_TELEGRAM_IDS' });
      return;
    }
  } else if (botConfigured && claimedId) {
    if (!tgUser || tgUser.telegramId !== claimedId) {
      res.status(403).json({ error: 'Войдите через Telegram с привязанным аккаунтом владельца' });
      return;
    }
  }

  const token = signSessionToken(tgUser?.telegramId || 'admin', 'admin', 12 * 3600);
  setSecureCookie(res, ADMIN_SESSION_COOKIE, token, 12 * 3600);
  res.json({ ok: true });
});

app.post('/api/admin/logout', (_req: Request, res: Response) => {
  clearSecureCookie(res, ADMIN_SESSION_COOKIE);
  res.json({ ok: true });
});

// Multer configuration for safe local uploads
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
    const id = crypto.randomBytes(16).toString('hex');
    cb(null, `${id}${ext}`);
  },
});

const uploadImage = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const okExt = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext);
    const okMime = file.mimetype.startsWith('image/');
    cb(null, okExt && okMime);
  },
});

const uploadAudio = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const okExt = ['.mp3', '.ogg', '.wav', '.m4a', '.webm'].includes(ext);
    const okMime = file.mimetype.startsWith('audio/') || file.mimetype === 'video/webm';
    cb(null, okExt && okMime);
  },
});

// Admin upload routes
app.post('/api/admin/upload/image', requireAdmin, uploadImage.single('file'), async (req: Request, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'Допустимы только изображения JPG, PNG, WEBP или GIF до 10 МБ' });
    return;
  }
  const finalName = await optimizeUploadedImage(req.file.path);
  res.json({ url: `/media/${finalName}` });
});

app.post('/api/admin/upload/audio', requireAdmin, uploadAudio.single('file'), async (req: Request, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'Допустимы только аудиофайлы MP3, OGG, WAV, M4A или WEBM до 25 МБ' });
    return;
  }
  const finalName = await optimizeUploadedAudio(req.file.path);
  res.json({ url: `/media/${finalName}` });
});

// Admin Polls CRUD
app.get('/api/admin/polls', requireAdmin, (_req: Request, res: Response) => {
  const polls = buildPollsForUser(null, true, true);
  res.json({ polls });
});

interface IncomingPollOption {
  id?: number;
  displayNumber: string;
  label: string;
  subtitle?: string | null;
  imageUrl?: string | null;
}

function validateIncomingOptions(
  rawOptions: IncomingPollOption[],
  pollType: PollType
): { ok: true; normalized: Array<{ id?: number; displayNumber: string; label: string; subtitle: string | null; imageUrl: string | null }> } | { ok: false; error: string } {
  if (rawOptions.length < 2) {
    return { ok: false, error: 'Добавьте минимум 2 варианта ответа' };
  }
  if (pollType === 'battle' && rawOptions.length !== 2) {
    return { ok: false, error: 'В баттле 1 на 1 должно быть ровно 2 варианта ответа' };
  }

  const normalized: Array<{
    id?: number;
    displayNumber: string;
    label: string;
    subtitle: string | null;
    imageUrl: string | null;
  }> = [];

  for (let idx = 0; idx < rawOptions.length; idx++) {
    const opt = rawOptions[idx];
    if (!opt || typeof opt.label !== 'string' || !opt.label.trim()) {
      return { ok: false, error: 'Каждый вариант должен содержать описание или название' };
    }
    const imageUrl = typeof opt.imageUrl === 'string' && opt.imageUrl.trim() ? opt.imageUrl.trim() : null;
    if (imageUrl && !isSafeAssetUrl(imageUrl)) {
      return { ok: false, error: 'Недопустимая ссылка на изображение' };
    }
    const displayNumber =
      typeof opt.displayNumber === 'string' && opt.displayNumber.trim()
        ? opt.displayNumber.trim().slice(0, 16)
        : pollType === 'battle'
          ? idx === 0
            ? 'A'
            : 'B'
          : String(idx + 1);
    const label = opt.label.trim().slice(0, 200);
    const subtitle = typeof opt.subtitle === 'string' && opt.subtitle.trim() ? opt.subtitle.trim().slice(0, 280) : null;

    normalized.push({
      id: typeof opt.id === 'number' && Number.isInteger(opt.id) && opt.id > 0 ? opt.id : undefined,
      displayNumber,
      label,
      subtitle,
      imageUrl,
    });
  }

  return { ok: true, normalized };
}

app.post('/api/admin/polls', requireAdmin, (req: Request, res: Response) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const description =
    typeof req.body?.description === 'string' && req.body.description.trim()
      ? req.body.description.trim()
      : null;

  const requestedType = req.body?.type;
  const type: PollType = VALID_POLL_TYPES.includes(requestedType) ? requestedType : 'standard';

  let status: PollStatus = 'active';
  if (VALID_POLL_STATUSES.includes(req.body?.status)) {
    status = req.body.status;
  } else if (req.body?.isActive === false) {
    status = 'ended';
  }

  const isPublicInFeed = req.body?.isPublicInFeed !== false;
  const allowVoteChange = req.body?.allowVoteChange !== false;
  const rawOptions = Array.isArray(req.body?.options) ? (req.body.options as IncomingPollOption[]) : [];

  if (!title || title.length > 200) {
    res.status(400).json({ error: 'Укажите название опроса (до 200 символов)' });
    return;
  }

  const optionsCheck = validateIncomingOptions(rawOptions, type);
  if (!optionsCheck.ok) {
    res.status(400).json({ error: optionsCheck.error });
    return;
  }

  const requestedSlug = typeof req.body?.slug === 'string' ? req.body.slug.trim() : '';
  const slug = generateUniqueSlug(requestedSlug || title);

  const rawMaxChoices = Number(req.body?.maxChoices);
  const maxChoices =
    type === 'multiple_choice' && Number.isInteger(rawMaxChoices)
      ? Math.max(1, Math.min(optionsCheck.normalized.length, rawMaxChoices))
      : type === 'multiple_choice'
        ? Math.min(3, optionsCheck.normalized.length)
        : 1;

  const ratingScale: 5 | 10 = req.body?.ratingScale === 10 ? 10 : 5;
  const now = new Date().toISOString();

  const insertPoll = db.prepare(
    `INSERT INTO polls (slug, title, description, type, status, is_public_in_feed, allow_vote_change, max_choices, rating_scale, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertOption = db.prepare(
    'INSERT INTO poll_options (poll_id, sort_order, display_number, label, subtitle, image_url) VALUES (?, ?, ?, ?, ?, ?)'
  );

  const createdId = db.transaction(() => {
    const info = insertPoll.run(
      slug,
      title,
      description,
      type,
      status,
      isPublicInFeed ? 1 : 0,
      allowVoteChange ? 1 : 0,
      maxChoices,
      ratingScale,
      now
    );
    const pollId = Number(info.lastInsertRowid);
    optionsCheck.normalized.forEach((opt, idx) => {
      insertOption.run(pollId, idx, opt.displayNumber, opt.label, opt.subtitle, opt.imageUrl);
    });
    return pollId;
  })();

  const poll = buildPollsForUser(null, true, true).find((p) => p.id === createdId);
  res.status(201).json({ poll });
});

app.patch('/api/admin/polls/:id', requireAdmin, (req: Request, res: Response) => {
  const pollId = Number(req.params.id);
  if (!Number.isInteger(pollId) || pollId <= 0) {
    res.status(400).json({ error: 'Некорректный ID опроса' });
    return;
  }

  const existing = db
    .prepare(
      `SELECT id, slug, title, description, type, status, is_public_in_feed, allow_vote_change, max_choices, rating_scale
       FROM polls WHERE id = ?`
    )
    .get(pollId) as RawPollRow | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Опрос не найден' });
    return;
  }

  const nextTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : existing.title;
  if (!nextTitle || nextTitle.length > 200) {
    res.status(400).json({ error: 'Название опроса должно быть от 1 до 200 символов' });
    return;
  }

  const nextDesc =
    req.body?.description !== undefined
      ? typeof req.body.description === 'string' && req.body.description.trim()
        ? req.body.description.trim()
        : null
      : existing.description;

  let nextStatus: PollStatus = existing.status;
  if (VALID_POLL_STATUSES.includes(req.body?.status)) {
    nextStatus = req.body.status;
  } else if (typeof req.body?.isActive === 'boolean') {
    nextStatus = req.body.isActive ? 'active' : 'ended';
  }

  const nextSlug =
    typeof req.body?.slug === 'string' && req.body.slug.trim()
      ? generateUniqueSlug(req.body.slug.trim(), pollId)
      : existing.slug;

  const nextPublicInFeed =
    typeof req.body?.isPublicInFeed === 'boolean'
      ? req.body.isPublicInFeed
        ? 1
        : 0
      : existing.is_public_in_feed;

  const nextAllowChange =
    typeof req.body?.allowVoteChange === 'boolean'
      ? req.body.allowVoteChange
        ? 1
        : 0
      : existing.allow_vote_change;

  const nextRatingScale: 5 | 10 =
    req.body?.ratingScale !== undefined
      ? req.body.ratingScale === 10
        ? 10
        : 5
      : existing.rating_scale === 10
        ? 10
        : 5;

  let validatedOptions: Array<{
    id?: number;
    displayNumber: string;
    label: string;
    subtitle: string | null;
    imageUrl: string | null;
  }> | null = null;

  if (Array.isArray(req.body?.options)) {
    const check = validateIncomingOptions(req.body.options as IncomingPollOption[], existing.type);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    validatedOptions = check.normalized;
  }

  const optionCountForChoices = validatedOptions
    ? validatedOptions.length
    : (db.prepare('SELECT COUNT(*) as cnt FROM poll_options WHERE poll_id = ?').get(pollId) as { cnt: number }).cnt;

  const rawMaxChoices = Number(req.body?.maxChoices);
  const nextMaxChoices =
    existing.type === 'multiple_choice'
      ? Number.isInteger(rawMaxChoices)
        ? Math.max(1, Math.min(Math.max(1, optionCountForChoices), rawMaxChoices))
        : Math.max(1, Math.min(Math.max(1, optionCountForChoices), existing.max_choices))
      : existing.max_choices;

  db.transaction(() => {
    db.prepare(
      `UPDATE polls
       SET slug = ?, title = ?, description = ?, status = ?, is_public_in_feed = ?, allow_vote_change = ?, max_choices = ?, rating_scale = ?
       WHERE id = ?`
    ).run(
      nextSlug,
      nextTitle,
      nextDesc,
      nextStatus,
      nextPublicInFeed,
      nextAllowChange,
      nextMaxChoices,
      nextRatingScale,
      pollId
    );

    if (validatedOptions) {
      const existingOpts = db
        .prepare('SELECT id FROM poll_options WHERE poll_id = ?')
        .all(pollId) as Array<{ id: number }>;
      const existingIds = new Set(existingOpts.map((o) => o.id));
      const keptIds = new Set<number>();

      const updateOpt = db.prepare(
        'UPDATE poll_options SET sort_order = ?, display_number = ?, label = ?, subtitle = ?, image_url = ? WHERE id = ? AND poll_id = ?'
      );
      const insertOpt = db.prepare(
        'INSERT INTO poll_options (poll_id, sort_order, display_number, label, subtitle, image_url) VALUES (?, ?, ?, ?, ?, ?)'
      );

      validatedOptions.forEach((opt, idx) => {
        if (opt.id && existingIds.has(opt.id)) {
          keptIds.add(opt.id);
          updateOpt.run(idx, opt.displayNumber, opt.label, opt.subtitle, opt.imageUrl, opt.id, pollId);
        } else {
          insertOpt.run(pollId, idx, opt.displayNumber, opt.label, opt.subtitle, opt.imageUrl);
        }
      });

      const deleteOpt = db.prepare('DELETE FROM poll_options WHERE id = ? AND poll_id = ?');
      for (const oldId of existingIds) {
        if (!keptIds.has(oldId)) {
          deleteOpt.run(oldId, pollId);
        }
      }
    }
  })();

  const poll = buildPollsForUser(null, true, true).find((p) => p.id === pollId);
  res.json({ poll });
});

app.delete('/api/admin/polls/:id', requireAdmin, (req: Request, res: Response) => {
  const pollId = Number(req.params.id);
  if (!Number.isInteger(pollId) || pollId <= 0) {
    res.status(400).json({ error: 'Некорректный ID опроса' });
    return;
  }
  const info = db.prepare('DELETE FROM polls WHERE id = ?').run(pollId);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Опрос не найден' });
    return;
  }
  res.json({ ok: true });
});

// Admin Audit & Reconciliation
function queryAuditRows(pollIdFilter: number | null): AdminVoteAuditRow[] {
  const baseSql = `
    SELECT
      v.id as voteId,
      v.poll_id as pollId,
      p.slug as pollSlug,
      p.title as pollTitle,
      p.type as pollType,
      v.option_id as optionId,
      o.display_number as displayNumber,
      o.label as optionLabel,
      v.value as voteValue,
      u.telegram_id as telegramId,
      u.username as username,
      u.first_name as firstName,
      u.last_name as lastName,
      v.created_at as createdAt,
      v.updated_at as updatedAt
    FROM votes v
    JOIN polls p ON p.id = v.poll_id
    JOIN poll_options o ON o.id = v.option_id
    JOIN users u ON u.telegram_id = v.telegram_id
  `;
  if (pollIdFilter !== null) {
    return db
      .prepare(`${baseSql} WHERE v.poll_id = ? ORDER BY v.updated_at DESC, v.id DESC`)
      .all(pollIdFilter) as AdminVoteAuditRow[];
  }
  return db.prepare(`${baseSql} ORDER BY v.updated_at DESC, v.id DESC`).all() as AdminVoteAuditRow[];
}

app.get('/api/admin/audit', requireAdmin, (req: Request, res: Response) => {
  const pollIdParam = req.query.pollId ? Number(req.query.pollId) : null;
  const pollIdFilter =
    pollIdParam && Number.isInteger(pollIdParam) && pollIdParam > 0 ? pollIdParam : null;
  const rows = queryAuditRows(pollIdFilter);
  res.json({ rows });
});

app.delete('/api/admin/audit/:voteId', requireAdmin, (req: Request, res: Response) => {
  const voteId = Number(req.params.voteId);
  if (!Number.isInteger(voteId) || voteId <= 0) {
    res.status(400).json({ error: 'Некорректный ID голоса' });
    return;
  }
  const info = db.prepare('DELETE FROM votes WHERE id = ?').run(voteId);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Запись голоса не найдена' });
    return;
  }
  res.json({ ok: true });
});

function csvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

app.get('/api/admin/audit/export.csv', requireAdmin, (req: Request, res: Response) => {
  const pollIdParam = req.query.pollId ? Number(req.query.pollId) : null;
  const pollIdFilter =
    pollIdParam && Number.isInteger(pollIdParam) && pollIdParam > 0 ? pollIdParam : null;
  const rows = queryAuditRows(pollIdFilter);

  const header = [
    'Vote ID',
    'Poll ID',
    'Poll Slug',
    'Poll Title',
    'Poll Type',
    'Option #',
    'Option Label',
    'Vote Value',
    'Telegram ID',
    'Username',
    'Name',
    'Voted At',
  ]
    .map(csvCell)
    .join(',');

  const lines = rows.map((r) =>
    [
      r.voteId,
      r.pollId,
      r.pollSlug,
      r.pollTitle,
      r.pollType,
      r.displayNumber,
      r.optionLabel,
      r.voteValue,
      r.telegramId,
      r.username ? `@${r.username}` : '',
      [r.firstName, r.lastName].filter(Boolean).join(' '),
      r.updatedAt,
    ]
      .map(csvCell)
      .join(',')
  );

  const csvContent = '\uFEFF' + [header, ...lines].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="pulsevote-audit.csv"');
  res.send(csvContent);
});

// Admin Users & Identity Verification
app.get('/api/admin/users', requireAdmin, (_req: Request, res: Response) => {
  const userRows = db
    .prepare(
      `SELECT telegram_id, username, first_name, last_name, created_at, last_login_at
       FROM users
       ORDER BY last_login_at DESC, created_at DESC`
    )
    .all() as Array<{
    telegram_id: string;
    username: string | null;
    first_name: string;
    last_name: string | null;
    created_at: string;
    last_login_at: string;
  }>;

  const voteRows = db
    .prepare(
      `SELECT
         v.id as voteId,
         v.telegram_id as telegramId,
         v.poll_id as pollId,
         p.slug as pollSlug,
         p.title as pollTitle,
         p.type as pollType,
         p.status as pollStatus,
         v.option_id as optionId,
         o.display_number as displayNumber,
         o.label as optionLabel,
         o.image_url as optionImageUrl,
         v.value as voteValue,
         v.updated_at as updatedAt
       FROM votes v
       JOIN polls p ON p.id = v.poll_id
       JOIN poll_options o ON o.id = v.option_id
       ORDER BY v.updated_at DESC, v.id DESC`
    )
    .all() as Array<AdminUserVoteItem & { telegramId: string }>;

  const votesByUser = new Map<string, AdminUserVoteItem[]>();
  for (const v of voteRows) {
    const list = votesByUser.get(v.telegramId) || [];
    list.push({
      voteId: v.voteId,
      pollId: v.pollId,
      pollSlug: v.pollSlug,
      pollTitle: v.pollTitle,
      pollType: v.pollType,
      pollStatus: v.pollStatus,
      optionId: v.optionId,
      displayNumber: v.displayNumber,
      optionLabel: v.optionLabel,
      optionImageUrl: v.optionImageUrl,
      voteValue: v.voteValue,
      updatedAt: v.updatedAt,
    });
    votesByUser.set(v.telegramId, list);
  }

  const users: AdminUserIdentityDTO[] = userRows.map((u) => {
    const userVotes = votesByUser.get(u.telegram_id) || [];
    const distinctPolls = new Set(userVotes.map((v) => v.pollId));
    return {
      telegramId: u.telegram_id,
      username: u.username,
      firstName: u.first_name,
      lastName: u.last_name,
      createdAt: u.created_at,
      lastLoginAt: u.last_login_at,
      pollsCount: distinctPolls.size,
      votesCount: userVotes.length,
      votes: userVotes,
    };
  });

  res.json({ users });
});

app.post('/api/admin/users/:telegramId/verify-tg', requireAdmin, async (req: Request, res: Response) => {
  const telegramId = typeof req.params.telegramId === 'string' ? req.params.telegramId.trim() : '';
  if (!/^\d+$/.test(telegramId)) {
    res.status(400).json({ error: 'Некорректный Telegram ID' });
    return;
  }

  const stored = db
    .prepare('SELECT telegram_id, username, first_name, last_name FROM users WHERE telegram_id = ?')
    .get(telegramId) as
    | { telegram_id: string; username: string | null; first_name: string; last_name: string | null }
    | undefined;

  if (!stored) {
    res.status(404).json({ error: 'Пользователь не найден' });
    return;
  }

  const profile = await fetchTelegramChatProfile(telegramId);
  const checkedAt = new Date().toISOString();
  const changedFields: string[] = [];

  if (profile.reachable) {
    const nextUsername = profile.username;
    const nextFirstName = profile.firstName || stored.first_name;
    const nextLastName = profile.lastName;

    if ((stored.username || null) !== (nextUsername || null)) {
      changedFields.push('username');
    }
    if (stored.first_name !== nextFirstName) {
      changedFields.push('firstName');
    }
    if ((stored.last_name || null) !== (nextLastName || null)) {
      changedFields.push('lastName');
    }

    if (changedFields.length > 0) {
      db.prepare('UPDATE users SET username = ?, first_name = ?, last_name = ? WHERE telegram_id = ?').run(
        nextUsername,
        nextFirstName,
        nextLastName,
        telegramId
      );
    }
  }

  const result: TelegramVerifyResultDTO = {
    reachable: profile.reachable,
    checkedAt,
    telegramId: profile.telegramId,
    username: profile.username,
    firstName: profile.firstName,
    lastName: profile.lastName,
    bio: profile.bio,
    hasPrivateForwards: profile.hasPrivateForwards,
    changedFields,
    errorMessage: profile.errorMessage,
  };
  res.json({ verification: result });
});

app.delete('/api/admin/users/:telegramId/votes', requireAdmin, (req: Request, res: Response) => {
  const telegramId = typeof req.params.telegramId === 'string' ? req.params.telegramId.trim() : '';
  if (!/^\d+$/.test(telegramId)) {
    res.status(400).json({ error: 'Некорректный Telegram ID' });
    return;
  }

  const pollIdParam = req.query.pollId ? Number(req.query.pollId) : null;
  if (pollIdParam !== null && (!Number.isInteger(pollIdParam) || pollIdParam <= 0)) {
    res.status(400).json({ error: 'Некорректный ID опроса' });
    return;
  }

  const info =
    pollIdParam !== null
      ? db.prepare('DELETE FROM votes WHERE telegram_id = ? AND poll_id = ?').run(telegramId, pollIdParam)
      : db.prepare('DELETE FROM votes WHERE telegram_id = ?').run(telegramId);

  res.json({ ok: true, deletedCount: info.changes });
});

// Admin Music Manager
app.get('/api/admin/music', requireAdmin, (_req: Request, res: Response) => {
  res.json({ music: buildMusicSettings(true) });
});

app.put('/api/admin/music/settings', requireAdmin, (req: Request, res: Response) => {
  if (typeof req.body?.enabled === 'boolean') {
    setSetting('music_enabled', req.body.enabled ? 'true' : 'false');
  }
  if (typeof req.body?.autoplay === 'boolean') {
    setSetting('music_autoplay', req.body.autoplay ? 'true' : 'false');
  }
  if (typeof req.body?.loop === 'boolean') {
    setSetting('music_loop', req.body.loop ? 'true' : 'false');
  }
  if (typeof req.body?.volume === 'number' && Number.isFinite(req.body.volume)) {
    const clamped = Math.min(1, Math.max(0, req.body.volume));
    setSetting('music_volume', clamped.toFixed(2));
  }
  res.json({ music: buildMusicSettings(true) });
});

app.post('/api/admin/music/tracks', requireAdmin, (req: Request, res: Response) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const artist = typeof req.body?.artist === 'string' ? req.body.artist.trim() : null;
  const audioUrl = typeof req.body?.audioUrl === 'string' ? req.body.audioUrl.trim() : '';

  if (!title || title.length > 160) {
    res.status(400).json({ error: 'Укажите название трека (до 160 символов)' });
    return;
  }
  if (!isSafeAssetUrl(audioUrl)) {
    res.status(400).json({ error: 'Некорректная ссылка или файл аудио' });
    return;
  }

  const maxSortRow = db.prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM music_tracks').get() as { m: number };
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO music_tracks (title, artist, audio_url, sort_order, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
  ).run(title, artist, audioUrl, maxSortRow.m + 1, now);

  res.status(201).json({ music: buildMusicSettings(true) });
});

app.patch('/api/admin/music/tracks/:id', requireAdmin, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Некорректный ID трека' });
    return;
  }
  const existing = db.prepare('SELECT id, title, artist, is_active, sort_order FROM music_tracks WHERE id = ?').get(id) as
    | { id: number; title: string; artist: string | null; is_active: number; sort_order: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Трек не найден' });
    return;
  }

  const nextTitle = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim() : existing.title;
  const nextArtist =
    req.body?.artist !== undefined
      ? typeof req.body.artist === 'string'
        ? req.body.artist.trim()
        : null
      : existing.artist;
  const nextActive = typeof req.body?.isActive === 'boolean' ? (req.body.isActive ? 1 : 0) : existing.is_active;
  const nextOrder =
    typeof req.body?.sortOrder === 'number' && Number.isInteger(req.body.sortOrder)
      ? req.body.sortOrder
      : existing.sort_order;

  db.prepare('UPDATE music_tracks SET title = ?, artist = ?, is_active = ?, sort_order = ? WHERE id = ?').run(
    nextTitle,
    nextArtist,
    nextActive,
    nextOrder,
    id
  );
  res.json({ music: buildMusicSettings(true) });
});

app.delete('/api/admin/music/tracks/:id', requireAdmin, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Некорректный ID трека' });
    return;
  }
  db.prepare('DELETE FROM music_tracks WHERE id = ?').run(id);
  res.json({ music: buildMusicSettings(true) });
});

// Admin Bot Reminders & Stats
app.get('/api/admin/bot/stats', requireAdmin, (_req: Request, res: Response) => {
  res.json({ stats: getBotReminderStats() });
});

app.put('/api/admin/bot/settings', requireAdmin, (req: Request, res: Response) => {
  if (typeof req.body?.autoRemindEnabled === 'boolean') {
    setSetting('bot_auto_remind_enabled', req.body.autoRemindEnabled ? 'true' : 'false');
  }
  if (typeof req.body?.remindIntervalHours === 'number' && Number.isFinite(req.body.remindIntervalHours)) {
    const clamped = Math.min(168, Math.max(1, Math.round(req.body.remindIntervalHours)));
    setSetting('bot_remind_interval_hours', String(clamped));
  }
  res.json({ stats: getBotReminderStats() });
});

app.post('/api/admin/bot/remind', requireAdmin, async (req: Request, res: Response) => {
  const pollIdRaw = req.body?.pollId;
  let pollId: number | undefined;
  if (pollIdRaw !== undefined && pollIdRaw !== null) {
    const num = Number(pollIdRaw);
    if (!Number.isInteger(num) || num <= 0) {
      res.status(400).json({ error: 'Некорректный ID опроса' });
      return;
    }
    pollId = num;
  }
  const result = await sendPollRemindersToUnvoted({ pollId, kind: 'manual' });
  res.json({ result });
});

// JSON error handler for API routes (prevents HTML 500 on multer or body parse errors)
app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('API error:', err);
  if (err instanceof multer.MulterError) {
    const msg =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Файл превышает максимально допустимый размер'
        : `Ошибка загрузки файла (${err.message})`;
    res.status(400).json({ error: msg });
    return;
  }
  const message = err instanceof Error ? err.message : 'Внутренняя ошибка сервера';
  res.status(500).json({ error: message });
});

// Start Vite dev middleware or static production serving
async function startServer(): Promise<void> {
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          const rel = path.relative(distDir, filePath).split(path.sep).join('/');
          if (rel === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (rel.startsWith('assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/media/')) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`PulseVote server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
