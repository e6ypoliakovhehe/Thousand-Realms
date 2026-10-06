import { MAP_SIZE } from './constants.ts';
import { tileAt } from './generator.ts';
import { TERRAIN, tileTerrain } from './tiles.ts';
import { waypoints } from './ways.ts';

/**
 * The road of a scout (Р-106). A scout does not ride through mountains and water, and he does not
 * know the best way around them either: he rides straight at the target, and where the land stops
 * him he walks along the edge of the mountain or the shore until he is back on his straight line
 * past the obstacle (the Bug2 way of robots). Where no way leads to the target, he stops at the
 * place nearest to it that he reached.
 *
 * The road is a pure function of the map and its two ends: the server and the page find the same
 * one, so a march does not have to keep it.
 */

export interface Route {
  /** Corners of the road as tile coordinates, x and y in turn; the first is the start. */
  points: number[];
  /** Length of the road in tiles. */
  length: number;
  /** Did the scout get to the target, or next to it when the target itself is not open ground? */
  reached: boolean;
  /**
   * A sweep of an area (`areaRoute`): where along the road, in tiles from its start, the scout
   * combs the square and looks around wider than on the way there and back.
   */
  sweep?: { from: number; to: number; square: { x0: number; y0: number; x1: number; y1: number } };
}

/** Steps E, S, W, N: clockwise on the map, where y grows down. */
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];
/** How far ahead a corner of the road may be dropped to straighten it. */
const LOOK_AHEAD = 32;

/**
 * The tiles of the straight line from tile a to tile b, each sharing a side with the next. Where
 * the line passes exactly through a corner, `corners` also gets the tile it only touches.
 */
function lineTiles(ax: number, ay: number, bx: number, by: number, visit: (x: number, y: number) => boolean, corners?: (x: number, y: number) => boolean): boolean {
  const nx = Math.abs(bx - ax);
  const ny = Math.abs(by - ay);
  const sx = Math.sign(bx - ax);
  const sy = Math.sign(by - ay);
  let x = ax;
  let y = ay;
  let ix = 0;
  let iy = 0;
  if (!visit(x, y)) return false;
  while (ix < nx || iy < ny) {
    // Which side of the tile the line leaves through: compare (ix + ½) / nx with (iy + ½) / ny.
    const toX = (1 + 2 * ix) * ny;
    const toY = (1 + 2 * iy) * nx;
    if (toX === toY && corners && !corners(x, y + sy)) return false;
    if (toX <= toY) {
      x += sx;
      ix++;
    } else {
      y += sy;
      iy++;
    }
    if (!visit(x, y)) return false;
  }
  return true;
}

/**
 * The road from (fromX, fromY) to (toX, toY) over the tiles `open` lets through. `maxSteps` caps
 * the tiles walked: a scout who has not found the way by then stops at the nearest place he saw.
 */
export function findRoute(open: (x: number, y: number) => boolean, fromX: number, fromY: number, toX: number, toY: number, maxSteps: number): Route {
  // The straight line, and where each of its tiles lies on it.
  const line: number[] = [];
  lineTiles(fromX, fromY, toX, toY, (x, y) => {
    line.push(x, y);
    return true;
  });
  const lineIndex = new Map<string, number>();
  for (let i = 0; i < line.length; i += 2) lineIndex.set(`${line[i]}:${line[i + 1]}`, i / 2);
  const last = line.length / 2 - 1;

  const goalOpen = open(toX, toY);
  const arrived = (x: number, y: number): boolean =>
    (x === toX && y === toY) || (!goalOpen && Math.max(Math.abs(x - toX), Math.abs(y - toY)) <= 1);

  const inMap = (px: number, py: number): boolean => px >= 0 && py >= 0 && px < MAP_SIZE && py < MAP_SIZE;
  const walked: number[] = [fromX, fromY];
  let x = fromX;
  let y = fromY;
  let steps = 0;
  let reached = false;
  let i = 0;

  /** The first open step from (x, y) heading `h`, trying the turns in order; -1 when boxed in. */
  const turn = (px: number, py: number, h: number, right: boolean): number => {
    const order = right ? [1, 0, 3, 2] : [3, 0, 1, 2];
    for (const k of order) {
      const d = (h + k) % 4;
      if (open(px + DX[d]!, py + DY[d]!)) return d;
    }
    return -1;
  };

  walk: while (steps < maxSteps) {
    if (arrived(x, y)) {
      reached = true;
      break;
    }
    if (i >= last) break;
    const nx = line[2 * (i + 1)]!;
    const ny = line[2 * (i + 1) + 1]!;
    if (open(nx, ny)) {
      i++;
      x = nx;
      y = ny;
      walked.push(x, y);
      steps++;
      continue;
    }

    // Stopped by the land: along the edge, keeping it on the hand whose first step leads nearer.
    const hit = i;
    const into = DX.findIndex((dx, d) => dx === nx - x && DY[d] === ny - y);
    const dist = (d: number): number => (d < 0 ? Infinity : Math.hypot(x + DX[d]! - toX, y + DY[d]! - toY));
    const rightFirst = turn(x, y, (into + 3) % 4, true);
    const leftFirst = turn(x, y, (into + 1) % 4, false);
    let right = dist(rightFirst) <= dist(leftFirst);
    let h = (into + (right ? 3 : 1)) % 4;
    let first: string | null = null;
    let turnedBack = false;
    const from = walked.length;
    while (steps < maxSteps) {
      const d = turn(x, y, h, right);
      if (d < 0) break walk;
      h = d;
      x += DX[d]!;
      y += DY[d]!;
      walked.push(x, y);
      steps++;
      const state = `${x}:${y}:${h}`;
      if (first === null) first = state;
      else if (state === first) break walk; // all the way round: no way on from this obstacle
      // The edge he follows has led him to the end of the world: the other way round, then.
      const side = (h + (right ? 1 : 3)) % 4;
      if (!inMap(x + DX[side]!, y + DY[side]!)) {
        if (turnedBack) break walk;
        turnedBack = true;
        for (let j = walked.length - 4; j >= from - 2; j -= 2) walked.push(walked[j]!, walked[j + 1]!);
        steps += (walked.length - from) / 2;
        x = walked[from - 2]!;
        y = walked[from - 1]!;
        right = !right;
        h = (into + (right ? 3 : 1)) % 4;
        first = null;
        continue;
      }
      if (arrived(x, y)) {
        reached = true;
        break walk;
      }
      // Back on the straight line past where it stopped him: straight on again. If another
      // obstacle stands right there, he goes along that one from a place nearer the target.
      const k = lineIndex.get(`${x}:${y}`);
      if (k !== undefined && k > hit) {
        i = k;
        continue walk;
      }
    }
  }

  // Not there: the road ends where he came nearest to the target.
  let end = walked.length - 2;
  if (!reached) {
    let best = Infinity;
    for (let j = 0; j < walked.length; j += 2) {
      const d = Math.hypot(walked[j]! - toX, walked[j + 1]! - toY);
      if (d < best) {
        best = d;
        end = j;
      }
    }
  }
  return straighten(open, walked.slice(0, end + 2), reached);
}

