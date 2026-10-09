import { RESOURCE_IDS } from './balance/types.ts';
import type { Balance, ResourceBag } from './balance/types.ts';
import { advance } from './city.ts';
import type { CityState } from './city.ts';
import { utcDay } from './daily.ts';
import { givenToday, marketTerms } from './market.ts';
import { cityTravelMs, roadLength, withVia } from './march.ts';
import type { March, Point } from './march.ts';

/**
 * Resources sent to an ally from the market (Р-150), as the trading post of Rise of Kingdoms: the
 * player loads a caravan in his market, the market keeps its fee at once, and the caravan carries the
 * rest to the castle of an alliance member. A day lets him send no more than the market's daily limit,
 * counted apart from its trades. Who is whose ally and where the castle stands is the server's. Pure rules.
 */

export type ShipBlock =
  /** Not a bag of whole non-negative amounts of the four resources, or an empty one. */
  | 'bad_cargo'
  /** The city has no market yet. */
  | 'no_market'
  | 'resources'
  /** More than the market sends in a day. */
  | 'limit'
  /** So little that after the fee nothing would arrive. */
  | 'too_little';

export type ShipResult =
  | {
      ok: true;
      city: CityState;
      /** What the caravan carries: the cargo less the market's fee. */
      net: ResourceBag;
      /** What left the city, the fee included. */
      sent: number;
    }
  | { ok: false; reason: ShipBlock; city: CityState };

/** What the player and his ally read when the caravan has come, or has turned back with its load. */
export interface ShipReport {
  kind: 'ship';
  /** `sent`: the ally got it; `received`: an ally sent it to the reader; `returned`: it could not be delivered. */
  side: 'sent' | 'received' | 'returned';
  /** The castle of the other side. */
  x: number;
  y: number;
  name: string;
  /** What came (or comes back), after the fee. */
  cargo: ResourceBag;
}

/** The total of a bag, all resources together. */
export function bagTotal(bag: ResourceBag): number {
  return RESOURCE_IDS.reduce((sum, id) => sum + (bag[id] ?? 0), 0);
}

/** What a bag is worth at the market's prices: the measure of a gift for the anti-cheat journal. */
export function bagValue(balance: Balance, bag: ResourceBag): number {
  return Math.round(RESOURCE_IDS.reduce((sum, id) => sum + (bag[id] ?? 0) * balance.market.value[id], 0));
}

/** A cargo as the player asked for it, or null when it is anything odd. Zero amounts are dropped. */
export function parseCargo(value: unknown): ResourceBag | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const bag: ResourceBag = {};
  for (const [key, amount] of Object.entries(value)) {
    if (!(RESOURCE_IDS as readonly string[]).includes(key)) return null;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) return null;
    if (amount > 0) bag[key as keyof ResourceBag] = amount;
  }
  return bagTotal(bag) > 0 ? bag : null;
}

/** How much the player sent to allies today. A new UTC day starts from nothing. */
export function sentToday(city: CityState, now: number): number {
  return city.market?.day === utcDay(now) ? (city.market.sent ?? 0) : 0;
}

/** How much more the player may send today. */
export function shipLeftToday(city: CityState, balance: Balance, now: number): number {
  const terms = marketTerms(city, balance);
  return terms ? Math.max(0, terms.dailyLimit - sentToday(city, now)) : 0;
}

/** What arrives of the cargo at this fee: every resource rounded down. */
export function shipNet(cargo: ResourceBag, feePct: number): ResourceBag {
  const net: ResourceBag = {};
  for (const id of RESOURCE_IDS) {
    // A small epsilon keeps exact products (e.g. 100 at 30 % → 70) from losing a unit to float error.
    const amount = Math.floor(((cargo[id] ?? 0) * (100 - feePct)) / 100 + 1e-9);
    if (amount > 0) net[id] = amount;
  }
  return net;
}

/** Takes the cargo out of the city for a caravan to an ally. The inputs come from the player: anything odd is refused. */
export function loadShipment(city: CityState, balance: Balance, cargo: unknown, now: number): ShipResult {
  const current = advance(city, balance, now);
  const bag = parseCargo(cargo);
  if (!bag) return { ok: false, reason: 'bad_cargo', city: current };
  const terms = marketTerms(current, balance);
  if (!terms) return { ok: false, reason: 'no_market', city: current };
  if (RESOURCE_IDS.some((id) => current.resources[id] < (bag[id] ?? 0))) return { ok: false, reason: 'resources', city: current };
  const sent = bagTotal(bag);
  if (sent > shipLeftToday(current, balance, now)) return { ok: false, reason: 'limit', city: current };
  const net = shipNet(bag, terms.feePct);
  if (bagTotal(net) < 1) return { ok: false, reason: 'too_little', city: current };
  const resources = { ...current.resources };
  for (const id of RESOURCE_IDS) resources[id] -= bag[id] ?? 0;
  const market = { day: utcDay(now), given: givenToday(current, now), sent: sentToday(current, now) + sent };
  return { ok: true, net, sent, city: { ...current, resources, market } };
}

/** A caravan with the cargo leaving the castle at `now` for the ally's castle. The id is assigned by the storage. */
export function planShipment(
  balance: Balance,
  input: {
    playerId: number;
    from: Point;
    to: Point;
    /** Castle level of the ally when the caravan leaves: shown to the sender, nothing depends on it. */
    targetLevel: number;
    /** What arrives: the cargo less the fee. */
    net: ResourceBag;
    /** What left the city, the fee included. */
    sent: number;
    /** The city the caravan leaves from: its research sets the speed. */
    city: CityState;
    now: number;
    /** The turning points of the road through the gates (Р-128). */
    via?: readonly Point[];
  },
): Omit<March, 'id'> {
  const distance = roadLength(input.from, input.to, input.via);
  const arriveAt = input.now + cityTravelMs(balance, input.city, distance);
  return {
    playerId: input.playerId,
    kind: 'ship',
    state: 'going',
    fromX: input.from.x,
    fromY: input.from.y,
    toX: input.to.x,
    toY: input.to.y,
    resource: 'food',
    nodeLevel: input.targetLevel,
    capacity: input.sent,
    amount: 0,
    troops: null,
    loot: input.net,
    ...withVia(input.via),
    departAt: input.now,
    arriveAt,
    gatherUntil: null,
    returnAt: null,
    nextEventAt: arriveAt,
  };
}

/** The caravan reaches the ally's castle and turns home: empty when the cargo was taken, with it when not. */
export function arriveWithShipment(march: March, delivered: boolean): March {
  const travel = march.arriveAt - march.departAt;
  return {
    ...march,
    state: 'returning',
    loot: delivered ? null : march.loot,
    returnAt: march.arriveAt + travel,
    nextEventAt: march.arriveAt + travel,
  };
}
