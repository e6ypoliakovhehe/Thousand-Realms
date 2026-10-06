import { BUILDING_IDS, isProductionBuilding } from '../../shared/src/balance/types.ts';
import type { BuildingId, ProductionBuilding } from '../../shared/src/balance/types.ts';

/**
 * Where everything stands inside the castle (Р-129). The city is a diamond of tiles seen in
 * isometry, as in League of Kingdoms: tile (0, 0) is the top corner of the picture, x grows to
 * the lower right, y to the lower left. Every place is a square of tiles; the picture is measured
 * in units of its own, and `project` turns tiles into units.
 *
 * Every building except the production ones has a place reserved for it for good: it is there
 * before the building is, and no other building ever takes it. The production buildings stand on
 * the plots of the yard outside the wall; a plot is a place too, but what is built on it is up
 * to the player.
 */

/** A building that has a place of its own. */
export type FixedBuilding = Exclude<BuildingId, ProductionBuilding>;

export const FIXED_BUILDINGS = BUILDING_IDS.filter((id) => !isProductionBuilding(id)) as FixedBuilding[];

/** A square place: its top-left corner and side in tiles, and how tall what stands there is, in height units. */
export interface Spot {
  x: number;
  y: number;
  size: number;
  height: number;
}

/** Half the width and half the height of a tile on the picture, in units; a unit of height. */
export const HALF_W = 5;
export const HALF_H = 2.5;
export const Z_UNIT = (20 * HALF_W) / 24;

/** Tiles per side inside the wall, and how thick the wall is. */
export const CITY = 10;
export const WALL_THICK = 0.5;

/** The wall runs around the inner city: tiles 0…CITY on both axes. */
export const WALL = { left: 0, top: 0, right: CITY, bottom: CITY } as const;

/** The gate: the barbican stands in the middle of the front-left (+y) face of the wall; the road leaves through it. */
export const GATE_X = CITY / 2;
const GATE_SIZE = 1.8;

/**
 * Places inside the wall: the castle in the middle, the rest along the wall. The two free corners
 * at the bottom are kept for buildings the game does not have yet.
 */
export const FIXED_SPOTS: Record<FixedBuilding, Spot> = {
  castle: { x: 3, y: 3, size: 4, height: 4.6 },
  academy: { x: 0, y: 0, size: 2, height: 2.1 },
  embassy: { x: 2.65, y: 0, size: 2, height: 1.6 },
  heroHall: { x: 5.35, y: 0, size: 2, height: 1.8 },
  watchtower: { x: 8, y: 0, size: 2, height: 3.6 },
  warehouse: { x: 0, y: 2.65, size: 2, height: 1.6 },
  hospital: { x: 0, y: 5.35, size: 2, height: 1.6 },
  barracks: { x: 8, y: 2.65, size: 2, height: 1.6 },
  range: { x: 8, y: 5.35, size: 2, height: 1 },
  stable: { x: 0.4, y: 8, size: 2, height: 1.3 },
  siegeWorkshop: { x: 6.2, y: 8, size: 2, height: 1.5 },
  wall: { x: GATE_X - GATE_SIZE / 2, y: CITY + WALL_THICK + 0.5 - GATE_SIZE, size: GATE_SIZE, height: 2 },
};

/** The yard: belts of plots along the two front faces of the wall, from the wall outwards. */
const YARD_FROM = CITY + 1;
const YARD_STEP = 2.5;
const PLOT_SIZE = 2;
const PLOT_HEIGHT = 0.9;
/** Where the plots of a belt stand along a face: two on each side of the road from the gate. */
const SLOTS = [5.9, 2.5, 8.2, 0.2] as const;
const PLOTS_PER_BELT = SLOTS.length * 2;

/**
 * The place of plot `index` (from 0): the belts fill from the wall outwards, each belt from the
 * road outwards along both faces in turn, so the yard grows evenly on both sides.
 */
