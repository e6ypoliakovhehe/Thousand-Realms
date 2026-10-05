import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Lang } from '../../shared/src/i18n.ts';
import type { AccountView, LoginNotice, PlayerInfo } from '../../shared/src/protocol.ts';
import { sourceOf } from './analytics.ts';
import type { SessionVia } from './auth/session.ts';
import type { TelegramUser } from './auth/telegram.ts';
import { codeLetter } from './notify/mail.ts';
import type { Mailer } from './notify/mail.ts';
import { ACCOUNT_ID_FROM } from './store/accountStore.ts';
import type { LoginKind } from './store/accountStore.ts';
import type { Store } from './store/store.ts';

/**
 * Accounts (Р-092): one account, several ways into it. Telegram, an e-mail address that gets a
 * code, and a guest login that lives on one device. Ways are linked to an account and unlinked
 * from it; the castle, the crystals and everything else belong to the account, not to the way in.
 */

/** A code sent by e-mail is good this long. */
export const EMAIL_CODE_TTL_MS = 10 * 60_000;
/** Wrong guesses one code survives. Six digits and five guesses: one chance in 200 000. */
export const EMAIL_CODE_TRIES = 5;
/** A new code for the same address no sooner than this. */
export const EMAIL_RESEND_MS = 60_000;
/**
 * What one address may spend in a day (UTC), over all its codes. Without it a patient guesser
 * gets five tries a minute for ever; with it, one chance in 50 000 a day.
 */
export const EMAIL_CODES_PER_DAY = 10;
export const EMAIL_FAILS_PER_DAY = 20;
const DAY_MS = 86_400_000;
/** A link that ties Telegram to an account is good this long. */
export const TELEGRAM_LINK_TTL_MS = 15 * 60_000;
/** The start parameter of the game that carries a Telegram link code. */
const LINK_PARAM = /^link_([A-Za-z0-9_-]{22})$/;
/** A guest's device secret: 32 random bytes in base64url. */
const GUEST_SECRET = /^[A-Za-z0-9_-]{43}$/;
/** Addresses longer than this do not exist (RFC 5321). The pattern is loose on purpose: the code proves the address. */
const EMAIL_MAX = 254;
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

export interface AccountsDeps {
  store: Store;
  now: () => number;
  /** Lets the player into the game: makes his castle when he is new (game.ensurePlayer). */
  enter: (id: number, name: string, langCode?: string, startParam?: unknown) => PlayerInfo;
  /** Sends the codes. Null = the server sends no mail. */
  mailer: Mailer | null;
  /** Local development: with no mailer the code goes to the log and back in the answer. */
  devCodes: boolean;
  /** Keys the hashes of codes, so a copy of the database tells nobody a code. */
  secret: string;
  /** Opens the game in the bot with the start parameter; null while the bot's name is unknown. */
  gameLink?: (startParam: string) => string | null;
  /** Where development codes are written. */
  log?: (line: string) => void;
}

/** A player let in: the account, how he came in, and what he should be told. */
export interface Entered {
  player: PlayerInfo;
  via: SessionVia;
  /** A guest account just made: the device keeps this secret to come back. */
  guestSecret?: string;
  notice?: LoginNotice;
}

export type EmailSendOutcome =
  | { ok: true; devCode?: string }
  | { ok: false; reason: 'bad_email' | 'email_off' | 'too_soon' | 'email_locked' | 'has_email' | 'email_taken' | 'mail_failed' };

export type EmailCodeFailure = 'bad_code' | 'code_expired' | 'too_many_tries' | 'email_locked';

/** A Telegram link waits for the player's word: the account it would join is named to him first. */
export interface LinkOffer {
  offer: { name: string };
}

export type AccountOutcome =
  | { ok: true }
  | { ok: false; reason: 'has_telegram' | 'no_bot' | 'current_login' | 'last_login' | 'no_login' | 'email_taken' | 'bad_email' | EmailCodeFailure };

