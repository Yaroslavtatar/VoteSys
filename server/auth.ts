import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getSetting } from './db.ts';
import type { TelegramUser } from '../src/types.ts';

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

export const TG_SESSION_COOKIE = 'pv_tg_session';
export const ADMIN_SESSION_COOKIE = 'pv_admin_session';

interface SessionPayload {
  sub: string;
  kind: 'tg' | 'admin';
  exp: number;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64');
}

export function signSessionToken(sub: string, kind: 'tg' | 'admin', ttlSeconds: number): string {
  const payload: SessionPayload = {
    sub,
    kind,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest();
  return `${encoded}.${base64UrlEncode(sig)}`;
}

export function verifySessionToken(token: string | undefined, expectedKind: 'tg' | 'admin'): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sigB64] = parts;
  if (!encoded || !sigB64) return null;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest();
  let actualSig: Buffer;
  try {
    actualSig = base64UrlDecode(sigB64);
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(encoded).toString('utf8')) as SessionPayload;
    if (parsed.kind !== expectedKind) return null;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (typeof parsed.sub !== 'string' || !parsed.sub) return null;
    return parsed.sub;
  } catch {
    return null;
  }
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function setSecureCookie(res: Response, name: string, value: string, maxAgeSeconds: number): void {
  const cookieStr = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.append('Set-Cookie', cookieStr);
}

export function clearSecureCookie(res: Response, name: string): void {
  const cookieStr = `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.append('Set-Cookie', cookieStr);
}

export interface TelegramWidgetAuthInput {
  id: number | string;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  auth_date: number | string;
  hash: string;
}

export function verifyTelegramWidgetAuth(
  data: TelegramWidgetAuthInput,
  botToken: string
): TelegramUser | null {
  if (!data || typeof data.hash !== 'string' || !data.id || !data.auth_date || !data.first_name) {
    return null;
  }

  const authDate = Number(data.auth_date);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || Math.abs(nowSec - authDate) > 86400) {
    return null;
  }

  const checkFields: Record<string, string> = {};
  const allowedKeys: Array<keyof TelegramWidgetAuthInput> = [
    'auth_date',
    'first_name',
    'id',
    'last_name',
    'photo_url',
    'username',
  ];

  for (const key of allowedKeys) {
    const val = data[key];
    if (val !== undefined && val !== null && val !== '') {
      checkFields[key] = String(val);
    }
  }

  const checkString = Object.keys(checkFields)
    .sort()
    .map((k) => `${k}=${checkFields[k]}`)
    .join('\n');

  const secretKey = crypto.createHash('sha256').update(botToken).digest();
  const expectedHex = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(data.hash, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  return {
    telegramId: String(data.id),
    username: data.username ? String(data.username) : null,
    firstName: String(data.first_name),
    lastName: data.last_name ? String(data.last_name) : null,
    photoUrl: data.photo_url ? String(data.photo_url) : null,
  };
}

export function verifyTelegramWebAppInitData(initData: string, botToken: string): TelegramUser | null {
  if (!initData || typeof initData !== 'string') return null;

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;

  const authDateStr = params.get('auth_date');
  const authDate = Number(authDateStr);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || Math.abs(nowSec - authDate) > 86400) {
    return null;
  }

  const entries: string[] = [];
  params.forEach((value, key) => {
    if (key !== 'hash') {
      entries.push(`${key}=${value}`);
    }
  });
  entries.sort();
  const checkString = entries.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expectedHex = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(hash, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  const userRaw = params.get('user');
  if (!userRaw) return null;
  try {
    const parsed = JSON.parse(userRaw) as {
      id?: number | string;
      first_name?: string;
      last_name?: string;
      username?: string;
      photo_url?: string;
    };
    if (!parsed.id || !parsed.first_name) return null;
    return {
      telegramId: String(parsed.id),
      username: parsed.username ? String(parsed.username) : null,
      firstName: String(parsed.first_name),
      lastName: parsed.last_name ? String(parsed.last_name) : null,
      photoUrl: parsed.photo_url ? String(parsed.photo_url) : null,
    };
  } catch {
    return null;
  }
}

export function hashAdminPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyScryptPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

export function verifyPlainSecretEqual(input: string, secret: string): boolean {
  const a = Buffer.from(input, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function getEnvAdminTelegramIds(): string[] {
  const raw = process.env.ADMIN_TELEGRAM_IDS || '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s));
}

export function isTelegramUserAllowedAsAdmin(telegramId: string | null): boolean {
  const envIds = getEnvAdminTelegramIds();
  if (envIds.length > 0) {
    return telegramId !== null && envIds.includes(telegramId);
  }
  const claimedId = getSetting('claimed_admin_telegram_id');
  if (claimedId && /^\d+$/.test(claimedId)) {
    return telegramId === claimedId;
  }
  return true;
}

export function verifyMutationOrigin(req: Request, res: Response, next: NextFunction): void {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost !== host) {
        res.status(403).json({ error: 'Недопустимый источник запроса' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Некорректный заголовок Origin' });
      return;
    }
  }
  if (!req.is('multipart/form-data') && req.headers['x-requested-with'] !== 'XMLHttpRequest') {
    res.status(403).json({ error: 'Отсутствует подтверждающий заголовок запроса' });
    return;
  }
  next();
}
