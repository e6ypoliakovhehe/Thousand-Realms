import type { Balance, ItemBag } from './balance/types.ts';
import { LEADER_RANK } from './alliance.ts';
import type { AllianceRank } from './alliance.ts';
import type { CityState } from './city.ts';
import { utcDay } from './daily.ts';
import type { FortType } from './forts.ts';
import { addItems } from './items.ts';

/**
 * Alliance points and the alliance shop (Р-143). The alliance earns points together: bosses it kills,
 * forts and gates it takes from their monsters, goals of events its members take. They go to its
 * treasury; the leader (R5) gives them out to the members, and each spends his own in the alliance
 * shop on items of the table, so many of each a day. Points a member got stay his when he leaves.
 * Pure rules; the server keeps the treasury.
 */

/** A gift of the leader is a whole number of points, no more than this at once. */
export const GIFT_MAX = 1_000_000;

export type ShopLot = Balance['alliance']['shop'][number];

/** Points a killed boss brings: so many for each of its trophies. */
export function bossPoints(balance: Balance, trophies: number): number {
  return Math.max(0, trophies) * balance.alliance.points.perTrophy;
}

/** Points a fort or a gate taken from its monsters brings. Taking it from another alliance brings none. */
export function fortPoints(balance: Balance, type: FortType): number {
  return balance.alliance.points.forts[type] ?? 0;
}

/** Points a goal of an event brings when a member takes it, by the goal's index. */
export function goalPoints(balance: Balance, index: number): number {
  const list = balance.alliance.points.eventGoals;
  return list.length === 0 ? 0 : (list[Math.min(index, list.length - 1)] ?? 0);
}

/** The player's own points. */
export function allyPoints(city: CityState): number {
  return city.allyPoints ?? 0;
}

export function addAllyPoints(city: CityState, amount: number): CityState {
  return { ...city, allyPoints: allyPoints(city) + amount };
}

/**
 * The helper's own reward for one help with an ally's order: points straight to him, not to the
 * treasury, up to the daily cap. The city is unchanged when the cap is reached.
 */
export function helpReward(city: CityState, balance: Balance, now: number): CityState {
  const { perHelp, helpDailyCap } = balance.alliance.points;
  const day = utcDay(now);
  const earned = city.allyHelp?.day === day ? city.allyHelp.points : 0;
  const gain = Math.min(perHelp, helpDailyCap - earned);
  if (gain <= 0) return city;
  return { ...city, allyPoints: allyPoints(city) + gain, allyHelp: { day, points: earned + gain } };
}

/** Points the player earned by helping today. */
export function helpPointsToday(city: CityState, now: number): number {
  return city.allyHelp?.day === utcDay(now) ? city.allyHelp.points : 0;
}

export type GiftBlock = 'no_rights' | 'bad_amount' | 'not_enough_points';

/**
 * May the member of this rank give `amount` points to each of `count` members out of a treasury
 * that holds `treasury`? Only the leader gives; a gift is whole and positive.
 */
export function giftBlock(rank: AllianceRank, treasury: number, amount: unknown, count: number): GiftBlock | null {
  if (rank !== LEADER_RANK) return 'no_rights';
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > GIFT_MAX || count < 1) return 'bad_amount';
  if (amount * count > treasury) return 'not_enough_points';
  return null;
}

export function shopLot(balance: Balance, item: unknown): ShopLot | null {
  return typeof item === 'string' ? (balance.alliance.shop.find((lot) => lot.item === item) ?? null) : null;
}

/** How many of the item the shop sold the player on the UTC day of `now`. */
export function boughtToday(city: CityState, item: string, now: number): number {
  return city.allyShop?.day === utcDay(now) ? (city.allyShop.bought[item] ?? 0) : 0;
}

export type BuyBlock = 'no_lot' | 'bad_count' | 'limit' | 'not_enough_points';

/** Buys `count` of the item for the player's own points. The items go to his inventory. */
export function buyShopLot(
  city: CityState,
  balance: Balance,
  item: unknown,
  count: unknown,
  now: number,
): { ok: true; city: CityState; items: ItemBag; price: number } | { ok: false; reason: BuyBlock } {
  const lot = shopLot(balance, item);
  if (!lot) return { ok: false, reason: 'no_lot' };
  const n = count === undefined ? 1 : count;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) return { ok: false, reason: 'bad_count' };
  const bought = boughtToday(city, lot.item, now);
  if (bought + n > lot.daily) return { ok: false, reason: 'limit' };
  const price = lot.price * n;
  if (allyPoints(city) < price) return { ok: false, reason: 'not_enough_points' };
  const day = utcDay(now);
  const before = city.allyShop?.day === day ? city.allyShop.bought : {};
  const items: ItemBag = { [lot.item]: n };
  const next = addItems({ ...city, allyPoints: allyPoints(city) - price, allyShop: { day, bought: { ...before, [lot.item]: bought + n } } }, items);
  return { ok: true, city: next, items, price };
}