export function plotSpot(index: number): Spot {
  const belt = Math.floor(index / PLOTS_PER_BELT);
  const inBelt = index % PLOTS_PER_BELT;
  const along = SLOTS[Math.floor(inBelt / 2)]!;
  const across = YARD_FROM + belt * YARD_STEP;
  return inBelt % 2 === 0
    ? { x: along, y: across, size: PLOT_SIZE, height: PLOT_HEIGHT }
    : { x: across, y: along, size: PLOT_SIZE, height: PLOT_HEIGHT };
}

/** The picture: its size in units and where tile (0, 0) lies on it. */
export interface Picture {
  width: number;
  height: number;
  originX: number;
  originY: number;
}

/** Room over the top corner for the north tower and its roof. */
const HEADROOM = Z_UNIT * 4;
const FOOT = 2;

/** How far the tiles reach on both axes, for a yard of this many plots. */
export function tileExtent(plots: number): number {
  let extent = CITY + WALL_THICK;
  for (let plot = 0; plot < plots; plot++) {
    const spot = plotSpot(plot);
    extent = Math.max(extent, spot.x + spot.size, spot.y + spot.size);
  }
  return extent;
}

/** The picture for a yard of this many plots. */
export function scenePicture(plots: number): Picture {
  const extent = tileExtent(plots);
  const originX = (extent + WALL_THICK) * HALF_W;
  return { width: originX * 2, height: HEADROOM + extent * 2 * HALF_H + FOOT, originX, originY: HEADROOM };
}

/** Width of the inner city with its wall on the picture, in units. */
export const CITY_WIDTH = (CITY + WALL_THICK * 2) * 2 * HALF_W;

/** A tile and a height, as units of the picture. */
export function project(tx: number, ty: number, tz: number, picture: Picture): { x: number; y: number } {
  return { x: picture.originX + (tx - ty) * HALF_W, y: picture.originY + (tx + ty) * HALF_H - tz * Z_UNIT };
}

/** The tile under a point of the picture, at the height of the ground. */
export function unproject(px: number, py: number, picture: Picture): { x: number; y: number } {
  const a = (px - picture.originX) / HALF_W;
  const b = (py - picture.originY) / HALF_H;
  return { x: (a + b) / 2, y: (b - a) / 2 };
}

/** The middle of the inner city on the picture. */
export function cityCenter(picture: Picture): { x: number; y: number } {
  return project(CITY / 2, CITY / 2, 0, picture);
}

export type Point = { x: number; y: number };

/** The footprint of a place on the picture: a diamond, from the top corner clockwise. */
export function spotFootprint(spot: Spot, picture: Picture): Point[] {
  const { x, y, size } = spot;
  return [project(x, y, 0, picture), project(x + size, y, 0, picture), project(x + size, y + size, 0, picture), project(x, y + size, 0, picture)];
}

/** The whole silhouette of a place: its footprint raised by its height, a hexagon from the top corner clockwise. */
export function spotPolygon(spot: Spot, picture: Picture): Point[] {
  const { x, y, size, height } = spot;
  return [
    project(x, y, height, picture),
    project(x + size, y, height, picture),
    project(x + size, y, 0, picture),
    project(x + size, y + size, 0, picture),
    project(x, y + size, 0, picture),
    project(x, y + size, height, picture),
  ];
}

export function pointInPolygon(p: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function boundsOf(points: readonly Point[]): { left: number; top: number; right: number; bottom: number } {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x);
    top = Math.min(top, p.y);
    right = Math.max(right, p.x);
    bottom = Math.max(bottom, p.y);
  }
  return { left, top, right, bottom };
}

/** Something that stands on the ground and must be drawn in its turn: its tiles and its height. */
export interface Standing {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  height: number;
}

export function standingOf(spot: Spot): Standing {
  return { x0: spot.x, y0: spot.y, x1: spot.x + spot.size, y1: spot.y + spot.size, height: spot.height };
}

const EPS = 1e-6;

