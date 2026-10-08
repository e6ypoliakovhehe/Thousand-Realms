import { RESOURCE_IDS, TROOP_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ItemBag, ResourceId, TroopId } from '../../shared/src/balance/types.ts';
import { itemCount } from '../../shared/src/items.ts';
import { advance, castleLevel } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { dropShield, shieldLeftMs } from '../../shared/src/siege.ts';
import { addTroops, armySize, troopCount } from '../../shared/src/troops.ts';
import { cityPower } from '../../shared/src/power.ts';
import type { PowerParts } from '../../shared/src/power.ts';
import { vipLevel, vipPoints } from '../../shared/src/vip.ts';
import { allianceNameKey, cleanAllianceName, cleanAllianceTag, cleanText } from '../../shared/src/alliance.ts';
import { weekAnnounceAt, weekIndex, weekStart } from '../../shared/src/weeks.ts';
import { isLang, t, withLang } from '../../shared/src/i18n.ts';
import type { Store, SupportRow } from './store/store.ts';
import type { FeedbackRow } from './store/feedbackStore.ts';
import { feedbackAnswerText } from './notify/messages.ts';

/**
 * What the owner of the game does by hand: looks at a player, gives or takes resources and
 * soldiers, puts up or takes down a shield. Works on the storage directly, with the same rules
 * as the game. The command line around it is tools/admin.ts.
 */

// The saves here go to the storage directly, not through the game: an order that has ended by
// the time of a grant is written down without a message from the bot. The owner's hand is rare
// and the player sees the result in the game, so this is accepted.

export class AdminError extends Error {}

export interface PlayerCard {
  id: number;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  x: number;
  y: number;
  /** The city brought to `now`. */
  city: CityState;
  castleLevel: number;
  /** Everything the player has, his soldiers on the march included. */
  power: PowerParts;
  vipLevel: number;
  vipPoints: number;
  shieldLeftMs: number;
  marches: { kind: string; state: string; toX: number; toY: number; nextEventAt: number }[];
  reports: number;
  alliance: { name: string; tag: string; rank: number } | null;
  /** Soldiers of allies standing in the castle. */
  guests: number;
}

function load(store: Store, balance: Balance, playerId: number, now: number): { city: CityState; x: number; y: number } {
  if (!Number.isSafeInteger(playerId)) throw new AdminError('Номер игрока должен быть целым числом');
  const record = store.getCity(playerId);
  if (!record) throw new AdminError(`Игрока ${playerId} нет`);
  return { city: advance(record.city, balance, now), x: record.x, y: record.y };
}

export function playerCard(store: Store, balance: Balance, playerId: number, now: number): PlayerCard {
  const { city, x, y } = load(store, balance, playerId, now);
  const player = store.getPlayer(playerId)!;
  const membership = store.alliances.membership(playerId);
  const alliance = membership ? store.alliances.byId(membership.allianceId) : null;
  return {
    id: player.id,
    name: player.name,
    createdAt: player.createdAt,
    lastSeenAt: player.lastSeenAt,
    x,
    y,
    city,
    castleLevel: castleLevel(city),
    power: cityPower(balance, city, store.marchesOf(playerId).map((m) => m.troops ?? undefined)),
    vipLevel: vipLevel(city, balance),
    vipPoints: vipPoints(city),
    shieldLeftMs: shieldLeftMs(city, balance, now),
    marches: store.marchesOf(playerId).map((m) => ({ kind: m.kind, state: m.state, toX: m.toX, toY: m.toY, nextEventAt: m.nextEventAt })),
    reports: store.allReportsOf(playerId).length,
    alliance: membership && alliance ? { name: alliance.name, tag: alliance.tag, rank: membership.rank } : null,
    guests: store
      .reinforcementsAt(x, y)
      .filter((m) => m.state === 'stationed')
      .reduce((sum, m) => sum + armySize(m.troops ?? {}), 0),
  };
}

