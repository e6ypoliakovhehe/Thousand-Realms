import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Stateless session token: base64url(payload).base64url(HMAC-SHA256).
 * The payload holds the player id and the expiry time; the server keeps no session table yet.
 */

export interface Session {
  /** Player id. For Telegram players this is the Telegram user id. */
  playerId: number;
  /** Expiry, seconds since epoch. */
  exp: number;
}

function sign(body: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(body).digest();
}

export function issueSession(playerId: number, secret: string, nowSec: number, ttlSec: number): string {
  const payload: Session = { playerId, exp: nowSec + ttlSec };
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
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Session;
    if (!Number.isSafeInteger(payload.playerId) || !Number.isSafeInteger(payload.exp)) return null;
    if (payload.exp <= nowSec) return null;
    return { playerId: payload.playerId, exp: payload.exp };
  } catch {
    return null;
  }
}
