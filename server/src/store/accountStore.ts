import type { DatabaseSync } from 'node:sqlite';
import type { LoginKind } from '../../../shared/src/protocol.ts';

/**
 * The part of the storage that keeps accounts (Р-091): the ways into each account, the codes
 * sent by e-mail, the links that tie a Telegram account to an account, and the browsers that
 * asked for notifications. Lives in the same database and the same transactions as the rest.
 */

/** A way into an account. Its `key`: the Telegram user id, the e-mail address, or the hash of a guest's device secret. */
export type { LoginKind };

export interface LoginRow {
  kind: LoginKind;
  key: string;
  createdAt: number;
}

/** A code sent by e-mail. `playerId`: the account the address is being linked to; null = the code logs in. */
export interface EmailCodeRow {
  email: string;
  codeHash: string;
  playerId: number | null;
  expiresAt: number;
  tries: number;
  sentAt: number;
}

/** A browser that takes notifications for a player (Web Push). */
export interface PushSubRow {
  endpoint: string;
  playerId: number;
  p256dh: string;
  auth: string;
  createdAt: number;
}

/**
 * Player ids from here up belong to accounts made without Telegram. Telegram user ids have at
 * most 52 significant bits, so the two never meet, and both stay safe integers in JavaScript.
 */
export const ACCOUNT_ID_FROM = 2 ** 52;

/** The schema of accounts: one migration, see MIGRATIONS in store.ts. */
export const ACCOUNT_SCHEMA = `
  -- Ways into an account (Р-091). Every player who came from Telegram gets his Telegram login here.
  CREATE TABLE logins (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    player_id INTEGER NOT NULL REFERENCES players(id),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (kind, key)
  );
  CREATE INDEX logins_by_player ON logins (player_id);
  INSERT INTO logins (kind, key, player_id, created_at)
    SELECT 'telegram', CAST(id AS TEXT), id, created_at FROM players WHERE id < ${ACCOUNT_ID_FROM};
  -- Sessions that began before this moment (seconds) are over: logging out everywhere moves it.
  ALTER TABLE players ADD COLUMN sessions_from INTEGER NOT NULL DEFAULT 0;
  -- One code per address at a time; a new one replaces the old.
  CREATE TABLE email_codes (
    email TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    player_id INTEGER REFERENCES players(id),
    expires_at INTEGER NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    sent_at INTEGER NOT NULL
  );
  -- Links that tie a Telegram account to an account made elsewhere: the bot opens the game with the code.
  CREATE TABLE link_codes (
    code_hash TEXT PRIMARY KEY,
    player_id INTEGER NOT NULL REFERENCES players(id),
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE push_subs (
    endpoint TEXT PRIMARY KEY,
    player_id INTEGER NOT NULL REFERENCES players(id),
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX push_subs_by_player ON push_subs (player_id);
  -- Keys the server made for itself once and keeps (the keys of Web Push).
  CREATE TABLE server_keys (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  -- What an address spent today (UTC day number): codes sent and wrong guesses, over all its codes.
  CREATE TABLE email_limits (
    email TEXT PRIMARY KEY,
    day INTEGER NOT NULL,
    codes INTEGER NOT NULL DEFAULT 0,
    fails INTEGER NOT NULL DEFAULT 0
  );
`;

/** What deleting a player erases of accounts. Run in the order given, before the player row. */
export const ERASE_ACCOUNT = [
  "DELETE FROM email_limits WHERE email IN (SELECT key FROM logins WHERE player_id = ? AND kind = 'email')",
  'DELETE FROM logins WHERE player_id = ?',
  'DELETE FROM email_codes WHERE player_id = ?',
  'DELETE FROM link_codes WHERE player_id = ?',
  'DELETE FROM push_subs WHERE player_id = ?',
];

/** A player may keep notifications in this many browsers; the oldest goes when one more asks. */
export const PUSH_SUBS_KEPT = 5;

