import { TRAINING_BUILDINGS } from './balance/types.ts';
import type { Balance, TrainingBuilding } from './balance/types.ts';
import { advance } from './city.ts';
import type { CityState } from './city.ts';
import { shieldLeftMs } from './siege.ts';
import { vipFreeSpeedupMs } from './vip.ts';

/**
 * What crystals buy: time and safety, never soldiers or resources (design: crystals).
 * Pure rules: the price and the new city. The server takes the crystals and saves both together.
 */

/** An order the shop can finish at once: the build, the research, the healing, or training in one building. */
export type SpeedupTarget = 'build' | 'research' | 'heal' | TrainingBuilding;

export const SPEEDUP_TARGETS: readonly SpeedupTarget[] = ['build', 'research', 'heal', ...TRAINING_BUILDINGS];

export function isSpeedupTarget(value: unknown): value is SpeedupTarget {
  return typeof value === 'string' && (SPEEDUP_TARGETS as readonly string[]).includes(value);
}

/** The running order behind the target, or null. */
export function speedupOrder(city: CityState, target: SpeedupTarget): { startedAt: number; finishAt: number } | null {
  if (target === 'build') return city.buildQueue ?? null;
  if (target === 'research') return city.researchQueue ?? null;
  if (target === 'heal') return city.healing ?? null;
  return city.training?.[target] ?? null;
}

/** Crystals that finish an order with this much time left: a price per started minute, never below the minimum. */
export function speedupPrice(balance: Balance, leftMs: number): number {
  if (!(leftMs > 0)) return 0;
  const { speedupPerMinute, speedupMin } = balance.crystals;
  return Math.max(speedupMin, Math.ceil(Math.ceil(leftMs / 60_000) * speedupPerMinute));
}

/**
 * What this city pays to finish this order now. VIP finishes a build or a research with little
 * time left for nothing; training and healing always cost: crystals never buy soldiers.
 */
export function orderSpeedupPrice(city: CityState, balance: Balance, target: SpeedupTarget, leftMs: number): number {
  if ((target === 'build' || target === 'research') && leftMs <= vipFreeSpeedupMs(city, balance)) return 0;
  return speedupPrice(balance, leftMs);
}

export type SpeedupBlock = 'no_order';

/**
 * Finishes the order now. Call on a city advanced to now: an order that is already due is gone from it.
 * The price is what the order costs at this moment; the caller takes it.
 */
export function speedUp(
  city: CityState,
  balance: Balance,
  target: SpeedupTarget,
  now: number,
): { ok: true; city: CityState; price: number; startedAt: number } | { ok: false; reason: SpeedupBlock } {
  const order = speedupOrder(city, target);
  if (!order || order.finishAt <= now) return { ok: false, reason: 'no_order' };
  const price = orderSpeedupPrice(city, balance, target, order.finishAt - now);
  const done = { ...order, finishAt: now };
  let next: CityState;
  if (target === 'build') next = { ...city, buildQueue: done as CityState['buildQueue'] };
  else if (target === 'research') next = { ...city, researchQueue: done as CityState['researchQueue'] };
  else if (target === 'heal') next = { ...city, healing: done as CityState['healing'] };
  else next = { ...city, training: { ...city.training, [target]: done } };
  return { ok: true, city: advance(next, balance, now), price, startedAt: order.startedAt };
}

export type ShieldBlock = 'bad_offer' | 'shield_longer';

/**
 * Puts up a bought shield. It replaces a shorter one, the newcomer's included, and unlike the
 * newcomer's it does not end when the castle grows. Whether the castle may be shielded right now
 * (no army on its way, none of its own out to attack) is the server's to check: it sees the marches.
 */
export function buyShield(
  city: CityState,
  balance: Balance,
  offer: number,
  now: number,
): { ok: true; city: CityState; price: number; until: number } | { ok: false; reason: ShieldBlock } {
  const shield = Number.isInteger(offer) ? balance.crystals.shields[offer] : undefined;
  if (!shield) return { ok: false, reason: 'bad_offer' };
  const span = shield.hours * 3_600_000;
  if (shieldLeftMs(city, balance, now) >= span) return { ok: false, reason: 'shield_longer' };
  const { shieldNewbie: _newbie, ...rest } = city;
  const until = now + span;
  return { ok: true, city: { ...rest, shieldUntil: until }, price: shield.price, until };
}

/** Of `spent` crystals, those that go to the reward fund; the rest burn. */
export function fundShare(balance: Balance, spent: number): number {
  return Math.floor((spent * balance.crystals.fundSharePct) / 100);
}

/**
 * Puts an item the shop sells (Р-145) into the inventory: one teleport. The caller takes the price.
 * `offer` is the index of the shop's list.
 */
export function buyItem(
  city: CityState,
  balance: Balance,
  offer: number,
): { ok: true; city: CityState; price: number; item: string } | { ok: false; reason: 'bad_offer' } {
  const lot = Number.isInteger(offer) ? balance.crystals.items[offer] : undefined;
  if (!lot) return { ok: false, reason: 'bad_offer' };
  const have = city.items?.[lot.item];
  const count = typeof have === 'number' && Number.isInteger(have) && have > 0 ? have : 0;
  return { ok: true, city: { ...city, items: { ...city.items, [lot.item]: count + 1 } }, price: lot.price, item: lot.item };
}
