import { TROOP_TYPES } from './balance/types.ts';
import type { Balance, BuildingLevel, ResearchEffect, ResearchId, ResourceId, TroopStat, TroopType } from './balance/types.ts';
import type { CityState } from './city.ts';
import { vipRow } from './vip.ts';

/**
 * Bonuses a city has earned: from research, from VIP status, build speed also from the builder's
 * hut, production also from the forts of the player's alliance, and the march size also from the
 * centre of the player's alliance. The research
 * of the military tab makes troops stronger (`armyBoost`), trains and heals them, and opens tiers. Later sources
 * add here, and every rule keeps asking this one place.
 * A bonus is a fraction: 0.15 means +15 %.
 */

export function researchLevel(city: CityState, id: ResearchId): number {
  return city.research?.[id] ?? 0;
}

function sumBonus(city: CityState, balance: Balance, matches: (effect: ResearchEffect) => boolean): number {
  let pct = 0;
  for (const [id, level] of Object.entries(city.research ?? {}) as [ResearchId, number][]) {
    const def = balance.research[id];
    if (!def || level < 1 || !matches(def.effect)) continue;
    pct += def.levels[Math.min(level, def.levels.length) - 1]?.bonusPct ?? 0;
  }
  return pct / 100;
}

/** The VIP level's bonus of this kind, as a fraction. */
function vipBonus(city: CityState, balance: Balance, key: 'productionPct' | 'buildSpeedPct' | 'marchSpeedPct' | 'caravanCapacityPct'): number {
  return (vipRow(city, balance)?.[key] ?? 0) / 100;
}

export function productionBonus(city: CityState, balance: Balance, resource: ResourceId): number {
  return (
    sumBonus(city, balance, (effect) => effect.kind === 'production' && effect.resource === resource) +
    vipBonus(city, balance, 'productionPct') +
    fortBonus(city)
  );
}

/** The forts the player's alliance holds raise all production; the cap is applied where the server sets it (forts.ts). */
function fortBonus(city: CityState): number {
  const pct = city.fortPct ?? 0;
  return Number.isFinite(pct) && pct > 0 ? pct / 100 : 0;
}

export function buildSpeedBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'buildSpeed') + vipBonus(city, balance, 'buildSpeedPct') + builderHutBonus(city, balance);
}

/** The builder's hut (Р-138) speeds up every build a little; no hut, no bonus. */
export function builderHutBonus(city: CityState, balance: Balance): number {
  const level = city.buildings.builderHut ?? 0;
  const levels = balance.buildings.builderHut.levels;
  if (!(level >= 1) || levels.length === 0) return 0;
  return (levels[Math.min(Math.floor(level), levels.length) - 1]?.buildSpeedPct ?? 0) / 100;
}

/** Research goes faster (Р-145): the time of every research level is divided by 1 + this bonus, like a build's. */
export function researchSpeedBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'researchSpeed');
}

export function caravanCapacityBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'caravanCapacity') + vipBonus(city, balance, 'caravanCapacityPct');
}

export function marchSpeedBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'marchSpeed') + vipBonus(city, balance, 'marchSpeedPct');
}

// ---- The scout camp (Р-137)

/** The row of the scout camp's table at its level; null without a camp. */
function scoutCampRow(city: CityState, balance: Balance): BuildingLevel | null {
  const level = city.buildings.scoutCamp ?? 0;
  const levels = balance.buildings.scoutCamp.levels;
  return level >= 1 ? (levels[Math.min(level, levels.length) - 1] ?? null) : null;
}

/** How many scouts the city may have out at once: never fewer than without a camp. */
export function scoutSlots(city: CityState, balance: Balance): number {
  return Math.max(balance.pvp.scoutSlots, scoutCampRow(city, balance)?.scouts ?? 0);
}

/** How much faster the city's scouts ride: the march speed of the city and its scout camp, as a fraction. */
export function scoutSpeedBonus(city: CityState, balance: Balance): number {
  return marchSpeedBonus(city, balance) + (scoutCampRow(city, balance)?.scoutSpeedPct ?? 0) / 100;
}

/** How many tiles farther the city's scouts see round the place they rode to. */
export function scoutSightBonus(city: CityState, balance: Balance): number {
  return scoutCampRow(city, balance)?.scoutSight ?? 0;
}

// ---- The art of war (Р-108): research of the military tab of the academy.

/** How much stronger each troop type fights, as fractions: 0.15 = +15 % to that stat. */
export type TroopBoost = Record<TroopType, Record<TroopStat, number>>;

/** What the research of a city gives its army in a battle and on the road. */
export interface ArmyBoost {
  troops: TroopBoost;
  /** More loot and more resources from a node: a fraction, like the hero's load skill. */
  load: number;
}

export const NO_BOOST: ArmyBoost = {
  troops: {
    infantry: { attack: 0, defense: 0, health: 0 },
    archers: { attack: 0, defense: 0, health: 0 },
    cavalry: { attack: 0, defense: 0, health: 0 },
  },
  load: 0,
};

/** The army of this city as its research makes it: what every battle and every load reads. */
export function armyBoost(city: CityState, balance: Balance): ArmyBoost {
  const troops = {} as TroopBoost;
  for (const type of TROOP_TYPES) {
    const stat = (name: TroopStat) =>
      sumBonus(city, balance, (effect) => effect.kind === 'troopStat' && effect.troop === type && effect.stat === name);
    troops[type] = { attack: stat('attack'), defense: stat('defense'), health: stat('health') };
  }
  return { troops, load: armyLoadBonus(city, balance) };
}

export function trainSpeedBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'trainSpeed');
}

export function hospitalBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'hospitalCapacity');
}

/** More soldiers in one march. Adds to the bonus of the alliance centre. */
export function marchSizeBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'marchSize');
}

export function armyLoadBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'armyLoad');
}

/**
 * Has the city researched what opens this tier of troops? A tier no research opens needs only
 * its building.
 */
export function tierOpen(city: CityState, balance: Balance, tier: number): boolean {
  const id = tierResearch(balance, tier);
  return id === null || researchLevel(city, id) >= 1;
}

/** The research that opens this tier of troops, if one does. */
export function tierResearch(balance: Balance, tier: number): ResearchId | null {
  for (const [id, def] of Object.entries(balance.research) as [ResearchId, Balance['research'][ResearchId]][]) {
    if (def.effect.kind === 'troopTier' && def.effect.tier === tier) return id;
  }
  return null;
}

/**
 * The centre of the player's alliance makes his marches bigger. Level 0 (no centre built, or no
 * alliance at all) gives nothing; levels above the table give its last row.
 */
export function allianceMarchBonus(balance: Balance, centerLevel: number): number {
  const table = balance.alliance.centerMarchPct;
  if (!(centerLevel >= 1) || table.length === 0) return 0;
  return (table[Math.min(Math.floor(centerLevel), table.length) - 1] ?? 0) / 100;
}
