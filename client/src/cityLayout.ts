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

/**
 * Half the width and half the height of a tile on the picture, in units; a unit of height. The
 * camera is steeper than in classic isometry (Р-131): roofs show whole, buildings overlap less.
 */
export const HALF_W = 5;
export const HALF_H = 3.4;
export const Z_UNIT = (20 * HALF_W) / 24;

/** Tiles per side inside the wall, how much the corners are cut, and how thick the wall is. */
export const CITY = 17;
export const CUT = 3;
export const WALL_THICK = 0.5;

/** The wall runs around the inner city: tiles 0…CITY on both axes, the corners cut off. */
export const WALL = { left: 0, top: 0, right: CITY, bottom: CITY } as const;

/** The corners of the city, clockwise from the top: an octagon in tiles. */
export const CITY_CORNERS: readonly (readonly [number, number])[] = [
  [CUT, 0],
  [CITY - CUT, 0],
  [CITY, CUT],
  [CITY, CITY - CUT],
  [CITY - CUT, CITY],
  [CUT, CITY],
  [0, CITY - CUT],
  [0, CUT],
];

/** Is the tile point inside the octagon of the city (the wall line itself counts as inside)? */
export function insideCity(tx: number, ty: number, margin = 0): boolean {
  return (
    tx >= margin &&
    ty >= margin &&
    tx <= CITY - margin &&
    ty <= CITY - margin &&
    tx + ty >= CUT + margin * 1.414 &&
    tx - ty <= CITY - CUT - margin * 1.414 &&
    tx + ty <= 2 * CITY - CUT - margin * 1.414 &&
    ty - tx <= CITY - CUT - margin * 1.414
  );
}

/** The moat: water around the wall, from this far outside the wall line to that far. */
export const MOAT_FROM = WALL_THICK + 0.4;
export const MOAT_TO = WALL_THICK + 1.7;

/** The gate: the barbican stands in the middle of the front-right (+x) face of the wall; the bridge and the road leave through it. */
export const GATE_Y = CITY / 2;
const GATE_SIZE = 1.4;

/**
 * Places inside the wall: the castle in the middle with a square around it, the rest along the
 * wall with room between them (Р-158: the city grew from 12 to 17 tiles a side so the houses do
 * not stand shoulder to shoulder). The market (Р-136) and the scout camp (Р-137) take the two
 * front corners.
 */
export const FIXED_SPOTS: Record<FixedBuilding, Spot> = {
  castle: { x: 6.5, y: 6.5, size: 4, height: 4.2 },
  embassy: { x: 3.8, y: 0.6, size: 2, height: 1.6 },
  heroHall: { x: 11.4, y: 0.6, size: 2, height: 1.8 },
  academy: { x: 0.6, y: 3.8, size: 2, height: 2.2 },
  warehouse: { x: 0.6, y: 7.5, size: 2, height: 1.6 },
  hospital: { x: 0.6, y: 11.2, size: 2, height: 1.6 },
  watchtower: { x: 14.9, y: 3.2, size: 1.2, height: 3.8 },
  barracks: { x: 14.4, y: 5.4, size: 2, height: 1.6 },
  range: { x: 14.4, y: 9.6, size: 2, height: 1 },
  stable: { x: 6.2, y: 14.4, size: 2, height: 1.3 },
  market: { x: 3.4, y: 14.0, size: 1.6, height: 1.3 },
  // The builder's hut (Р-138) in the middle of the back face, between the embassy and the tavern (Р-158).
  builderHut: { x: 7.85, y: 0.9, size: 1.3, height: 1.0 },
  // The secret shop (Р-139) took the place kept free between the stable and the siege workshop.
  secretShop: { x: 9.0, y: 14.6, size: 1.6, height: 1.5 },
  siegeWorkshop: { x: 11.6, y: 14.4, size: 2, height: 1.5 },
  scoutCamp: { x: 14.4, y: 13.8, size: 1.2, height: 3.0 },
  wall: { x: CITY + WALL_THICK + 0.5 - GATE_SIZE, y: GATE_Y - GATE_SIZE / 2, size: GATE_SIZE, height: 2 },
};

/** Buildings that have a place of their own outside the wall, beyond the moat: no lane of the city leads to them. None now. */
export const OUTSIDE_WALL: readonly FixedBuilding[] = [];

