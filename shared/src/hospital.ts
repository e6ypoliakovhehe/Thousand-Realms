import { RESOURCE_IDS, TROOP_IDS } from './balance/types.ts';
import type { Balance, ResourceBag, TroopBag } from './balance/types.ts';
import { hospitalBonus } from './bonus.ts';
import { advance, buildingLevel } from './city.ts';
import type { CityState, HealOrder } from './city.ts';
import { armySize, troopCount } from './troops.ts';

/**
 * The hospital: part of the soldiers lost in a battle are wounded, not killed, as long as the
 * hospital has room for them. Healing costs a share of the training price and time and returns
 * them to the army. A finished healing is applied by `advance` in city.ts.
 */

/** How many wounded the hospital holds: its level and the research of field medics. Zero without the building. */
export function hospitalCapacity(city: CityState, balance: Balance): number {
  const level = buildingLevel(city, 'hospital');
  if (level < 1) return 0;
  const table = balance.hospital.capacityByLevel;
  // Whole percent in whole numbers, as for the march size.
  const pct = Math.round(hospitalBonus(city, balance) * 100);
  return Math.floor(((table[Math.min(level, table.length) - 1] ?? 0) * (100 + pct)) / 100);
}

/** Beds taken: the wounded who wait and those being healed. */
export function hospitalOccupied(city: CityState): number {
  return armySize(city.wounded) + armySize(city.healing?.troops);
}

export function hospitalFree(city: CityState, balance: Balance): number {
  return Math.max(0, hospitalCapacity(city, balance) - hospitalOccupied(city));
}

/**
 * Splits the soldiers lost in a battle into wounded and dead. The given share of all the lost
 * (the hospital table's one unless the caller says otherwise),
 * rounded to the nearest soldier and cut to the free beds, is wounded. The beds are handed out
 * in proportion to each troop's losses; a leftover bed goes to the troop with the largest
 * claim, the better troop first on a tie.
 */
export function splitLosses(
  balance: Balance,
  lost: TroopBag,
  freeBeds: number,
  woundedPct: number = balance.hospital.woundedPct,
): { wounded: TroopBag; dead: TroopBag } {
  const ids = TROOP_IDS.filter((id) => troopCount(lost, id) > 0);
  const total = armySize(lost);
  const beds = Math.max(0, Math.floor(freeBeds));
  const quota = Math.min(beds, total, Math.round((total * woundedPct) / 100));

  const saved = new Map<(typeof TROOP_IDS)[number], number>();
  let given = 0;
  for (const id of ids) {
    const whole = Math.floor((quota * troopCount(lost, id)) / total);
    saved.set(id, whole);
    given += whole;
  }
  // Largest remainder first; the remainder is compared as an integer, so no float decides a soldier's fate.
  const byClaim = [...ids].sort(
    (a, b) =>
      ((quota * troopCount(lost, b)) % total) - ((quota * troopCount(lost, a)) % total) ||
      balance.troops[b].tier - balance.troops[a].tier ||
      TROOP_IDS.indexOf(a) - TROOP_IDS.indexOf(b),
  );
  for (const id of byClaim) {
    if (given >= quota) break;
    if (saved.get(id)! < troopCount(lost, id)) {
      saved.set(id, saved.get(id)! + 1);
      given++;
    }
  }

  const wounded: TroopBag = {};
  const dead: TroopBag = {};
  for (const id of ids) {
    const count = troopCount(lost, id);
    const safe = saved.get(id) ?? 0;
    if (safe > 0) wounded[id] = safe;
    if (count - safe > 0) dead[id] = count - safe;
  }
  return { wounded, dead };
}

/** Puts wounded soldiers into the hospital. The caller has already made sure there is room. */
export function admitWounded(city: CityState, wounded: TroopBag): CityState {
  if (armySize(wounded) === 0) return city;
  const next: TroopBag = { ...city.wounded };
  for (const id of TROOP_IDS) {
    const count = troopCount(wounded, id);
    if (count > 0) next[id] = troopCount(next, id) + count;
  }
  return { ...city, wounded: next };
}

export function healCost(balance: Balance, wounded: TroopBag): ResourceBag {
  const cost: ResourceBag = {};
  for (const res of RESOURCE_IDS) {
    let total = 0;
    for (const id of TROOP_IDS) total += (balance.troops[id].cost[res] ?? 0) * troopCount(wounded, id);
    const amount = Math.ceil((total * balance.hospital.healCostPct) / 100);
    if (amount > 0) cost[res] = amount;
  }
  return cost;
}

export function healTimeSec(balance: Balance, wounded: TroopBag): number {
  let total = 0;
  for (const id of TROOP_IDS) total += balance.troops[id].trainSec * troopCount(wounded, id);
  return Math.max(1, Math.ceil((total * balance.hospital.healTimePct) / 100));
}

export type HealBlock = 'no_wounded' | 'queue_busy' | 'resources';

export type HealCheck = { ok: true; cost: ResourceBag; timeSec: number } | { ok: false; reason: HealBlock };

/** Can all the waiting wounded be put into healing right now? Call on a city already advanced to now. */
export function checkHeal(city: CityState, balance: Balance): HealCheck {
  if (city.healing) return { ok: false, reason: 'queue_busy' };
  const wounded = city.wounded ?? {};
  if (armySize(wounded) === 0) return { ok: false, reason: 'no_wounded' };
  const cost = healCost(balance, wounded);
  for (const res of RESOURCE_IDS) {
    if (city.resources[res] < (cost[res] ?? 0)) return { ok: false, reason: 'resources' };
  }
  return { ok: true, cost, timeSec: healTimeSec(balance, wounded) };
}

export type StartHealingResult =
  | { ok: true; city: CityState; order: HealOrder }
  | { ok: false; reason: HealBlock; city: CityState };

/** Advances the city to `now`, then pays for the healing of every waiting wounded soldier and starts it. */
export function startHealing(city: CityState, balance: Balance, now: number): StartHealingResult {
  const current = advance(city, balance, now);
  const check = checkHeal(current, balance);
  if (!check.ok) return { ok: false, reason: check.reason, city: current };

  const startedAt = Math.max(now, current.resourcesAt);
  const resources = { ...current.resources };
  for (const res of RESOURCE_IDS) resources[res] -= check.cost[res] ?? 0;
  const order: HealOrder = { troops: current.wounded ?? {}, startedAt, finishAt: startedAt + check.timeSec * 1000 };
  return { ok: true, order, city: { ...current, resources, wounded: {}, healing: order, healsStarted: (current.healsStarted ?? 0) + 1 } };
}
