import { RESOURCE_IDS } from './balance/types.ts';
import type { Balance, ResourceId } from './balance/types.ts';
import { advance, buildingLevel } from './city.ts';
import type { CityState } from './city.ts';
import { utcDay } from './daily.ts';

/**
 * The market (Р-136): the player gives some of one resource and gets another for it, from the
 * market itself, not from other players. A unit of each resource is worth `market.value` (gold is
 * scarcer than food); the market keeps a share of every trade, and it gives in a day no more than
 * its level allows. A higher level keeps less and trades more. Pure rules.
 */

export type TradeBlock =
  /** Not two different resources, or not a whole positive amount. */
  | 'bad_trade'
  /** The city has no market yet. */
  | 'no_market'
  | 'resources'
  /** The trade is over what the market takes in a day. */
  | 'limit'
  /** So little that nothing would come of it. */
  | 'too_little';

export type TradeResult =
  | { ok: true; city: CityState; got: number }
  | { ok: false; reason: TradeBlock; city: CityState };

export interface MarketTerms {
  level: number;
  /** Share of the trade the market keeps, in percent. */
  feePct: number;
  /** How much may be given in a day, all resources together. */
  dailyLimit: number;
}

/** What the market of this city offers; null without a market. */
export function marketTerms(city: CityState, balance: Balance): MarketTerms | null {
  const level = buildingLevel(city, 'market');
  const row = level > 0 ? balance.buildings.market.levels[Math.min(level, balance.buildings.market.levels.length) - 1] : undefined;
  if (!row) return null;
  return { level, feePct: row.feePct ?? 0, dailyLimit: row.dailyLimit ?? 0 };
}

/** How much the player gave today. A new UTC day starts from nothing. */
export function givenToday(city: CityState, now: number): number {
  return city.market?.day === utcDay(now) ? city.market.given : 0;
}

/** How much more the player may give today. */
export function leftToday(city: CityState, balance: Balance, now: number): number {
  const terms = marketTerms(city, balance);
  return terms ? Math.max(0, terms.dailyLimit - givenToday(city, now)) : 0;
}

/** What `amount` of `give` brings in `get` at this fee: rounded down, the market never gives a fraction. */
export function quote(balance: Balance, feePct: number, give: ResourceId, get: ResourceId, amount: number): number {
  const worth = amount * balance.market.value[give] * (100 - feePct);
  // A small epsilon keeps exact products (e.g. 100 food → 35 gold) from losing a unit to float error.
  return Math.floor(worth / (balance.market.value[get] * 100) + 1e-9);
}

export function isResource(value: unknown): value is ResourceId {
  return typeof value === 'string' && (RESOURCE_IDS as readonly string[]).includes(value);
}

/** Gives `amount` of `give` to the market for `get`. The inputs come from the player: anything odd is refused. */
export function trade(city: CityState, balance: Balance, give: unknown, get: unknown, amount: unknown, now: number): TradeResult {
  const current = advance(city, balance, now);
  if (!isResource(give) || !isResource(get) || give === get) return { ok: false, reason: 'bad_trade', city: current };
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) return { ok: false, reason: 'bad_trade', city: current };
  const terms = marketTerms(current, balance);
  if (!terms) return { ok: false, reason: 'no_market', city: current };
  if (current.resources[give] < amount) return { ok: false, reason: 'resources', city: current };
  if (amount > leftToday(current, balance, now)) return { ok: false, reason: 'limit', city: current };
  const got = quote(balance, terms.feePct, give, get, amount);
  if (got < 1) return { ok: false, reason: 'too_little', city: current };
  const resources = { ...current.resources, [give]: current.resources[give] - amount, [get]: current.resources[get] + got };
  const today = current.market?.day === utcDay(now);
  const market = { day: utcDay(now), given: givenToday(current, now) + amount, ...(today && current.market?.sent ? { sent: current.market.sent } : {}) };
  return { ok: true, got, city: { ...current, resources, market } };
}
