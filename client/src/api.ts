import type { Balance, GearSlot, HeroId, ResourceBag, TroopBag } from '../../shared/src/balance/types.ts';
import type { SpeedupTarget } from '../../shared/src/crystals.ts';
import type { ItemTarget, ItemUse } from '../../shared/src/items.ts';
import { getLang } from '../../shared/src/i18n.ts';
import type { Lang } from '../../shared/src/i18n.ts';
import type {
  AccountResponse,
  FogResponse,
  AccountView,
  AuthMethodsResponse,
  LinkOfferResponse,
  LoginKind,
  LoginNotice,
  AllianceInfo,
  AllianceView,
  ChatMessageView,
  CityResponse,
  DmChatView,
  TradeResponse,
  LoginResponse,
  MapStateResponse,
  PublicMarch,
  PlayerInfo,
  RalliesResponse,
  RankingsResponse,
  InvitesClaimResponse,
  InvitesMessageResponse,
  InvitesResponse,
  EventResponse,
  DeleteReportsResponse,
  ReportsResponse,
  GiftLetter,
  GiftsResponse,
  InvoiceResponse,
  ShopStatusResponse,
  ShareKind,
  FeedbackListResponse,
  FeedbackRequest,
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
  /**
   * Logs in by itself: with Telegram's launch data inside Telegram, with the guest secret of this
   * device outside it. Fails with `login_required` when the player has to choose a way in (login.ts).
   * A new player starts in the language given here; an old one keeps his own.
   */
  login(): Promise<PlayerInfo>;
  /** This device holds a session from an earlier login. */
  hasSession(): boolean;
  /** The page runs inside Telegram. */
  inTelegram(): boolean;
  /** This device can log in by itself (Telegram, a session, a guest secret). */
  canLogIn(): boolean;
  /** What happened to a Telegram link at the last login; told once. */
  takeNotice(): LoginNotice | null;
  /** What the server outside Telegram lets the player log in with. */
  authMethods(): Promise<AuthMethodsResponse>;
  /** Makes a guest account kept on this device. */
  loginGuest(): Promise<PlayerInfo>;
  /** Sends a code to the address. In development the code comes back. */
  sendLoginCode(email: string): Promise<{ devCode?: string }>;
  loginEmail(email: string, code: string): Promise<PlayerInfo>;
  /** The ways into the account. */
  account(): Promise<AccountView>;
  /** Sends a code that links the address to the account. */
  sendLinkCode(email: string): Promise<{ devCode?: string }>;
  linkEmail(email: string, code: string): Promise<AccountView>;
  /** A link into the bot that links the Telegram opening it. */
  telegramLink(): Promise<string>;
  /** Unlinks a way in; every other session of the account ends. */
  unlink(kind: LoginKind): Promise<AccountView>;
  /** Ends every session of the account but this one. */
  logoutAll(): Promise<AccountView>;
  /** Forgets the session on this device. A guest keeps his secret to come back. */
  logout(): void;
  /** Keeps a browser's subscription to notifications on the server. */
  pushSubscribe(subscription: PushSubscriptionJSON): Promise<void>;
  pushUnsubscribe(endpoint: string): Promise<void>;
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
  /** Gives the market `amount` of one resource for another; the answer says what came back. */
  trade(give: string, get: string, amount: number): Promise<TradeResponse>;
  /** Sends resources from the market to the castle of an ally on tile (x, y) (Р-150). */
  ship(x: number, y: number, cargo: ResourceBag): Promise<CityResponse>;
  /** Buys an item in the alliance shop for the player's own alliance points (Р-143). */
  buyAllianceItem(item: string): Promise<CityResponse>;
  /** The secret shop's current assortment: the server rolls a new one when the old one's time is over (Р-139). */
  openSecretShop(): Promise<CityResponse>;
  /** Buys a lot of the shelf the player sees, seen as `offer` for `price`. */
  buySecretLot(shelf: { window: number; refreshes: number }, index: number, offer: string, price: number): Promise<CityResponse>;
  /** New items in the secret shop now, for `price` crystals. */
  refreshSecretShop(shelf: { window: number; refreshes: number }, price: number): Promise<CityResponse>;
  /** Buys a lot always on the secret shop's shelf for `price` crystals (Р-148). */
  buySecretFixed(offer: string, price: number): Promise<CityResponse>;
  /** Uses a change of identity (Р-148): a new name, a new place, no alliance, the chats forgotten. */
  changeIdentity(item: string): Promise<CityResponse>;
  research(research: string): Promise<CityResponse>;
  gather(x: number, y: number): Promise<CityResponse>;
  /** Sends an army to gather at a resource node (А-10). Without `troops` the server picks the strongest soldiers. */
  forage(x: number, y: number, troops?: TroopBag, hero?: HeroId): Promise<CityResponse>;
  recall(marchId: number): Promise<CityResponse>;
  train(troop: string, count: number): Promise<CityResponse>;
  /** Sends an army to a monster camp. Without `troops` the server picks the strongest soldiers. */
  hunt(x: number, y: number, troops?: TroopBag, hero?: HeroId): Promise<CityResponse>;
  /** Sends an army to another player's castle. */
  attack(x: number, y: number, troops?: TroopBag, hero?: HeroId): Promise<CityResponse>;
  /** Sends a scout to look at another player's castle. */
  scout(x: number, y: number): Promise<CityResponse>;
  /** Sends a scout into the fog of war to the tile (Р-106). */
  /** A scout into the fog: to the tile, or (`area`) through the square around it. */
  explore(x: number, y: number, area?: boolean): Promise<CityResponse>;
  /** What the player and his allies have seen of the map (Р-106). */
  fog(): Promise<FogResponse>;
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
  /** Uses speedups of the inventory on a running order. */
  useSpeedups(target: ItemTarget, uses: ItemUse[]): Promise<CityResponse>;
  /** Opens resource packs of one kind from the inventory. */
  openPacks(item: string, count: number): Promise<CityResponse>;
  /** Uses one shield or extra queue from the inventory. */
  useBoost(item: string): Promise<CityResponse>;
  /** Uses a teleport (Р-146): the random one needs no tile, the other moves the castle to (x, y). */
  teleport(item: string, x?: number, y?: number): Promise<CityResponse>;
  /** Buys the item the shop offers at index `offer` into the inventory, at no more than `price` crystals. */
  buyItem(offer: number, price: number): Promise<CityResponse>;
  /** Puts up the shield the shop offers at this index, for crystals. `price` is the most the player agreed to pay. */
  buyShield(offer: number, price: number): Promise<CityResponse>;
  /** Buys the VIP points the shop offers at this index, for crystals. `price` is the most the player agreed to pay. */
  buyVip(offer: number, price: number): Promise<CityResponse>;
  /** Whether this server sells crystals for Stars. */
  shopStatus(): Promise<ShopStatusResponse>;
  /** A link to pay for the pack at this index. `price` is the number of Stars the player saw. */
  invoice(pack: number, price: number): Promise<string>;
  /** A page of the mail, newest first; with `before`, the letters older than that one. */
  reports(before?: number): Promise<ReportsResponse>;
  /** Deletes the player's letters by id; returns how many went. */
  deleteReports(ids: number[]): Promise<number>;
  /** Letters with gifts (Р-144), the newest first. */
  gifts(): Promise<GiftLetter[]>;
  /** Takes what the letter of gift `id` carries. */
  claimGift(id: number): Promise<CityResponse>;
  /** The strongest players and alliances, and the player's own place. */
  rankings(): Promise<RankingsResponse>;
  claimQuest(): Promise<CityResponse>;
  /** Takes the next step of a feat. */
  claimFeat(feat: string): Promise<CityResponse>;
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
  /** A ready invitation message prepared by the bot, for Telegram's `shareMessage`. */
  inviteMessage(): Promise<InvitesMessageResponse>;
  /** Tells the server the player shared the game (for the owner's report). */
  markShared(how: ShareKind): Promise<void>;
  mapState(cx: number, cy: number): Promise<MapStateResponse>;
  /** Opens the live channel (Р-091): the stream of Server-Sent Events. Rejects with ApiError. */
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
  /** Reports a message of the alliance chat or of the world chat to the owner of the game. */
  reportMessage(id: number): Promise<void>;
  /** Shows a stock avatar, or the first letter of the name for null (Р-147). */
  setAvatar(avatar: string | null): Promise<CityResponse>;
  /** Shows a picture of the player's own: a 128×128 WebP or JPEG as a `data:` address. */
  uploadAvatar(image: string): Promise<CityResponse>;
  /** The player's Telegram photo as a `data:` address, for the page to crop. */
  telegramPhoto(): Promise<string>;
  /** Reports the uploaded avatar of the owner of a castle, or of the writer of a chat message. */
  reportAvatar(target: { x: number; y: number } | { message: number }): Promise<void>;
  /** Messages of the world chat newer than `afterId`: every player reads it. */
  worldChat(afterId: number): Promise<ChatMessageView[]>;
  sayWorld(text: string): Promise<void>;
  /** The player's private conversations (Р-142), the newest word first. */
  dmList(): Promise<DmChatView[]>;
  /** Opens a conversation with the owner of the castle on (x, y), or with the writer of a chat message. */
  dmOpen(target: { x: number; y: number } | { message: number }): Promise<DmChatView>;
  /** Words of a conversation newer than `afterId`; the server counts them read. */
  dmMessages(chatId: number, afterId: number): Promise<ChatMessageView[]>;
  dmSay(chatId: number, text: string): Promise<void>;
  /** Closes (or opens again) the way for the other side to write to the player. */
  dmBlock(chatId: number, on: boolean): Promise<DmChatView>;
  /** Sends a bug report or an idea to the owner (Р-109); the release of the page is added here. */
  sendFeedback(report: FeedbackRequest): Promise<void>;
  /** The player's latest reports and the owner's answers. */
  feedback(): Promise<FeedbackListResponse>;
  /** Server time in milliseconds, estimated from the last city response. */
  now(): number;
}

