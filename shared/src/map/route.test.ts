import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaRoute, areaSquare, findRoute, routeBehind, routePoint, scoutRoute, isOpenGround } from './route.ts';
import { createRng } from '../rng.ts';
import { DEFAULT_WORLD_SEED } from './constants.ts';
import { STRONGHOLDS } from './generator.ts';
import { zoneAt } from './zones.ts';
import { where } from './ways.ts';

/** A small map drawn in text: `#` is mountain or water, anything else open ground. */
function drawn(rows: string[]): (x: number, y: number) => boolean {
  return (x, y) => y >= 0 && y < rows.length && x >= 0 && x < rows[0]!.length && rows[y]![x] !== '#';
}

/** Every tile the road crosses, so a test can check none is blocked. */
function crossed(route: { points: number[] }): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const p = route.points;
  for (let j = 2; j < p.length; j += 2) {
    const steps = Math.max(1, Math.ceil(Math.hypot(p[j]! - p[j - 2]!, p[j + 1]! - p[j - 1]!) * 4));
    for (let s = 0; s <= steps; s++) {
      out.push([Math.round(p[j - 2]! + ((p[j]! - p[j - 2]!) * s) / steps), Math.round(p[j - 1]! + ((p[j + 1]! - p[j - 1]!) * s) / steps)]);
    }
  }
  return out;
}

const WALL = [
  '..............',
  '..............',
  '......#.......',
  '......#.......',
  '......#.......',
  '......#.......',
  '..............',
];

test('on open ground the road is the straight line', () => {
  const route = findRoute(drawn(['..........', '..........', '..........']), 0, 0, 9, 2, 1000);
  assert.equal(route.reached, true);
  assert.deepEqual(route.points, [0, 0, 9, 2]);
  assert.ok(Math.abs(route.length - Math.hypot(9, 2)) < 1e-9);
});

test('a scout goes round a mountain along its edge, not through it', () => {
  const open = drawn(WALL);
  const route = findRoute(open, 1, 4, 12, 4, 1000);
  assert.equal(route.reached, true);
  for (const [x, y] of crossed(route)) assert.ok(open(x, y), `rode over ${x}:${y}`);
  assert.ok(route.length > 11, 'longer than the straight line');
  assert.deepEqual(route.points.slice(-2), [12, 4]);
});

test('a lake and a mountain one beside the other: he goes round one, then the other', () => {
  // The straight line leaves the lake right into the mountain.
  const open = drawn([
    '................',
    '................',
    '....###.###.....',
    '....###.###.....',
    '....###.###.....',
    '................',
    '................',
  ]);
  const route = findRoute(open, 1, 3, 14, 3, 1000);
  assert.equal(route.reached, true);
  for (const [x, y] of crossed(route)) assert.ok(open(x, y), `rode over ${x}:${y}`);
});

test('a target on a mountain or in water: the scout stops beside it', () => {
  const open = drawn(WALL);
  const route = findRoute(open, 1, 3, 6, 3, 1000);
  assert.equal(route.reached, true);
  const [x, y] = route.points.slice(-2) as [number, number];
  assert.ok(Math.max(Math.abs(x - 6), Math.abs(y - 3)) <= 1 && open(x, y));
});

test('a target nobody can reach: the scout stops at the nearest place and says so', () => {
  const lake = drawn([
    '...........',
    '..#######..',
    '..#.....#..',
    '..#.....#..',
    '..#######..',
    '...........',
  ]);
  const route = findRoute(lake, 0, 3, 5, 3, 1000);
  assert.equal(route.reached, false);
  assert.deepEqual(route.points.slice(-2), [5, 5], 'right outside the ring, nearest to the middle');
  // An island inside the lake is the same.
  const deep = findRoute(drawn(['.......', '.#####.', '.#####.', '.#####.', '.......']), 0, 2, 3, 2, 1000);
  assert.equal(deep.reached, false);
  const [x, y] = deep.points.slice(-2) as [number, number];
  assert.equal(Math.hypot(x - 3, y - 2), 2, 'on the shore nearest to the target');
});

