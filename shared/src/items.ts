import { RESOURCE_IDS, TRAINING_BUILDINGS } from './balance/types.ts';
import type { Balance, ItemBag, ItemDef, QueueKind, ResourceBag, ResourceId, SpeedupKind, TeleportKind } from './balance/types.ts';
import { BUILD_SLOTS, EXTRA_QUEUES, RESEARCH_SLOTS, addBag, advance, extraQueueUntil, itemQueueCount, itemQueueUntil } from './city.ts';
import type { BuildSlot, CityState, ResearchSlot } from './city.ts';
import { isSpeedupTarget, speedupOrder } from './crystals.ts';
import type { SpeedupTarget } from './crystals.ts';
import { shieldLeftMs } from './siege.ts';

/**
 * The inventory: items the city keeps until the player uses them (Р-113). A speedup takes minutes off
 * a running order, a pack of resources pours into the stores when opened; a boost (Р-119) puts up a
 * shield against attacks or against scouts, or opens one more build or research queue, for some hours;
 * a pack of crystals adds to the player's crystals; a teleport moves the castle (Р-145).
 * Items come only from the game's rewards (the reward for coming, the day's chests, events, monsters,
 * bosses, quests); crystals buy none. They lie apart from the stores: a raid never takes them. Pure rules.
 */

export type SpeedupItem = { id: string; speedup: SpeedupKind; minutes: number };
export type PackItem = { id: string; resource: ResourceId; amount: number };
export type BoostDef = Extract<ItemDef, { hours: number }>;
export type BoostItem = { id: string } & BoostDef;

/**
 * An order an item speedup can shorten: one the shop finishes for crystals, or one in an extra queue
 * (`build2`, `build3`, `research2`, `research3`), which only items speed up.
 */
export type ItemTarget = SpeedupTarget | ExtraTarget;
export type ExtraTarget = 'build2' | 'build3' | 'research2' | 'research3';

/** The field of the city behind each extra target. */
export const EXTRA_TARGETS: Record<ExtraTarget, BuildSlot | ResearchSlot> = {
  build2: 'buildQueue2',
  build3: 'buildQueue3',
  research2: 'researchQueue2',
  research3: 'researchQueue3',
};

function isExtraTarget(value: unknown): value is ExtraTarget {
  return typeof value === 'string' && Object.hasOwn(EXTRA_TARGETS, value);
}

export function isItemTarget(value: unknown): value is ItemTarget {
  return isExtraTarget(value) || isSpeedupTarget(value);
}

/** The running order behind the target, or null. */
function itemOrder(city: CityState, target: ItemTarget): { startedAt: number; finishAt: number } | null {
  if (isExtraTarget(target)) return city[EXTRA_TARGETS[target]] ?? null;
  return speedupOrder(city, target);
}

export function itemDef(balance: Balance, id: unknown): ItemDef | null {
  return typeof id === 'string' && Object.hasOwn(balance.items, id) ? balance.items[id]! : null;
}

export function isSpeedup(def: ItemDef): def is Extract<ItemDef, { speedup: SpeedupKind }> {
  return 'speedup' in def;
}

export function isPack(def: ItemDef): def is Extract<ItemDef, { resource: ResourceId }> {
  return 'resource' in def;
}

/** A pack of crystals: opened into the player's crystals, which the server keeps beside the city. */
export function isCrystalPack(def: ItemDef): def is Extract<ItemDef, { crystals: number }> {
  return 'crystals' in def;
}

/** Packs of crystals of the table, in its order. */
export function crystalItems(balance: Balance): { id: string; crystals: number }[] {
  return Object.entries(balance.items).flatMap(([id, def]) => (isCrystalPack(def) ? [{ id, ...def }] : []));
}

/** A shield or an extra queue: used whole, for its hours. */
export function isBoost(def: ItemDef): def is BoostDef {
  return 'shield' in def || 'queue' in def;
}

