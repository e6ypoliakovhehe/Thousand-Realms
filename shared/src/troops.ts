import { RESOURCE_IDS, TROOP_IDS } from './balance/types.ts';
import type { Balance, ResearchId, ResourceBag, TrainingBuilding, TroopBag, TroopId } from './balance/types.ts';
import { allianceMarchBonus, marchSizeBonus, tierOpen, tierResearch, trainSpeedBonus } from './bonus.ts';
import { advance, buildingLevel, castleLevel } from './city.ts';
import type { CityState, TrainOrder } from './city.ts';
import { vipRow } from './vip.ts';

/**
 * Troops: training in the barracks, the range and the stable, and the army as a whole.
 * Every training building has its own queue of one order; a finished order is applied by
 * `advance` in city.ts, in time order with the other queues.
 */

function byLevel(table: number[], level: number): number {
  const index = Math.min(Math.max(level, 1), table.length) - 1;
  return table[index] ?? 0;
}

export function troopCount(bag: TroopBag | undefined, id: TroopId): number {
  return bag?.[id] ?? 0;
}

/** Number of soldiers in a bag. */
export function armySize(bag: TroopBag | undefined): number {
  let total = 0;
  for (const id of TROOP_IDS) total += troopCount(bag, id);
  return total;
}

/** Rough strength of one fighter: the same formula for soldiers and monsters, its weights in the tables. */
export function fighterPower(balance: Balance, attack: number, defense: number, health: number): number {
  const { healthWeight, perPoint } = balance.power.fighter;
  return (attack + defense + health * healthWeight) / perPoint;
}

/** The "power" number shown for an army. */
export function armyPower(balance: Balance, bag: TroopBag | undefined): number {
  let total = 0;
  for (const id of TROOP_IDS) {
    const def = balance.troops[id];
    total += troopCount(bag, id) * fighterPower(balance, def.attack, def.defense, def.health);
  }
  return Math.round(total);
}

/** The largest batch one order may hold in this city. Zero without the building. */
export function maxBatch(city: CityState, balance: Balance, building: TrainingBuilding): number {
  const level = buildingLevel(city, building);
  return level < 1 ? 0 : byLevel(balance.army.batchByBuildingLevel, level);
}

/** How many armies the city may have out at once: the castle decides, VIP adds (Р-123). */
export function armyMarchSlots(balance: Balance, city: CityState): number {
  return byLevel(balance.army.marchSlotsByCastleLevel, castleLevel(city)) + (vipRow(city, balance)?.extraMarches ?? 0);
}

/**
 * How many soldiers one march takes: the castle decides, the centre of the player's alliance adds
 * to it. `centerLevel` is that centre's level, 0 for a player without an alliance.
 */
export function armyMarchSize(balance: Balance, castle: number, centerLevel = 0, researchBonus = 0): number {
  // Whole percent in whole numbers: 1.15 × 100 is not quite 115 in floating point.
  const pct = Math.round((allianceMarchBonus(balance, centerLevel) + researchBonus) * 100);
  return Math.floor((byLevel(balance.army.marchSizeByCastleLevel, castle) * (100 + pct)) / 100);
}

/** How many soldiers one march of this city takes: its castle, its research and the centre of its alliance. */
export function marchSizeOf(city: CityState, balance: Balance, centerLevel = 0): number {
  return armyMarchSize(balance, castleLevel(city), centerLevel, marchSizeBonus(city, balance));
}

/** Training time of a batch: the table's time, shortened by the research of drill. */
export function trainTimeSec(city: CityState, balance: Balance, troop: TroopId, count: number): number {
  return Math.ceil((balance.troops[troop].trainSec * count) / (1 + trainSpeedBonus(city, balance)));
}

export function trainCost(balance: Balance, troop: TroopId, count: number): ResourceBag {
  const cost: ResourceBag = {};
  for (const res of RESOURCE_IDS) {
    const each = balance.troops[troop].cost[res] ?? 0;
    if (each > 0) cost[res] = each * count;
  }
  return cost;
}

export type TrainBlock = 'no_building' | 'building_level' | 'research' | 'queue_busy' | 'bad_count' | 'batch_size' | 'resources';

export type TrainCheck =
  | { ok: true; cost: ResourceBag; timeSec: number }
  | { ok: false; reason: TrainBlock; needLevel?: number; maxCount?: number; needResearch?: ResearchId };

/** Can this batch be put into training right now? Call on a city already advanced to now. */
export function checkTrain(city: CityState, balance: Balance, troop: TroopId, count: number): TrainCheck {
  const def = balance.troops[troop];
  const level = buildingLevel(city, def.building);
  if (level < 1) return { ok: false, reason: 'no_building' };
  if (level < def.buildingLevel) return { ok: false, reason: 'building_level', needLevel: def.buildingLevel };
  if (!tierOpen(city, balance, def.tier)) return { ok: false, reason: 'research', needResearch: tierResearch(balance, def.tier) ?? undefined };
  if (city.training?.[def.building]) return { ok: false, reason: 'queue_busy' };
  if (!Number.isInteger(count) || count < 1) return { ok: false, reason: 'bad_count' };
  const maxCount = maxBatch(city, balance, def.building);
  if (count > maxCount) return { ok: false, reason: 'batch_size', maxCount };
  const cost = trainCost(balance, troop, count);
  for (const res of RESOURCE_IDS) {
    if (city.resources[res] < (cost[res] ?? 0)) return { ok: false, reason: 'resources' };
  }
  return { ok: true, cost, timeSec: trainTimeSec(city, balance, troop, count) };
}

