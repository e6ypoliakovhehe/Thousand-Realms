import { RESOURCE_IDS, TRAINING_BUILDINGS } from './balance/types.ts';
import type { Balance, ItemBag, ItemDef, ResourceBag, ResourceId, SpeedupKind } from './balance/types.ts';
import { addBag, advance } from './city.ts';
import type { CityState } from './city.ts';
import { speedupOrder } from './crystals.ts';
import type { SpeedupTarget } from './crystals.ts';

/**
 * The inventory: items the city keeps until the player uses them (Р-113). A speedup takes minutes off
 * a running order, a pack of resources pours into the stores when opened. Items come only from the
 * game's rewards (the reward for coming, the day's chests, events, monsters, bosses, quests); crystals
 * buy none. They lie apart from the stores: a raid never takes them. Pure rules.
 */

export type SpeedupItem = { id: string; speedup: SpeedupKind; minutes: number };
export type PackItem = { id: string; resource: ResourceId; amount: number };

export function itemDef(balance: Balance, id: unknown): ItemDef | null {
  return typeof id === 'string' && Object.hasOwn(balance.items, id) ? balance.items[id]! : null;
}

export function isSpeedup(def: ItemDef): def is Extract<ItemDef, { speedup: SpeedupKind }> {
  return 'speedup' in def;
}

/** Speedups of the table, in its order. */
export function speedupItems(balance: Balance): SpeedupItem[] {
  return Object.entries(balance.items).flatMap(([id, def]) => (isSpeedup(def) ? [{ id, ...def }] : []));
}

/** Resource packs of the table, in its order. */
export function packItems(balance: Balance): PackItem[] {
  return Object.entries(balance.items).flatMap(([id, def]) => (isSpeedup(def) ? [] : [{ id, ...def }]));
}

/** How many of the item the city has. A broken count (hand-edited data) is none. */
export function itemCount(city: CityState, id: string): number {
  const count = city.items?.[id];
  return typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : 0;
}

/** The city with these items added. */
export function addItems(city: CityState, bag: ItemBag | undefined): CityState {
  if (!bag || Object.keys(bag).length === 0) return city;
  const items: ItemBag = { ...city.items };
  for (const [id, count] of Object.entries(bag)) if (count > 0) items[id] = itemCount(city, id) + count;
  return { ...city, items };
}

/** Two bags in one. */
export function mergeItems(a: ItemBag | undefined, b: ItemBag | undefined): ItemBag {
  const out: ItemBag = { ...a };
  for (const [id, count] of Object.entries(b ?? {})) out[id] = (out[id] ?? 0) + count;
  return out;
}

function takeItem(city: CityState, id: string, count: number): CityState {
  const left = itemCount(city, id) - count;
  const items: ItemBag = { ...city.items };
  if (left > 0) items[id] = left;
  else delete items[id];
  return { ...city, items };
}

/**
 * Resources as packs of the table: for each resource the biggest packs first, and one more of the
 * smallest when what is left comes to half of it. A reward of hours of production keeps its worth.
 */
export function packsFor(balance: Balance, bag: ResourceBag): ItemBag {
  const out: ItemBag = {};
  for (const resource of RESOURCE_IDS) {
    let left = Math.floor(bag[resource] ?? 0);
    const packs = packItems(balance)
      .filter((p) => p.resource === resource)
      .sort((a, b) => b.amount - a.amount);
    for (const pack of packs) {
      const count = Math.floor(left / pack.amount);
      if (count > 0) out[pack.id] = count;
      left -= count * pack.amount;
    }
    const smallest = packs[packs.length - 1];
    if (smallest && left * 2 >= smallest.amount) out[smallest.id] = (out[smallest.id] ?? 0) + 1;
  }
  return out;
}

/** Resources these packs hold. */
export function packsWorth(balance: Balance, bag: ItemBag): ResourceBag {
  const out: ResourceBag = {};
  for (const [id, count] of Object.entries(bag)) {
    const def = itemDef(balance, id);
    if (def && !isSpeedup(def)) out[def.resource] = (out[def.resource] ?? 0) + def.amount * count;
  }
  return out;
}

/** Whether a speedup of this kind shortens this order. Healing is sped up only by universal ones. */
export function speedupFits(kind: SpeedupKind, target: SpeedupTarget): boolean {
  if (kind === 'any') return true;
  if (kind === 'train') return (TRAINING_BUILDINGS as readonly string[]).includes(target);
  return kind === target;
}

export interface ItemUse {
  item: string;
  count: number;
}

export type UseSpeedupsBlock = 'bad_item' | 'no_item' | 'no_order' | 'wrong_order';

/**
 * Uses these speedups on the order behind the target: each takes its minutes off what is left.
 * Call on a city advanced to now. `uses` comes from a request: anything but a short list of known
 * items with whole positive counts is refused.
 */