/** "food=1000", "inf1=-5", "speed_any_1h=2": what to add (or, with a minus, to take away). `items` are the ids of the items table. */
export function parseGrant(
  args: string[],
  items: readonly string[] = [],
): { resources: Partial<Record<ResourceId, number>>; troops: Partial<Record<TroopId, number>>; items: ItemBag } {
  const resources: Partial<Record<ResourceId, number>> = {};
  const troops: Partial<Record<TroopId, number>> = {};
  const bag: ItemBag = {};
  if (args.length === 0) throw new AdminError('Нечего выдавать. Пример: food=1000 inf1=20');
  for (const arg of args) {
    const match = /^([a-zA-Z0-9_]+)=(-?\d{1,12})$/.exec(arg);
    if (!match) throw new AdminError(`Не понимаю «${arg}». Пример: food=1000 или inf1=-5`);
    const [, key, raw] = match as unknown as [string, string, string];
    const amount = Number(raw);
    if ((RESOURCE_IDS as readonly string[]).includes(key)) resources[key as ResourceId] = (resources[key as ResourceId] ?? 0) + amount;
    else if ((TROOP_IDS as readonly string[]).includes(key)) troops[key as TroopId] = (troops[key as TroopId] ?? 0) + amount;
    else if (items.includes(key)) bag[key] = (bag[key] ?? 0) + amount;
    else throw new AdminError(`Нет ни ресурса, ни воина, ни предмета с именем «${key}»`);
  }
  return { resources, troops, items: bag };
}

/**
 * Adds resources, soldiers and items to the city (a minus takes away; nothing goes below zero).
 * Resources may go above the storage cap, like loot does.
 */
export function grant(
  store: Store,
  balance: Balance,
  playerId: number,
  what: { resources?: Partial<Record<ResourceId, number>>; troops?: Partial<Record<TroopId, number>>; items?: ItemBag },
  now: number,
): CityState {
  return store.transaction(() => {
    const { city } = load(store, balance, playerId, now);
    const resources = { ...city.resources };
    for (const id of RESOURCE_IDS) resources[id] = Math.max(0, resources[id] + (what.resources?.[id] ?? 0));
    const troops = { ...addTroops(city.troops, {}) };
    for (const id of TROOP_IDS) {
      const count = Math.max(0, troopCount(troops, id) + (what.troops?.[id] ?? 0));
      if (count > 0) troops[id] = count;
      else delete troops[id];
    }
    const items: ItemBag = { ...city.items };
    for (const [id, delta] of Object.entries(what.items ?? {})) {
      const count = Math.max(0, itemCount(city, id) + delta);
      if (count > 0) items[id] = count;
      else delete items[id];
    }
    const next: CityState = { ...city, resources, troops, items };
    store.saveCity(playerId, next, now);
    return next;
  });
}

/** The most crystals the owner gives or takes in one go: a slip of the finger must not print millions. */
export const CRYSTAL_GRANT_MAX = 100_000;

/**
 * Gives the player crystals ("+500", "500") or takes them ("-100"), with the owner's words in the
 * ledger. Taking more than he has is refused. Returns the new balance.
 */
export function grantCrystals(store: Store, playerId: number, amountArg: string | undefined, note: string, now: number): number {
  if (!Number.isSafeInteger(playerId) || !store.getPlayer(playerId)) throw new AdminError(`Игрока ${playerId} нет`);
  const match = /^([+-]?)(\d{1,9})$/.exec(amountArg ?? '');
  const amount = match ? Number(match[2]) * (match[1] === '-' ? -1 : 1) : NaN;
  if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > CRYSTAL_GRANT_MAX) {
    throw new AdminError(`Сколько кристаллов: целое число от 1 до ${CRYSTAL_GRANT_MAX}, с минусом — забрать. Пример: crystals 42 +500 компенсация`);
  }
  const words = note.trim();
  if (!words) throw new AdminError('Напишите причину: она останется в журнале. Пример: crystals 42 +500 компенсация');
  const changed = store.changeCrystals({ playerId, delta: amount, reason: 'admin', note: words.slice(0, 200), at: now });
  if (!changed.ok) throw new AdminError(`У игрока только ${store.crystals(playerId)} кристаллов: столько забрать нельзя`);
  return changed.balance;
}