/**
 * Places kept free inside the wall for buildings still to come. No filler house stands on them
 * (tests); a new building takes one of them. The last one, in the middle of the front face, went
 * to the secret shop (Р-139).
 */
export const FREE_SPOTS: readonly Spot[] = [];

/** What a filler house is: a plain house, a tall one, an L-shaped one, a market stall or a turret-house. */
export type FillerKind = 'house' | 'tall' | 'ell' | 'stall' | 'turret';

export interface Filler {
  x: number;
  y: number;
  /** Footprint along x and along y, in tiles. */
  w: number;
  d: number;
  /** The way the ridge runs. */
  along: 'x' | 'y';
  kind: FillerKind;
}

/** Small houses that fill the free corners of the city: decoration, not places. The first `n` stand at castle level n. */
export const FILLER_SPOTS: readonly Filler[] = [
  { x: 7.4, y: 3.6, w: 0.9, d: 0.7, along: 'x', kind: 'house' },
  { x: 2.0, y: 1.5, w: 0.8, d: 0.7, along: 'y', kind: 'tall' },
  { x: 14.2, y: 1.2, w: 0.9, d: 0.7, along: 'x', kind: 'ell' },
  { x: 3.3, y: 9.6, w: 0.8, d: 0.7, along: 'y', kind: 'house' },
  { x: 4.6, y: 6.7, w: 0.8, d: 0.6, along: 'x', kind: 'tall' },
  { x: 12.8, y: 11.8, w: 0.8, d: 0.6, along: 'x', kind: 'ell' },
  { x: 3.4, y: 5.0, w: 0.7, d: 0.9, along: 'y', kind: 'turret' },
  { x: 8.5, y: 12.0, w: 0.9, d: 0.7, along: 'x', kind: 'house' },
  { x: 13.3, y: 3.5, w: 0.8, d: 0.7, along: 'y', kind: 'tall' },
  { x: 3.2, y: 12.9, w: 0.8, d: 0.6, along: 'x', kind: 'house' },
];

/** How tall a filler house stands, roof included, for the order of drawing. */
export function fillerHeight(f: Filler): number {
  switch (f.kind) {
    case 'tall':
      return 1.45;
    case 'turret':
      return 1.05 + Math.min(f.w, f.d) * 0.9;
    case 'stall':
      return 0.65;
    default:
      return 1;
  }
}

/** How many filler houses a city of this castle level has. */
export function fillerCount(castleLevel: number): number {
  return Math.min(FILLER_SPOTS.length, Math.floor(castleLevel / 3) + 1);
}

/** The yard begins beyond the moat. */
export const YARD_FROM = CITY + MOAT_TO + 0.5;
const PLOT_SIZE = 2;
const PLOT_HEIGHT = 0.9;

/**
 * Where the plots of the yard stand, in the order they open: in loose rows along the roads of
 * `yardRoads`, each field with its side to a road at nearly the same small gap, the rows a little
 * uneven as fields round a village are. The first ones lie nearest the gate and the front corner,
 * where the first look at the city shows them; the yard fills the front corner (the bottom of the
 * screen) as much as the sides of the road. Every plot keeps 0.7 tiles from the middle of every
 * road and 0.4 from its neighbours (tests).
 */
export const PLOT_SPOTS: readonly (readonly [number, number])[] = [
  [20.5, 9.35],
  [13.4, 20.5],
  [20.3, 5.65],
  [22.6, 19.4],
  [10.8, 20.6],
  [20.5, 11.9],
  [24.0, 9.4],
  [8.2, 20.5],
  [22.9, 5.65],
  [17.3, 24.15],
  [24.0, 11.95],
  [25.0, 21.8],
  [5.5, 20.6],
  [12.1, 24.2],
  [20.5, 14.4],
  [25.6, 5.7],
  [23.4, 26.6],
  [19.8, 24.15],
  [26.6, 9.35],
  [2.9, 20.5],
  [24.0, 14.45],
  [9.5, 24.15],
  [27.5, 24.3],
  [28.2, 5.65],
  [6.9, 24.2],
  [29.2, 9.35],
  [26.0, 29.2],
  [4.2, 24.15],
];