export function useSpeedups(
  city: CityState,
  balance: Balance,
  target: SpeedupTarget,
  uses: unknown,
  now: number,
): { ok: true; city: CityState; minutes: number; finished: boolean; startedAt: number } | { ok: false; reason: UseSpeedupsBlock } {
  if (!Array.isArray(uses) || uses.length === 0 || uses.length > Object.keys(balance.items).length) return { ok: false, reason: 'bad_item' };
  const wanted = new Map<string, number>();
  let minutes = 0;
  for (const use of uses as unknown[]) {
    const { item, count } = (use ?? {}) as Partial<ItemUse>;
    const def = itemDef(balance, item);
    if (!def || !isSpeedup(def) || typeof count !== 'number' || !Number.isInteger(count) || count < 1) return { ok: false, reason: 'bad_item' };
    if (!speedupFits(def.speedup, target)) return { ok: false, reason: 'wrong_order' };
    wanted.set(item!, (wanted.get(item!) ?? 0) + count);
    minutes += def.minutes * count;
  }
  for (const [id, count] of wanted) if (itemCount(city, id) < count) return { ok: false, reason: 'no_item' };
  const order = speedupOrder(city, target);
  if (!order || order.finishAt <= now) return { ok: false, reason: 'no_order' };
  let next = city;
  for (const [id, count] of wanted) next = takeItem(next, id, count);
  const finishAt = Math.max(now, order.finishAt - minutes * 60_000);
  const sooner = { ...order, finishAt };
  if (target === 'build') next = { ...next, buildQueue: sooner as CityState['buildQueue'] };
  else if (target === 'research') next = { ...next, researchQueue: sooner as CityState['researchQueue'] };
  else if (target === 'heal') next = { ...next, healing: sooner as CityState['healing'] };
  else next = { ...next, training: { ...next.training, [target]: sooner } };
  return { ok: true, city: advance(next, balance, now), minutes, finished: finishAt <= now, startedAt: order.startedAt };
}

/**
 * Speedups of the city to take `leftMs` off an order of this target: the biggest that do not go past
 * the end first, then the smallest one that covers the rest, if the city has one; otherwise all the
 * small ones it has. When one item alone covers the whole order and wastes less, that one. Nothing
 * when the city has no speedup for this order.
 */
export function speedupPlan(city: CityState, balance: Balance, target: SpeedupTarget, leftMs: number): ItemUse[] {
  // Of equal length, the narrow kind goes first: universal speedups are kept for orders nothing else fits.
  const narrowFirst = (a: SpeedupItem, b: SpeedupItem): number => (a.speedup === 'any' ? 1 : 0) - (b.speedup === 'any' ? 1 : 0);
  const owned = speedupItems(balance)
    .filter((item) => speedupFits(item.speedup, target) && itemCount(city, item.id) > 0)
    .sort((a, b) => b.minutes - a.minutes || narrowFirst(a, b));
  const smallestFirst = [...owned].sort((a, b) => a.minutes - b.minutes || narrowFirst(a, b));
  const plan = new Map<string, number>();
  const have = new Map(owned.map((item) => [item.id, itemCount(city, item.id)]));
  const need = Math.ceil(leftMs / 60_000);
  let left = need;
  for (const item of owned) {
    if (left <= 0) break;
    const count = Math.min(have.get(item.id)!, Math.floor(left / item.minutes));
    if (count === 0) continue;
    plan.set(item.id, count);
    have.set(item.id, have.get(item.id)! - count);
    left -= count * item.minutes;
  }
  if (left > 0) {
    const cover = smallestFirst.find((item) => item.minutes >= left && have.get(item.id)! > 0);
    if (cover) {
      const waste = cover.minutes - left;
      const alone = smallestFirst.find((item) => item.minutes >= need);
      if (alone && alone.minutes - need < waste) return [{ item: alone.id, count: 1 }];
      plan.set(cover.id, (plan.get(cover.id) ?? 0) + 1);
    }
  }
  return [...plan].map(([item, count]) => ({ item, count }));
}

export type OpenPacksBlock = 'bad_item' | 'no_item';

/** Opens `count` packs of one kind into the stores; they may go past the storage cap, like any reward. */
export function openPacks(
  city: CityState,
  balance: Balance,
  id: unknown,
  count: unknown,
): { ok: true; city: CityState; got: ResourceBag } | { ok: false; reason: OpenPacksBlock } {
  const def = itemDef(balance, id);
  if (!def || isSpeedup(def) || typeof count !== 'number' || !Number.isInteger(count) || count < 1) return { ok: false, reason: 'bad_item' };
  if (itemCount(city, id as string) < count) return { ok: false, reason: 'no_item' };
  const got: ResourceBag = { [def.resource]: def.amount * count };
  const next = takeItem(city, id as string, count);
  return { ok: true, got, city: { ...next, resources: addBag(next.resources, got) } };
}

/** Items a destroyed monster camp of this level gives. */
export function monsterDrop(balance: Balance, level: number): ItemBag {
  let bag: ItemBag = {};
  for (const row of balance.monsters.drops) if (level >= row.fromLevel) bag = row.items;
  return bag;
}
