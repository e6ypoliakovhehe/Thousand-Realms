import type { Balance, VipLevelDef } from './balance/types.ts';
import type { CityState } from './city.ts';

/**
 * VIP status. Points are only bought for crystals in the shop (Р-118, Р-120); spending crystals on
 * anything else and the reward for coming to the game bring none. Only a refunded payment takes back
 * the points its crystals bought. The level is the highest row of the table the points reach,
 * 0 below the first. A level's bonuses replace the lower level's, they do not add up.
 * The bonuses themselves are read through bonus.ts, like every other bonus of a city.
 */

export function vipPoints(city: CityState): number {
  const points = city.vipPoints;
  return typeof points === 'number' && Number.isFinite(points) && points > 0 ? Math.floor(points) : 0;
}

/** VIP level of the city: 0 without VIP, up to the number of rows in the table. */
export function vipLevel(city: CityState, balance: Balance): number {
  const points = vipPoints(city);
  let level = 0;
  balance.vip.levels.forEach((row, i) => {
    if (points >= row.points) level = i + 1;
  });
  return level;
}

/** The row of the city's VIP level, or null without VIP. */
export function vipRow(city: CityState, balance: Balance): VipLevelDef | null {
  const level = vipLevel(city, balance);
  return level > 0 ? balance.vip.levels[level - 1]! : null;
}

/** Points still missing for the next level, or null at the top. */
export function vipPointsToNext(city: CityState, balance: Balance): number | null {
  const next = balance.vip.levels[vipLevel(city, balance)];
  return next ? next.points - vipPoints(city) : null;
}

/** The city with more VIP points. Whole points only; nothing to add gives the same city back. */
export function addVipPoints(city: CityState, points: number): CityState {
  const add = Number.isFinite(points) ? Math.floor(points) : 0;
  return add > 0 ? { ...city, vipPoints: vipPoints(city) + add } : city;
}

/**
 * The city with fewer VIP points, never below zero: only for points that should never have been
 * given, like those for crystals of a payment refunded later. The level follows the points down.
 */
export function removeVipPoints(city: CityState, points: number): CityState {
  const take = Number.isFinite(points) ? Math.floor(points) : 0;
  return take > 0 ? { ...city, vipPoints: Math.max(0, vipPoints(city) - take) } : city;
}

/** VIP points these crystals buy, or, the other way round, those to take back when they are refunded. */
export function vipPointsForCrystals(balance: Balance, crystals: number): number {
  return crystals > 0 ? Math.floor(crystals * balance.vip.pointsPerCrystal) : 0;
}

/** Crystals the shop asks for this many VIP points. */
export function vipOfferPrice(balance: Balance, points: number): number {
  return Math.ceil(points / balance.vip.pointsPerCrystal);
}

export type VipBuyBlock = 'bad_offer' | 'top_level';

/** Adds the VIP points of the shop's offer at index `offer`; at the top level they would buy nothing. The caller takes the crystals. */
export function buyVipPoints(
  city: CityState,
  balance: Balance,
  offer: number,
): { ok: true; city: CityState; points: number; price: number } | { ok: false; reason: VipBuyBlock } {
  const points = Number.isInteger(offer) ? balance.vip.offers[offer] : undefined;
  if (points === undefined) return { ok: false, reason: 'bad_offer' };
  if (vipPointsToNext(city, balance) === null) return { ok: false, reason: 'top_level' };
  return { ok: true, city: addVipPoints(city, points), points, price: vipOfferPrice(balance, points) };
}

/** Extra queues of this kind the city's VIP level keeps open for good (Р-121). */
export function vipExtraQueues(city: CityState, balance: Balance, kind: 'build' | 'research'): number {
  const row = vipRow(city, balance);
  return (kind === 'build' ? row?.extraBuildQueues : row?.extraResearchQueues) ?? 0;
}

/** A build or research order with this little time left is finished for free. */
export function vipFreeSpeedupMs(city: CityState, balance: Balance): number {
  return (vipRow(city, balance)?.freeSpeedupMin ?? 0) * 60_000;
}