export interface Accounts {
  /**
   * Telegram checked the user. A link code in the start parameter ties this Telegram to that
   * account, but only once the player said yes (`answer`): with no answer he is asked first.
   */
  telegram(user: TelegramUser, startParam?: string, answer?: 'yes' | 'no'): Entered | LinkOffer;
  /** A guest comes back with his device secret, or a new guest account is made when there is none. */
  guest(secret: unknown, lang: unknown, startParam?: unknown): Entered | null;
  /** Sends a code to log in with the address, or with `linkTo` to tie the address to that account. */
  sendEmailCode(email: unknown, lang: Lang, linkTo: number | null): Promise<EmailSendOutcome>;
  /** Logs in with a code: into the account of the address, or a new one. */
  loginByEmail(email: unknown, code: unknown, lang: unknown, startParam: unknown): Entered | { error: EmailCodeFailure | 'bad_email' | 'email_taken' };
  /** Ties the address to the account with the code sent for that. */
  linkEmail(playerId: number, email: unknown, code: unknown): AccountOutcome;
  /** A link into the bot that ties the Telegram account opening it to this account. */
  telegramLink(playerId: number): { ok: true; link: string } | { ok: false; reason: 'has_telegram' | 'no_bot' };
  /** Unties a way in. Never the one the player came in with, never the last one. Ends the account's other sessions. */
  unlink(playerId: number, via: SessionVia | undefined, kind: unknown): AccountOutcome;
  /** Ends every session of the account; the caller gets a new one. */
  logoutEverywhere(playerId: number): void;
  /** May a session that began at `iat` (seconds) still be used? */
  sessionValid(playerId: number, iat: number): boolean;
  /** When a session made now must say it began: after the moment `unlink` or `logoutEverywhere` set. */
  sessionStart(playerId: number): number;
  /** The server sends e-mail codes (or prints them, in development). */
  emailLogin(): boolean;
  /** The account has Telegram linked: the bot can write to it and Stars can be paid from it. */
  hasTelegram(playerId: number): boolean;
  /** Keeps a browser's subscription to notifications (checked by the caller). */
  subscribePush(playerId: number, sub: { endpoint: string; p256dh: string; auth: string }): void;
  /** Forgets the player's browser. False when it was not his. */
  unsubscribePush(playerId: number, endpoint: unknown): boolean;
  /** What the player sees of his account. `push` is filled by the caller. */
  view(playerId: number, via: SessionVia | undefined): Omit<AccountView, 'push'>;
}

