import { gateNear } from './borders.ts';
import { MAP_SIZE } from './constants.ts';
import { tileAt } from './generator.ts';
import { TERRAIN, tileTerrain } from './tiles.ts';
import { waypoints, where } from './ways.ts';

/**
 * The road of a scout (Р-106). A scout does not ride through mountains and water, and he does not
 * know the land ahead either: he sees `SIGHT` tiles around him and takes the shortest way to the
 * target over what he has seen, as if the land he has not seen yet were open. When rock or water
 * comes into sight across his way, he thinks again from where he stands. So he heads straight at
 * the target, turns early round what he sees, and never goes the same way twice. Where no way
 * leads to the target, he stops at the place nearest to it that he could get to.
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

/** How far around him a scout sees the land when choosing his way. */
const SIGHT = 12;
/** How far beside the straight line between the ends of a ride a scout may stray. */
const STRAY = 64;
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
 * `near`: a turning point on the way, not a target, is passed within this many tiles of it.
 */
export function findRoute(open: (x: number, y: number) => boolean, fromX: number, fromY: number, toX: number, toY: number, maxSteps: number, near = 0): Route {
  const goalOpen = open(toX, toY);
  const arrived = (x: number, y: number): boolean =>
    Math.max(Math.abs(x - toX), Math.abs(y - toY)) <= (goalOpen ? near : Math.max(1, near));

  // The land he may cross: the box round both ends, STRAY or half the ride beyond them.
  const stray = Math.max(STRAY, Math.ceil(Math.max(Math.abs(toX - fromX), Math.abs(toY - fromY)) / 2));
  const x0 = Math.max(0, Math.min(fromX, toX) - stray);
  const y0 = Math.max(0, Math.min(fromY, toY) - stray);
  const w = Math.min(MAP_SIZE - 1, Math.max(fromX, toX) + stray) - x0 + 1;
  const h = Math.min(MAP_SIZE - 1, Math.max(fromY, toY) + stray) - y0 + 1;
  /** What he knows of each tile of the box: 0 not seen, 1 open, 2 rock or water. */
  const seen = new Uint8Array(w * h);
  const at = (x: number, y: number): number => (y - y0) * w + (x - x0);
  const blocked = (x: number, y: number): boolean => x < x0 || y < y0 || x >= x0 + w || y >= y0 + h || seen[at(x, y)] === 2;
  const look = (cx: number, cy: number): void => {
    for (let dy = -SIGHT; dy <= SIGHT; dy++) {
      const y = cy + dy;
      if (y < y0 || y >= y0 + h) continue;
      const dx = Math.floor(Math.sqrt(SIGHT * SIGHT - dy * dy));
      for (let x = Math.max(x0, cx - dx); x <= Math.min(x0 + w - 1, cx + dx); x++) {
        const k = at(x, y);
        if (seen[k] === 0) seen[k] = open(x, y) ? 1 : 2;
      }
    }
  };
  /** Can he step from (x, y) to the tile (dx, dy) away, not squeezing between two rocks at a corner? */
  const step = (x: number, y: number, dx: number, dy: number): boolean =>
    !blocked(x + dx, y + dy) && (dx === 0 || dy === 0 || (!blocked(x + dx, y) && !blocked(x, y + dy)));

  // The way over what he has seen: A* with steps on the sides and corners of the tiles.
  const cost = new Float32Array(w * h);
  const from = new Int32Array(w * h);
  const mark = new Uint32Array(w * h);
  let round = 0;
  const guess = (x: number, y: number): number => {
    const dx = Math.abs(x - toX);
    const dy = Math.abs(y - toY);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  /** The tiles of the way from (sx, sy), the start left out; to the nearest place he can reach when no way leads there. */
  const plan = (sx: number, sy: number): number[] => {
    round += 2;
    const heap: number[] = [];
    const prio: number[] = [];
    const push = (k: number, f: number): void => {
      let i = heap.length;
      heap.push(k);
      prio.push(f);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (prio[p]! <= f) break;
        heap[i] = heap[p]!;
        prio[i] = prio[p]!;
        i = p;
      }
      heap[i] = k;
      prio[i] = f;
    };
    const pop = (): number => {
      const top = heap[0]!;
      const k = heap.pop()!;
      const f = prio.pop()!;
      if (heap.length > 0) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && prio[c + 1]! < prio[c]!) c++;
          if (prio[c]! >= f) break;
          heap[i] = heap[c]!;
          prio[i] = prio[c]!;
          i = c;
        }
        heap[i] = k;
        prio[i] = f;
      }
      return top;
    };
    const start = at(sx, sy);
    mark[start] = round;
    cost[start] = 0;
    from[start] = -1;
    push(start, guess(sx, sy));
    let end = -1;
    let nearest = start;
    let nearestLeft = Math.hypot(sx - toX, sy - toY);
    while (heap.length > 0) {
      const k = pop();
      if (mark[k] === round + 1) continue;
      mark[k] = round + 1;
      const x = x0 + (k % w);
      const y = y0 + Math.floor(k / w);
      if (arrived(x, y)) {
        end = k;
        break;
      }
      const left = Math.hypot(x - toX, y - toY);
      if (left < nearestLeft) {
        nearestLeft = left;
        nearest = k;
      }
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx === 0 && dy === 0) || !step(x, y, dx, dy)) continue;
          const n = at(x + dx, y + dy);
          if (mark[n] === round + 1) continue;
          const c = cost[k]! + (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1);
          if (mark[n] === round && cost[n]! <= c) continue;
          mark[n] = round;
          cost[n] = c;
          from[n] = k;
          // Ties go to the tile nearer the target: the way bends as late as it may.
          push(n, c + guess(x + dx, y + dy) * (1 + 1e-6));
        }
      }
    }
    const way: number[] = [];
    for (let k = end >= 0 ? end : nearest; k !== start; k = from[k]!) way.push(k);
    return way.reverse();
  };

  const walked: number[] = [fromX, fromY];
  let x = fromX;
  let y = fromY;
  let steps = 0;
  let reached = arrived(x, y);
  look(x, y);
  let way = reached ? [] : plan(x, y);
  let next = 0;
  while (!reached && steps < maxSteps && next < way.length) {
    const k = way[next++]!;
    const nx = x0 + (k % w);
    const ny = y0 + Math.floor(k / w);
    x = nx;
    y = ny;
    walked.push(x, y);
    steps++;
    if (arrived(x, y)) {
      reached = true;
      break;
    }
    look(x, y);
    // Rock or water in sight across the way ahead: think again from here.
    let px = x;
    let py = y;
    for (let j = next; j < way.length; j++) {
      const qx = x0 + (way[j]! % w);
      const qy = y0 + Math.floor(way[j]! / w);
      if (Math.max(Math.abs(qx - x), Math.abs(qy - y)) > SIGHT) break;
      if (!step(px, py, qx - px, qy - py)) {
        way = plan(x, y);
        next = 0;
        break;
      }
      px = qx;
      py = qy;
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
/** How near a turning point round a ridge a scout passes: it shows the way, he need not stand on it. */
const PASS = 10;

/** A ride over open ground that crosses the ridges between the zones only at their gates. */
function throughGates(open: (x: number, y: number) => boolean, fromX: number, fromY: number, toX: number, toY: number): Route {
  const stops = [...waypoints(fromX, fromY, toX, toY), { x: toX, y: toY }];
  const points = [fromX, fromY];
  let length = 0;
  let x = fromX;
  let y = fromY;
  for (const stop of stops) {
    // The middle of a gate and the end of the ride he rides to; past the other turning points.
    const gate = gateNear(stop.x, stop.y);
    const exact = (stop.x === toX && stop.y === toY) || (gate !== null && gate.x === stop.x && gate.y === stop.y);
    const road = findRoute(open, x, y, stop.x, stop.y, 3 * (Math.abs(stop.x - x) + Math.abs(stop.y - y)) + LEG_SLACK, exact ? 0 : PASS);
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
 * Where a ridge cuts the square, he combs it side by side, his lanes stopping short of the ridge: a
 * lane over it would send him through a gate and back each time.
 */
export function areaRoute(seed: number, fromX: number, fromY: number, x: number, y: number, side: number, gap: number): Route {
  return remembered(`${seed}:${fromX}:${fromY}:${x}:${y}:area:${side}:${gap}`, () => {
    const open = openOf(seed);
    const { x0, y0, x1, y1 } = areaSquare(x, y, side);
    const half = Math.floor(gap / 2);
    const lanes: number[] = [];
    for (let ly = y0 + half; ly <= y1; ly += gap) lanes.push(ly);
    if (lanes.length === 0) lanes.push(Math.floor((y0 + y1) / 2));
    const left = Math.min(x0 + half, x1);
    const right = Math.max(x1 - half, x0);
    // A ridge may cut the square: he combs it side by side, the lanes stopping short of the ridge, so
    // that he passes a gate once between the sides and not on every lane. His own side first.
    const pieces = (ly: number, ring: number): Array<[number, number]> => {
      const out: Array<[number, number]> = [];
      let start = -1;
      for (let px = left; px <= right + 1; px++) {
        const here = px <= right ? where(px, ly) : null;
        const in_ = here !== null && here.depth === ring && here.clear;
        if (in_ && start < 0) start = px;
        if (!in_ && start >= 0) {
          // A scrap of a lane is seen from the lanes beside it.
          if (px - 1 - start >= half || (start === left && px - 1 === right)) out.push([start, px - 1]);
          start = -1;
        }
      }
      return out;
    };
    const home = where(fromX, fromY).depth;
    const rings = [...new Set(lanes.flatMap((ly) => Array.from({ length: right - left + 1 }, (_, i) => where(left + i, ly)).filter((h) => h.clear).map((h) => h.depth)))];
    rings.sort((a, b) => Math.abs(a - home) - Math.abs(b - home) || a - b);
    const stops: Array<[number, number]> = [];
    let atX = fromX;
    let atY = fromY;
    for (const ring of rings) {
      // From the corner of this side nearest to where he is.
      const rows = lanes.map((ly) => ({ ly, row: pieces(ly, ring) })).filter((r) => r.row.length > 0);
      if (rows.length === 0) continue;
      if (Math.abs(atY - rows[rows.length - 1]!.ly) < Math.abs(atY - rows[0]!.ly)) rows.reverse();
      let westward = Math.abs(atX - x1) < Math.abs(atX - x0);
      for (const { ly, row } of rows) {
        if (westward) row.reverse();
        for (const [a, b] of row) stops.push(westward ? [b, ly] : [a, ly], westward ? [a, ly] : [b, ly]);
        westward = !westward;
      }
      [atX, atY] = stops[stops.length - 1]!;
    }
    // A square all ridge: he rides to the tile and looks round there.
    if (stops.length === 0) stops.push([x, y]);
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