export interface AccountStore {
  /** Whose login it is, or null. */
  ownerOf(kind: LoginKind, key: string): number | null;
  /** Ties the login to the player. False when it is somebody's already (his own included). */
  addLogin(kind: LoginKind, key: string, playerId: number, at: number): boolean;
  /** Unties the player's login. False when he has no such login. */
  removeLogin(playerId: number, kind: LoginKind, key: string): boolean;
  /** The player's logins, the oldest first. */
  loginsOf(playerId: number): LoginRow[];
  /**
   * The Telegram user the player can be written to by the bot, or null. A player of the days
   * before accounts who has no login written down at all is his own Telegram user.
   */
  telegramOf(playerId: number): number | null;
  /** The account of a Telegram user, by his login or by the rule of `telegramOf`. */
  playerOfTelegram(telegramId: number): number | null;
  /**
   * A fresh id for an account made without Telegram, or for a Telegram account whose own id is
   * taken. Never one given before, even when that account was deleted: its old sessions must not
   * open a stranger's account.
   */
  nextAccountId(): number;

  /** Sessions that began before this moment (seconds) are over. */
  sessionsFrom(playerId: number): number;
  setSessionsFrom(playerId: number, sec: number): void;

  putEmailCode(row: Omit<EmailCodeRow, 'tries'>): void;
  emailCode(email: string): EmailCodeRow | null;
  /** Counts a wrong guess. */
  countEmailTry(email: string): void;
  deleteEmailCode(email: string): void;
  /** Forgets the codes that have expired, and the spending of days gone by. */
  dropExpiredCodes(now: number): void;
  /** What the address spent on the day: codes sent, wrong guesses. */
  emailSpent(email: string, day: number): { codes: number; fails: number };
  /** Counts a code sent to the address, or a wrong guess at one. */
  spendEmail(email: string, day: number, what: 'codes' | 'fails'): void;

  putLinkCode(codeHash: string, playerId: number, expiresAt: number): void;
  /** The account a link code ties to, if it has not expired; the code is used up. */
  takeLinkCode(codeHash: string, now: number): number | null;
  /** The same, but the code stays. */
  peekLinkCode(codeHash: string, now: number): number | null;

  /** Keeps the browser for the player; an endpoint another player had moves to this one. */
  addPushSub(row: PushSubRow): void;
  removePushSub(endpoint: string): void;
  /** Removes the browser only if it is this player's. */
  removePushSubOf(playerId: number, endpoint: string): boolean;
  pushSubsOf(playerId: number): PushSubRow[];

  serverKey(name: string): string | null;
  setServerKey(name: string, value: string): void;
}

type Row = Record<string, unknown>;

/** The next id `nextAccountId` gives, kept in `server_keys`. */
const NEXT_ACCOUNT_KEY = 'next_account_id';
const DAY_MS = 86_400_000;

const KINDS: readonly string[] = ['telegram', 'email', 'guest'] satisfies LoginKind[];

