import { db } from './db.ts';

interface TelegramApiUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from?: TelegramApiUser;
    chat: { id: number };
    text?: string;
  };
}

let cachedBotUsername: string | null = null;
let pollingStarted = false;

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
    throw new Error(`Telegram API ${method} HTTP ${res.status}`);
  }

  const json = (await res.json()) as { ok: boolean; result?: T };
  return json.ok && json.result !== undefined ? json.result : null;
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

async function handleIncomingMessage(msg: NonNullable<TelegramUpdate['message']>): Promise<void> {
  if (!msg.from || msg.from.is_bot || !msg.text) return;
  const text = msg.text.trim();
  const chatId = msg.chat.id;

  let credential = '';
  if (text.startsWith('/start')) {
    const parts = text.split(/\s+/);
    credential = parts[1] || '';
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
        text: 'Вы успешно авторизовались на сайте PulseVote. Вернитесь в браузер — страница обновится автоматически.',
      });
    } else {
      await callTelegramApi('sendMessage', {
        chat_id: chatId,
        text: 'Код авторизации не найден или устарел. Запросите новый код на сайте и нажмите «Открыть бота».',
      });
    }
    return;
  }

  if (text.startsWith('/start')) {
    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: 'Чтобы войти на сайт PulseVote, нажмите кнопку входа на сайте или отправьте сюда 6-значный код с экрана.',
    });
  }
}

export function startTelegramBotPolling(): void {
  if (pollingStarted) return;
  const token = getBotToken();
  if (!token) return;

  pollingStarted = true;
  let offset = 0;

  const loop = async () => {
    await ensureBotIdentity();

    while (pollingStarted) {
      try {
        // Clean expired pending requests occasionally
        db.prepare("DELETE FROM auth_requests WHERE expires_at <= ?").run(new Date().toISOString());

        const updates = await callTelegramApi<TelegramUpdate[]>('getUpdates', {
          offset,
          timeout: 25,
          allowed_updates: ['message'],
        });

        if (updates && updates.length > 0) {
          for (const upd of updates) {
            offset = Math.max(offset, upd.update_id + 1);
            if (upd.message) {
              await handleIncomingMessage(upd.message).catch(() => {});
            }
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // If a webhook was previously attached to this bot, remove it once so getUpdates works
        if (message.includes('409')) {
          await callTelegramApi('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
        }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  };

  void loop();
}
