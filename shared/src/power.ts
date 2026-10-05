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

/** Running totals of a table of levels: [0] = nothing built, [n] = levels 1..n. Counted once per table. */
const runningTotals = new WeakMap<readonly { cost: ResourceBag }[], number[]>();

/** Resources spent on the levels 1..level of something with a table of levels. */
function spentUpTo(levels: readonly { cost: ResourceBag }[] | undefined, level: number): number {
  if (!levels || !(level > 0)) return 0;
  let totals = runningTotals.get(levels);
  if (!totals) {
    totals = [0];
    for (const row of levels) totals.push(totals[totals.length - 1]! + bagTotal(row.cost));
    runningTotals.set(levels, totals);
  }
  return totals[Math.min(Math.floor(level), levels.length)]!;
}

/** Power of the city and of its soldiers who are away (marches, reinforcements in allied castles). */
export function cityPower(balance: Balance, city: CityState, away?: readonly (TroopBag | undefined)[]): PowerParts {
  const perPoint = balance.power.resourcesPerPoint;

  let built = 0;
  for (const id of BUILDING_IDS) {
    if (isProductionBuilding(id)) continue;
    built += spentUpTo(balance.buildings[id]?.levels, city.buildings[id] ?? 0);
  }
  for (const plot of plotsOf(city)) {
    if (plot && plot.level > 0) built += spentUpTo(balance.buildings[plot.building]?.levels, plot.level);
  }

  let studied = 0;
  for (const id of RESEARCH_IDS) studied += spentUpTo(balance.research[id]?.levels, city.research?.[id] ?? 0);

  let troops = armyPower(balance, city.troops);
  for (const bag of away ?? []) troops += armyPower(balance, bag);

  let heroLevels = 0;
  for (const id of HERO_IDS) {
    const card = heroCard(city, balance, id);
    if (card.unlocked) heroLevels += card.level;
  }

  const parts = {
    buildings: Math.floor(built / perPoint),
    research: Math.floor(studied / perPoint),
    troops,
    heroes: heroLevels * balance.power.heroPerLevel,
    vip: vipRow(city, balance)?.power ?? 0,
  };
  return { ...parts, total: parts.buildings + parts.research + parts.troops + parts.heroes + parts.vip };
}