export function createAccountStore(db: DatabaseSync): AccountStore {
  const selectOwner = db.prepare('SELECT player_id FROM logins WHERE kind = ? AND key = ?');
  const insertLogin = db.prepare('INSERT OR IGNORE INTO logins (kind, key, player_id, created_at) VALUES (?, ?, ?, ?)');
  const deleteLogin = db.prepare('DELETE FROM logins WHERE player_id = ? AND kind = ? AND key = ?');
  const selectLogins = db.prepare('SELECT kind, key, created_at FROM logins WHERE player_id = ? ORDER BY created_at, kind, key');
  const selectTelegram = db.prepare("SELECT key FROM logins WHERE player_id = ? AND kind = 'telegram' ORDER BY created_at LIMIT 1");
  const selectAnyLogin = db.prepare('SELECT 1 FROM logins WHERE player_id = ? LIMIT 1');
  const selectPlayerExists = db.prepare('SELECT 1 FROM players WHERE id = ?');
  /** A player made before accounts (or by the developer's login) with no way in written down. */
  const isLegacy = (playerId: number): boolean =>
    playerId > 0 && playerId < ACCOUNT_ID_FROM && selectPlayerExists.get(playerId) !== undefined && selectAnyLogin.get(playerId) === undefined;
  const selectMaxAccount = db.prepare('SELECT MAX(id) AS id FROM players WHERE id >= ?');
  const selectSpent = db.prepare('SELECT codes, fails FROM email_limits WHERE email = ? AND day = ?');
  const upsertSpent = db.prepare(
    `INSERT INTO email_limits (email, day, codes, fails) VALUES (?, ?, ?, ?)
     ON CONFLICT (email) DO UPDATE SET
       codes = CASE WHEN day = excluded.day THEN codes + excluded.codes ELSE excluded.codes END,
       fails = CASE WHEN day = excluded.day THEN fails + excluded.fails ELSE excluded.fails END,
       day = excluded.day`,
  );
  const deleteOldSpent = db.prepare('DELETE FROM email_limits WHERE day < ?');
  const selectSessionsFrom = db.prepare('SELECT sessions_from FROM players WHERE id = ?');
  const updateSessionsFrom = db.prepare('UPDATE players SET sessions_from = ? WHERE id = ?');
  const upsertEmailCode = db.prepare(
    `INSERT INTO email_codes (email, code_hash, player_id, expires_at, tries, sent_at) VALUES (?, ?, ?, ?, 0, ?)
     ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, player_id = excluded.player_id,
       expires_at = excluded.expires_at, tries = 0, sent_at = excluded.sent_at`,
  );
  const selectEmailCode = db.prepare('SELECT email, code_hash, player_id, expires_at, tries, sent_at FROM email_codes WHERE email = ?');
  const incrementTries = db.prepare('UPDATE email_codes SET tries = tries + 1 WHERE email = ?');
  const deleteEmailCodeStmt = db.prepare('DELETE FROM email_codes WHERE email = ?');
  const deleteExpiredEmail = db.prepare('DELETE FROM email_codes WHERE expires_at <= ?');
  const deleteExpiredLinks = db.prepare('DELETE FROM link_codes WHERE expires_at <= ?');
  const insertLinkCode = db.prepare('INSERT OR REPLACE INTO link_codes (code_hash, player_id, expires_at) VALUES (?, ?, ?)');
  const selectLinkCode = db.prepare('SELECT player_id, expires_at FROM link_codes WHERE code_hash = ?');
  const deleteLinkCode = db.prepare('DELETE FROM link_codes WHERE code_hash = ?');
  const upsertPush = db.prepare(
    `INSERT INTO push_subs (endpoint, player_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET player_id = excluded.player_id, p256dh = excluded.p256dh,
       auth = excluded.auth, created_at = excluded.created_at`,
  );
  const deletePush = db.prepare('DELETE FROM push_subs WHERE endpoint = ?');
  const deletePushOf = db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND player_id = ?');
  const selectPushOf = db.prepare('SELECT endpoint, player_id, p256dh, auth, created_at FROM push_subs WHERE player_id = ? ORDER BY created_at, endpoint');
  const selectKey = db.prepare('SELECT value FROM server_keys WHERE name = ?');
  const insertKey = db.prepare('INSERT OR REPLACE INTO server_keys (name, value) VALUES (?, ?)');

  const pushOf = (row: Row): PushSubRow => ({
    endpoint: String(row.endpoint),
    playerId: Number(row.player_id),
    p256dh: String(row.p256dh),
    auth: String(row.auth),
    createdAt: Number(row.created_at),
  });

  return {
    ownerOf(kind, key) {
      const row = selectOwner.get(kind, key) as Row | undefined;
      return row ? Number(row.player_id) : null;
    },
    addLogin(kind, key, playerId, at) {
      return Number(insertLogin.run(kind, key, playerId, at).changes) > 0;
    },
    removeLogin(playerId, kind, key) {
      return Number(deleteLogin.run(playerId, kind, key).changes) > 0;
    },
    loginsOf(playerId) {
      return (selectLogins.all(playerId) as Row[])
        .filter((row) => KINDS.includes(String(row.kind)))
        .map((row) => ({ kind: String(row.kind) as LoginKind, key: String(row.key), createdAt: Number(row.created_at) }));
    },
    telegramOf(playerId) {
      const row = selectTelegram.get(playerId) as Row | undefined;
      if (!row) return isLegacy(playerId) ? playerId : null;
      const id = Number(row.key);
      return Number.isSafeInteger(id) && id > 0 ? id : null;
    },
    playerOfTelegram(telegramId) {
      const row = selectOwner.get('telegram', String(telegramId)) as Row | undefined;
      if (row) return Number(row.player_id);
      return Number.isSafeInteger(telegramId) && isLegacy(telegramId) ? telegramId : null;
    },
    nextAccountId() {
      const row = selectMaxAccount.get(ACCOUNT_ID_FROM) as Row;
      const afterMax = row.id === null ? ACCOUNT_ID_FROM + 1 : Number(row.id) + 1;
      const kept = Number((selectKey.get(NEXT_ACCOUNT_KEY) as Row | undefined)?.value ?? 0);
      const id = Math.max(afterMax, Number.isSafeInteger(kept) ? kept : 0);
      insertKey.run(NEXT_ACCOUNT_KEY, String(id + 1));
      return id;
    },

    sessionsFrom(playerId) {
      const row = selectSessionsFrom.get(playerId) as Row | undefined;
      return row ? Number(row.sessions_from) : 0;
    },
    setSessionsFrom(playerId, sec) {
      updateSessionsFrom.run(sec, playerId);
    },

    putEmailCode(row) {
      upsertEmailCode.run(row.email, row.codeHash, row.playerId, row.expiresAt, row.sentAt);
    },
    emailCode(email) {
      const row = selectEmailCode.get(email) as Row | undefined;
      if (!row) return null;
      return {
        email: String(row.email),
        codeHash: String(row.code_hash),
        playerId: row.player_id === null ? null : Number(row.player_id),
        expiresAt: Number(row.expires_at),
        tries: Number(row.tries),
        sentAt: Number(row.sent_at),
      };
    },
    countEmailTry(email) {
      incrementTries.run(email);
    },
    deleteEmailCode(email) {
      deleteEmailCodeStmt.run(email);
    },
    dropExpiredCodes(now) {
      deleteExpiredEmail.run(now);
      deleteExpiredLinks.run(now);
      deleteOldSpent.run(Math.floor(now / DAY_MS));
    },
    emailSpent(email, day) {
      const row = selectSpent.get(email, day) as Row | undefined;
      return row ? { codes: Number(row.codes), fails: Number(row.fails) } : { codes: 0, fails: 0 };
    },
    spendEmail(email, day, what) {
      upsertSpent.run(email, day, what === 'codes' ? 1 : 0, what === 'fails' ? 1 : 0);
    },

    putLinkCode(codeHash, playerId, expiresAt) {
      insertLinkCode.run(codeHash, playerId, expiresAt);
    },
    takeLinkCode(codeHash, now) {
      const row = selectLinkCode.get(codeHash) as Row | undefined;
      if (!row) return null;
      deleteLinkCode.run(codeHash);
      return Number(row.expires_at) > now ? Number(row.player_id) : null;
    },
    peekLinkCode(codeHash, now) {
      const row = selectLinkCode.get(codeHash) as Row | undefined;
      return row && Number(row.expires_at) > now ? Number(row.player_id) : null;
    },

    addPushSub(row) {
      upsertPush.run(row.endpoint, row.playerId, row.p256dh, row.auth, row.createdAt);
      const subs = (selectPushOf.all(row.playerId) as Row[]).map(pushOf);
      for (const old of subs.slice(0, Math.max(0, subs.length - PUSH_SUBS_KEPT))) deletePush.run(old.endpoint);
    },
    removePushSub(endpoint) {
      deletePush.run(endpoint);
    },
    removePushSubOf(playerId, endpoint) {
      return Number(deletePushOf.run(endpoint, playerId).changes) > 0;
    },
    pushSubsOf(playerId) {
      return (selectPushOf.all(playerId) as Row[]).map(pushOf);
    },

    serverKey(name) {
      const row = selectKey.get(name) as Row | undefined;
      return row ? String(row.value) : null;
    },
    setServerKey(name, value) {
      insertKey.run(name, value);
    },
  };
}
