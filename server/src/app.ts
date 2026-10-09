import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { posix } from 'node:path';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { CHUNKS_PER_SIDE, CHUNK_SIZE, MAP_SIZE, MAP_VERSION, mapEdition } from '../../shared/src/map/constants.ts';
import { chunkToBytes, generateChunk } from '../../shared/src/map/generator.ts';
import type { Balance } from '../../shared/src/balance/types.ts';
import type {
  AllianceListResponse,
  AllianceView,
  ChatResponse,
  DmListResponse,
  CityResponse,
  TradeResponse,
  AllianceShopResponse,
  InvoiceResponse,
  ShopStatusResponse,
  AccountResponse,
  AccountView,
  AuthMethodsResponse,
  LinkOfferResponse,
  LangResponse,
  LoginResponse,
  MapMarchesResponse,
  FeedbackListResponse,
  FogResponse,
  MapStateResponse,
  RalliesResponse,
  RankingsResponse,
  EventResponse,
  InvitesClaimResponse,
  InvitesMessageResponse,
  InvitesResponse,
  DeleteReportsResponse,
  ReportsResponse,
  GiftsResponse,
} from '../../shared/src/protocol.ts';
import { issueSession, verifySession } from './auth/session.ts';
import type { Session, SessionVia } from './auth/session.ts';
import type { Entered, EmailSendOutcome } from './accounts.ts';
import { checkSubscription } from './notify/webpush.ts';
import { verifyInitData } from './auth/telegram.ts';
import type { Config } from './config.ts';
import type { AllianceOutcome, HelpAllOutcome } from './alliances.ts';
import { GameError } from './game.ts';
import { GiftError } from './gifts.ts';
import type { OwnerGifts } from './gifts.ts';
import type { Live } from './live/hub.ts';
import type { Game } from './game.ts';
import { createRateLimiter } from './http/rateLimit.ts';
import type { Payments } from './notify/payments.ts';
import type { RateLimit } from './http/rateLimit.ts';
import { RELEASE_PARAM, moduleGraph, pinImports, pinPage } from './http/modules.ts';
import { isLang } from '../../shared/src/i18n.ts';
import { releaseId } from './http/release.ts';
import { createStaticServer } from './http/static.ts';
import type { StaticFile } from './http/static.ts';
import { netKey, networkOf } from './anticheat.ts';
import type { ActionRow } from './store/anticheatStore.ts';
import { FEEDBACK_BODY_BYTES } from './feedback.ts';
import type { AvatarOutcome } from './avatars.ts';
import { AVATAR_MAX_BYTES } from '../../shared/src/avatars.ts';
import type { Feedback } from './feedback.ts';
import { PANEL_DAYS } from './stats.ts';
import type { Dashboard } from './stats.ts';

export interface AppDeps {
  config: Config;
  game: Game;
  balance: Balance;
  /** Current time in milliseconds. Injected so tests control the clock. */
  now: () => number;
  /** Project root: the folder that holds client/ and shared/. */
  rootDir: string;
  /** A player's page ran into an error; already checked and cut to size. Without it reports are taken and dropped. */
  onClientError?: (error: ClientErrorReport) => void;
  /** Sales of crystals for Stars. Absent = the shop sells none. */
  payments?: Pick<Payments, 'invoice'>;
  /** The public key of Web Push (Р-093). Absent = the server sends nothing to browsers. */
  pushKey?: string;
  /** The live channel (Р-091). Absent = `/api/live` answers 404 and pages keep polling. */
  live?: Live;
  /**
   * Prepares a ready invitation message with the player's link for Telegram's `shareMessage`; null
   * when the player has no Telegram or Telegram refused. Absent = the page shares a plain link.
   */
  inviteMessage?: (playerId: number, link: string) => Promise<string | null>;
  /**
   * The journal of actions (Р-101): every POST of a known player and every login, after the answer.
   * Absent = nothing is written.
   */
  journal?: (row: ActionRow) => void;
  /** Reports players send from the game (Р-109). Absent = `/api/feedback` answers 404. */
  feedback?: Feedback;
  /** The owner's panel (Р-116): its numbers for the last `days` days. Absent = `/api/admin/…` answers 404. */
  stats?: (days: number) => Dashboard;
  /** Gifts in the mail sent from the owner's panel (Р-144). Absent = the panel cannot send them. */
  gifts?: OwnerGifts;
}

export interface ClientErrorReport {
  message: string;
  source: string;
  /** The release the page was loaded as; empty when it did not say. */
  release: string;
}

/** Lengths kept of a page error report: enough to find the place, too little to fill the database. */
const CLIENT_ERROR_MESSAGE = 300;
const CLIENT_ERROR_SOURCE = 600;
/** A page that keeps failing reports a few times a minute from one address, no more. */
const CLIENT_ERROR_LIMIT: RateLimit = { burst: 10, perSec: 0.2 };
/** New guest accounts from one address: a family or a dormitory, not a farm of castles. */
const GUEST_LIMIT: RateLimit = { burst: 10, perSec: 1 / 120 };
/** Codes by e-mail from one address: a few tries, then one a minute. */
const EMAIL_LIMIT: RateLimit = { burst: 5, perSec: 1 / 60 };
/** Codes tried from one address: a person mistypes a few, a guesser needs thousands. */
const CODE_LIMIT: RateLimit = { burst: 10, perSec: 1 / 30 };
/** The owner's panel: a few looks a minute are plenty, and guessing its key gets nowhere. */
const ADMIN_LIMIT: RateLimit = { burst: 20, perSec: 1 / 3 };
/** A player's photo from Telegram: every look costs the bot two calls, and a photo rarely changes. */
const PHOTO_LIMIT: RateLimit = { burst: 5, perSec: 1 / 600 };
/** Statuses of the refusals of accounts. */
const ACCOUNT_STATUS: Record<string, number> = {
  bad_email: 400,
  bad_code: 400,
  code_expired: 400,
  too_many_tries: 400,
  email_off: 503,
  too_soon: 429,
  email_locked: 429,
  mail_failed: 502,
  has_email: 409,
  email_taken: 409,
  has_telegram: 409,
  no_bot: 503,
  current_login: 409,
  last_login: 409,
  no_login: 409,
};

const MAX_BODY_BYTES = 64 * 1024;
/** An avatar comes in base64, a third larger than the picture, with a little JSON around it. */
const AVATAR_BODY_BYTES = Math.ceil((AVATAR_MAX_BYTES * 4) / 3) + 1024;
/** The widest area one request for other players' marches may cover, tiles per side. */
const MAX_MARCHES_SPAN = 150;
/** Refusals that mean the request itself is malformed, not that the rules forbid it right now. */
const BAD_INPUT = new Set<string>(['bad_army', 'unknown_hero', 'bad_wait']);

