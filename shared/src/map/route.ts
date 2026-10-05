import { MAP_SIZE } from './constants.ts';
import { tileAt } from './generator.ts';
import { TERRAIN, tileTerrain } from './tiles.ts';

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

const cache = new Map<string, Route>();
const CACHE_SIZE = 128;

/**
 * The road of a scout over the world of `seed`. Remembered: the map and the page ask for the same
 * road every frame. A ride of n tiles walks at most 3n + 300 tiles looking for the way.
 */
export function scoutRoute(seed: number, fromX: number, fromY: number, toX: number, toY: number): Route {
  const key = `${seed}:${fromX}:${fromY}:${toX}:${toY}`;
  const known = cache.get(key);
  if (known) {
    cache.delete(key);
    cache.set(key, known);
    return known;
  }
  const tiles = new Map<number, boolean>();
  const open = (x: number, y: number): boolean => {
    const k = y * MAP_SIZE * 2 + x;
    let v = tiles.get(k);
    if (v === undefined) {
      v = isOpenGround(seed, x, y);
      tiles.set(k, v);
    }
    return v;
  };
  const route = findRoute(open, fromX, fromY, toX, toY, 3 * (Math.abs(toX - fromX) + Math.abs(toY - fromY)) + 300);
  cache.set(key, route);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return route;
}