/** Drops the corners of the walked tiles where a straight ride over open ground does as well. */
function straighten(open: (x: number, y: number) => boolean, tiles: number[], reached: boolean): Route {
  const n = tiles.length / 2;
  const clear = (a: number, b: number): boolean =>
    lineTiles(tiles[2 * a]!, tiles[2 * a + 1]!, tiles[2 * b]!, tiles[2 * b + 1]!, open, open);
  const points = [tiles[0]!, tiles[1]!];
  let a = 0;
  while (a < n - 1) {
    let b = a + 1;
    for (let j = a + 2; j < n && j <= a + LOOK_AHEAD; j++) {
      if (!clear(a, j)) break;
      b = j;
    }
    points.push(tiles[2 * b]!, tiles[2 * b + 1]!);
    a = b;
  }
  let length = 0;
  for (let j = 2; j < points.length; j += 2) length += Math.hypot(points[j]! - points[j - 2]!, points[j + 1]! - points[j - 1]!);
  return { points, length, reached };
}

/** Where on the road a rider is after `share` (0 to 1) of its length. */
export function routePoint(route: Route, share: number): { x: number; y: number } {
  const p = route.points;
  let left = Math.min(1, Math.max(0, share)) * route.length;
  for (let j = 2; j < p.length; j += 2) {
    const seg = Math.hypot(p[j]! - p[j - 2]!, p[j + 1]! - p[j - 1]!);
    if (left <= seg && seg > 0) {
      const k = left / seg;
      return { x: p[j - 2]! + (p[j]! - p[j - 2]!) * k, y: p[j - 1]! + (p[j + 1]! - p[j - 1]!) * k };
    }
    left -= seg;
  }
  return { x: p[p.length - 2]!, y: p[p.length - 1]! };
}

/** The road up to `share` of its length, as corners: what a rider has left behind him. */
export function routeBehind(route: Route, share: number): number[] {
  const p = route.points;
  const out = [p[0]!, p[1]!];
  let left = Math.min(1, Math.max(0, share)) * route.length;
  for (let j = 2; j < p.length; j += 2) {
    const seg = Math.hypot(p[j]! - p[j - 2]!, p[j + 1]! - p[j - 1]!);
    if (left < seg) {
      const at = routePoint(route, share);
      out.push(at.x, at.y);
      return out;
    }
    out.push(p[j]!, p[j + 1]!);
    left -= seg;
  }
  return out;
}

/** Can a scout ride over the tile? Only open ground inside the map. */
export function isOpenGround(seed: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < MAP_SIZE && y < MAP_SIZE && tileTerrain(tileAt(seed, x, y)) === TERRAIN.plain;
}

/**
 * The road of a scout over the world of `seed`: through the gates and round the ridges by turning
 * points (`waypoints`, Р-127), and between them as `findRoute` finds it, each leg of n tiles walking
 * at most 3n + LEG_SLACK tiles looking for the way.
 */
