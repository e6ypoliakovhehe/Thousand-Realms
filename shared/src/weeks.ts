import { RESOURCE_IDS, TROOP_IDS } from './balance/types.ts';
import type { Balance, TroopBag, WeekDef, WeekScale } from './balance/types.ts';
import { CALM_WEEK } from './balance/validate.ts';
import type { CityState } from './city.ts';
import { createRng } from './rng.ts';
import { addTroops, armySize, troopCount } from './troops.ts';

/**
 * Weeks of the astrologers, after Heroes of Might and Magic III: every week of the world has a name
 * and an effect that holds for every player at once. A week begins on Monday at 00:00 UTC; the
 * next one is drawn and proclaimed `weeks.announceHours` before it begins. The plague is the
 * exception: it comes unannounced, the astrologers name another week in its place (Р-078).
 *
 * A week changes the balance tables for its time (`applyWeek`): a rule asked at a moment of the
 * week reads the week's tables. So every action and every event of a march takes the rules of the
 * moment it happens at, and the client shows the numbers the server will use.
 * The plague is the one week that does something by itself: at the moment it begins, a share of
 * every soldier in the world dies (`thinOut`, `plagueCity`).
 */

export const WEEK_MS = 7 * 24 * 3600_000;
/** Week 0 began on Monday, 5 January 1970, 00:00 UTC. */
const WEEK_EPOCH = Date.UTC(1970, 0, 5);

/** The number of the week the moment falls in. */
export function weekIndex(at: number): number {
  return Math.floor((at - WEEK_EPOCH) / WEEK_MS);
}

export function weekStart(week: number): number {
  return WEEK_EPOCH + week * WEEK_MS;
}

/** When the week is drawn and proclaimed. */
export function weekAnnounceAt(balance: Balance, week: number): number {
  return weekStart(week) - balance.weeks.announceHours * 3600_000;
}

/** The week by its id. An id that has left the tables reads as the calm week: an old world must open. */
export function weekDef(balance: Balance, id: string): WeekDef {
  return balance.weeks.list[id] ?? balance.weeks.list[CALM_WEEK]!;
}

/** Share of the soldiers who die when the week begins, percent; 0 for every week but the plague. */
export function plagueLossPct(balance: Balance, id: string): number {
  for (const effect of weekDef(balance, id).effects) if (effect.kind === 'plague') return effect.lossPct;
  return 0;
}

/** A week drawn earlier, as the draw needs to know it. */
export interface PastWeek {
  week: number;
  kind: string;
}

/**
 * Draws the week `week` by lot. `seed` must come from a secret of the server: players must not
 * know the weeks ahead of the astrologers. `history` holds the weeks drawn before (any order);
 * the first of them is the week the world started drawing from.
 * `late`: a week that strikes when it begins (the plague) cannot come. So is drawn a week drawn
 * after it has begun, when the server was down at its draw: the plague strikes only at a moment the
 * world lived through. So is drawn the week the astrologers name in place of the plague, which is
 * never proclaimed.
 * Nothing may come: then it is the calm week.
 */
export function drawWeek(balance: Balance, week: number, history: readonly PastWeek[], seed: number, late: boolean): string {
  const first = history.reduce((min, past) => Math.min(min, past.week), week);
  const lastOf = new Map<string, number>();
  for (const past of history) {
    if (past.week < week && (lastOf.get(past.kind) ?? -Infinity) < past.week) lastOf.set(past.kind, past.week);
  }
  const candidates: [string, number][] = [];
  let total = 0;
  for (const [id, def] of Object.entries(balance.weeks.list)) {
    if (def.weight <= 0) continue;
    if (late && def.effects.some((effect) => effect.kind === 'plague')) continue;
    const last = lastOf.get(id);
    if (last !== undefined && week - last < def.minGapWeeks) continue;
    if (def.notBeforeWeeks !== undefined && week - first < def.notBeforeWeeks) continue;
    candidates.push([id, def.weight]);
    total += def.weight;
  }
  if (total === 0) return CALM_WEEK;
  let roll = createRng(seed)() * total;
  for (const [id, weight] of candidates) {
    roll -= weight;
    if (roll < 0) return id;
  }
  return candidates[candidates.length - 1]![0];
}

const applied = new WeakMap<Balance, Map<string, Balance>>();

