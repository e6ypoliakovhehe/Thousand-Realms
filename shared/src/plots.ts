import { PRODUCTION_BUILDINGS, isProductionBuilding } from './balance/types.ts';
import type { Balance, ProductionBuilding } from './balance/types.ts';
import type { CityState } from './city.ts';

/**
 * The yard of the castle. Every other building has a place of its own; the production
 * buildings do not: the yard is cut into plots, and on each plot the player builds the
 * farm, sawmill, quarry or gold mine he wants, several of a kind if he likes.
 * The number of plots grows with the castle level.
 *
 * This file only reads cities; the rules that change one (building on a plot,
 * demolishing) live in city.ts with the rest of the build queue.
 */

export interface Plot {
  building: ProductionBuilding;
  level: number;
}

/** Plots a castle of this level may build on. */
export function plotCount(balance: Balance, castle: number): number {
  const table = balance.plots.countByCastleLevel;
  if (castle < 1 || table.length === 0) return 0;
  return table[Math.min(castle, table.length) - 1] ?? 0;
}

/** Plots of a castle at the highest level the tables describe: the yard is drawn with all of them. */
export function maxPlotCount(balance: Balance): number {
  return plotCount(balance, balance.plots.countByCastleLevel.length);
}

/** The castle level that opens plot `index` (from 0), or null when no level does. */
export function plotUnlockLevel(balance: Balance, index: number): number | null {
  const at = balance.plots.countByCastleLevel.findIndex((count) => count > index);
  return at < 0 ? null : at + 1;
}

/**
 * Production buildings written the old way, as levels in `buildings`: a city saved while
 * there was one building of each kind, or one put together by hand. Each of them takes
 * a plot after those the city already has, in the order of PRODUCTION_BUILDINGS.
 */
function legacyPlots(city: CityState): Plot[] {
  const plots: Plot[] = [];
  for (const building of PRODUCTION_BUILDINGS) {
    const level = city.buildings[building] ?? 0;
    if (level > 0) plots.push({ building, level });
  }
  return plots;
}

const NO_PLOTS: readonly (Plot | null)[] = [];

/** The plots of a city, whatever version of the game saved it. `null` is an empty plot. */
export function plotsOf(city: CityState): readonly (Plot | null)[] {
  const legacy = legacyPlots(city);
  if (legacy.length === 0) return city.plots ?? NO_PLOTS;
  return city.plots ? [...city.plots, ...legacy] : legacy;
}

/** The highest level among the buildings of this kind, 0 when there is none. */
export function highestPlotLevel(city: CityState, building: ProductionBuilding): number {
  let best = 0;
  for (const plot of plotsOf(city)) {
    if (plot && plot.building === building && plot.level > best) best = plot.level;
  }
  return best;
}

/** How many buildings of this kind stand in the yard. */
export function countPlots(city: CityState, building: ProductionBuilding): number {
  let count = 0;
  for (const plot of plotsOf(city)) if (plot && plot.building === building) count++;
  return count;
}

/**
 * The plot meant when a production building is named without one: the best building of
 * this kind if there is one (the first of equals), otherwise the first empty plot: one where
 * nothing stands and nothing is being built. In a full yard that is a plot the castle has
 * not opened, which the rules then refuse as locked.
 */
export function defaultPlot(city: CityState, building: ProductionBuilding): number {
  const plots = plotsOf(city);
  let best = -1;
  for (let i = 0; i < plots.length; i++) {
    const plot = plots[i];
    if (plot && plot.building === building && (best < 0 || plot.level > plots[best]!.level)) best = i;
  }
  if (best >= 0) return best;
  // The plots the builders are raising a first level on are taken too, though nothing stands there yet:
  // they may lie past the end of the list, which grows only when they are done.
  const busy = [city.buildQueue?.plot, city.buildQueue2?.plot, city.buildQueue3?.plot];
  for (let i = 0; ; i++) {
    if (!busy.includes(i) && !plots[i]) return i;
  }
}

/**
 * Moves a city saved before plots existed onto plots: its production buildings leave
 * `buildings` for the yard, and an upgrade of one that is under way is tied to its plot.
 * A city that is already all on plots is returned as it is.
 */
export function withPlots(city: CityState): CityState {
  const order = city.buildQueue;
  // An order for a production building that names no plot: saved before plots, or put together by hand.
  const looseOrder = !!order && isProductionBuilding(order.building) && order.plot === undefined;
  if (city.plots && !looseOrder && PRODUCTION_BUILDINGS.every((building) => city.buildings[building] === undefined)) return city;
  const plots: (Plot | null)[] = [...plotsOf(city)];
  const buildings = { ...city.buildings };
  for (const building of PRODUCTION_BUILDINGS) delete buildings[building];
  let buildQueue = order;
  if (buildQueue && isProductionBuilding(buildQueue.building) && buildQueue.plot === undefined) {
    const building = buildQueue.building;
    const from = buildQueue.toLevel - 1;
    // The order raises the building that is one level below its target; with several of a kind
    // (a city put together by hand) any other choice would lower a better building.
    let plot = plots.findIndex((standing) => standing?.building === building && standing.level === from);
    if (plot < 0 && from > 0) plot = plots.findIndex((standing) => standing?.building === building && standing.level < buildQueue!.toLevel);
    if (plot < 0) {
      // The first level was being built: the plot is taken, the building is not there yet.
      plot = plots.findIndex((standing) => !standing);
      if (plot < 0) {
        plot = plots.length;
        plots.push(null);
      }
    }
    buildQueue = { ...buildQueue, plot };
  }
  return { ...city, buildings, plots, buildQueue };
}