export function scoutRoute(seed: number, fromX: number, fromY: number, toX: number, toY: number): Route {
  return remembered(`${seed}:${fromX}:${fromY}:${toX}:${toY}`, () => throughGates(openOf(seed), fromX, fromY, toX, toY));
}

/** Steps a scout may spend going round rock on one leg beyond three times its length: foothills
 * crowd the ridges, and he may take the long way round one before he finds the short one. */
const LEG_SLACK = 1500;

/** A ride over open ground that crosses the ridges between the zones only at their gates. */
function throughGates(open: (x: number, y: number) => boolean, fromX: number, fromY: number, toX: number, toY: number): Route {
  const stops = [...waypoints(fromX, fromY, toX, toY), { x: toX, y: toY }];
  const points = [fromX, fromY];
  let length = 0;
  let x = fromX;
  let y = fromY;
  for (const stop of stops) {
    const road = findRoute(open, x, y, stop.x, stop.y, 3 * (Math.abs(stop.x - x) + Math.abs(stop.y - y)) + LEG_SLACK);
    points.push(...road.points.slice(2));
    length += road.length;
    if (!road.reached && stop.x === toX && stop.y === toY) return { points, length, reached: false };
    // A turning point on rock is passed beside it: ride on from where the road ended.
    x = road.points[road.points.length - 2]!;
    y = road.points[road.points.length - 1]!;
  }
  return { points, length, reached: true };
}

/**
 * The square a sweep combs: the map is cut into squares of `side` tiles from X:0 Y:0 once and for
 * all, and the tile picks the one it lies in.
 */
export function areaSquare(x: number, y: number, side: number): { x0: number; y0: number; x1: number; y1: number } {
  const x0 = Math.floor(Math.min(Math.max(0, x), MAP_SIZE - 1) / side) * side;
  const y0 = Math.floor(Math.min(Math.max(0, y), MAP_SIZE - 1) / side) * side;
  return { x0, y0, x1: Math.min(MAP_SIZE, x0 + side) - 1, y1: Math.min(MAP_SIZE, y0 + side) - 1 };
}

/**
 * The road of a scout who combs the square of `side` tiles that (x, y) lies in and comes home (Р-106): he
 * rides to the corner of the square nearest to his castle, goes along it in lanes `gap` tiles
 * apart, back and forth like a snake, and rides home from the end of the last lane. Every leg keeps
 * to open ground as `scoutRoute` does; a lane end he cannot reach he only rides as near to as he can.
 */
export function areaRoute(seed: number, fromX: number, fromY: number, x: number, y: number, side: number, gap: number): Route {
  return remembered(`${seed}:${fromX}:${fromY}:${x}:${y}:area:${side}:${gap}`, () => {
    const open = openOf(seed);
    const { x0, y0, x1, y1 } = areaSquare(x, y, side);
    const half = Math.floor(gap / 2);
    const lanes: number[] = [];
    for (let ly = y0 + half; ly <= y1; ly += gap) lanes.push(ly);
    if (lanes.length === 0) lanes.push(Math.floor((y0 + y1) / 2));
    // From the corner nearest to the castle.
    if (Math.abs(fromY - y1) < Math.abs(fromY - y0)) lanes.reverse();
    const left = Math.min(x0 + half, x1);
    const right = Math.max(x1 - half, x0);
    let westward = Math.abs(fromX - x1) < Math.abs(fromX - x0);
    const stops: Array<[number, number]> = [];
    for (const ly of lanes) {
      stops.push(westward ? [right, ly] : [left, ly], westward ? [left, ly] : [right, ly]);
      westward = !westward;
    }
    const points = [fromX, fromY];
    let length = 0;
    let sweepFrom = 0;
    let at: [number, number] = [fromX, fromY];
    const leg = (to: [number, number]): void => {
      const road = throughGates(open, at[0], at[1], to[0], to[1]);
      points.push(...road.points.slice(2));
      length += road.length;
      at = [road.points[road.points.length - 2]!, road.points[road.points.length - 1]!];
    };
    stops.forEach((stop, i) => {
      leg(stop);
      if (i === 0) sweepFrom = length;
    });
    const sweepTo = length;
    leg([fromX, fromY]);
    return { points, length, reached: true, sweep: { from: sweepFrom, to: sweepTo, square: { x0, y0, x1, y1 } } };
  });
}

const cache = new Map<string, Route>();
const CACHE_SIZE = 128;

/** A road found once: the map and the page ask for the same road every frame. */
function remembered(key: string, find: () => Route): Route {
  const known = cache.get(key);
  if (known) {
    cache.delete(key);
    cache.set(key, known);
    return known;
  }
  const route = find();
  cache.set(key, route);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return route;
}

/** Open ground of the world of `seed`, each tile worked out once per road. */
function openOf(seed: number): (x: number, y: number) => boolean {
  const tiles = new Map<number, boolean>();
  return (x, y) => {
    const k = y * MAP_SIZE * 2 + x;
    let v = tiles.get(k);
    if (v === undefined) {
      v = isOpenGround(seed, x, y);
      tiles.set(k, v);
    }
    return v;
  };
}