/** The screen rectangle a standing thing can cover, relative to tile (0, 0). */
function screenBox(s: Standing): { left: number; top: number; right: number; bottom: number } {
  return {
    left: (s.x0 - s.y1) * HALF_W,
    right: (s.x1 - s.y0) * HALF_W,
    top: (s.x0 + s.y0) * HALF_H - s.height * Z_UNIT,
    bottom: (s.x1 + s.y1) * HALF_H,
  };
}

/** `a` stands wholly behind `b`: to the north or to the west of it on the tiles. */
function behind(a: Standing, b: Standing): boolean {
  return a.x1 <= b.x0 + EPS || a.y1 <= b.y0 + EPS;
}

/**
 * In what order to draw standing things so that nothing in front is hidden by what stands behind
 * it. Two things that cannot overlap on the screen do not constrain each other; of two that can,
 * the one to the north or west is drawn first. Returns the indices of `items` in drawing order.
 */
export function drawOrder(items: readonly Standing[]): number[] {
  const n = items.length;
  const boxes = items.map(screenBox);
  const before: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const p = boxes[i]!;
      const q = boxes[j]!;
      if (p.right <= q.left || q.right <= p.left || p.bottom <= q.top || q.bottom <= p.top) continue;
      const a = items[i]!;
      const b = items[j]!;
      const ab = behind(a, b);
      const ba = behind(b, a);
      if (ab && !ba) before[j]!.push(i);
      else if (ba && !ab) before[i]!.push(j);
      else if (a.x1 + a.y1 <= b.x1 + b.y1) before[j]!.push(i);
      else before[i]!.push(j);
    }
  }
  // Things further back come first when nothing else decides.
  const base = items.map((_, i) => i).sort((i, j) => items[i]!.x1 + items[i]!.y1 - (items[j]!.x1 + items[j]!.y1));
  const state = new Array<number>(n).fill(0);
  const order: number[] = [];
  const visit = (i: number): void => {
    if (state[i]) return;
    state[i] = 1;
    for (const k of before[i]!) visit(k);
    state[i] = 2;
    order.push(i);
  };
  for (const i of base) visit(i);
  return order;
}

/**
 * How high over the ground the surface of `spot` is at the point `p` of the picture, in height
 * units, or null when the point is beside the place. The lowest surface under the finger is the
 * one the player sees: a roof in front of a taller silhouette, not the silhouette behind it.
 */
export function surfaceHeight(p: Point, spot: Spot, picture: Picture): number | null {
  const ground = unproject(p.x, p.y, picture);
  // Raising the point by one height unit moves the tile under it by this much on both axes.
  const perUnit = Z_UNIT / (2 * HALF_H);
  const from = Math.max(0, spot.x - ground.x, spot.y - ground.y);
  const to = Math.min(spot.x + spot.size - ground.x, spot.y + spot.size - ground.y);
  if (from > to + EPS) return null;
  const height = from / perUnit;
  return height <= spot.height + EPS ? height : null;
}

/** The place the player means by tapping `p`: of the silhouettes under the finger, the one whose surface is lowest. */
export function pickSpot<T extends { spot: Spot }>(p: Point, places: readonly T[], picture: Picture): T | null {
  let best: T | null = null;
  let bestHeight = Infinity;
  let bestNear = -Infinity;
  for (const place of places) {
    const height = surfaceHeight(p, place.spot, picture);
    if (height === null) continue;
    const near = place.spot.x + place.spot.y + place.spot.size * 2;
    if (height < bestHeight - EPS || (Math.abs(height - bestHeight) <= EPS && near > bestNear)) {
      best = place;
      bestHeight = height;
      bestNear = near;
    }
  }
  return best;
}

/** A place on the picture as the screen names it: a building with a place of its own, or a plot of the yard. */
export type SpotKey = { kind: 'building'; building: FixedBuilding } | { kind: 'plot'; plot: number };

export function spotId(key: SpotKey): string {
  return key.kind === 'building' ? `b:${key.building}` : `p:${key.plot}`;
}

export function spotOf(key: SpotKey): Spot {
  return key.kind === 'building' ? FIXED_SPOTS[key.building] : plotSpot(key.plot);
}