/** The key of the owner's panel, compared in constant time. */
function adminKeyMatches(header: string | string[] | undefined, key: string): boolean {
  if (typeof header !== 'string' || !key) return false;
  const given = Buffer.from(header);
  const wanted = Buffer.from(key);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/** Answers whose caller said it understands gzip. Filled when the request comes in. */
const gzipAccepted = new WeakSet<ServerResponse>();
/** Does the Accept-Encoding header allow gzip? "gzip;q=0" is a refusal. */
export function acceptsGzip(header: string): boolean {
  for (const part of header.toLowerCase().split(',')) {
    const [name, ...params] = part.trim().split(';').map((piece) => piece.trim());
    if (name !== 'gzip' && name !== '*') continue;
    const q = params.find((param) => param.startsWith('q='));
    return q === undefined || Number(q.slice(2)) > 0;
  }
  return false;
}

/** Shorter answers are sent as they are: packing them saves nothing. */
const GZIP_MIN_BYTES = 1024;

/**
 * Sends a body, packed when the caller can unpack it and the body is worth packing.
 * `packed` is the body already packed, if the caller keeps one; `false` = never pack (pictures are packed already).
 */
function sendBody(res: ServerResponse, status: number, headers: Record<string, string>, body: Buffer | string, packed?: Buffer | false): void {
  const raw = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  const gzip = packed !== false && gzipAccepted.has(res) && raw.length >= GZIP_MIN_BYTES;
  const out = gzip ? (packed ?? gzipSync(raw)) : raw;
  res.writeHead(status, {
    ...headers,
    'content-length': String(out.length),
    vary: 'Accept-Encoding',
    ...(gzip ? { 'content-encoding': 'gzip' } : {}),
  });
  res.end(out);
}

/** `If-None-Match` may list several tags, or `*`; a weak tag (`W/"…"`) names the same content. */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((part) => {
    const tag = part.trim().replace(/^W\//, '');
    return tag === '*' || tag === etag;
  });
}

/**
 * Requests of a player with a session: told when the answer carries his whole city, so that the
 * live channel does not send him "look again" about a change he has just been given.
 */
const viewHooks = new WeakMap<IncomingMessage, () => void>();

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (status === 200 && typeof body === 'object' && body !== null && 'city' in body && 'marches' in body) viewHooks.get(res.req)?.();
  sendBody(res, status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new HttpError(413, 'body_too_large');
    chunks.push(chunk as Buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'bad_json');
  }
}

/** A JSON number, or NaN for anything else: `true`, "5", [4] and null are not numbers. */
function numberOf(value: unknown): number {
  return typeof value === 'number' ? value : Number.NaN;
}

/** A path the page itself would ask for: no escapes, no `//`, `.` or `..` parts. */
export function isCanonical(path: string): boolean {
  return !path.includes('%') && posix.normalize(path) === path;
}