/** The largest batch the city can both fit into one order and pay for. */
export function affordableBatch(city: CityState, balance: Balance, troop: TroopId): number {
  const def = balance.troops[troop];
  let count = maxBatch(city, balance, def.building);
  for (const res of RESOURCE_IDS) {
    const each = def.cost[res] ?? 0;
    if (each > 0) count = Math.min(count, Math.floor(city.resources[res] / each));
  }
  return Math.max(0, count);
}

export type StartTrainingResult =
  | { ok: true; city: CityState; order: TrainOrder }
  | { ok: false; reason: TrainBlock; city: CityState };

/** Advances the city to `now`, then pays for the batch and puts it into the building's queue. */
export function startTraining(
  city: CityState,
  balance: Balance,
  troop: TroopId,
  count: number,
  now: number,
): StartTrainingResult {
  const current = advance(city, balance, now);
  const check = checkTrain(current, balance, troop, count);
  if (!check.ok) return { ok: false, reason: check.reason, city: current };

  // A timestamp older than the city's own clock must not shorten the training.
  const startedAt = Math.max(now, current.resourcesAt);
  const resources = { ...current.resources };
  for (const res of RESOURCE_IDS) resources[res] -= check.cost[res] ?? 0;
  const order: TrainOrder = { troop, count, startedAt, finishAt: startedAt + check.timeSec * 1000 };
  const building = balance.troops[troop].building;
  return { ok: true, order, city: { ...current, resources, training: { ...current.training, [building]: order } } };
}

/**
 * The army a city sends on a march when the player does not pick soldiers one by one:
 * the strongest soldiers first, up to the march size of the castle.
 */
export function pickArmy(city: CityState, balance: Balance, centerLevel = 0): TroopBag {
  let room = marchSizeOf(city, balance, centerLevel);
  const strongestFirst = [...TROOP_IDS].sort((a, b) => {
    const pa = fighterPower(balance, balance.troops[a].attack, balance.troops[a].defense, balance.troops[a].health);
    const pb = fighterPower(balance, balance.troops[b].attack, balance.troops[b].defense, balance.troops[b].health);
    return pb - pa || TROOP_IDS.indexOf(a) - TROOP_IDS.indexOf(b);
  });
  const army: TroopBag = {};
  for (const id of strongestFirst) {
    const take = Math.min(room, troopCount(city.troops, id));
    if (take > 0) {
      army[id] = take;
      room -= take;
    }
  }
  return army;
}

/**
 * Reads an army the client asks to send. Only known troops with whole, non-negative counts are
 * an army; anything else is null. Troops with a zero count are dropped.
 */
export function parseArmy(value: unknown): TroopBag | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const army: TroopBag = {};
  for (const [key, count] of Object.entries(value)) {
    if (!(TROOP_IDS as readonly string[]).includes(key)) return null;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return null;
    if (count > 0) army[key as TroopId] = count;
  }
  return army;
}

/**
 * Fits the army the player picked to what is really there: no more of a troop than the castle
 * has, no more soldiers in total than the march holds. The strongest are kept first.
 */
export function clampArmy(balance: Balance, wanted: TroopBag, available: TroopBag | undefined, marchSize: number): TroopBag {
  let room = Math.max(0, marchSize);
  const strongestFirst = [...TROOP_IDS].sort((a, b) => {
    const pa = fighterPower(balance, balance.troops[a].attack, balance.troops[a].defense, balance.troops[a].health);
    const pb = fighterPower(balance, balance.troops[b].attack, balance.troops[b].defense, balance.troops[b].health);
    return pb - pa || TROOP_IDS.indexOf(a) - TROOP_IDS.indexOf(b);
  });
  const army: TroopBag = {};
  for (const id of strongestFirst) {
    const take = Math.min(room, troopCount(wanted, id), troopCount(available, id));
    if (take > 0) {
      army[id] = take;
      room -= take;
    }
  }
  return army;
}

/** Removes the soldiers of `army` from the city. Null if the city does not have them. */
export function takeTroops(troops: TroopBag | undefined, army: TroopBag): TroopBag | null {
  const left: TroopBag = { ...troops };
  for (const id of TROOP_IDS) {
    const need = troopCount(army, id);
    if (need === 0) continue;
    const have = troopCount(left, id);
    if (!Number.isInteger(need) || need < 0 || have < need) return null;
    if (have === need) delete left[id];
    else left[id] = have - need;
  }
  return left;
}

export function addTroops(troops: TroopBag | undefined, army: TroopBag): TroopBag {
  const sum: TroopBag = { ...troops };
  for (const id of TROOP_IDS) {
    const add = troopCount(army, id);
    if (add > 0) sum[id] = troopCount(sum, id) + add;
  }
  return sum;
}