/** A teleport: moves the castle to a random free tile of its zone, or to one the player picks (Р-145). */
export function isTeleport(def: ItemDef): def is Extract<ItemDef, { teleport: TeleportKind }> {
  return 'teleport' in def;
}

/** Teleports of the table, in its order. */
export function teleportItems(balance: Balance): { id: string; teleport: TeleportKind }[] {
  return Object.entries(balance.items).flatMap(([id, def]) => (isTeleport(def) ? [{ id, ...def }] : []));
}

/** Speedups of the table, in its order. */
export function speedupItems(balance: Balance): SpeedupItem[] {
  return Object.entries(balance.items).flatMap(([id, def]) => (isSpeedup(def) ? [{ id, ...def }] : []));
}

/** Resource packs of the table, in its order. */
export function packItems(balance: Balance): PackItem[] {
  return Object.entries(balance.items).flatMap(([id, def]) => (isPack(def) ? [{ id, ...def }] : []));
}

/** Shields and extra queues of the table, in its order. */
export function boostItems(balance: Balance): BoostItem[] {
  return Object.entries(balance.items).flatMap(([id, def]) => (isBoost(def) ? [{ id, ...def }] : []));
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
    if (def && isPack(def)) out[def.resource] = (out[def.resource] ?? 0) + def.amount * count;
  }
  return out;
}

