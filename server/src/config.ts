import { createHmac } from 'node:crypto';
import { DEFAULT_WORLD_SEED } from '../../shared/src/map/constants.ts';
import type { RateLimit } from './http/rateLimit.ts';
import { smtpFromEnv } from './notify/mail.ts';
import type { SmtpConfig } from './notify/mail.ts';

/**
 * One address may be many players (a mobile network puts thousands behind one), so its limit
 * is wide; one player is one phone, so his is narrow. An open map asks for a dozen chunks at once.
 */
const IP_LIMIT: RateLimit = { burst: 600, perSec: 60 };
const PLAYER_LIMIT: RateLimit = { burst: 150, perSec: 15 };

export interface Config {
  /** Network interface to listen on. */
  host: string;
  port: number;
  worldSeed: number;
  /** Bot token from @BotFather. Empty = Telegram login is off. */
  botToken: string;
  /** The owner's Telegram id: the bot sends him backup copies and tells him about trouble. 0 = nobody. */
  ownerTelegramId: number;
  /** Crystals are sold for Telegram Stars. Off until the owner turns it on (PAYMENTS=1). */
  payments: boolean;
  /** Public https address of the game: the bot puts it on the button under its messages. Empty = no button. */
  appUrl: string;
  /** The game's news channel in Telegram: the bot puts a «Новости» button next to «Играть». Empty = no button. */
  channelUrl: string;
  /** Secret for signing sessions. */
  sessionSecret: string;
  /**
   * The key of the owner's panel (/admin, Р-116): ADMIN_KEY, or one made from the session secret when
   * it is not set. The admin tool (`panel`) and the bot's /admin give the owner a link with it.
   */
  adminKey: string;
  /**
   * The second key of the panel, for what changes the game (gifts in the mail, Р-144): ADMIN_WRITE_KEY, or one
   * made from the session secret. The bot never sends it; `npm run admin -- panel` prints it on the server. A
   * leaked link with the first key then shows the numbers but gives out nothing.
   */
  adminWriteKey: string;
  /** Allows login without Telegram. Local development only. */
  devAuth: boolean;
  /** Path of the SQLite database file. */
  dbPath: string;
  /** Path of the balance tables. Empty = the file shipped with the game. */
  balancePath: string;
  /**
   * The server stands behind a proxy that passes the caller's address in X-Forwarded-For.
   * Without it every caller would look like the proxy itself.
   */
  trustProxy: boolean;
  /** Limits on how often one address and one player may ask. Zero burst = no limit. */
  limits: { ip: RateLimit; player: RateLimit };
  /** A backup copy of the database is made this often, hours. 0 = never. */
  backupEveryHours: number;
  /** Backup copies kept; older ones are removed. */
  backupKeep: number;
  /** Folder of the backup copies. */
  backupDir: string;
  /** How old Telegram init data may be, seconds. */
  initDataMaxAgeSec: number;
  /** Session lifetime, seconds. */
  sessionTtlSec: number;
  /** The SMTP server that sends e-mail codes (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM). Null = no mail. */
  smtp: SmtpConfig | null;
}

function intFromEnv(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(`${name} must be an integer, got "${value}"`);
  return n;
}

function numberFromEnv(value: string | undefined, fallback: number, name: string, min: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} must be a number from ${min} to ${max}, got "${value}"`);
  return n;
}

function ownerTelegramId(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 0;
  const id = Number(value.trim());
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`OWNER_TELEGRAM_ID must be a Telegram user id (a positive number), got "${value}"`);
  return id;
}

function adminKey(value: string | undefined, sessionSecret: string): string {
  const key = (value ?? '').trim();
  if (key && key.length < 24) throw new Error('ADMIN_KEY must be at least 24 characters long');
  return key || createHmac('sha256', sessionSecret).update('owner-panel').digest('base64url');
}

function adminWriteKey(value: string | undefined, sessionSecret: string, readKey: string): string {
  const key = (value ?? '').trim();
  if (key && key.length < 24) throw new Error('ADMIN_WRITE_KEY must be at least 24 characters long');
  const made = key || createHmac('sha256', sessionSecret).update('owner-panel-write').digest('base64url');
  if (made === readKey) throw new Error('ADMIN_WRITE_KEY must differ from ADMIN_KEY');
  return made;
}

/** The owner's channel for game news (Р-095). CHANNEL_URL replaces it; an empty one hides the button. */
export const DEFAULT_CHANNEL_URL = 'https://t.me/ThousandRealms';

/** Reads settings from environment variables. Secrets never have defaults in production. */
export function configFromEnv(env: Record<string, string | undefined> = process.env): Config {
  const devAuth = env.DEV_AUTH === '1';
  const trustProxy = env.TRUST_PROXY === '1';
  const sessionSecret = env.SESSION_SECRET ?? '';
  if (!sessionSecret && !devAuth) {
    throw new Error('SESSION_SECRET is empty. Set it in .env, or set DEV_AUTH=1 for local development.');
  }
  const appUrl = env.APP_URL ?? '';
  // Telegram opens a Mini App only from an https address.
  if (appUrl && !/^https:\/\/\S+$/.test(appUrl)) throw new Error('APP_URL must start with https://');
  const channelUrl = env.CHANNEL_URL ?? DEFAULT_CHANNEL_URL;
  if (channelUrl && !/^https:\/\/\S+$/.test(channelUrl)) throw new Error('CHANNEL_URL must start with https://');
  const backupKeep = intFromEnv(env.BACKUP_KEEP, 12, 'BACKUP_KEEP');
  if (backupKeep < 1) throw new Error('BACKUP_KEEP must be 1 or more');
  return {
    // With dev login on, the server is reachable from this computer only, unless HOST says otherwise.
    // Behind a proxy too: a caller who reached the port directly could name any address as his own.
    host: env.HOST || (devAuth || trustProxy ? '127.0.0.1' : '0.0.0.0'),
    port: intFromEnv(env.PORT, 3000, 'PORT'),
    worldSeed: intFromEnv(env.WORLD_SEED, DEFAULT_WORLD_SEED, 'WORLD_SEED'),
    botToken: env.BOT_TOKEN ?? '',
    ownerTelegramId: ownerTelegramId(env.OWNER_TELEGRAM_ID),
    payments: env.PAYMENTS === '1',
    appUrl,
    channelUrl,
    sessionSecret: sessionSecret || 'dev-only-session-secret',
    adminKey: adminKey(env.ADMIN_KEY, sessionSecret || 'dev-only-session-secret'),
    adminWriteKey: adminWriteKey(env.ADMIN_WRITE_KEY, sessionSecret || 'dev-only-session-secret', adminKey(env.ADMIN_KEY, sessionSecret || 'dev-only-session-secret')),
    devAuth,
    dbPath: env.DB_PATH || 'data/thegame.db',
    balancePath: env.BALANCE_PATH ?? '',
    trustProxy,
    limits: env.RATE_LIMIT === '0' ? { ip: { burst: 0, perSec: 0 }, player: { burst: 0, perSec: 0 } } : { ip: IP_LIMIT, player: PLAYER_LIMIT },
    // A timer cannot wait longer than 24 days; two weeks is rare enough for a copy.
    backupEveryHours: numberFromEnv(env.BACKUP_EVERY_HOURS, 6, 'BACKUP_EVERY_HOURS', 0, 24 * 14),
    backupKeep,
    backupDir: env.BACKUP_DIR || 'data/backups',
    initDataMaxAgeSec: 24 * 3600,
    sessionTtlSec: 7 * 24 * 3600,
    smtp: smtpFromEnv(env),
  };
}