/** The balance tables as they are during the week. The same object for the same week: callers may keep it. */
export function applyWeek(balance: Balance, id: string): Balance {
  let cache = applied.get(balance);
  if (!cache) {
    cache = new Map();
    applied.set(balance, cache);
  }
  let result = cache.get(id);
  if (!result) {
    result = scaled(balance, weekDef(balance, id));
    cache.set(id, result);
  }
  return result;
}

function scaled(balance: Balance, def: WeekDef): Balance {
  const scales = def.effects.filter((effect): effect is { kind: WeekScale; pct: number } => effect.kind !== 'plague');
  if (scales.length === 0) return balance;
  const next = structuredClone(balance);
  for (const { kind, pct } of scales) {
    const factor = 1 + pct / 100;
    if (kind === 'buildTime') {
      for (const building of Object.values(next.buildings)) for (const level of building.levels) level.timeSec = Math.ceil(level.timeSec * factor);
    } else if (kind === 'researchTime') {
      for (const research of Object.values(next.research)) for (const level of research.levels) level.timeSec = Math.ceil(level.timeSec * factor);
    } else if (kind === 'trainTime') {
      // Healing time is a share of the training time, so the wounded get back faster too.
      for (const id of TROOP_IDS) next.troops[id].trainSec = Math.max(1, Math.ceil(next.troops[id].trainSec * factor));
    } else if (kind === 'heal') {
      next.hospital.healCostPct *= factor;
      next.hospital.healTimePct *= factor;
    } else if (kind === 'gatherSpeed') {
      next.caravan.gatherPerHour *= factor;
      next.forage.gatherPerHour *= factor;
    } else if (kind === 'monsterLoot') {
      for (const monster of next.monsters.levels) {
        for (const res of RESOURCE_IDS) if (monster.reward[res] !== undefined) monster.reward[res] = Math.round(monster.reward[res]! * factor);
      }
    } else if (kind === 'huntCost') {
      next.stamina.huntCost = Math.ceil(next.stamina.huntCost * factor);
    } else if (kind === 'marchSpeed') {
      next.march.speedTilesPerMin *= factor;
      next.pvp.scoutSpeedTilesPerMin *= factor;
      for (const id of TROOP_IDS) next.troops[id].speed *= factor;
    } else {
      next.pvp.protectedWithoutWarehouse = Math.floor(next.pvp.protectedWithoutWarehouse * factor);
      for (const level of next.buildings.warehouse.levels) {
        if (level.protectedAmount !== undefined) level.protectedAmount = Math.floor(level.protectedAmount * factor);
      }
    }
  }
  return next;
}

/**
 * The plague in one group of soldiers: `lossPct` of each kind dies, rounded down, so of an odd
 * number the larger half lives and a lone soldier survives. Nobody appears or is lost twice.
 */
export function thinOut(bag: TroopBag | undefined, lossPct: number): { left: TroopBag; lost: TroopBag } {
  const left: TroopBag = {};
  const lost: TroopBag = {};
  for (const id of TROOP_IDS) {
    const count = troopCount(bag, id);
    if (count <= 0) continue;
    const dead = Math.floor((count * lossPct) / 100);
    if (count - dead > 0) left[id] = count - dead;
    if (dead > 0) lost[id] = dead;
  }
  return { left, lost };
}

/**
 * The plague in a city: the soldiers in the castle, the wounded waiting in the hospital and those
 * being healed. Recruits still in training are not soldiers yet, and heroes do not fall ill.
 * Call on a city advanced to the moment the plague strikes.
 */
export function plagueCity(city: CityState, lossPct: number): { city: CityState; lost: TroopBag } {
  const troops = thinOut(city.troops, lossPct);
  const wounded = thinOut(city.wounded, lossPct);
  const healing = city.healing ? thinOut(city.healing.troops, lossPct) : null;
  const lost = addTroops(addTroops(troops.lost, wounded.lost), healing?.lost ?? {});
  if (armySize(lost) === 0) return { city, lost };
  const next: CityState = { ...city };
  if (city.troops) next.troops = troops.left;
  if (city.wounded) next.wounded = wounded.left;
  if (city.healing && healing) next.healing = { ...city.healing, troops: healing.left };
  return { city: next, lost };
}
