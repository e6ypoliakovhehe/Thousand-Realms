import { BUILDING_IDS, HERO_IDS, RESEARCH_IDS, isProductionBuilding } from './balance/types.ts';
import type { Balance, ResourceBag, TroopBag } from './balance/types.ts';
import type { CityState } from './city.ts';
import { heroCard } from './heroes.ts';
import { plotsOf } from './plots.ts';
import { armyPower } from './troops.ts';
import { vipRow } from './vip.ts';

/**
 * Power: one number for everything a player has. Soldiers count by their strength, at home and on
 * the march alike; buildings, the yard included, and research by the resources their levels cost;
 * heroes by level; VIP by its level's row. Wounded soldiers do not count until they are healed:
 * power is what can fight. Always counted by the base tables, so a week of the astrologers never moves it.
 */

export interface PowerParts {
  buildings: number;
  research: number;
  troops: number;
  heroes: number;
  vip: number;
  total: number;
}

function bagTotal(bag: ResourceBag | undefined): number {
  let sum = 0;
  for (const value of Object.values(bag ?? {})) sum += value ?? 0;
  return sum;
}

type PoweredLevel = { cost: ResourceBag; power?: number };

/** Power one level of a building or a research adds: its own `power`, or its cost by the rate. */
export function levelPower(balance: Balance, row: PoweredLevel): number {
  return row.power ?? bagTotal(row.cost) / balance.power.resourcesPerPoint;
}

/** Running totals of a table of levels: [0] = nothing built, [n] = levels 1..n. Counted once per table and rate. */
const runningTotals = new WeakMap<readonly PoweredLevel[], Map<number, number[]>>();

/**
 * Power of the levels 1..level of something with a table of levels: each level's own `power`
 * (the tables keep the numbers from before the denomination, Р-103), or its cost by the rate.
 */
function powerUpTo(levels: readonly PoweredLevel[] | undefined, level: number, perPoint: number): number {
  if (!levels || !(level > 0)) return 0;
  let byRate = runningTotals.get(levels);
  if (!byRate) runningTotals.set(levels, (byRate = new Map()));
  let totals = byRate.get(perPoint);
  if (!totals) {
    totals = [0];
    for (const row of levels) totals.push(totals[totals.length - 1]! + (row.power ?? bagTotal(row.cost) / perPoint));
    byRate.set(perPoint, totals);
  }
  return totals[Math.min(Math.floor(level), levels.length)]!;
}

/** Power of the city and of its soldiers who are away (marches, reinforcements in allied castles). */
export function cityPower(balance: Balance, city: CityState, away?: readonly (TroopBag | undefined)[]): PowerParts {
  const perPoint = balance.power.resourcesPerPoint;

  let built = 0;
  for (const id of BUILDING_IDS) {
    if (isProductionBuilding(id)) continue;
    built += powerUpTo(balance.buildings[id]?.levels, city.buildings[id] ?? 0, perPoint);
  }
  for (const plot of plotsOf(city)) {
    if (plot && plot.level > 0) built += powerUpTo(balance.buildings[plot.building]?.levels, plot.level, perPoint);
  }

  let studied = 0;
  for (const id of RESEARCH_IDS) studied += powerUpTo(balance.research[id]?.levels, city.research?.[id] ?? 0, perPoint);

  let troops = armyPower(balance, city.troops);
  for (const bag of away ?? []) troops += armyPower(balance, bag);

  let heroLevels = 0;
  for (const id of HERO_IDS) {
    const card = heroCard(city, balance, id);
    if (card.unlocked) heroLevels += card.level;
  }

  const parts = {
    buildings: Math.floor(built + 1e-9),
    research: Math.floor(studied + 1e-9),
    troops,
    heroes: heroLevels * balance.power.heroPerLevel,
    vip: vipRow(city, balance)?.power ?? 0,
  };
  return { ...parts, total: parts.buildings + parts.research + parts.troops + parts.heroes + parts.vip };
}
