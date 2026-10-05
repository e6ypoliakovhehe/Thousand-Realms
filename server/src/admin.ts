import { RESOURCE_IDS, TROOP_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ResourceId, TroopId } from '../../shared/src/balance/types.ts';
import { advance, castleLevel } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { dropShield, shieldLeftMs } from '../../shared/src/siege.ts';
import { addTroops, armyPower, armySize, troopCount } from '../../shared/src/troops.ts';
import type { Store, SupportRow } from './store/store.ts';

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
  power: number;
  shieldLeftMs: number;
  marches: { kind: string; state: string; toX: number; toY: number; nextEventAt: number }[];
  reports: number;
  alliance: { name: string; tag: string; rank: string } | null;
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
    power: armyPower(balance, city.troops),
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

/** "food=1000", "inf1=-5": what to add (or, with a minus, to take away). */
export function parseGrant(args: string[]): { resources: Partial<Record<ResourceId, number>>; troops: Partial<Record<TroopId, number>> } {
  const resources: Partial<Record<ResourceId, number>> = {};
  const troops: Partial<Record<TroopId, number>> = {};
  if (args.length === 0) throw new AdminError('Нечего выдавать. Пример: food=1000 inf1=20');
  for (const arg of args) {
    const match = /^([a-zA-Z0-9]+)=(-?\d{1,12})$/.exec(arg);
    if (!match) throw new AdminError(`Не понимаю «${arg}». Пример: food=1000 или inf1=-5`);
    const [, key, raw] = match as unknown as [string, string, string];
    const amount = Number(raw);
    if ((RESOURCE_IDS as readonly string[]).includes(key)) resources[key as ResourceId] = (resources[key as ResourceId] ?? 0) + amount;
    else if ((TROOP_IDS as readonly string[]).includes(key)) troops[key as TroopId] = (troops[key as TroopId] ?? 0) + amount;
    else throw new AdminError(`Нет ни ресурса, ни воина с именем «${key}»`);
  }
  return { resources, troops };
}

/**
 * Adds resources and soldiers to the city (a minus takes away; nothing goes below zero).
 * Resources may go above the storage cap, like loot does.
 */
export function grant(
  store: Store,
  balance: Balance,
  playerId: number,
  what: { resources?: Partial<Record<ResourceId, number>>; troops?: Partial<Record<TroopId, number>> },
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
    const next: CityState = { ...city, resources, troops };
    store.saveCity(playerId, next, now);
    return next;
  });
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