/** The place of plot `index` (from 0); plots beyond the list continue outward along the road. */
export function plotSpot(index: number): Spot {
  const at = PLOT_SPOTS[index];
  if (at) return { x: at[0], y: at[1], size: PLOT_SIZE, height: PLOT_HEIGHT };
  const extra = index - PLOT_SPOTS.length;
  return { x: 31.8 + Math.floor(extra / 2) * 2.6, y: extra % 2 === 0 ? GATE_Y - 2.85 : GATE_Y + 0.85, size: PLOT_SIZE, height: PLOT_HEIGHT };
}

export type Polyline = (readonly [number, number])[];

/** A point of the octagon's ring at distance d outside the wall, by corner index. */
export function ringCorner(index: number, d: number): readonly [number, number] {
  const c = CITY / 2;
  const [x, y] = CITY_CORNERS[((index % 8) + 8) % 8]!;
  const dx = x - c;
  const dy = y - c;
  const m = Math.max(Math.abs(dx), Math.abs(dy));
  const k = (m + d) / m;
  return [c + dx * k, c + dy * k];
}

/** How far from the wall the road along the moat runs. */
export const RING_ROAD = MOAT_TO + 0.55;

/**
 * The roads of the yard, in tiles: the main road from the gate along +x as far as `far`; the road
 * along the moat from the gate round the front corner to the fields beyond the +y face; the cart
 * road from the front corner down between the far fields; a farm track off the main road on the
 * right; and the lower lane beyond the +y face. Every field has its side to one of them.
 */
export function yardRoads(far = YARD_FROM + 12): Polyline[] {
  const corner3 = ringCorner(3, RING_ROAD);
  const corner4 = ringCorner(4, RING_ROAD);
  const corner5 = ringCorner(5, RING_ROAD);
  const front: readonly [number, number] = [(corner3[0] + corner4[0]) / 2, (corner3[1] + corner4[1]) / 2];
  const cartEnd = 30;
  return [
    [
      [CITY + MOAT_TO, GATE_Y],
      [far, GATE_Y],
    ],
    [[CITY + MOAT_TO + 0.3, GATE_Y], corner3, corner4, corner5],
    // The cart road: straight down the screen from the front corner, a little past the last fields.
    [front, [cartEnd, cartEnd]],
    // A farm track off the main road, between the fields on the right.
    [
      [23.25, GATE_Y + 0.3],
      [23.25, 17.6],
    ],
    // The lower lane beyond the +y face: from the cart road back along the second row of fields.
    [
      [23.4, 23.4],
      [3.0, 23.4],
    ],
  ];
}

/** The nearest point of a polyline to p, and how far it is. */
function nearestOnPolyline(p: readonly [number, number], line: Polyline): { at: readonly [number, number]; d: number } {
  let best: { at: readonly [number, number]; d: number } = { at: line[0]!, d: Math.hypot(p[0] - line[0]![0], p[1] - line[0]![1]) };
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    const t = len2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / len2));
    const at: readonly [number, number] = [a[0] + vx * t, a[1] + vy * t];
    const d = Math.hypot(p[0] - at[0], p[1] - at[1]);
    if (d < best.d) best = { at, d };
  }
  return best;
}

/** The nearest point of the yard's roads to p, and how far it is. */
export function nearestRoad(p: readonly [number, number], roads = yardRoads()): { at: readonly [number, number]; d: number } {
  let best = nearestOnPolyline(p, roads[0]!);
  for (const road of roads.slice(1)) {
    const here = nearestOnPolyline(p, road);
    if (here.d < best.d) best = here;
  }
  return best;
}

/**
 * The way from a plot to the nearest road: it leaves the middle of the plot's side that faces the
 * road; short and straight for a field beside the road, bending a little for one further off.
 */
export function footpathOf(spot: Spot, roads = yardRoads()): Polyline {
  const cx = spot.x + spot.size / 2;
  const cy = spot.y + spot.size / 2;
  const { at } = nearestRoad([cx, cy], roads);
  const dx = at[0] - cx;
  const dy = at[1] - cy;
  // Leave through the side that looks towards the road.
  const start: readonly [number, number] = Math.abs(dx) > Math.abs(dy) ? [cx + Math.sign(dx) * (spot.size / 2), cy] : [cx, cy + Math.sign(dy) * (spot.size / 2)];
  // A field beside its road has a short straight entrance; only a far field gets a path that bends.
  if (Math.hypot(at[0] - start[0], at[1] - start[1]) < 1.5) return [start, at];
  const mid: readonly [number, number] = [(start[0] + at[0]) / 2 - dy * 0.12, (start[1] + at[1]) / 2 + dx * 0.12];
  return [start, mid, at];
}