const TOKEN_KEY = 'thegame.token';
/** The secret that brings a guest back to his account on this device (Р-092). */
const GUEST_KEY = 'thegame.guest';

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

/**
 * @param onNewRelease told once when the server answers from a newer release than the one this
 *   page was loaded from: the page should reload itself (decision Р-069).
 * @param onLoggedOut told when the session is over and this device cannot log in by itself (Р-092).
 * @param askLink asks the player whether to tie this Telegram to the named account: the game was
 *   opened by a link made for that (Р-092). Without it the answer is no.
 */
export function createApi(baseUrl = '', onNewRelease?: () => void, onLoggedOut?: () => void, askLink?: (name: string) => Promise<boolean>): Api {
  let token = readStored(TOKEN_KEY) ?? '';
  let guestSecret = readStored(GUEST_KEY) ?? '';
  let serverLang: Lang | null = null;
  let notice: LoginNotice | null = null;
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

  /** The start parameter the page was opened with outside Telegram: an invitation. */
  const startParam = (): string | null => new URLSearchParams(location.search).get('startapp');

  function loggedIn(data: LoginResponse): PlayerInfo {
    token = data.token;
    writeStored(TOKEN_KEY, token);
    if (data.guestSecret) {
      guestSecret = data.guestSecret;
      writeStored(GUEST_KEY, guestSecret);
    }
    serverLang = data.lang ?? null;
    notice = data.notice ?? null;
    return data.player;
  }

  async function post<T>(path: string, body: unknown): Promise<T> {
    return parse<T>(await send(path, { method: 'POST', body: JSON.stringify(body) }, false));
  }

  async function login(): Promise<PlayerInfo> {
    // After the account is deleted, nothing on this page may found a new one behind the player's back.
    if (deleted) throw new ApiError(0, 'account_deleted');
    const initData = telegramInitData();
    if (initData) {
      const first = await post<LoginResponse | LinkOfferResponse>('/api/auth/telegram', { initData });
      if (!('linkOffer' in first)) return loggedIn(first);
      const yes = askLink ? await askLink(first.linkOffer.name) : false;
      return loggedIn(await post<LoginResponse>('/api/auth/telegram', { initData, link: yes ? 'yes' : 'no' }));
    }
    if (!guestSecret) throw new ApiError(401, 'login_required');
    try {
      return loggedIn(await post<LoginResponse>('/api/auth/guest', { secret: guestSecret }));
    } catch (error) {
      // The guest login was unlinked from the account: the secret is worth nothing now.
      if (error instanceof ApiError && error.code === 'unknown_guest') {
        guestSecret = '';
        writeStored(GUEST_KEY, '');
        throw new ApiError(401, 'login_required');
      }
      throw error;
    }
  }

  /** Authorized request. An expired or unknown session is renewed once, silently. */
  async function authed<T>(path: string, init: RequestInit): Promise<T> {
    if (deleted) throw new ApiError(0, 'account_deleted');
    try {
      if (!token) await login();
      let res = await send(path, init, true);
      if (res.status === 401) {
        await login();
        res = await send(path, init, true);
      }
      return await parse<T>(res);
    } catch (error) {
      // The session is over and this device cannot log in by itself: the player chooses a way in again.
      if (error instanceof ApiError && error.code === 'login_required') {
        token = '';
        writeStored(TOKEN_KEY, '');
        onLoggedOut?.();
      }
      throw error;
    }
  }

  function track<T extends CityResponse>(view: T): T {
    syncedServerNow = view.now;
    syncedAt = performance.now();
    return view;
  }

  return {
    login,
    inTelegram: () => telegramInitData() !== '',
    canLogIn: () => telegramInitData() !== '' || token !== '' || guestSecret !== '',
    takeNotice() {
      const told = notice;
      notice = null;
      return told;
    },
    async authMethods() {
      return parse<AuthMethodsResponse>(await send('/api/auth/methods', { method: 'GET' }, false));
    },
    async loginGuest() {
      // A guest of this device comes back to his castle rather than founding another.
      if (guestSecret) return login();
      return loggedIn(await post<LoginResponse>('/api/auth/guest', { lang: getLang(), startParam: startParam() }));
    },
    async sendLoginCode(email) {
      return post<{ devCode?: string }>('/api/auth/email/send', { email, lang: getLang() });
    },
    async loginEmail(email, code) {
      return loggedIn(await post<LoginResponse>('/api/auth/email/login', { email, code, lang: getLang(), startParam: startParam() }));
    },
    async account() {
      return (await authed<AccountResponse>('/api/account', { method: 'GET' })).account;
    },
    async sendLinkCode(email) {
      return authed<{ devCode?: string }>('/api/account/email/send', { method: 'POST', body: JSON.stringify({ email }) });
    },
    async linkEmail(email, code) {
      return (await authed<AccountResponse>('/api/account/email/link', { method: 'POST', body: JSON.stringify({ email, code }) })).account;
    },
    async telegramLink() {
      return (await authed<{ link: string }>('/api/account/telegram/link', { method: 'POST', body: '{}' })).link;
    },
    async unlink(kind) {
      const answer = await authed<AccountResponse>('/api/account/unlink', { method: 'POST', body: JSON.stringify({ kind }) });
      // Every older session has ended, this device's too: it carries on with the new one.
      if (answer.token) {
        token = answer.token;
        writeStored(TOKEN_KEY, token);
      }
      if (kind === 'guest') {
        guestSecret = '';
        writeStored(GUEST_KEY, '');
      }
      return answer.account;
    },
    async logoutAll() {
      const answer = await authed<AccountResponse>('/api/account/logout-all', { method: 'POST', body: '{}' });
      if (answer.token) {
        token = answer.token;
        writeStored(TOKEN_KEY, token);
      }
      return answer.account;
    },
    logout() {
      token = '';
      writeStored(TOKEN_KEY, '');
    },
    async pushSubscribe(subscription) {
      await authed<unknown>('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription }) });
    },
    async pushUnsubscribe(endpoint) {
      await authed<unknown>('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) });
    },
    async sendFeedback(report) {
      const context = release ? { ...report.context, release } : report.context;
      await authed<unknown>('/api/feedback', { method: 'POST', body: JSON.stringify({ ...report, context }) });
    },
    async feedback() {
      return authed<FeedbackListResponse>('/api/feedback', { method: 'GET' });
    },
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
      guestSecret = '';
      writeStored(GUEST_KEY, '');
    },
    async upgrade(building, plot) {
      return track(await authed<CityResponse>('/api/city/upgrade', { method: 'POST', body: JSON.stringify({ building, plot }) }));
    },
    async demolish(plot) {
      return track(await authed<CityResponse>('/api/city/demolish', { method: 'POST', body: JSON.stringify({ plot }) }));
    },
    async trade(give, get, amount) {
      return track(await authed<TradeResponse>('/api/market/trade', { method: 'POST', body: JSON.stringify({ give, get, amount }) }));
    },
    async ship(x, y, cargo) {
      return track(await authed<CityResponse>('/api/market/ship', { method: 'POST', body: JSON.stringify({ x, y, cargo }) }));
    },
    async buyAllianceItem(item) {
      return track(await authed<CityResponse>('/api/alliance-shop/buy', { method: 'POST', body: JSON.stringify({ item }) }));
    },
    async openSecretShop() {
      return track(await authed<CityResponse>('/api/secret-shop/open', { method: 'POST', body: '{}' }));
    },
    async buySecretLot(shelf, index, offer, price) {
      return track(await authed<CityResponse>('/api/secret-shop/buy', { method: 'POST', body: JSON.stringify({ ...shelf, index, offer, price }) }));
    },
    async refreshSecretShop(shelf, price) {
      return track(await authed<CityResponse>('/api/secret-shop/refresh', { method: 'POST', body: JSON.stringify({ ...shelf, price }) }));
    },
    async buySecretFixed(offer, price) {
      return track(await authed<CityResponse>('/api/secret-shop/fixed', { method: 'POST', body: JSON.stringify({ offer, price }) }));
    },
    async changeIdentity(item) {
      return track(await authed<CityResponse>('/api/identity', { method: 'POST', body: JSON.stringify({ item, confirm: 'identity' }) }));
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
    async explore(x, y, area = false) {
      return track(await authed<CityResponse>('/api/march/explore', { method: 'POST', body: JSON.stringify({ x, y, area }) }));
    },
    fog() {
      return authed<FogResponse>('/api/map/fog', { method: 'GET' });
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
    async useSpeedups(target, uses) {
      return track(await authed<CityResponse>('/api/items/speedup', { method: 'POST', body: JSON.stringify({ target, uses }) }));
    },
    async openPacks(item, count) {
      return track(await authed<CityResponse>('/api/items/open', { method: 'POST', body: JSON.stringify({ item, count }) }));
    },
    async useBoost(item) {
      return track(await authed<CityResponse>('/api/items/use', { method: 'POST', body: JSON.stringify({ item }) }));
    },
    async teleport(item, x, y) {
      return track(await authed<CityResponse>('/api/items/teleport', { method: 'POST', body: JSON.stringify({ item, x, y }) }));
    },
    async buyItem(offer, price) {
      return track(await authed<CityResponse>('/api/shop/item', { method: 'POST', body: JSON.stringify({ offer, price }) }));
    },
    async buyShield(offer, price) {
      return track(await authed<CityResponse>('/api/shop/shield', { method: 'POST', body: JSON.stringify({ offer, price }) }));
    },
    async buyVip(offer, price) {
      return track(await authed<CityResponse>('/api/shop/vip', { method: 'POST', body: JSON.stringify({ offer, price }) }));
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
    async reports(before) {
      return authed<ReportsResponse>(before === undefined ? '/api/reports' : `/api/reports?before=${before}`, { method: 'GET' });
    },
    async deleteReports(ids) {
      return (await authed<DeleteReportsResponse>('/api/reports/delete', { method: 'POST', body: JSON.stringify({ ids }) })).deleted;
    },
    async gifts() {
      return (await authed<GiftsResponse>('/api/gifts', { method: 'GET' })).letters;
    },
    async claimGift(id) {
      return track(await authed<CityResponse>('/api/gifts/claim', { method: 'POST', body: JSON.stringify({ id }) }));
    },
    async forage(x, y, troops, hero) {
      return track(await authed<CityResponse>('/api/march/forage', { method: 'POST', body: JSON.stringify({ x, y, troops, hero }) }));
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
    async inviteMessage() {
      return authed<InvitesMessageResponse>('/api/invites/message', { method: 'POST', body: '{}' });
    },
    async markShared(how) {
      await authed<{ ok: boolean }>('/api/invites/shared', { method: 'POST', body: JSON.stringify({ how }) });
    },
    async eventTable() {
      return authed<EventResponse>('/api/event', { method: 'GET' });
    },
    async takeEventGoal(goal) {
      return track(await authed<CityResponse>('/api/event/goal', { method: 'POST', body: JSON.stringify({ goal }) }));
    },
    async claimFeat(feat) {
      return track(await authed<CityResponse>('/api/feat/claim', { method: 'POST', body: JSON.stringify({ feat }) }));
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
    setAvatar(avatar) {
      return authed<CityResponse>('/api/avatar', { method: 'POST', body: JSON.stringify({ avatar }) });
    },
    uploadAvatar(image) {
      return authed<CityResponse>('/api/avatar/upload', { method: 'POST', body: JSON.stringify({ image }) });
    },
    async telegramPhoto() {
      return (await authed<{ image: string }>('/api/avatar/telegram', { method: 'GET' })).image;
    },
    async reportAvatar(target) {
      await authed<unknown>('/api/avatar/report', { method: 'POST', body: JSON.stringify(target) });
    },
    async worldChat(afterId) {
      return (await authed<{ messages: ChatMessageView[] }>(`/api/world/chat?after=${afterId}`, { method: 'GET' })).messages;
    },
    async sayWorld(text) {
      await authed<{ id: number }>('/api/world/chat', { method: 'POST', body: JSON.stringify({ text }) });
    },
    async dmList() {
      return (await authed<{ chats: DmChatView[] }>('/api/dm', { method: 'GET' })).chats;
    },
    async dmOpen(target) {
      return (await authed<{ chat: DmChatView }>('/api/dm/open', { method: 'POST', body: JSON.stringify(target) })).chat;
    },
    async dmMessages(chatId, afterId) {
      return (await authed<{ messages: ChatMessageView[] }>(`/api/dm/messages?chat=${chatId}&after=${afterId}`, { method: 'GET' })).messages;
    },
    async dmSay(chatId, text) {
      await authed<{ id: number }>('/api/dm/say', { method: 'POST', body: JSON.stringify({ chat: chatId, text }) });
    },
    async dmBlock(chatId, on) {
      return (await authed<{ chat: DmChatView }>('/api/dm/block', { method: 'POST', body: JSON.stringify({ chat: chatId, on }) })).chat;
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
