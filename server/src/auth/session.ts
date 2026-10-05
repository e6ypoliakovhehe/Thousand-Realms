import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Stateless session token: base64url(payload).base64url(HMAC-SHA256).
 * The payload holds the player id, when the session began, how the player came in and the expiry
 * time. The server keeps no session table: an account ends its older sessions by moving the moment
 * they must have begun after (`sessions_from` of the player, see accounts.ts).
 */

/** How a session began: the login it came through. `dev` is the developer's login. */
export type SessionVia = 'telegram' | 'email' | 'guest' | 'dev';

export interface Session {
  /** Player id. For players who came from Telegram before accounts (Р-092) this is the Telegram user id. */
  playerId: number;
  /** Expiry, seconds since epoch. */
  exp: number;
  /** When the session began, seconds since epoch. 0 for a token made before sessions carried it. */
  iat: number;
  /** The login the session came through; absent in a token made before sessions carried it. */
  via?: SessionVia;
}

const VIAS: readonly string[] = ['telegram', 'email', 'guest', 'dev'] satisfies SessionVia[];

function sign(body: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(body).digest();
}

/** `iat` may be set a little ahead of now: a session made in the second that ended the others (accounts.ts). */
export function issueSession(playerId: number, secret: string, nowSec: number, ttlSec: number, via?: SessionVia, iat = nowSec): string {
  const payload: Session = { playerId, exp: nowSec + ttlSec, iat, ...(via ? { via } : {}) };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body, secret).toString('base64url')}`;
}

export function verifySession(token: string, secret: string, nowSec: number): Session | null {
  if (typeof token !== 'string' || token.length > 512) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), 'base64url');
  const expected = sign(body, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<Session>;
    if (!Number.isSafeInteger(payload.playerId) || !Number.isSafeInteger(payload.exp)) return null;
    if (payload.exp! <= nowSec) return null;
    const iat = Number.isSafeInteger(payload.iat) ? payload.iat! : 0;
    const via = typeof payload.via === 'string' && VIAS.includes(payload.via) ? payload.via : undefined;
    return { playerId: payload.playerId!, exp: payload.exp!, iat, ...(via ? { via } : {}) };
  } catch {
    return null;
  }
}