/** Puts a plain shield on the castle for `hours`, or takes any shield down when `hours` is 0. */
export function setShield(store: Store, balance: Balance, playerId: number, hours: number, now: number): CityState {
  if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 365) throw new AdminError('Щит: число часов от 0 до 8760');
  return store.transaction(() => {
    const { city } = load(store, balance, playerId, now);
    const next: CityState = hours === 0 ? dropShield(city) : { ...city, shieldUntil: now + Math.round(hours * 3_600_000), shieldNewbie: false };
    store.saveCity(playerId, next, now);
    return next;
  });
}

/** Sends a text to a Telegram chat through the bot. True when Telegram took it. */
export type SendText = (chatId: number, text: string) => Promise<boolean>;

/** The owner answers a message written to the bot: the answer goes to the sender's chat and is kept beside the question. */
export async function answerSupport(store: Store, id: number, text: string, send: SendText, now: number): Promise<SupportRow> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new AdminError('Номер сообщения: целое число из списка support');
  const answer = text.trim();
  if (!answer) throw new AdminError('Текст ответа пустой');
  const message = store.getSupport(id);
  if (!message) throw new AdminError(`Сообщения ${id} нет`);
  if (!(await send(message.telegramId, answer))) {
    throw new AdminError('Telegram не принял ответ: игрок мог остановить бота. Ответ не сохранён.');
  }
  store.answerSupport(id, answer, now);
  return { ...message, answer, answeredAt: now };
}

/**
 * The owner answers a report sent from the game (Р-109). The answer is kept and shown in the game;
 * when the player has Telegram and the bot can write, the bot sends it too. `send` is null without a bot.
 */
export async function answerFeedback(store: Store, id: number, text: string, send: SendText | null, now: number): Promise<{ row: FeedbackRow; delivered: boolean }> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new AdminError('Номер сообщения: целое число из списка bugs');
  const answer = text.trim();
  if (!answer) throw new AdminError('Текст ответа пустой');
  const row = store.feedback.get(id);
  if (!row) throw new AdminError(`Сообщения ${id} нет`);
  store.feedback.answer(id, answer, now);
  const chat = store.accounts.telegramOf(row.playerId);
  let delivered = false;
  if (send && chat !== null) {
    const lang = store.playerLang(row.playerId);
    delivered = await send(chat, feedbackAnswerText(row.text, answer, isLang(lang) ? lang : 'ru')).catch(() => false);
  }
  return { row: { ...row, answer, answeredAt: now }, delivered };
}

/** A sender for the admin tool: the bot token comes from .env and never leaves the request. */
export function telegramSender(botToken: string, fetchImpl: typeof fetch = fetch): SendText {
  return async (chatId, text) => {
    if (!botToken) throw new AdminError('BOT_TOKEN не задан в .env: ответить через бота нельзя');
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(15_000),
      });
      return response.status === 200;
    } catch {
      return false;
    }
  };
}

/**
 * Until when a sanction lasts: "off" lifts it (null), "forever" is a hundred years, a number is
 * hours from now.
 */
export function sanctionUntil(arg: string | undefined, now: number): number | null {
  if (arg === 'off') return null;
  if (arg === 'forever') return now + 100 * 365 * 24 * 3_600_000;
  const hours = Number(arg);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 365 * 10) {
    throw new AdminError('Срок: число часов (например 24), forever — навсегда, off — снять');
  }
  return now + Math.round(hours * 3_600_000);
}

function requirePlayer(store: Store, playerId: number): string {
  const player = Number.isSafeInteger(playerId) ? store.getPlayer(playerId) : null;
  if (!player) throw new AdminError(`Игрока ${playerId} нет`);
  return player.name;
}

