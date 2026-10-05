import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Validation of Telegram Mini App init data.
 * Telegram signs the launch parameters with a key derived from the bot token;
 * the server trusts a user id only after this check.
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */

export interface TelegramUser {
  id: number;
  firstName: string;
  lastName?: string;
  username?: string;
  languageCode?: string;
}

export type InitDataFailure = 'malformed' | 'no_hash' | 'bad_hash' | 'expired' | 'no_user';

export type InitDataResult =
  | { ok: true; user: TelegramUser; authDate: number; startParam?: string }
  | { ok: false; reason: InitDataFailure };

function dataCheckString(params: URLSearchParams): string {
  const pairs: string[] = [];
  for (const [key, value] of params) {
    if (key !== 'hash') pairs.push(`${key}=${value}`);
  }
  return pairs.sort().join('\n');
}

function computeHash(params: URLSearchParams, botToken: string): Buffer {
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  return createHmac('sha256', secret).update(dataCheckString(params)).digest();
}

export function verifyInitData(
  initData: string,
  botToken: string,
  nowSec: number,
  maxAgeSec: number,
): InitDataResult {
  if (!initData || initData.length > 8192 || !botToken) return { ok: false, reason: 'malformed' };
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, reason: 'no_hash' };
  if (!/^[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: 'bad_hash' };

  const expected = computeHash(params, botToken);
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return { ok: false, reason: 'bad_hash' };

  const authDate = Number(params.get('auth_date'));
  if (!Number.isInteger(authDate) || authDate <= 0) return { ok: false, reason: 'malformed' };
  // A small allowance for clock skew; anything older than maxAgeSec is rejected.
  if (nowSec - authDate > maxAgeSec || authDate - nowSec > 300) return { ok: false, reason: 'expired' };

  const userRaw = params.get('user');
  if (!userRaw) return { ok: false, reason: 'no_user' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(userRaw);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const u = parsed as Record<string, unknown>;
  if (typeof u !== 'object' || u === null || !Number.isSafeInteger(u.id) || (u.id as number) <= 0) {
    return { ok: false, reason: 'no_user' };
  }
  const user: TelegramUser = {
    id: u.id as number,
    firstName: typeof u.first_name === 'string' ? u.first_name : '',
  };
  if (typeof u.last_name === 'string') user.lastName = u.last_name;
  if (typeof u.username === 'string') user.username = u.username;
  if (typeof u.language_code === 'string') user.languageCode = u.language_code;

  const startParam = params.get('start_param');
  return startParam ? { ok: true, user, authDate, startParam } : { ok: true, user, authDate };
}

/** Builds signed init data the way Telegram does. Used by tests and local tools. */
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const params = new URLSearchParams(fields);
  params.delete('hash');
  params.set('hash', computeHash(params, botToken).toString('hex'));
  return params.toString();
}