/** The ring lane around the keep runs this far from its walls: from RING_LO to RING_HI on both axes. */
export const RING_LO = FIXED_SPOTS.castle.x - 0.35;
export const RING_HI = FIXED_SPOTS.castle.x + FIXED_SPOTS.castle.size + 0.35;

/**
 * The lanes inside the city, as polylines in tiles: the ring around the keep, the lane to the gate,
 * and a lane from each building to the ring. A building beside the ring has a straight lane; one
 * further along the wall turns onto the ring's line; one in a corner cuts across to the ring's corner.
 */
export function cityLanes(): (readonly [number, number])[][] {
  const lo = RING_LO;
  const hi = RING_HI;
  const lanes: (readonly [number, number])[][] = [
    [
      [lo, lo],
      [hi, lo],
      [hi, hi],
      [lo, hi],
      [lo, lo],
    ],
    [
      [hi, GATE_Y],
      [CITY + 0.3, GATE_Y],
    ],
  ];
  const clamp = (v: number): number => Math.max(lo, Math.min(hi, v));
  const mid = (lo + hi) / 2;
  for (const id of FIXED_BUILDINGS) {
    if (id === 'castle' || id === 'wall' || OUTSIDE_WALL.includes(id)) continue;
    const s = FIXED_SPOTS[id];
    const cx = s.x + s.size / 2;
    const cy = s.y + s.size / 2;
    const dx = cx - mid;
    const dy = cy - mid;
    const outside = (v: number): boolean => v < lo || v > hi;
    if (outside(cx) && outside(cy) && Math.min(Math.abs(dx), Math.abs(dy)) / Math.max(Math.abs(dx), Math.abs(dy)) >= 0.7) {
      // A corner: from the corner of the place nearest the keep straight to the ring's corner.
      lanes.push([
        [dx < 0 ? s.x + s.size : s.x, dy < 0 ? s.y + s.size : s.y],
        [dx < 0 ? lo : hi, dy < 0 ? lo : hi],
      ]);
    } else if (Math.abs(dx) > Math.abs(dy)) {
      const from = dx < 0 ? s.x + s.size : s.x;
      const to = dx < 0 ? lo : hi;
      lanes.push(outside(cy) ? [[from, cy], [to, cy], [to, clamp(cy)]] : [[from, cy], [to, cy]]);
    } else {
      const from = dy < 0 ? s.y + s.size : s.y;
      const to = dy < 0 ? lo : hi;
      lanes.push(outside(cx) ? [[cx, from], [cx, to], [clamp(cx), to]] : [[cx, from], [cx, to]]);
    }
  }
  return lanes;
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

/** A tap in the lower part of a silhouette means that building; higher up it may mean a roof behind it. */
const BODY_SHARE = 0.7;

/**
 * The place the player means by tapping `p`. Of the silhouettes under the finger, the nearest one
 * whose body (the lower part of its silhouette) is under the finger wins: a slim tower in front of
 * a hall is the tower. When the finger is only in the upper air of every nearer silhouette, the
 * one whose surface is lowest wins: the roof behind the keep, not the keep.
 */
export function pickSpot<T extends { spot: Spot }>(p: Point, places: readonly T[], picture: Picture): T | null {
  const hits: { place: T; height: number; near: number }[] = [];
  for (const place of places) {
    const height = surfaceHeight(p, place.spot, picture);
    if (height === null) continue;
    hits.push({ place, height, near: place.spot.x + place.spot.y + place.spot.size * 2 });
  }
  if (hits.length === 0) return null;
  hits.sort((a, b) => b.near - a.near);
  const body = hits.find((h) => h.height <= h.place.spot.height * BODY_SHARE + EPS);
  if (body) return body.place;
  let best = hits[0]!;
  for (const h of hits) if (h.height < best.height - EPS) best = h;
  return best.place;
}

/** A place on the picture as the screen names it: a building with a place of its own, or a plot of the yard. */
export type SpotKey = { kind: 'building'; building: FixedBuilding } | { kind: 'plot'; plot: number };

export function spotId(key: SpotKey): string {
  return key.kind === 'building' ? `b:${key.building}` : `p:${key.plot}`;
}

export function spotOf(key: SpotKey): Spot {
  return key.kind === 'building' ? FIXED_SPOTS[key.building] : plotSpot(key.plot);
}