/** Closes the game to the player for a while, for good, or opens it again. */
export function banPlayer(store: Store, playerId: number, arg: string | undefined, now: number): number | null {
  requirePlayer(store, playerId);
  const until = sanctionUntil(arg, now);
  store.setBan(playerId, until);
  return until;
}

/** Closes the alliance chat to the player for a while, for good, or opens it again. */
export function mutePlayer(store: Store, playerId: number, arg: string | undefined, now: number): number | null {
  requirePlayer(store, playerId);
  const until = sanctionUntil(arg, now);
  store.setMute(playerId, until);
  return until;
}

/** Puts the player's avatar back to the first letter of his name (Р-146); the complaints about his pictures close. */
export function resetAvatar(store: Store, playerId: number, now: number): void {
  requirePlayer(store, playerId);
  store.avatars.set(playerId, null);
  store.avatars.resolve(playerId, now);
}

/** Forbids the player to upload avatars for a while, for good, or lets him again. Stock ones stay his to choose. */
export function banAvatarUploads(store: Store, playerId: number, arg: string | undefined, now: number): number | null {
  requirePlayer(store, playerId);
  const until = sanctionUntil(arg, now);
  store.avatars.setBan(playerId, until);
  return until;
}

/** Gives the player another name, which his Telegram name no longer replaces. */
export function renamePlayer(store: Store, playerId: number, rawName: string): string {
  requirePlayer(store, playerId);
  const name = cleanText(rawName, 32);
  if (!name) throw new AdminError('Имя: от 1 до 32 знаков');
  store.lockName(playerId, name);
  return name;
}

/** Renames an alliance whose name or tag breaks the rules. */
export function renameAlliance(store: Store, allianceId: number, rawName: string, rawTag: string): { name: string; tag: string } {
  if (!Number.isSafeInteger(allianceId) || !store.alliances.byId(allianceId)) throw new AdminError(`Альянса ${allianceId} нет`);
  const name = cleanAllianceName(rawName);
  if (!name) throw new AdminError('Название не подходит по правилам альянсов');
  const tag = cleanAllianceTag(rawTag);
  if (!tag) throw new AdminError('Тег не подходит по правилам альянсов');
  const nameKey = allianceNameKey(name);
  const tagKey = allianceNameKey(tag);
  if (store.alliances.byKey(nameKey, tagKey).some((id) => id !== allianceId)) throw new AdminError('Такое название или тег уже заняты');
  store.alliances.rename(allianceId, name, nameKey, tag, tagKey);
  return { name, tag };
}

/** Removes a chat message; the complaints about it count as dealt with. */
export function deleteChatMessage(store: Store, messageId: number, now: number): { name: string; text: string } {
  const message = Number.isSafeInteger(messageId) ? store.chatMessage(messageId) : null;
  if (!message) throw new AdminError(`Сообщения ${messageId} нет`);
  store.deleteChatMessage(messageId);
  store.resolveComplaints(messageId, now);
  return { name: message.name, text: message.text };
}

/**
 * Names the next week of the astrologers instead of the lot: to bring the plague, or to call it off.
 * The week that has begun cannot be changed. If the next week was proclaimed already, the server
 * proclaims the new one at once (and warns the players if it is the plague).
 */
export function setNextWeek(store: Store, balance: Balance, kind: string | undefined, now: number): { week: number; startsAt: number } {
  if (!kind || !Object.hasOwn(balance.weeks.list, kind)) {
    throw new AdminError(`Какая неделя: ${Object.keys(balance.weeks.list).join(', ')}. Пример: week plague`);
  }
  const week = weekIndex(now) + 1;
  // The lot keeps its own `late` mark; a week named by the owner ahead of time was never late.
  if (!store.setWeek(week, kind, now, true, false)) throw new AdminError('Следующая неделя уже началась: попробуйте ещё раз');
  return { week, startsAt: weekStart(week) };
}