/** Whether a speedup of this kind shortens this order: a universal one any, the others their own kind. */
export function speedupFits(kind: SpeedupKind, target: ItemTarget): boolean {
  if (kind === 'any') return true;
  if (kind === 'train') return (TRAINING_BUILDINGS as readonly string[]).includes(target);
  if (kind === 'heal') return target === 'heal';
  if (kind === 'build') return target === 'build' || target === 'build2' || target === 'build3';
  return target === 'research' || target === 'research2' || target === 'research3';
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
  target: ItemTarget,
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
  const order = itemOrder(city, target);
  if (!order || order.finishAt <= now) return { ok: false, reason: 'no_order' };
  let next = city;
  for (const [id, count] of wanted) next = takeItem(next, id, count);
  const finishAt = Math.max(now, order.finishAt - minutes * 60_000);
  const sooner = { ...order, finishAt };
  if (target === 'build') next = { ...next, buildQueue: sooner as CityState['buildQueue'] };
  else if (target === 'research') next = { ...next, researchQueue: sooner as CityState['researchQueue'] };
  else if (isExtraTarget(target)) next = { ...next, [EXTRA_TARGETS[target]]: sooner };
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
export function speedupPlan(city: CityState, balance: Balance, target: ItemTarget, leftMs: number): ItemUse[] {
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
  if (!def || !isPack(def) || typeof count !== 'number' || !Number.isInteger(count) || count < 1) return { ok: false, reason: 'bad_item' };
  if (itemCount(city, id as string) < count) return { ok: false, reason: 'no_item' };
  const got: ResourceBag = { [def.resource]: def.amount * count };
  const next = takeItem(city, id as string, count);
  return { ok: true, got, city: { ...next, resources: addBag(next.resources, got) } };
}

export type UseBoostBlock = 'bad_item' | 'no_item' | 'queues_full';

/**
 * Uses one shield or extra queue. A shield's hours add to what is left of it, so two of them last twice
 * as long. A queue item opens one more queue of its kind: the second, or the third when the second is
 * open already; with both open, it adds its hours to the one that closes first. An attack shield also becomes a lasting one: the newcomer's shield it lengthens
 * no longer ends when the castle grows. Whether the castle may put up a shield against attacks right
 * now (no army on its way, none of its own out at war) is the server's to check: it sees the marches.
 * Call on a city advanced to now.
 */
export function useBoost(
  city: CityState,
  balance: Balance,
  id: unknown,
  now: number,
): { ok: true; city: CityState; def: BoostDef; until: number } | { ok: false; reason: UseBoostBlock } {
  const def = itemDef(balance, id);
  if (!def || !isBoost(def)) return { ok: false, reason: 'bad_item' };
  if (itemCount(city, id as string) < 1) return { ok: false, reason: 'no_item' };
  const next = takeItem(city, id as string, 1);
  const span = def.hours * 3_600_000;
  if ('shield' in def) {
    if (def.shield === 'attack') {
      const until = now + shieldLeftMs(city, balance, now) + span;
      const { shieldNewbie: _newbie, ...rest } = next;
      return { ok: true, def, until, city: { ...rest, shieldUntil: until } };
    }
    const until = Math.max(now, city.scoutShieldUntil ?? 0) + span;
    return { ok: true, def, until, city: { ...next, scoutShieldUntil: until } };
  }
  const slots = def.queue === 'build' ? BUILD_SLOTS : RESEARCH_SLOTS;
  // VIP's queues come first (Р-121): items open the ones after them.
  const count = itemQueueCount(city, balance, def.queue);
  if (count === 0) return { ok: false, reason: 'queues_full' };
  const vip = EXTRA_QUEUES - count;
  const untilOf = (j: number): number | null => itemQueueUntil(city, balance, def.queue, j, now);
  const indexes = Array.from({ length: count }, (_, j) => j);
  // A closed queue with nothing left in it first, then any closed one, else the one that closes first.
  const index =
    indexes.find((j) => untilOf(j) === null && !city[slots[vip + j + 1]!]) ??
    indexes.find((j) => untilOf(j) === null) ??
    indexes.reduce((a, b) => (untilOf(b)! < untilOf(a)! ? b : a));
  const list = indexes.map((j) => untilOf(j) ?? 0);
  const until = Math.max(now, list[index]!) + span;
  list[index] = until;
  return { ok: true, def, until, city: { ...next, extraQueues: { ...city.extraQueues, [def.queue]: list } } };
}

/** Until when each extra queue of this kind is open (`FOREVER` for VIP's), or null for a closed one: [second, third]. */
export function extraQueuesUntil(city: CityState, balance: Balance, kind: QueueKind, now: number): (number | null)[] {
  return Array.from({ length: EXTRA_QUEUES }, (_, i) => extraQueueUntil(city, balance, kind, i, now));
}

/**
 * Opens `count` packs of crystals of one kind: the items leave the city, and the caller credits the
 * crystals in the same step (they live beside the city, in the ledger).
 */
export function openCrystals(
  city: CityState,
  balance: Balance,
  id: unknown,
  count: unknown,
): { ok: true; city: CityState; crystals: number } | { ok: false; reason: OpenPacksBlock } {
  const def = itemDef(balance, id);
  if (!def || !isCrystalPack(def) || typeof count !== 'number' || !Number.isInteger(count) || count < 1) return { ok: false, reason: 'bad_item' };
  if (itemCount(city, id as string) < count) return { ok: false, reason: 'no_item' };
  // A count only the owner's grant could reach must not overflow the crystals.
  if (!Number.isSafeInteger(def.crystals * count)) return { ok: false, reason: 'bad_item' };
  return { ok: true, crystals: def.crystals * count, city: takeItem(city, id as string, count) };
}

export type UseTeleportBlock = 'bad_item' | 'no_item';

/**
 * Takes one teleport of the kind out of the inventory. Where the castle may go, and whether it may
 * move now, is the server's to check (`teleport.ts` and the marches); it moves the castle in the same step.
 */
export function useTeleport(
  city: CityState,
  balance: Balance,
  id: unknown,
): { ok: true; city: CityState; kind: TeleportKind } | { ok: false; reason: UseTeleportBlock } {
  const def = itemDef(balance, id);
  if (!def || !isTeleport(def)) return { ok: false, reason: 'bad_item' };
  if (itemCount(city, id as string) < 1) return { ok: false, reason: 'no_item' };
  return { ok: true, kind: def.teleport, city: takeItem(city, id as string, 1) };
}

/** Items a destroyed monster camp of this level gives. */
export function monsterDrop(balance: Balance, level: number): ItemBag {
  let bag: ItemBag = {};
  for (const row of balance.monsters.drops) if (level >= row.fromLevel) bag = row.items;
  return bag;
}
