import { BUILDING_IDS, isProductionBuilding } from '../../shared/src/balance/types.ts';
import type { BuildingId, ProductionBuilding } from '../../shared/src/balance/types.ts';

/**
 * Where everything stands inside the castle. The picture is 100 units wide; its height
 * depends on how many plots the yard has.
 *
 * Every building except the production ones has a place reserved for it for good: it is
 * there before the building is, and no other building ever takes it. The production
 * buildings stand on the plots of the yard below the wall; a plot is a place too, but
 * what is built on it is up to the player.
 */

/** A building that has a place of its own. */
export type FixedBuilding = Exclude<BuildingId, ProductionBuilding>;

export const FIXED_BUILDINGS = BUILDING_IDS.filter((id) => !isProductionBuilding(id)) as FixedBuilding[];

/** A square place: its center and the length of its side, in units of the picture. */
export interface Spot {
  x: number;
  y: number;
  size: number;
}

export const SCENE_WIDTH = 100;

/** The wall runs around the inner city; the yard lies below it. */
export const WALL = { left: 3, top: 3, right: 97, bottom: 66 } as const;

const COLUMNS = [12, 31, 50, 69, 88] as const;
const ROWS = [12, 27, 42, 57] as const;
const SIDE = 13;

/**
 * Places inside the wall: four rows of five, the castle in the middle of the first two, the gate in
 * the middle of the last. The corners of the third row are the market's and the scout camp's. The
 * last row has the builder's hut, the secret shop and room for two more.
 */
export const FIXED_SPOTS: Record<FixedBuilding, Spot> = {
  castle: { x: COLUMNS[2], y: 18.5, size: 24 },
  academy: { x: COLUMNS[0], y: ROWS[0], size: SIDE },
  embassy: { x: COLUMNS[1], y: ROWS[0], size: SIDE },
  heroHall: { x: COLUMNS[3], y: ROWS[0], size: SIDE },
  watchtower: { x: COLUMNS[4], y: ROWS[0], size: SIDE },
  warehouse: { x: COLUMNS[0], y: ROWS[1], size: SIDE },
  hospital: { x: COLUMNS[1], y: ROWS[1], size: SIDE },
  barracks: { x: COLUMNS[3], y: ROWS[1], size: SIDE },
  range: { x: COLUMNS[4], y: ROWS[1], size: SIDE },
  stable: { x: COLUMNS[1], y: ROWS[2], size: SIDE },
  siegeWorkshop: { x: COLUMNS[3], y: ROWS[2], size: SIDE },
  market: { x: COLUMNS[0], y: ROWS[2], size: SIDE },
  scoutCamp: { x: COLUMNS[4], y: ROWS[2], size: SIDE },
  builderHut: { x: COLUMNS[0], y: ROWS[3], size: SIDE },
  secretShop: { x: COLUMNS[1], y: ROWS[3], size: SIDE },
  // The wall is the whole ring; its place on the picture is the gate.
  wall: { x: COLUMNS[2], y: 59.5, size: SIDE },
};

const YARD_TOP = 77;
const YARD_ROW = 15;
const PLOTS_PER_ROW = COLUMNS.length;

/** The place of plot `index` (from 0): rows of five below the wall, filled left to right. */
export function plotSpot(index: number): Spot {
  const column = index % PLOTS_PER_ROW;
  const row = Math.floor(index / PLOTS_PER_ROW);
  return { x: COLUMNS[column]!, y: YARD_TOP + row * YARD_ROW, size: SIDE };
}

/** Height of the picture for a yard of this many plots. */
export function sceneHeight(plots: number): number {
  const rows = Math.max(1, Math.ceil(plots / PLOTS_PER_ROW));
  return YARD_TOP + (rows - 1) * YARD_ROW + SIDE / 2 + 3;
}

/** A place on the picture as the screen names it: a building with a place of its own, or a plot of the yard. */
export type SpotKey = { kind: 'building'; building: FixedBuilding } | { kind: 'plot'; plot: number };

export function spotId(key: SpotKey): string {
  return key.kind === 'building' ? `b:${key.building}` : `p:${key.plot}`;
}

export function spotOf(key: SpotKey): Spot {
  return key.kind === 'building' ? FIXED_SPOTS[key.building] : plotSpot(key.plot);
}