/** The weeks around now, newest first: what the owner sees with `week`. */
export function weekLines(store: Store, balance: Balance, now: number): string[] {
  const current = weekIndex(now);
  const name = (kind: string): string => `${balance.weeks.list[kind]?.name ?? kind} (${kind})`;
  const lines: string[] = [];
  const next = store.getWeek(current + 1);
  lines.push(
    next
      ? `Следующая (с ${new Date(weekStart(current + 1)).toISOString().slice(0, 10)}): ${name(next.kind)}${next.byOwner ? ', назначена владельцем' : ''}${next.announcedAt === null ? ', ещё не объявлена' : ''}`
      : `Следующая неделя ещё не выбрана: жребий — за ${balance.weeks.announceHours} ч до начала (${new Date(weekAnnounceAt(balance, current + 1)).toISOString().slice(0, 16).replace('T', ' ')} UTC).`,
  );
  const history = store.weekHistory().filter((row) => row.week <= current).reverse().slice(0, 8);
  for (const row of history) {
    lines.push(`${row.week === current ? 'Сейчас' : 'Была'} (с ${new Date(weekStart(row.week)).toISOString().slice(0, 10)}): ${name(row.kind)}${row.byOwner ? ', владелец' : ''}`);
  }
  if (history.length === 0) lines.push('Недель ещё не было: сервер выберет текущую при первом запуске.');
  return lines;
}

/** An announcement is shown this long when the owner names no time. */
export const ANNOUNCEMENT_DEFAULT_HOURS = 72;
/** A line of the HUD holds no more. */
export const ANNOUNCEMENT_MAX_CHARS = 300;
/** The bot writes an announcement to players who came to the game within this time. */
export const BROADCAST_SEEN_DAYS = 30;
/** A broadcast message not sent within this time is old news and is dropped. */
const BROADCAST_TTL_MS = 24 * 3600_000;

/** Puts up an announcement. `hours`: how long it stays; by default three days. */
export function announce(store: Store, ru: string, en: string, hoursArg: string | undefined, now: number): { id: number; endsAt: number } {
  const clean = (text: string): string => cleanText(text, ANNOUNCEMENT_MAX_CHARS) ?? '';
  const textRu = clean(ru);
  if (!textRu) throw new AdminError('Нужен текст объявления');
  const hours = hoursArg === undefined ? ANNOUNCEMENT_DEFAULT_HOURS : Number(hoursArg);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 365) throw new AdminError('Сколько часов показывать: число больше нуля');
  const endsAt = now + Math.round(hours * 3600_000);
  return { id: store.addAnnouncement({ ru: textRu, en: clean(en), at: now, endsAt }), endsAt };
}

/**
 * Queues the announcement as a message of the bot to every player seen in the last 30 days, in
 * his language. The running server sends the queue (it looks at it every minute). Once per announcement.
 */
export function broadcast(store: Store, id: number, now: number): number {
  const announcement = store.announcement(id);
  if (!announcement) throw new AdminError(`Объявления ${id} нет`);
  if (announcement.broadcastAt !== null) throw new AdminError(`Объявление ${id} уже разослано`);
  // The bot writes only to accounts with Telegram (Р-092); the others see the line in the game.
  const players = store.playersSeenSince(now - BROADCAST_SEEN_DAYS * 24 * 3600_000).filter((player) => store.accounts.telegramOf(player.id) !== null);
  store.transaction(() => {
    for (const player of players) {
      const lang = player.lang === 'en' ? 'en' : 'ru';
      const text = lang === 'en' && announcement.en ? announcement.en : announcement.ru;
      store.outbox.add({ playerId: player.id, text: `📣 ${text}`, openText: withLang(lang, () => t('Открыть игру')), retried: false, expiresAt: now + BROADCAST_TTL_MS });
    }
    store.markAnnouncementBroadcast(id, now);
  });
  return players.length;
}