/** The address as it is kept: trimmed and in lower case. Null when it is no address. */
export function normalEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= EMAIL_MAX && EMAIL.test(email) ? email : null;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export function createAccounts(deps: AccountsDeps): Accounts {
  const { store, now } = deps;
  const accounts = store.accounts;
  const codeHash = (email: string, code: string): string => createHmac('sha256', deps.secret).update(`email:${email}:${code}`).digest('hex');
  const nowSec = (): number => Math.floor(now() / 1000);

  /** An existing player comes in: his name stays, his day counts, a sleeping castle wakes. */
  function comeIn(playerId: number): PlayerInfo {
    const player = store.getPlayer(playerId);
    return deps.enter(playerId, player?.name ?? '');
  }

  /** A new account made without Telegram, with its first way in. */
  function create(kind: LoginKind, key: string, lang: unknown, startParam: unknown): PlayerInfo {
    return store.transaction(() => {
      const id = accounts.nextAccountId();
      const player = deps.enter(id, '', typeof lang === 'string' ? lang : undefined, startParam);
      if (!accounts.addLogin(kind, key, id, now())) throw new Error(`login ${kind} is taken`);
      return player;
    });
  }

  function checkCode(email: string, code: unknown): { ok: true; playerId: number | null } | { ok: false; reason: EmailCodeFailure } {
    const row = accounts.emailCode(email);
    if (!row || row.expiresAt <= now()) return { ok: false, reason: 'code_expired' };
    const day = Math.floor(now() / DAY_MS);
    if (accounts.emailSpent(email, day).fails >= EMAIL_FAILS_PER_DAY) {
      accounts.deleteEmailCode(email);
      return { ok: false, reason: 'email_locked' };
    }
    if (row.tries >= EMAIL_CODE_TRIES) {
      accounts.deleteEmailCode(email);
      return { ok: false, reason: 'too_many_tries' };
    }
    const given = typeof code === 'string' && /^\d{6}$/.test(code.trim()) ? code.trim() : '';
    const right = given !== '' && timingSafeEqual(Buffer.from(codeHash(email, given), 'hex'), Buffer.from(row.codeHash, 'hex'));
    if (!right) {
      accounts.countEmailTry(email);
      accounts.spendEmail(email, day, 'fails');
      if (row.tries + 1 >= EMAIL_CODE_TRIES) accounts.deleteEmailCode(email);
      return { ok: false, reason: row.tries + 1 >= EMAIL_CODE_TRIES ? 'too_many_tries' : 'bad_code' };
    }
    accounts.deleteEmailCode(email);
    return { ok: true, playerId: row.playerId };
  }

  return {
    telegram(user, startParam, answer) {
      const key = String(user.id);
      const linkCode = typeof startParam === 'string' ? (LINK_PARAM.exec(startParam)?.[1] ?? null) : null;
      const owner = accounts.playerOfTelegram(user.id);
      if (owner !== null) {
        // A Telegram account that has its own castle is never moved to another.
        const linkTo = linkCode === null ? undefined : accounts.takeLinkCode(sha256(linkCode), now());
        const notice: LoginNotice | undefined =
          linkTo === undefined ? undefined : linkTo === null ? 'link_expired' : linkTo === owner ? 'telegram_linked' : 'telegram_taken';
        return store.transaction(() => {
          // A player of the days before accounts gets his Telegram login written down on the way in.
          if (accounts.ownerOf('telegram', key) === null) accounts.addLogin('telegram', key, owner, now());
          const player = deps.enter(owner, user.firstName, user.languageCode ?? '', undefined);
          return { player, via: 'telegram', ...(notice ? { notice } : {}) };
        });
      }
      const offered = linkCode === null ? null : accounts.peekLinkCode(sha256(linkCode), now());
      const target = offered !== null && store.getPlayer(offered) && accounts.telegramOf(offered) === null ? offered : null;
      // Somebody else's link could tie this Telegram, and its Stars, to his account: the player is asked first.
      if (target !== null && answer === undefined) return { offer: { name: store.getPlayer(target)?.name ?? '' } };
      return store.transaction(() => {
        if (linkCode !== null) accounts.takeLinkCode(sha256(linkCode), now());
        if (target !== null && answer === 'yes') {
          accounts.addLogin('telegram', key, target, now());
          const player = deps.enter(target, user.firstName);
          return { player, via: 'telegram', notice: 'telegram_linked' };
        }
        // A newcomer's castle bears his Telegram id, unless an older account holds that number (it unlinked this Telegram).
        const id = store.getPlayer(user.id) ? accounts.nextAccountId() : user.id;
        const player = deps.enter(id, user.firstName, user.languageCode ?? '', linkCode === null ? startParam : undefined);
        accounts.addLogin('telegram', key, id, now());
        return { player, via: 'telegram', ...(linkCode !== null && target === null ? { notice: 'link_expired' } : {}) };
      });
    },

    guest(secret, lang, startParam) {
      if (secret === undefined || secret === null || secret === '') {
        const made = randomBytes(32).toString('base64url');
        // A guest costs nothing to make, so he brings no invitation: it counts for a way in that costs
        // something. Where he came from is still worth knowing.
        const player = create('guest', sha256(made), lang, sourceOf(startParam) === null ? undefined : startParam);
        return { player, via: 'guest', guestSecret: made };
      }
      if (typeof secret !== 'string' || !GUEST_SECRET.test(secret)) return null;
      const owner = accounts.ownerOf('guest', sha256(secret));
      return owner === null ? null : { player: comeIn(owner), via: 'guest' };
    },

    async sendEmailCode(rawEmail, lang, linkTo) {
      const email = normalEmail(rawEmail);
      if (email === null) return { ok: false, reason: 'bad_email' };
      if (!deps.mailer && !deps.devCodes) return { ok: false, reason: 'email_off' };
      if (linkTo !== null) {
        if (accounts.loginsOf(linkTo).some((login) => login.kind === 'email')) return { ok: false, reason: 'has_email' };
        if (accounts.ownerOf('email', email) !== null) return { ok: false, reason: 'email_taken' };
      }
      const at = now();
      accounts.dropExpiredCodes(at);
      const last = accounts.emailCode(email);
      if (last && at - last.sentAt < EMAIL_RESEND_MS) return { ok: false, reason: 'too_soon' };
      const day = Math.floor(at / DAY_MS);
      const spent = accounts.emailSpent(email, day);
      if (spent.codes >= EMAIL_CODES_PER_DAY || spent.fails >= EMAIL_FAILS_PER_DAY) return { ok: false, reason: 'email_locked' };
      accounts.spendEmail(email, day, 'codes');
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      // Written before the letter leaves, so a second request at the same moment is refused above.
      accounts.putEmailCode({ email, codeHash: codeHash(email, code), playerId: linkTo, expiresAt: at + EMAIL_CODE_TTL_MS, sentAt: at });
      if (!deps.mailer) {
        deps.log?.(`код для ${email}: ${code} (почта не настроена, режим разработки)`);
        return { ok: true, devCode: code };
      }
      const { subject, text } = codeLetter(code, lang);
      const sent = await deps.mailer.send(email, subject, text);
      if (!sent) {
        // A code nobody received must not stop the player from asking again at once.
        if (accounts.emailCode(email)?.sentAt === at) accounts.deleteEmailCode(email);
        return { ok: false, reason: 'mail_failed' };
      }
      return { ok: true };
    },

    loginByEmail(rawEmail, code, lang, startParam) {
      const email = normalEmail(rawEmail);
      if (email === null) return { error: 'bad_email' };
      return store.transaction(() => {
        // A code sent to link the address is not a code to log in with, and a try does not spend it.
        if ((accounts.emailCode(email)?.playerId ?? null) !== null) return { error: 'code_expired' as const };
        const checked = checkCode(email, code);
        if (!checked.ok) return { error: checked.reason };
        const owner = accounts.ownerOf('email', email);
        const player = owner === null ? create('email', email, lang, startParam) : comeIn(owner);
        return { player, via: 'email' as const };
      });
    },

    linkEmail(playerId, rawEmail, code) {
      const email = normalEmail(rawEmail);
      if (email === null) return { ok: false, reason: 'bad_email' };
      return store.transaction((): AccountOutcome => {
        const row = accounts.emailCode(email);
        // Somebody else's code, or a code to log in with: nothing to guess here.
        if (!row || row.playerId !== playerId) return { ok: false, reason: 'code_expired' };
        const checked = checkCode(email, code);
        if (!checked.ok) return { ok: false, reason: checked.reason };
        if (accounts.loginsOf(playerId).some((login) => login.kind === 'email')) return { ok: false, reason: 'email_taken' };
        if (!accounts.addLogin('email', email, playerId, now())) return { ok: false, reason: 'email_taken' };
        return { ok: true };
      });
    },

    telegramLink(playerId) {
      if (accounts.telegramOf(playerId) !== null) return { ok: false, reason: 'has_telegram' };
      const code = randomBytes(16).toString('base64url');
      const link = deps.gameLink?.(`link_${code}`) ?? null;
      if (!link) return { ok: false, reason: 'no_bot' };
      accounts.dropExpiredCodes(now());
      accounts.putLinkCode(sha256(code), playerId, now() + TELEGRAM_LINK_TTL_MS);
      return { ok: true, link };
    },

    unlink(playerId, via, kind) {
      if (kind !== 'telegram' && kind !== 'email' && kind !== 'guest') return { ok: false, reason: 'no_login' };
      return store.transaction((): AccountOutcome => {
        const logins = accounts.loginsOf(playerId);
        const login = logins.find((one) => one.kind === kind);
        if (!login) return { ok: false, reason: 'no_login' };
        // The way the player came in is the way he gets back; and an account with no way in is lost.
        // A session from before sessions named their way came through Telegram, the only way there was.
        const came = via ?? (playerId < ACCOUNT_ID_FROM ? 'telegram' : undefined);
        if (came === kind) return { ok: false, reason: 'current_login' };
        if (logins.length <= 1) return { ok: false, reason: 'last_login' };
        accounts.removeLogin(playerId, login.kind, login.key);
        // A lost phone still holds a session: every session that began up to now ends.
        accounts.setSessionsFrom(playerId, nowSec() + 1);
        return { ok: true };
      });
    },

    logoutEverywhere(playerId) {
      // Sessions are counted in whole seconds: one that began in this very second ends too.
      accounts.setSessionsFrom(playerId, nowSec() + 1);
    },

    sessionValid(playerId, iat) {
      if (iat < accounts.sessionsFrom(playerId)) return false;
      // A session older than the account belonged to a deleted one that had the same number.
      const player = store.getPlayer(playerId);
      return iat === 0 || player === null || iat >= Math.floor(player.createdAt / 1000);
    },

    sessionStart(playerId) {
      return Math.max(nowSec(), accounts.sessionsFrom(playerId));
    },

    emailLogin() {
      return deps.mailer !== null || deps.devCodes;
    },

    hasTelegram(playerId) {
      return accounts.telegramOf(playerId) !== null;
    },

    subscribePush(playerId, sub) {
      accounts.addPushSub({ ...sub, playerId, createdAt: now() });
    },

    unsubscribePush(playerId, endpoint) {
      return typeof endpoint === 'string' && accounts.removePushSubOf(playerId, endpoint);
    },

    view(playerId, via) {
      const logins = accounts.loginsOf(playerId);
      // An account of the days before accounts, logged in by the developer's way, shows its Telegram all the same.
      const telegram = accounts.telegramOf(playerId);
      const shown = logins.length === 0 && telegram !== null ? [{ kind: 'telegram' as const, key: String(telegram), createdAt: 0 }] : logins;
      const order: LoginKind[] = ['telegram', 'email', 'guest'];
      return {
        logins: [...shown].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).map((login) => ({
          kind: login.kind,
          // The address is the player's own; a Telegram id and a guest's hash mean nothing to him.
          label: login.kind === 'email' ? login.key : '',
          current: login.kind === via,
        })),
        emailLogin: deps.mailer !== null || deps.devCodes,
        telegramLink: telegram === null && (deps.gameLink?.('link_x') ?? null) !== null,
      };
    },
  };
}