test('a scout boxed in by mountains does not ride at all', () => {
  const route = findRoute(drawn(['###', '#.#', '###', '...']), 1, 1, 1, 3, 1000);
  assert.equal(route.reached, false);
  assert.equal(route.length, 0);
});

test('an obstacle against the edge of the world: he turns back and goes round the other side', () => {
  const open = drawn([
    '..........',
    '..........',
    '#######...',
    '..........',
  ]);
  const route = findRoute(open, 0, 3, 0, 0, 1000);
  assert.equal(route.reached, true);
  for (const [x, y] of crossed(route)) assert.ok(open(x, y), `rode over ${x}:${y}`);
});

test('the point on the road and the road behind it', () => {
  const route = findRoute(drawn(WALL), 1, 4, 12, 4, 1000);
  assert.deepEqual(routePoint(route, 0), { x: 1, y: 4 });
  assert.deepEqual(routePoint(route, 1), { x: 12, y: 4 });
  const half = routePoint(route, 0.5);
  const behind = routeBehind(route, 0.5);
  assert.deepEqual(behind.slice(0, 2), [1, 4]);
  assert.deepEqual(behind.slice(-2), [half.x, half.y]);
  assert.deepEqual(routeBehind(route, 1), route.points);
});

test('on the world map the road keeps to open ground and is remembered', () => {
  const seed = DEFAULT_WORLD_SEED;
  let checked = 0;
  for (let k = 0; k < 40; k++) {
    const fx = (k * 211) % 1000;
    const fy = (k * 379) % 1000;
    if (!isOpenGround(seed, fx, fy)) continue;
    const tx = Math.min(999, fx + 150);
    const ty = Math.min(999, (fy + 90) % 1000);
    const route = scoutRoute(seed, fx, fy, tx, ty);
    for (const [x, y] of crossed(route)) assert.ok(isOpenGround(seed, x, y), `rode over ${x}:${y}`);
    assert.equal(scoutRoute(seed, fx, fy, tx, ty), route);
    checked++;
  }
  assert.ok(checked > 20);
});

test('an area sweep: to the square, through it lane by lane on open ground, and home', () => {
  const seed = DEFAULT_WORLD_SEED;
  let from = { x: 300, y: 300 };
  while (!isOpenGround(seed, from.x, from.y)) from = { x: from.x + 1, y: from.y };
  const route = areaRoute(seed, from.x, from.y, 420, 380, 100, 20);
  assert.ok(route.sweep && route.sweep.from > 0 && route.sweep.to > route.sweep.from && route.sweep.to < route.length);
  assert.deepEqual(route.points.slice(0, 2), [from.x, from.y]);
  assert.deepEqual(route.points.slice(-2), [from.x, from.y], 'he comes home');
  for (const [x, y] of crossed(route)) assert.ok(isOpenGround(seed, x, y), `rode over ${x}:${y}`);
  // Five lanes of about 80 tiles each, and the turns between them.
  assert.ok(route.sweep.to - route.sweep.from > 400, `sweep ${route.sweep.to - route.sweep.from}`);
  assert.equal(areaRoute(seed, from.x, from.y, 420, 380, 100, 20), route, 'remembered');
  // The map is cut into squares once and for all: the tile picks the one it lies in.
  assert.deepEqual(areaSquare(10, 995, 100), { x0: 0, y0: 900, x1: 99, y1: 999 });
  assert.deepEqual(areaSquare(420, 380, 100), { x0: 400, y0: 300, x1: 499, y1: 399 });
  assert.deepEqual(areaSquare(499, 300, 100), areaSquare(400, 399, 100));
  assert.notDeepEqual(areaSquare(500, 300, 100), areaSquare(499, 300, 100));
});