export function createApp(deps: AppDeps): Server {
  const { config, now, game, live } = deps;
  // The balance never changes while the server runs, so it is serialized once.
  const balanceJson = Buffer.from(JSON.stringify(deps.balance), 'utf8');
  const balanceGzip = gzipSync(balanceJson);
  const statics = createStaticServer(deps.rootDir, ['client', 'shared']);
  /**
   * The client pinned to this release (see http/modules.ts): only on a real server, whose files
   * never change under it. A developer edits files while the server runs and needs them fresh.
   */
  const pinned = !deps.config.devAuth;
  const pinnedFiles = new Map<string, StaticFile>();
  let pinnedPage: Promise<StaticFile | null> | null = null;
  const ENTRY = '/client/src/main.ts';

  /** The page, listing every module of this release. Made once. */
  function releasePage(): Promise<StaticFile | null> {
    pinnedPage ??= (async () => {
      const page = await statics.resolve('/client/index.html');
      if (!page) return null;
      const modules = await moduleGraph(ENTRY, async (path) => {
        const file = await statics.resolve(path);
        return file ? String(file.body) : null;
      });
      const body = pinPage(String(page.body), ENTRY, modules, release);
      return { body, contentType: page.contentType, etag: `"${release}-${page.etag.replaceAll('"', '')}"` };
    })().catch((error: unknown) => {
      pinnedPage = null;
      throw error;
    });
    return pinnedPage;
  }

  /** A module of this release, its imports pinned to it too. */
  async function releaseModule(path: string): Promise<StaticFile | null> {
    // Only the one spelling the page uses is kept: `//a.ts` or `%61.ts` would each add a copy forever.
    if (!isCanonical(path)) return null;
    const have = pinnedFiles.get(path);
    if (have) return have;
    const file = await statics.resolve(path);
    if (!file) return null;
    const made: StaticFile = { body: pinImports(String(file.body), path, release), contentType: file.contentType, etag: `"${release}"` };
    pinnedFiles.set(path, made);
    return made;
  }
  const release = releaseId(deps.rootDir, ['client', 'shared'], balanceJson.toString('utf8'));
  const nowSec = (): number => Math.floor(now() / 1000);
  // The static world never changes while the server runs: a chunk is generated and packed once.
  const chunks = new Map<number, { raw: Buffer; gzip: Buffer }>();
  const ipLimiter = config.limits.ip.burst > 0 ? createRateLimiter(config.limits.ip) : null;
  const playerLimiter = config.limits.player.burst > 0 ? createRateLimiter(config.limits.player) : null;
  const errorLimiter = config.limits.ip.burst > 0 ? createRateLimiter(CLIENT_ERROR_LIMIT) : null;
  const guestLimiter = config.limits.ip.burst > 0 ? createRateLimiter(GUEST_LIMIT) : null;
  const emailLimiter = config.limits.ip.burst > 0 ? createRateLimiter(EMAIL_LIMIT) : null;
  const codeLimiter = config.limits.ip.burst > 0 ? createRateLimiter(CODE_LIMIT) : null;
  const adminLimiter = config.limits.ip.burst > 0 ? createRateLimiter(ADMIN_LIMIT) : null;
  const photoLimiter = config.limits.player.burst > 0 ? createRateLimiter(PHOTO_LIMIT) : null;
  const accounts = game.accounts;

  /** What a player may ask of his alliance, by the last part of the address. A Map: no name finds anything but these. */
  const allianceActions = new Map<string, (playerId: number, body: Record<string, unknown>) => AllianceOutcome | HelpAllOutcome>([
    ['create', (id, body) => game.alliance.create(id, body.name, body.tag, body.open)],
    ['join', (id, body) => game.alliance.join(id, body.id)],
    ['withdraw', (id, body) => game.alliance.withdraw(id, body.id)],
    ['leave', (id) => game.alliance.leave(id)],
    ['kick', (id, body) => game.alliance.kick(id, body.x, body.y)],
    ['rank', (id, body) => game.alliance.setRank(id, body.x, body.y, body.rank)],
    ['points/give', (id, body) => (body.all === true ? game.alliance.givePointsAll(id, body.amount) : game.alliance.givePoints(id, body.x, body.y, body.amount))],
    ['transfer', (id, body) => game.alliance.transfer(id, body.x, body.y)],
    ['accept', (id, body) => game.alliance.accept(id, body.x, body.y)],
    ['decline', (id, body) => game.alliance.decline(id, body.x, body.y)],
    ['settings', (id, body) => game.alliance.settings(id, body.open, body.notice)],
    ['help/ask', (id, body) => game.alliance.askHelp(id, body.kind)],
    ['help', (id, body) => game.alliance.help(id, body.id)],
    ['help/all', (id) => game.alliance.helpAll(id)],
    ['flag', (id, body) => game.alliance.placeFlag(id, body.x, body.y)],
    ['flag/remove', (id, body) => game.alliance.removeFlag(id, body.id)],
    ['center', (id) => game.alliance.upgradeCenter(id)],
  ]);

  /** Who made the request, once the session or the login says so. */
  const actorOf = new WeakMap<IncomingMessage, number>();
  /** The error code an answer carried. */
  const refusalOf = new WeakMap<ServerResponse, string>();

  /** Writes the request into the journal of actions once it has been answered. A failure is logged and forgotten. */
  function noteAction(req: IncomingMessage, res: ServerResponse): void {
    if (!deps.journal || req.method !== 'POST') return;
    const playerId = actorOf.get(req);
    if (playerId === undefined) return;
    const path = (req.url ?? '').split('?')[0]!;
    if (!path.startsWith('/api/')) return;
    // A deleted account leaves nothing behind, its last request included.
    if (path === '/api/account/delete' && res.statusCode < 300) return;
    try {
      deps.journal({
        playerId,
        at: now(),
        action: path.slice('/api/'.length),
        status: res.statusCode,
        reason: refusalOf.get(res) ?? null,
        net: netKey(callerOf(req), config.sessionSecret),
      });
    } catch (error) {
      console.error('action journal', error);
    }
  }

  /** The address the request came from. Behind a trusted proxy it is the last one the proxy wrote down. */
  function callerOf(req: IncomingMessage): string {
    if (config.trustProxy) {
      const forwarded = req.headers['x-forwarded-for'];
      const last = (Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? '')).split(',').pop()?.trim();
      if (last) return last;
    }
    // A request whose connection was cut (a body too large) may have lost its socket by the time it is journaled.
    return (req.socket as typeof req.socket | null)?.remoteAddress ?? 'unknown';
  }

  /** Whom a limit of requests counts: the caller's network, so that changing the end of an IPv6 address does not help. */
  function limitKey(req: IncomingMessage): string {
    const address = callerOf(req);
    return networkOf(address) ?? address;
  }

  function requireSession(req: IncomingMessage): Session {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const session = verifySession(token, config.sessionSecret, nowSec());
    // A session of an account that has logged out everywhere, or unlinked a way in, is over.
    if (!session || !accounts.sessionValid(session.playerId, session.iat)) throw new HttpError(401, 'unauthorized');
    actorOf.set(req, session.playerId);
    if (game.bannedUntil(session.playerId) !== null) throw new HttpError(403, 'banned');
    // One player is one phone: whatever address he comes from, he asks no faster than a person plays.
    if (playerLimiter && !playerLimiter.take(String(session.playerId), now())) throw new HttpError(429, 'rate_limited');
    if (live) viewHooks.set(req, () => live.served(session.playerId));
    return session;
  }

  /** The answer to a login: a session for the player, in the language the server keeps for him. */
  function loggedIn(req: IncomingMessage, res: ServerResponse, entered: Entered): void {
    actorOf.set(req, entered.player.id);
    if (game.bannedUntil(entered.player.id) !== null) throw new HttpError(403, 'banned');
    const token = issueSession(entered.player.id, config.sessionSecret, nowSec(), config.sessionTtlSec, entered.via, accounts.sessionStart(entered.player.id));
    const body: LoginResponse = { token, player: entered.player, lang: game.lang(entered.player.id) };
    if (entered.guestSecret) body.guestSecret = entered.guestSecret;
    if (entered.notice) body.notice = entered.notice;
    sendJson(res, 200, body);
  }

  function accountView(playerId: number, via: SessionVia | undefined): AccountView {
    return { ...accounts.view(playerId, via), push: deps.pushKey ?? null };
  }

  /** A fresh session for the device that just ended all the others. */
  function renewed(session: Session): string {
    return issueSession(session.playerId, config.sessionSecret, nowSec(), config.sessionTtlSec, session.via, accounts.sessionStart(session.playerId));
  }

  function sentCode(res: ServerResponse, outcome: EmailSendOutcome): void {
    if (!outcome.ok) throw new HttpError(ACCOUNT_STATUS[outcome.reason] ?? 400, outcome.reason);
    sendJson(res, 200, outcome.devCode ? { ok: true, devCode: outcome.devCode } : { ok: true });
  }

  /** An avatar request the server refused: a bad picture is the page's fault, the rest is the state of the game. */
  function avatarDone(outcome: AvatarOutcome): void {
    if (outcome.ok) return;
    const status = outcome.reason.startsWith('bad_') ? 400 : outcome.reason === 'too_many' ? 429 : outcome.reason === 'no_player' ? 404 : 409;
    throw new HttpError(status, outcome.reason);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      throw new HttpError(400, 'bad_request');
    }
    const path = url.pathname;
    const method = req.method ?? 'GET';
    if (ipLimiter && !ipLimiter.take(limitKey(req), now())) throw new HttpError(429, 'rate_limited');

    if (path.startsWith('/api/')) {
      res.setHeader('x-release', release);
      if (method === 'GET' && path === '/api/health') {
        return sendJson(res, 200, { ok: true, time: now() });
      }

      // The owner's panel: no session, its own key in a header (the page keeps it from the link's #fragment).
      if (path.startsWith('/api/admin/') && deps.stats) {
        if (adminLimiter && !adminLimiter.take(limitKey(req), now())) throw new HttpError(429, 'rate_limited');
        if (!adminKeyMatches(req.headers['x-admin-key'], config.adminKey)) throw new HttpError(401, 'unauthorized');
        // What changes the game (a gift in the mail) asks the second key: the link's key alone only shows the numbers.
        if (method !== 'GET' && !adminKeyMatches(req.headers['x-admin-write-key'], config.adminWriteKey)) throw new HttpError(401, 'write_key');
        if (method === 'GET' && path === '/api/admin/stats') {
          const days = Number(url.searchParams.get('days') ?? 30);
          if (!PANEL_DAYS.includes(days)) throw new HttpError(400, 'bad_days');
          res.setHeader('cache-control', 'no-store');
          return sendJson(res, 200, deps.stats(days));
        }
        if (deps.gifts && path === '/api/admin/gifts') {
          res.setHeader('cache-control', 'no-store');
          if (method === 'GET') return sendJson(res, 200, { gifts: deps.gifts.list(), ids: deps.gifts.ids() });
          if (method === 'POST') {
            const body = await readJsonBody(req);
            try {
              return sendJson(res, 200, deps.gifts.send(body));
            } catch (error) {
              // The words go back to the owner's form as they are.
              if (error instanceof GiftError) return sendJson(res, 400, { error: 'bad_gift', message: error.message });
              throw error;
            }
          }
        }
        if (deps.gifts && method === 'POST' && path === '/api/admin/gifts/close') {
          const body = await readJsonBody(req);
          if (!deps.gifts.close(body.id)) throw new HttpError(409, 'not_open');
          return sendJson(res, 200, { ok: true });
        }
        throw new HttpError(404, 'not_found');
      }

      // No session: a page may break before it has logged in.
      if (method === 'POST' && path === '/api/client-error') {
        if (errorLimiter && !errorLimiter.take(limitKey(req), now())) throw new HttpError(429, 'rate_limited');
        const body = await readJsonBody(req);
        const message = typeof body.message === 'string' ? body.message.trim().slice(0, CLIENT_ERROR_MESSAGE) : '';
        if (!message) throw new HttpError(400, 'bad_report');
        const source = typeof body.source === 'string' ? body.source.trim().slice(0, CLIENT_ERROR_SOURCE) : '';
        const release = typeof body.release === 'string' && /^[0-9a-f]{1,32}$/.test(body.release) ? body.release : '';
        deps.onClientError?.({ message, source, release });
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'GET' && path === '/api/map/meta') {
        return sendJson(res, 200, {
          size: MAP_SIZE,
          chunkSize: CHUNK_SIZE,
          chunksPerSide: CHUNKS_PER_SIDE,
          seed: config.worldSeed,
          version: MAP_VERSION,
        });
      }

      const chunkMatch = method === 'GET' ? /^\/api\/map\/chunk\/(\d{1,2})\/(\d{1,2})$/.exec(path) : null;
      if (chunkMatch) {
        const cx = Number(chunkMatch[1]);
        const cy = Number(chunkMatch[2]);
        if (cx >= CHUNKS_PER_SIDE || cy >= CHUNKS_PER_SIDE) throw new HttpError(404, 'no_such_chunk');
        const key = cy * CHUNKS_PER_SIDE + cx;
        let chunk = chunks.get(key);
        if (!chunk) {
          const raw = Buffer.from(chunkToBytes(generateChunk(config.worldSeed, cx, cy)));
          chunk = { raw, gzip: gzipSync(raw) };
          chunks.set(key, chunk);
        }
        // A chunk asked for under the name of this world and generator never changes: the browser
        // keeps it for good (Р-091). Without the name it is asked again, and "not modified" is short.
        const edition = mapEdition(config.worldSeed);
        const etag = `"${edition}-${key}"`;
        const headers = { 'cache-control': url.searchParams.get('v') === edition ? 'public, max-age=31536000, immutable' : 'no-cache', etag };
        if (etagMatches(req.headers['if-none-match'], etag)) {
          res.writeHead(304, headers);
          res.end();
          return;
        }
        return sendBody(res, 200, { 'content-type': 'application/octet-stream', ...headers }, chunk.raw, chunk.gzip);
      }

      if (method === 'POST' && path === '/api/auth/telegram') {
        if (!config.botToken) throw new HttpError(503, 'telegram_auth_disabled');
        const body = await readJsonBody(req);
        const initData = typeof body.initData === 'string' ? body.initData : '';
        const result = verifyInitData(initData, config.botToken, nowSec(), config.initDataMaxAgeSec);
        if (!result.ok) throw new HttpError(401, `init_data_${result.reason}`);
        // An account with no language set starts in English, like any that is not Russian.
        const answer = body.link === 'yes' || body.link === 'no' ? body.link : undefined;
        const entered = accounts.telegram(result.user, result.startParam, answer);
        // Somebody's link to tie this Telegram to his account: the player says yes or no first.
        if ('offer' in entered) return sendJson(res, 200, { linkOffer: entered.offer } satisfies LinkOfferResponse);
        return loggedIn(req, res, entered);
      }

      if (method === 'GET' && path === '/api/auth/methods') {
        return sendJson(res, 200, { guest: true, email: accounts.emailLogin() } satisfies AuthMethodsResponse);
      }

      if (method === 'POST' && path === '/api/auth/guest') {
        const body = await readJsonBody(req);
        const fresh = body.secret === undefined || body.secret === null || body.secret === '';
        if (fresh && guestLimiter && !guestLimiter.take(limitKey(req), now())) throw new HttpError(429, 'rate_limited');
        const entered = accounts.guest(body.secret, body.lang, body.startParam);
        // The device forgot nothing, but the account no longer knows it: the guest login was unlinked.
        if (!entered) throw new HttpError(401, 'unknown_guest');
        return loggedIn(req, res, entered);
      }

      if (method === 'POST' && path === '/api/auth/email/send') {
        if (emailLimiter && !emailLimiter.take(limitKey(req), now())) throw new HttpError(429, 'rate_limited');
        const body = await readJsonBody(req);
        return sentCode(res, await accounts.sendEmailCode(body.email, isLang(body.lang) ? body.lang : 'ru', null));
      }

      if (method === 'POST' && path === '/api/auth/email/login') {
        if (codeLimiter && !codeLimiter.take(limitKey(req), now())) throw new HttpError(429, 'rate_limited');
        const body = await readJsonBody(req);
        const entered = accounts.loginByEmail(body.email, body.code, body.lang, body.startParam);
        if ('error' in entered) throw new HttpError(ACCOUNT_STATUS[entered.error] ?? 400, entered.error);
        return loggedIn(req, res, entered);
      }

      if (method === 'GET' && path === '/api/account') {
        const session = requireSession(req);
        return sendJson(res, 200, { account: accountView(session.playerId, session.via) } satisfies AccountResponse);
      }

      if (method === 'POST' && path === '/api/account/email/send') {
        const session = requireSession(req);
        if (emailLimiter && !emailLimiter.take(limitKey(req), now())) throw new HttpError(429, 'rate_limited');
        const body = await readJsonBody(req);
        return sentCode(res, await accounts.sendEmailCode(body.email, game.lang(session.playerId), session.playerId));
      }

      if (method === 'POST' && path === '/api/account/email/link') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = accounts.linkEmail(session.playerId, body.email, body.code);
        if (!outcome.ok) throw new HttpError(ACCOUNT_STATUS[outcome.reason] ?? 400, outcome.reason);
        return sendJson(res, 200, { account: accountView(session.playerId, session.via) } satisfies AccountResponse);
      }

      if (method === 'POST' && path === '/api/account/telegram/link') {
        const session = requireSession(req);
        const outcome = accounts.telegramLink(session.playerId);
        if (!outcome.ok) throw new HttpError(ACCOUNT_STATUS[outcome.reason] ?? 400, outcome.reason);
        return sendJson(res, 200, { link: outcome.link });
      }

      if (method === 'POST' && path === '/api/account/unlink') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = accounts.unlink(session.playerId, session.via, body.kind);
        if (!outcome.ok) throw new HttpError(ACCOUNT_STATUS[outcome.reason] ?? 400, outcome.reason);
        // The streams of the sessions that ended stop too; this page comes back with its new token.
        live?.closePlayer(session.playerId);
        return sendJson(res, 200, { account: accountView(session.playerId, session.via), token: renewed(session) } satisfies AccountResponse);
      }

      if (method === 'POST' && path === '/api/account/logout-all') {
        const session = requireSession(req);
        accounts.logoutEverywhere(session.playerId);
        live?.closePlayer(session.playerId);
        return sendJson(res, 200, { account: accountView(session.playerId, session.via), token: renewed(session) } satisfies AccountResponse);
      }

      if (method === 'POST' && path === '/api/push/subscribe') {
        const session = requireSession(req);
        if (!deps.pushKey) throw new HttpError(503, 'push_off');
        const body = await readJsonBody(req);
        const sub = checkSubscription(body.subscription);
        if (!sub) throw new HttpError(400, 'bad_subscription');
        accounts.subscribePush(session.playerId, sub);
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && path === '/api/push/unsubscribe') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        accounts.unsubscribePush(session.playerId, body.endpoint);
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && path === '/api/auth/dev') {
        if (!config.devAuth) throw new HttpError(404, 'not_found');
        const body = await readJsonBody(req);
        const playerId = Number(body.playerId);
        if (!Number.isSafeInteger(playerId) || playerId <= 0) throw new HttpError(400, 'bad_player_id');
        const player = game.ensurePlayer(playerId, typeof body.name === 'string' ? body.name : '', typeof body.lang === 'string' ? body.lang : undefined, body.startParam);
        return loggedIn(req, res, { player, via: 'dev' });
      }

      if (method === 'GET' && path === '/api/me') {
        const session = requireSession(req);
        return sendJson(res, 200, { playerId: session.playerId, sessionExpiresAt: session.exp });
      }

      if (method === 'POST' && path === '/api/account/delete') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        // The word is asked for so that no stray request can erase an account.
        if (body.confirm !== 'delete') throw new HttpError(400, 'not_confirmed');
        const outcome = game.deleteAccount(session.playerId);
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, { deleted: true });
      }

      if (path === '/api/feedback' && deps.feedback && (method === 'GET' || method === 'POST')) {
        const session = requireSession(req);
        if (method === 'GET') return sendJson(res, 200, deps.feedback.own(session.playerId) satisfies FeedbackListResponse);
        // A report may carry a screenshot: its body is allowed to be larger than any other.
        const body = await readJsonBody(req, FEEDBACK_BODY_BYTES);
        const sent = deps.feedback.send(session.playerId, body);
        if (!sent.ok) throw new HttpError(sent.reason === 'too_many' ? 429 : 400, sent.reason);
        return sendJson(res, 200, { id: sent.id });
      }

      // Avatars (Р-147): a stock one, a picture of one's own, a Telegram photo; complaints about pictures of others.
      if (method === 'POST' && path === '/api/avatar') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        avatarDone(game.avatar.choose(session.playerId, body.avatar));
        return sendJson(res, 200, game.getCity(session.playerId) satisfies CityResponse);
      }
      if (method === 'POST' && path === '/api/avatar/upload') {
        const session = requireSession(req);
        const body = await readJsonBody(req, AVATAR_BODY_BYTES);
        avatarDone(game.avatar.upload(session.playerId, body.image));
        return sendJson(res, 200, game.getCity(session.playerId) satisfies CityResponse);
      }
      if (method === 'GET' && path === '/api/avatar/telegram') {
        const session = requireSession(req);
        if (photoLimiter && !photoLimiter.take(String(session.playerId), now())) throw new HttpError(429, 'rate_limited');
        const photo = await game.avatar.telegramPhoto(session.playerId);
        if (!photo.ok) throw new HttpError(404, photo.reason);
        return sendJson(res, 200, { image: photo.image });
      }
      if (method === 'POST' && path === '/api/avatar/report') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        avatarDone(game.avatar.report(session.playerId, { x: body.x, y: body.y, message: body.message }));
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && path === '/api/lang') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.setLang(session.playerId, body.lang);
        if (!outcome.ok) throw new HttpError(400, outcome.reason);
        return sendJson(res, 200, { lang: outcome.lang } satisfies LangResponse);
      }

      if (method === 'GET' && path === '/api/balance') {
        return sendBody(res, 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' }, balanceJson, balanceGzip);
      }

      const stateMatch = method === 'GET' ? /^\/api\/map\/state\/(\d{1,2})\/(\d{1,2})$/.exec(path) : null;
      if (stateMatch) {
        const cx = Number(stateMatch[1]);
        const cy = Number(stateMatch[2]);
        const session = requireSession(req);
        if (cx >= CHUNKS_PER_SIDE || cy >= CHUNKS_PER_SIDE) throw new HttpError(404, 'no_such_chunk');
        live?.watchChunk(session.playerId, cx, cy);
        return sendJson(res, 200, game.mapState(cx, cy, session.playerId) satisfies MapStateResponse);
      }

      // The live channel: one long answer that says when to look again (Р-091).
      if (method === 'GET' && path === '/api/live') {
        if (!live) throw new HttpError(404, 'not_found');
        const session = requireSession(req);
        // The page is in the game: a castle that slept comes back, the bot keeps quiet.
        game.here(session.playerId);
        if (!live.open(session.playerId, res, release)) throw new HttpError(503, 'live_full');
        return;
      }

      if (method === 'GET' && path === '/api/city') {
        const session = requireSession(req);
        return sendJson(res, 200, game.getCity(session.playerId) satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/city/upgrade') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        // No await between here and the response: the rules run and the city is saved as one step.
        // A plot is a number or is not sent at all: `null`, "2" and true are not plots.
        const plot = body.plot === undefined ? undefined : numberOf(body.plot);
        const outcome = game.upgrade(session.playerId, typeof body.building === 'string' ? body.building : '', plot);
        if (!outcome.ok) {
          throw new HttpError(outcome.reason === 'unknown_building' || outcome.reason === 'bad_plot' ? 400 : 409, outcome.reason);
        }
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/city/demolish') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.demolish(session.playerId, numberOf(body.plot));
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_plot' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/alliance-shop/buy') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.buyAllianceItem(session.playerId, body.item, body.count);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'no_lot' || outcome.reason === 'bad_count' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, { ...outcome.view, bought: outcome.items, got: outcome.reward } satisfies AllianceShopResponse);
      }

      if (method === 'POST' && path === '/api/market/trade') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        // No await between here and the response: the rules run and the city is saved as one step.
        const outcome = game.trade(session.playerId, body.give, body.get, body.amount);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_trade' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, { ...outcome.view, got: outcome.got } satisfies TradeResponse);
      }

      if (method === 'POST' && path === '/api/market/ship') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        // No await between here and the response: the city and the caravan are saved as one step.
        const outcome = game.sendShipment(session.playerId, numberOf(body.x), numberOf(body.y), body.cargo);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_cargo' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/secret-shop/open') {
        const session = requireSession(req);
        const outcome = game.openSecretShop(session.playerId);
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/secret-shop/buy') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        // No await between here and the response: the crystals and the city change as one step.
        const outcome = game.buySecretLot(session.playerId, { window: body.window, refreshes: body.refreshes }, body.index, body.offer, body.price);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_lot' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/secret-shop/refresh') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.refreshSecretShop(session.playerId, { window: body.window, refreshes: body.refreshes }, body.price);
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/secret-shop/fixed') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.buySecretFixed(session.playerId, body.offer, body.price);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_lot' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/identity') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        // The word is asked for so that no stray request can take a player's name and place (Р-148).
        if (body.confirm !== 'identity') throw new HttpError(400, 'not_confirmed');
        const outcome = game.changeIdentity(session.playerId, body.item);
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/march/gather') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.sendGather(session.playerId, numberOf(body.x), numberOf(body.y));
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/march/forage') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.sendForage(session.playerId, numberOf(body.x), numberOf(body.y), body.troops, body.hero);
        if (!outcome.ok) throw new HttpError(BAD_INPUT.has(outcome.reason) ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/research/start') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.research(session.playerId, typeof body.research === 'string' ? body.research : '');
        if (!outcome.ok) {
          throw new HttpError(outcome.reason === 'unknown_research' ? 400 : 409, outcome.reason);
        }
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/march/recall') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.recallMarch(session.playerId, numberOf(body.id));
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/troops/train') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.train(session.playerId, typeof body.troop === 'string' ? body.troop : '', numberOf(body.count));
        if (!outcome.ok) throw new HttpError(outcome.reason === 'unknown_troop' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/march/hunt') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.sendHunt(session.playerId, numberOf(body.x), numberOf(body.y), body.troops, body.hero);
        if (!outcome.ok) throw new HttpError(BAD_INPUT.has(outcome.reason) ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/march/attack') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.sendAttack(session.playerId, numberOf(body.x), numberOf(body.y), body.troops, body.hero);
        if (!outcome.ok) throw new HttpError(BAD_INPUT.has(outcome.reason) ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/march/scout') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.sendScout(session.playerId, numberOf(body.x), numberOf(body.y));
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/march/explore') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.sendExplore(session.playerId, numberOf(body.x), numberOf(body.y), body.area === true);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_tile' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'GET' && path === '/api/map/fog') {
        const session = requireSession(req);
        return sendJson(res, 200, game.fog(session.playerId) satisfies FogResponse);
      }

      if (method === 'POST' && path === '/api/march/reinforce') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.sendReinforce(session.playerId, numberOf(body.x), numberOf(body.y), body.troops);
        if (!outcome.ok) throw new HttpError(BAD_INPUT.has(outcome.reason) ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/rally/call') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.callRally(session.playerId, numberOf(body.x), numberOf(body.y), body.troops, body.hero, body.wait);
        if (!outcome.ok) throw new HttpError(BAD_INPUT.has(outcome.reason) ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/rally/join') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.joinRally(session.playerId, numberOf(body.id), body.troops);
        if (!outcome.ok) throw new HttpError(BAD_INPUT.has(outcome.reason) ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'GET' && path === '/api/rallies') {
        const session = requireSession(req);
        return sendJson(res, 200, game.rallies(session.playerId) satisfies RalliesResponse);
      }

      if (method === 'POST' && path === '/api/guest/dismiss') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.dismissGuest(session.playerId, numberOf(body.id));
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'GET' && path === '/api/map/marches') {
        const session = requireSession(req);
        const [x0, y0, x1, y1] = ['x0', 'y0', 'x1', 'y1'].map((name) => {
          const raw = url.searchParams.get(name) ?? '';
          return /^\d{1,4}$/.test(raw) ? Number(raw) : Number.NaN;
        }) as [number, number, number, number];
        const inside = [x0, y0, x1, y1].every((v) => Number.isInteger(v) && v < MAP_SIZE);
        if (!inside || x1 < x0 || y1 < y0 || x1 - x0 >= MAX_MARCHES_SPAN || y1 - y0 >= MAX_MARCHES_SPAN) {
          throw new HttpError(400, 'bad_area');
        }
        live?.watchArea(session.playerId, x0, y0, x1, y1);
        const marches = game.mapMarches(session.playerId, x0, y0, x1, y1);
        return sendJson(res, 200, { marches } satisfies MapMarchesResponse);
      }

      if (method === 'POST' && path === '/api/hospital/heal') {
        const session = requireSession(req);
        const outcome = game.heal(session.playerId);
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/heroes/hire') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.hireHero(session.playerId, body.hero);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'unknown_hero' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/heroes/forge') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.forgeGear(session.playerId, body.hero, body.slot);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'unknown_hero' || outcome.reason === 'bad_slot' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/shop/speedup') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.speedup(session.playerId, body.target, body.price);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'unknown_order' || outcome.reason === 'bad_price' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/items/speedup') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.useSpeedups(session.playerId, body.target, body.uses);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'unknown_order' || outcome.reason === 'bad_item' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/items/open') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.openPacks(session.playerId, body.item, body.count);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_item' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/items/use') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.useBoost(session.playerId, body.item);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_item' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/items/teleport') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.teleport(session.playerId, body.item, body.x, body.y);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_item' || outcome.reason === 'bad_tile' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/shop/item') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.buyItem(session.playerId, body.offer, body.price);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_offer' || outcome.reason === 'bad_price' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/shop/shield') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.buyShield(session.playerId, body.offer, body.price);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_offer' || outcome.reason === 'bad_price' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/shop/vip') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.buyVip(session.playerId, body.offer, body.price);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_offer' || outcome.reason === 'bad_price' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'GET' && path === '/api/rankings') {
        const session = requireSession(req);
        return sendJson(res, 200, game.rankings(session.playerId) satisfies RankingsResponse);
      }

      if (method === 'GET' && path === '/api/shop/status') {
        const session = requireSession(req);
        game.shopOpened(session.playerId);
        return sendJson(res, 200, { payments: deps.payments !== undefined, telegram: accounts.hasTelegram(session.playerId) } satisfies ShopStatusResponse);
      }

      if (method === 'POST' && path === '/api/shop/invoice') {
        const session = requireSession(req);
        if (!deps.payments) throw new HttpError(503, 'payments_off');
        // Stars are paid in Telegram: an account without it is told so before an order is made.
        if (!accounts.hasTelegram(session.playerId)) throw new HttpError(409, 'no_telegram');
        const body = await readJsonBody(req);
        const outcome = await deps.payments.invoice(session.playerId, body.pack, body.price);
        if (!outcome.ok) {
          const status = outcome.reason === 'bad_pack' || outcome.reason === 'bad_price' ? 400 : outcome.reason === 'too_many' ? 429 : outcome.reason === 'telegram' ? 502 : 409;
          throw new HttpError(status, outcome.reason);
        }
        return sendJson(res, 200, { link: outcome.link } satisfies InvoiceResponse);
      }

      if (method === 'GET' && path === '/api/reports') {
        const session = requireSession(req);
        const raw = url.searchParams.get('before');
        // Not a whole number: an empty page, never a guess.
        const before = raw === null ? undefined : /^\d{1,15}$/.test(raw) ? Number(raw) : 0;
        return sendJson(res, 200, game.mailPage(session.playerId, before) satisfies ReportsResponse);
      }

      if (method === 'POST' && path === '/api/reports/delete') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.deleteReports(session.playerId, body.ids);
        if (!outcome.ok) throw new HttpError(400, outcome.reason);
        return sendJson(res, 200, { deleted: outcome.deleted } satisfies DeleteReportsResponse);
      }

      if (method === 'POST' && path === '/api/daily/chest') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.openChest(session.playerId, body.chest);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_chest' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/feat/claim') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.claimFeat(session.playerId, body.feat);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_feat' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/daily/login') {
        const session = requireSession(req);
        const outcome = game.claimLogin(session.playerId);
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'GET' && path === '/api/invites') {
        const session = requireSession(req);
        const invites = game.invites(session.playerId);
        const message = deps.inviteMessage !== undefined && invites.link !== null && accounts.hasTelegram(session.playerId);
        return sendJson(res, 200, { ...invites, message } satisfies InvitesResponse);
      }

      if (method === 'POST' && path === '/api/invites/message') {
        const session = requireSession(req);
        if (!deps.inviteMessage) throw new HttpError(503, 'share_off');
        // Read before the wait for Telegram: nothing is written after it.
        const link = game.invites(session.playerId).link;
        if (link === null || !accounts.hasTelegram(session.playerId)) throw new HttpError(409, 'no_telegram');
        const id = await deps.inviteMessage(session.playerId, link);
        if (id === null) throw new HttpError(502, 'share_failed');
        return sendJson(res, 200, { id } satisfies InvitesMessageResponse);
      }

      if (method === 'POST' && path === '/api/invites/shared') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        if (!game.markShared(session.playerId, body.how)) throw new HttpError(400, 'bad_share');
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && path === '/api/invites/claim') {
        const session = requireSession(req);
        const outcome = game.claimInvites(session.playerId);
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, { ...outcome.view, reward: outcome.reward, friends: outcome.friends } satisfies InvitesClaimResponse);
      }

      if (method === 'GET' && path === '/api/event') {
        const session = requireSession(req);
        return sendJson(res, 200, game.eventTable(session.playerId) satisfies EventResponse);
      }

      if (method === 'POST' && path === '/api/event/goal') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.takeEventGoal(session.playerId, body.goal);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'bad_goal' ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'GET' && path === '/api/gifts') {
        const session = requireSession(req);
        return sendJson(res, 200, { letters: game.gifts(session.playerId) } satisfies GiftsResponse);
      }

      if (method === 'POST' && path === '/api/gifts/claim') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const outcome = game.claimGift(session.playerId, body.id);
        if (!outcome.ok) throw new HttpError(outcome.reason === 'no_gift' ? 404 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      if (method === 'POST' && path === '/api/quest/claim') {
        const session = requireSession(req);
        const outcome = game.claimQuest(session.playerId);
        if (!outcome.ok) throw new HttpError(409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies CityResponse);
      }

      // ---- Alliances
      if (method === 'GET' && path === '/api/alliance') {
        const session = requireSession(req);
        return sendJson(res, 200, game.alliance.view(session.playerId) satisfies AllianceView);
      }

      if (method === 'GET' && path === '/api/alliances') {
        const session = requireSession(req);
        const alliances = game.alliance.list(session.playerId, url.searchParams.get('q') ?? '');
        return sendJson(res, 200, { alliances } satisfies AllianceListResponse);
      }

      if (method === 'GET' && path === '/api/alliance/chat') {
        const session = requireSession(req);
        const raw = url.searchParams.get('after') ?? '0';
        const messages = game.alliance.messages(session.playerId, /^\d{1,15}$/.test(raw) ? Number(raw) : Number.NaN);
        if (!messages) throw new HttpError(409, 'not_in_alliance');
        return sendJson(res, 200, { messages } satisfies ChatResponse);
      }

      if (method === 'GET' && path === '/api/world/chat') {
        const session = requireSession(req);
        const raw = url.searchParams.get('after') ?? '0';
        const messages = game.alliance.worldMessages(session.playerId, /^\d{1,15}$/.test(raw) ? Number(raw) : Number.NaN);
        return sendJson(res, 200, { messages } satisfies ChatResponse);
      }

      if (method === 'POST' && path === '/api/world/chat') {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const said = game.alliance.sayWorld(session.playerId, body.text);
        if (!said.ok) throw new HttpError(said.reason.startsWith('bad_') ? 400 : 409, said.reason);
        return sendJson(res, 200, { id: said.id });
      }

      // Private conversations (Р-142). A conversation is named by its id, the other player never.
      if (method === 'GET' && path === '/api/dm') {
        const session = requireSession(req);
        return sendJson(res, 200, { chats: game.dm.list(session.playerId) } satisfies DmListResponse);
      }

      if (method === 'GET' && path === '/api/dm/messages') {
        const session = requireSession(req);
        const chat = url.searchParams.get('chat') ?? '';
        const after = url.searchParams.get('after') ?? '0';
        const messages = game.dm.messages(
          session.playerId,
          /^\d{1,15}$/.test(chat) ? Number(chat) : Number.NaN,
          /^\d{1,15}$/.test(after) ? Number(after) : Number.NaN,
        );
        if (!messages) throw new HttpError(404, 'no_chat');
        return sendJson(res, 200, { messages } satisfies ChatResponse);
      }

      if (method === 'POST' && path.startsWith('/api/dm/')) {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const id = session.playerId;
        const action = path.slice('/api/dm/'.length);
        const outcome =
          action === 'open'
            ? body.message !== undefined
              ? game.dm.openByMessage(id, body.message)
              : game.dm.openAt(id, body.x, body.y)
            : action === 'say'
              ? game.dm.say(id, body.chat, body.text)
              : action === 'block'
                ? game.dm.block(id, body.chat, body.on)
                : null;
        if (!outcome) throw new HttpError(404, 'not_found');
        if (!outcome.ok) throw new HttpError(outcome.reason.startsWith('bad_') ? 400 : outcome.reason === 'no_chat' ? 404 : 409, outcome.reason);
        const { ok: _ok, ...answer } = outcome;
        return sendJson(res, 200, answer);
      }

      if (method === 'POST' && path.startsWith('/api/alliance/')) {
        const session = requireSession(req);
        const body = await readJsonBody(req);
        const id = session.playerId;
        const action = path.slice('/api/alliance/'.length);
        if (action === 'chat/report') {
          const reported = game.alliance.report(id, body.id);
          if (!reported.ok) throw new HttpError(reported.reason === 'no_message' ? 404 : 409, reported.reason);
          return sendJson(res, 200, { reported: true });
        }
        if (action === 'chat') {
          const said = game.alliance.say(id, body.text);
          if (!said.ok) throw new HttpError(said.reason.startsWith('bad_') ? 400 : 409, said.reason);
          return sendJson(res, 200, { id: said.id });
        }
        const run = allianceActions.get(action);
        const outcome = run ? run(id, body) : null;
        if (!outcome) throw new HttpError(404, 'not_found');
        if (!outcome.ok) throw new HttpError(outcome.reason.startsWith('bad_') ? 400 : 409, outcome.reason);
        return sendJson(res, 200, outcome.view satisfies AllianceView);
      }

      throw new HttpError(404, 'not_found');
    }

    if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'method_not_allowed');
    // An uploaded avatar (Р-147). Its key changes with every upload, so the browser keeps it for good.
    const avatarPath = /^\/avatars\/([0-9a-f]{16})$/.exec(path);
    if (avatarPath) {
      const image = game.avatar.image(avatarPath[1]!);
      if (!image) throw new HttpError(404, 'not_found');
      const headers = { 'content-type': image.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' };
      return sendBody(res, 200, headers, method === 'HEAD' ? '' : Buffer.from(image.bytes), false);
    }
    // The service worker (Р-093) lives at the root so that it serves the whole game; the browser checks it for changes itself.
    if (path === '/sw.js') {
      const worker = await statics.resolve('/client/sw.js');
      if (!worker) throw new HttpError(404, 'not_found');
      const headers = { 'content-type': worker.contentType, 'cache-control': 'no-cache', etag: worker.etag, 'service-worker-allowed': '/' };
      if (etagMatches(req.headers['if-none-match'], worker.etag)) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      return sendBody(res, 200, headers, method === 'HEAD' ? '' : worker.body);
    }
    // The owner's panel is a page like any other: its numbers come only with the key.
    if (path === '/admin' || path === '/admin/') {
      const panel = await statics.resolve('/client/admin/index.html');
      if (!panel) throw new HttpError(404, 'not_found');
      const headers = { 'content-type': panel.contentType, 'cache-control': 'no-cache', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' };
      return sendBody(res, 200, headers, method === 'HEAD' ? '' : panel.body);
    }
    const isPage = path === '/' || path === '/client/index.html';
    // A module of the current release never changes: the browser keeps it without asking again.
    const forGood = pinned && path.endsWith('.ts') && url.searchParams.get(RELEASE_PARAM) === release;
    const file = pinned && isPage ? await releasePage() : forGood ? await releaseModule(path) : await statics.resolve(isPage ? '/client/index.html' : path);
    if (!file) throw new HttpError(404, 'not_found');
    // "no-cache" means "ask first": a browser that holds this very file gets a short "not modified".
    const cacheHeaders = { 'cache-control': forGood ? 'public, max-age=31536000, immutable' : 'no-cache', etag: file.etag };
    if (method === 'HEAD') {
      res.writeHead(200, { 'content-type': file.contentType, ...cacheHeaders });
      res.end();
      return;
    }
    if (etagMatches(req.headers['if-none-match'], file.etag)) {
      res.writeHead(304, cacheHeaders);
      res.end();
      return;
    }
    // A file is packed once and kept beside the file itself until the file changes.
    const text = /^(text\/|application\/json|image\/svg)/.test(file.contentType);
    const raw = typeof file.body === 'string' ? Buffer.from(file.body, 'utf8') : file.body;
    if (text && gzipAccepted.has(res) && raw.length >= GZIP_MIN_BYTES) file.gzip ??= gzipSync(raw);
    sendBody(res, 200, { 'content-type': file.contentType, ...cacheHeaders }, raw, text ? file.gzip : false);
  }

  // A request must arrive whole in a minute, its headers in 15 seconds: a slow sender cannot hold connections open.
  return createServer({ requestTimeout: 60_000, headersTimeout: 15_000 }, (req, res) => {
    if (acceptsGzip(String(req.headers['accept-encoding'] ?? ''))) gzipAccepted.add(res);
    res.on('finish', () => noteAction(req, res));
    handle(req, res).catch((error: unknown) => {
      if (error instanceof HttpError || error instanceof GameError) refusalOf.set(res, error.code);
      if (error instanceof HttpError) {
        // The rest of an oversized body is never read, so the connection cannot be reused.
        if (error.status === 413 && !res.headersSent) res.setHeader('connection', 'close');
        if (error.status === 429 && !res.headersSent) res.setHeader('retry-after', '1');
        if (!res.headersSent) sendJson(res, error.status, { error: error.code });
        else res.end();
        return;
      }
      if (error instanceof GameError) {
        // A valid session for a player the database does not know: the client must log in again.
        const status = error.code === 'unknown_player' ? 401 : 503;
        if (!res.headersSent) sendJson(res, status, { error: error.code });
        else res.end();
        return;
      }
      // The client went away in the middle of a request: nothing to answer and nothing to log.
      if (req.destroyed && !res.headersSent) {
        res.destroy();
        return;
      }
      console.error('Unhandled error', error);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal' });
      else res.end();
    });
  });
}
