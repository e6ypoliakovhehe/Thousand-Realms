import type { Balance, GearSlot, HeroId, TroopBag } from '../../shared/src/balance/types.ts';
import type { SpeedupTarget } from '../../shared/src/crystals.ts';
import { getLang } from '../../shared/src/i18n.ts';
import type { Lang } from '../../shared/src/i18n.ts';
import type {
  AllianceInfo,
  AllianceView,
  ChatMessageView,
  CityResponse,
  LoginResponse,
  MapStateResponse,
  PublicMarch,
  PlayerInfo,
  RalliesResponse,
  RankingsResponse,
  InvitesClaimResponse,
  InvitesResponse,
  EventResponse,
  ReportsResponse,
  InvoiceResponse,
  ShopStatusResponse,
  StoredReport,
} from '../../shared/src/protocol.ts';

/** Talks to the game server: login, session, requests. The only place that knows URLs. */

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export interface Api {
  /** Tells the server about an error of this page. Never fails, never waits: a report that is lost is lost. */
  reportError(message: string, source: string): void;
  /** Logs in. A new player starts in the language given here; an old one keeps his own. */
  login(): Promise<PlayerInfo>;
  /** This device holds a session from an earlier login. */
  hasSession(): boolean;
  /** The language the server keeps for the player, as the last login told it. */
  serverLang(): Lang | null;
  /** Tells the server the language the player picked: the bot will write in it. */
  setLang(lang: Lang): Promise<void>;
  /** Erases the account for good and forgets the session on this device. */
  deleteAccount(): Promise<void>;
  balance(): Promise<Balance>;
  city(): Promise<CityResponse>;
  /** Builds or upgrades. A production building is sent with the plot of the yard it stands on. */
  upgrade(building: string, plot?: number): Promise<CityResponse>;
  /** Pulls down the production building on a plot of the yard. */
  demolish(plot: number): Promise<CityResponse>;
  research(research: string): Promise<CityResponse>;
  gather(x: number, y: number): Promise<CityResponse>;
  recall(marchId: number): Promise<CityResponse>;
  train(troop: string, count: number): Promise<CityResponse>;
  /** Sends an army to a monster camp. Without `troops` the server picks the strongest soldiers. */
  hunt(x: number, y: number, troops?: TroopBag, hero?: HeroId): Promise<CityResponse>;
  /** Sends an army to another player's castle. */
  attack(x: number, y: number, troops?: TroopBag, hero?: HeroId): Promise<CityResponse>;
  /** Sends a scout to look at another player's castle. */
  scout(x: number, y: number): Promise<CityResponse>;
  /** Sends an army to stand in the castle of an ally. */
  reinforce(x: number, y: number, troops?: TroopBag): Promise<CityResponse>;
  /** The host sends a reinforcement of an ally home. */
  dismissGuest(marchId: number): Promise<CityResponse>;
  /** Calls a rally on another player's castle: the army waits `wait` minutes for the allies. */
  callRally(x: number, y: number, wait: number, troops?: TroopBag, hero?: HeroId): Promise<CityResponse>;
  /** Sends an army to join the rally of an ally. */
  joinRally(rallyId: number, troops?: TroopBag): Promise<CityResponse>;
  /** The rallies of the player's alliance. */
  rallies(): Promise<RalliesResponse>;
  /** Marches of other players near the rectangle of tiles. */
  mapMarches(x0: number, y0: number, x1: number, y1: number): Promise<PublicMarch[]>;
  heal(): Promise<CityResponse>;
  /** Hires a hero for hire in the hall of heroes. */
  hireHero(hero: HeroId): Promise<CityResponse>;
  /** Forges the next level of the hero's weapon or armour. */
  forgeGear(hero: HeroId, slot: GearSlot): Promise<CityResponse>;
  /** Finishes a running order at once for crystals: 'build', 'research', 'heal' or a training building. */
  speedup(target: SpeedupTarget, price: number): Promise<CityResponse>;
  /** Puts up the shield the shop offers at this index, for crystals. `price` is the most the player agreed to pay. */
  buyShield(offer: number, price: number): Promise<CityResponse>;
  /** Whether this server sells crystals for Stars. */
  shopStatus(): Promise<ShopStatusResponse>;
  /** A link to pay for the pack at this index. `price` is the number of Stars the player saw. */
  invoice(pack: number, price: number): Promise<string>;
  reports(): Promise<StoredReport[]>;
  /** The strongest players and alliances, and the player's own place. */
  rankings(): Promise<RankingsResponse>;
  claimQuest(): Promise<CityResponse>;
  /** Opens the day's chest number `chest`. */
  openChest(chest: number): Promise<CityResponse>;
  /** The table of the last event that has begun. */
  eventTable(): Promise<EventResponse>;
  /** Takes the reward of the event's goal number `goal`. */
  takeEventGoal(goal: number): Promise<CityResponse>;
  /** Takes the day's reward for coming to the game. */
  claimLogin(): Promise<CityResponse>;
  /** The player's invitation link and the friends who came by it. */
  invites(): Promise<InvitesResponse>;
  /** Takes the rewards for the friends whose castles have grown. */
  claimInvites(): Promise<InvitesClaimResponse>;
  mapState(cx: number, cy: number): Promise<MapStateResponse>;
  /** Opens the live channel (Р-089): the stream of Server-Sent Events. Rejects with ApiError. */
  live(signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  /** The player's alliance, or what he needs to find one. */
  alliance(): Promise<AllianceView>;
  /** Alliances whose name or tag holds the query; all of them for an empty one. */
  alliances(query: string): Promise<AllianceInfo[]>;
  /** An action in an alliance: 'create', 'join', 'leave', 'kick', 'help', … with what it needs. */
  allianceAct(action: string, body?: Record<string, unknown>): Promise<AllianceView>;
  /** Chat messages of the alliance newer than `afterId`. */
  chat(afterId: number): Promise<ChatMessageView[]>;
  say(text: string): Promise<void>;
  /** Reports a message of the alliance chat to the owner of the game. */
  reportMessage(id: number): Promise<void>;
  /** Server time in milliseconds, estimated from the last city response. */
  now(): number;
}

const TOKEN_KEY = 'thegame.token';
const DEV_ID_KEY = 'thegame.devPlayerId';

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage is unavailable (private window): the session lives until the page closes.
  }
}