test('a sweep of a square a ridge cuts combs one side of it and does not ride through the gate lane by lane', () => {
  // The square X:800–899 Y:200–299 is cut by the ridge of the midlands; the castle is outside, the gate at X:884 Y:365.
  const seed = DEFAULT_WORLD_SEED;
  const from = { x: 901, y: 408 };
  assert.ok(isOpenGround(seed, from.x, from.y));
  for (const [tx, ty, side] of [
    [815, 260, 1],
    [880, 250, 0],
  ] as const) {
    const route = areaRoute(seed, from.x, from.y, tx, ty, 100, 20);
    assert.equal(where(tx, ty).depth, side);
    for (const [x, y] of crossed(route)) assert.ok(isOpenGround(seed, x, y), `rode over ${x}:${y}`);
    // Every lane is on the side of the tile, clear of the ridge.
    const lanes = route.points.filter((_, i) => i % 2 === 0).map((x, i) => [x, route.points[2 * i + 1]!] as const)
      .filter(([x, y]) => x >= 800 && x <= 899 && y >= 200 && y <= 299 && (y - 210) % 20 === 0);
    assert.ok(lanes.length >= 4, `${tx}:${ty} lane ends ${lanes.length}`);
    for (const [x, y] of lanes) assert.equal(where(x, y).depth, side, `lane end ${x}:${y}`);
    // Before: lane after lane through the gate and back, near 2000 tiles; now at most once there and back.
    assert.ok(route.length < 800, `${tx}:${ty} ${route.length}`);
  }
});

test('a scout heads for the target and turns round what he sees, not along every rock to its end', () => {
  // Through the gate at X:708 Y:594 into the heart: the shortest way is about 200 tiles. Before, he went
  // along the whole ridge beyond the gate and back, near 1300 tiles.
  const route = scoutRoute(DEFAULT_WORLD_SEED, 777, 510, 633, 583);
  assert.equal(route.reached, true);
  assert.ok(route.length < 260, `${route.length}`);
  // Pocked ground: a road no more than a third longer than the straight line round its rocks would be.
  for (const [a, b, c, d, best] of [
    [725, 621, 675, 587, 95],
    [831, 482, 913, 581, 148],
    [578, 239, 463, 270, 128],
  ] as const) {
    const road = scoutRoute(DEFAULT_WORLD_SEED, a, b, c, d);
    assert.ok(road.length < best * 1.35, `${a}:${b} to ${c}:${d}: ${road.length}`);
  }
});

test('the strongholds of the throne lands stay reachable among their mountains and lakes', () => {
  for (const s of STRONGHOLDS.filter((s) => zoneAt(s.x, s.y) === 'throne')) {
    // From the fortresses of the heart straight north, east, south and west: cleared ground on every side.
    for (const from of STRONGHOLDS.filter((f) => f.type === 'fortress' && (f.x === 500 || f.y === 500))) {
      const route = scoutRoute(DEFAULT_WORLD_SEED, from.x, from.y, s.x, s.y);
      assert.ok(route.reached, `${s.type} at ${s.x}:${s.y} from ${from.x}:${from.y}`);
    }
  }
});

test('a scout reaches any open tile from any other across the zones: round the ridges and through the gates', () => {
  const rng = createRng(5);
  const pick = (): [number, number] => {
    for (;;) {
      const x = Math.floor(rng() * 1000);
      const y = Math.floor(rng() * 1000);
      if (isOpenGround(DEFAULT_WORLD_SEED, x, y)) return [x, y];
    }
  };
  for (let i = 0; i < 60; i++) {
    const [a, b] = pick();
    const [c, d] = pick();
    const route = scoutRoute(DEFAULT_WORLD_SEED, a, b, c, d);
    assert.ok(route.reached, `${a}:${b} to ${c}:${d}`);
    for (const [x, y] of crossed(route)) assert.ok(isOpenGround(DEFAULT_WORLD_SEED, x, y), `${x}:${y} on the road from ${a}:${b} to ${c}:${d}`);
  }
});
