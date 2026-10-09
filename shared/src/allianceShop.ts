import type { AllianceShopLot, Balance, ItemBag, ResourceBag } from './balance/types.ts';
import { LEADER_RANK } from './alliance.ts';
import type { AllianceRank } from './alliance.ts';
import { addBag } from './city.ts';
import type { CityState } from './city.ts';
import { productionReward, utcDay, utcWeek } from './daily.ts';
import type { FortType } from './forts.ts';
import { addItems } from './items.ts';

/**
 * Alliance points and the alliance shop (Р-143, Р-153). The alliance earns points together: bosses
 * it kills, forts and gates it takes from their monsters, goals of events its members take. They go
 * to its treasury; the leader (R5) gives them out to the members, and each spends his own in the
 * alliance shop: items of the table into the inventory, or hours of his own production straight
 * into the city, so many of each lot a day or a week. Points a member got stay his when he leaves.
 * Pure rules; the server keeps the treasury.
 */

/** A gift of the leader is a whole number of points, no more than this at once. */
export const GIFT_MAX = 1_000_000;

export type ShopLot = AllianceShopLot;

/** What the client names when it buys: the item's id, or `food_2h` for two hours of food. */
export function lotId(lot: ShopLot): string {
  return lot.item ?? `${lot.resource}_${lot.hours}h`;
}

/** How many of the lot one player may buy in its period. */
export function lotLimit(lot: ShopLot): number {
  return lot.weekly ?? lot.daily ?? 0;
}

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

export function shopLot(balance: Balance, id: unknown): ShopLot | null {
  return typeof id === 'string' ? (balance.alliance.shop.find((lot) => lotId(lot) === id) ?? null) : null;
}

/** How many of the lot the shop sold the player in its current period: the UTC day of `now`, or its week from Monday. */
export function boughtOf(city: CityState, lot: ShopLot, now: number): number {
  const id = lotId(lot);
  if (lot.weekly !== undefined) return city.allyShopWeek?.week === utcWeek(now) ? (city.allyShopWeek.bought[id] ?? 0) : 0;
  return city.allyShop?.day === utcDay(now) ? (city.allyShop.bought[id] ?? 0) : 0;
}

export type BuyBlock = 'no_lot' | 'bad_count' | 'limit' | 'not_enough_points';

/**
 * Buys `count` of the lot `id` for the player's own points. An item goes to his inventory; a resource
 * lot adds `hours` of the city's own production (as the day's chests count it) to the city at once.
 */
export function buyShopLot(
  city: CityState,
  balance: Balance,
  id: unknown,
  count: unknown,
  now: number,
): { ok: true; city: CityState; items: ItemBag; reward: ResourceBag; price: number } | { ok: false; reason: BuyBlock } {
  const lot = shopLot(balance, id);
  if (!lot) return { ok: false, reason: 'no_lot' };
  const n = count === undefined ? 1 : count;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) return { ok: false, reason: 'bad_count' };
  const bought = boughtOf(city, lot, now);
  if (bought + n > lotLimit(lot)) return { ok: false, reason: 'limit' };
  const price = lot.price * n;
  if (allyPoints(city) < price) return { ok: false, reason: 'not_enough_points' };
  const key = lotId(lot);
  let next: CityState = { ...city, allyPoints: allyPoints(city) - price };
  if (lot.weekly !== undefined) {
    const week = utcWeek(now);
    const before = city.allyShopWeek?.week === week ? city.allyShopWeek.bought : {};
    next = { ...next, allyShopWeek: { week, bought: { ...before, [key]: bought + n } } };
  } else {
    const day = utcDay(now);
    const before = city.allyShop?.day === day ? city.allyShop.bought : {};
    next = { ...next, allyShop: { day, bought: { ...before, [key]: bought + n } } };
  }
  if (lot.item !== undefined) {
    const items: ItemBag = { [lot.item]: n };
    return { ok: true, city: addItems(next, items), items, reward: {}, price };
  }
  const reward: ResourceBag = { [lot.resource]: productionReward(city, balance, lot.hours * n)[lot.resource] ?? 0 };
  return { ok: true, city: { ...next, resources: addBag(next.resources, reward) }, items: {}, reward, price };
}