/** Launch data that Telegram passes to a Mini App, or an empty string outside Telegram. */
export function telegramInitData(): string {
  const sdk = (globalThis as { Telegram?: { WebApp?: { initData?: string } } }).Telegram?.WebApp?.initData;
  if (sdk) return sdk;
  // Telegram also puts the same data into the URL fragment, so the SDK is not required to log in.
  return new URLSearchParams(location.hash.replace(/^#/, '')).get('tgWebAppData') ?? '';
}

let rememberedDevId = 0;

/** A random player for local development: the same one for the whole page life, and across reloads if storage works. */
function devPlayerId(): number {
  if (rememberedDevId > 0) return rememberedDevId;
  const stored = Number(readStored(DEV_ID_KEY));
  rememberedDevId = Number.isSafeInteger(stored) && stored > 0 ? stored : 1_000_000 + Math.floor(Math.random() * 8_000_000);
  writeStored(DEV_ID_KEY, String(rememberedDevId));
  return rememberedDevId;
}

/**
 * @param onNewRelease told once when the server answers from a newer release than the one this
 *   page was loaded from: the page should reload itself (decision Р-069).
 */
export function createApi(baseUrl = '', onNewRelease?: () => void): Api {
  let token = readStored(TOKEN_KEY) ?? '';
  let serverLang: Lang | null = null;
  let deleted = false;
  // Server time is tracked against the monotonic clock, so changing the device clock cannot move game time.
  let syncedServerNow = Date.now();
  let syncedAt = performance.now();

  let release: string | null = null;
  let releaseTold = false;
  async function send(path: string, init: RequestInit, withAuth: boolean): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (withAuth && token) headers.authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await fetch(baseUrl + path, { ...init, headers });
    } catch {
      throw new ApiError(0, 'network');
    }
    const named = res.headers.get('x-release');
    if (named) {
      release ??= named;
      if (named !== release && !releaseTold) {
        releaseTold = true;
        onNewRelease?.();
      }
    }
    return res;
  }

  async function parse<T>(res: Response): Promise<T> {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // A non-JSON answer is handled below by status.
    }
    if (!res.ok) {
      const code = (body as { error?: string } | null)?.error ?? `http_${res.status}`;
      throw new ApiError(res.status, code);
    }
    return body as T;
  }

  async function login(): Promise<PlayerInfo> {
    // After the account is deleted, nothing on this page may found a new one behind the player's back.
    if (deleted) throw new ApiError(0, 'account_deleted');
    const initData = telegramInitData();
    const res = initData
      ? await send('/api/auth/telegram', { method: 'POST', body: JSON.stringify({ initData }) }, false)
      : await send('/api/auth/dev', { method: 'POST', body: JSON.stringify({ playerId: devPlayerId(), lang: getLang(), startParam: new URLSearchParams(location.search).get('startapp') }) }, false);
    if (!initData && res.status === 404) throw new ApiError(404, 'telegram_required');
    const data = await parse<LoginResponse>(res);
    token = data.token;
    writeStored(TOKEN_KEY, token);
    serverLang = data.lang ?? null;
    return data.player;
  }

  /** Authorized request. An expired or unknown session is renewed once, silently. */
  async function authed<T>(path: string, init: RequestInit): Promise<T> {
    if (deleted) throw new ApiError(0, 'account_deleted');
    if (!token) await login();
    let res = await send(path, init, true);
    if (res.status === 401) {
      await login();
      res = await send(path, init, true);
    }
    return parse<T>(res);
  }

  function track(view: CityResponse): CityResponse {
    syncedServerNow = view.now;
    syncedAt = performance.now();
    return view;
  }

  return {
    login,
    reportError(message, source) {
      // Not through `send`: a report must not reload the page or report a failure of its own.
      const body = JSON.stringify({ message, source, release: release ?? '' });
      fetch(`${baseUrl}/api/client-error`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => undefined);
    },
    async balance() {
      return parse<Balance>(await send('/api/balance', { method: 'GET' }, false));
    },
    async city() {
      return track(await authed<CityResponse>('/api/city', { method: 'GET' }));
    },
    hasSession: () => token !== '',
    serverLang: () => serverLang,
    async setLang(lang) {
      await authed<unknown>('/api/lang', { method: 'POST', body: JSON.stringify({ lang }) });
      serverLang = lang;
    },
    async deleteAccount() {
      await authed<unknown>('/api/account/delete', { method: 'POST', body: JSON.stringify({ confirm: 'delete' }) });
      deleted = true;
      token = '';
      writeStored(TOKEN_KEY, '');
    },
    async upgrade(building, plot) {
      return track(await authed<CityResponse>('/api/city/upgrade', { method: 'POST', body: JSON.stringify({ building, plot }) }));
    },
    async demolish(plot) {
      return track(await authed<CityResponse>('/api/city/demolish', { method: 'POST', body: JSON.stringify({ plot }) }));
    },
    async research(research) {
      return track(await authed<CityResponse>('/api/research/start', { method: 'POST', body: JSON.stringify({ research }) }));
    },
    async recall(marchId) {
      return track(await authed<CityResponse>('/api/march/recall', { method: 'POST', body: JSON.stringify({ id: marchId }) }));
    },
    async train(troop, count) {
      return track(await authed<CityResponse>('/api/troops/train', { method: 'POST', body: JSON.stringify({ troop, count }) }));
    },
    async hunt(x, y, troops, hero) {
      return track(await authed<CityResponse>('/api/march/hunt', { method: 'POST', body: JSON.stringify({ x, y, troops, hero }) }));
    },
    async attack(x, y, troops, hero) {
      return track(await authed<CityResponse>('/api/march/attack', { method: 'POST', body: JSON.stringify({ x, y, troops, hero }) }));
    },
    async scout(x, y) {
      return track(await authed<CityResponse>('/api/march/scout', { method: 'POST', body: JSON.stringify({ x, y }) }));
    },
    async reinforce(x, y, troops) {
      return track(await authed<CityResponse>('/api/march/reinforce', { method: 'POST', body: JSON.stringify({ x, y, troops }) }));
    },
    async dismissGuest(marchId) {
      return track(await authed<CityResponse>('/api/guest/dismiss', { method: 'POST', body: JSON.stringify({ id: marchId }) }));
    },
    async callRally(x, y, wait, troops, hero) {
      return track(await authed<CityResponse>('/api/rally/call', { method: 'POST', body: JSON.stringify({ x, y, wait, troops, hero }) }));
    },
    async joinRally(rallyId, troops) {
      return track(await authed<CityResponse>('/api/rally/join', { method: 'POST', body: JSON.stringify({ id: rallyId, troops }) }));
    },
    rallies() {
      return authed<RalliesResponse>('/api/rallies', { method: 'GET' });
    },
    async mapMarches(x0, y0, x1, y1) {
      const query = `x0=${x0}&y0=${y0}&x1=${x1}&y1=${y1}`;
      return (await authed<{ marches: PublicMarch[] }>(`/api/map/marches?${query}`, { method: 'GET' })).marches;
    },
    async heal() {
      return track(await authed<CityResponse>('/api/hospital/heal', { method: 'POST', body: '{}' }));
    },
    async hireHero(hero) {
      return track(await authed<CityResponse>('/api/heroes/hire', { method: 'POST', body: JSON.stringify({ hero }) }));
    },
    async forgeGear(hero, slot) {
      return track(await authed<CityResponse>('/api/heroes/forge', { method: 'POST', body: JSON.stringify({ hero, slot }) }));
    },
    async speedup(target, price) {
      return track(await authed<CityResponse>('/api/shop/speedup', { method: 'POST', body: JSON.stringify({ target, price }) }));
    },
    async buyShield(offer, price) {
      return track(await authed<CityResponse>('/api/shop/shield', { method: 'POST', body: JSON.stringify({ offer, price }) }));
    },
    async rankings() {
      return authed<RankingsResponse>('/api/rankings', { method: 'GET' });
    },
    async shopStatus() {
      return authed<ShopStatusResponse>('/api/shop/status', { method: 'GET' });
    },
    async invoice(pack, price) {
      return (await authed<InvoiceResponse>('/api/shop/invoice', { method: 'POST', body: JSON.stringify({ pack, price }) })).link;
    },
    async reports() {
      return (await authed<ReportsResponse>('/api/reports', { method: 'GET' })).reports;
    },
    async gather(x, y) {
      return track(await authed<CityResponse>('/api/march/gather', { method: 'POST', body: JSON.stringify({ x, y }) }));
    },
    async openChest(chest) {
      return track(await authed<CityResponse>('/api/daily/chest', { method: 'POST', body: JSON.stringify({ chest }) }));
    },
    async claimLogin() {
      return track(await authed<CityResponse>('/api/daily/login', { method: 'POST', body: '{}' }));
    },
    async invites() {
      return authed<InvitesResponse>('/api/invites', { method: 'GET' });
    },
    async claimInvites() {
      const taken = await authed<InvitesClaimResponse>('/api/invites/claim', { method: 'POST', body: '{}' });
      track(taken);
      return taken;
    },
    async eventTable() {
      return authed<EventResponse>('/api/event', { method: 'GET' });
    },
    async takeEventGoal(goal) {
      return track(await authed<CityResponse>('/api/event/goal', { method: 'POST', body: JSON.stringify({ goal }) }));
    },
    async claimQuest() {
      return track(await authed<CityResponse>('/api/quest/claim', { method: 'POST', body: '{}' }));
    },
    alliance() {
      return authed<AllianceView>('/api/alliance', { method: 'GET' });
    },
    async alliances(query) {
      return (await authed<{ alliances: AllianceInfo[] }>(`/api/alliances?q=${encodeURIComponent(query)}`, { method: 'GET' })).alliances;
    },
    allianceAct(action, body = {}) {
      return authed<AllianceView>(`/api/alliance/${action}`, { method: 'POST', body: JSON.stringify(body) });
    },
    async chat(afterId) {
      return (await authed<{ messages: ChatMessageView[] }>(`/api/alliance/chat?after=${afterId}`, { method: 'GET' })).messages;
    },
    async say(text) {
      await authed<{ id: number }>('/api/alliance/chat', { method: 'POST', body: JSON.stringify({ text }) });
    },
    async reportMessage(id) {
      await authed<unknown>('/api/alliance/chat/report', { method: 'POST', body: JSON.stringify({ id }) });
    },
    mapState(cx, cy) {
      return authed<MapStateResponse>(`/api/map/state/${cx}/${cy}`, { method: 'GET' });
    },
    async live(signal) {
      if (deleted) throw new ApiError(0, 'account_deleted');
      if (!token) await login();
      let res = await send('/api/live', { method: 'GET', signal }, true);
      if (res.status === 401) {
        await login();
        res = await send('/api/live', { method: 'GET', signal }, true);
      }
      if (!res.ok || !res.body) await parse<never>(res);
      if (!res.body) throw new ApiError(res.status, 'no_stream');
      return res.body;
    },
    now() {
      return syncedServerNow + (performance.now() - syncedAt);
    },
  };
}
