import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { BUILDING_IDS, PRODUCTION_BUILDINGS } from '../../shared/src/balance/types.ts';
import { maxPlotCount } from '../../shared/src/plots.ts';
import {
  CITY,
  GATE_Y,
  MOAT_TO,
  FILLER_SPOTS,
  FIXED_BUILDINGS,
  FIXED_SPOTS,
  FREE_SPOTS,
  HALF_H,
  HALF_W,
  OUTSIDE_WALL,
  PLOT_SPOTS,
  WALL,
  WALL_THICK,
  YARD_FROM,
  footpathOf,
  nearestRoad,
  yardRoads,
  boundsOf,
  cityLanes,
  drawOrder,
  fillerCount,
  fillerHeight,
  insideCity,
  plotSpot,
  pickSpot,
  pointInPolygon,
  project,
  scenePicture,
  spotId,
  spotOf,
  spotPolygon,
  standingOf,
  surfaceHeight,
  tileExtent,
  unproject,
} from './cityLayout.ts';
import type { Spot, SpotKey, Standing } from './cityLayout.ts';

const balance = loadBalance();

const box = (spot: Spot): { left: number; top: number; right: number; bottom: number } => ({
  left: spot.x,
  top: spot.y,
  right: spot.x + spot.size,
  bottom: spot.y + spot.size,
});

function overlap(a: Spot, b: Spot): boolean {
  const p = box(a);
  const q = box(b);
  return p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom;
}

const allKeys = (plots: number): SpotKey[] => [
  ...FIXED_BUILDINGS.map((building) => ({ kind: 'building' as const, building })),
  ...Array.from({ length: plots }, (_, plot) => ({ kind: 'plot' as const, plot })),
];

test('every building has a place: its own inside the wall, or a plot of the yard', () => {
  assert.deepEqual([...FIXED_BUILDINGS, ...PRODUCTION_BUILDINGS].sort(), [...BUILDING_IDS].sort());
  assert.deepEqual(Object.keys(FIXED_SPOTS).sort(), [...FIXED_BUILDINGS].sort());
  for (const id of PRODUCTION_BUILDINGS) assert.equal((FIXED_SPOTS as Record<string, Spot>)[id], undefined, `${id} has no place of its own`);
});

test('no two places overlap, and all of them fit into the picture', () => {
  const plots = maxPlotCount(balance);
  const keys = allKeys(plots);
  assert.equal(new Set(keys.map(spotId)).size, keys.length);
  const picture = scenePicture(plots);
  for (const key of keys) {
    const spot = spotOf(key);
    const b = boundsOf(spotPolygon(spot, picture));
    assert.ok(b.left >= 0 && b.right <= picture.width && b.top >= 0 && b.bottom <= picture.height, `${spotId(key)} is inside the picture`);
    // A finger needs room: no place is narrower than a tile and a half.
    assert.ok(spot.size >= 1.2, `${spotId(key)} is big enough to tap`);
    assert.ok(spot.height > 0, `${spotId(key)} has a silhouette`);
  }
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      assert.ok(!overlap(spotOf(keys[i]!), spotOf(keys[j]!)), `${spotId(keys[i]!)} and ${spotId(keys[j]!)} overlap`);
    }
  }
});

test('buildings with a place of their own stand inside the octagon of the wall, the plots lie beyond the moat', () => {
  for (const building of FIXED_BUILDINGS) {
    if (building === 'wall') continue;
    const b = box(FIXED_SPOTS[building]);
    if (OUTSIDE_WALL.includes(building)) {
      // The builder's hut stands on the grass beyond the moat, off the roads of the yard.
      for (const [x, y] of [
        [b.left, b.top],
        [b.right, b.top],
        [b.right, b.bottom],
        [b.left, b.bottom],
      ]) {
        assert.ok(!insideCity(x!, y!, -MOAT_TO - 0.3), `${building} keeps off the moat at its corner ${x}:${y}`);
        assert.ok(nearestRoad([x!, y!], yardRoads()).d > 0.5, `${building} keeps off the roads`);
      }
      continue;
    }
    assert.ok(b.left >= WALL.left && b.top >= WALL.top && b.right <= WALL.right && b.bottom <= WALL.bottom, `${building} is inside the wall`);
    for (const [x, y] of [
      [b.left, b.top],
      [b.right, b.top],
      [b.right, b.bottom],
      [b.left, b.bottom],
    ]) assert.ok(insideCity(x!, y!), `${building} keeps off the cut corners`);
  }
  for (const f of FILLER_SPOTS) {
    for (const [x, y] of [
      [f.x, f.y],
      [f.x + f.w, f.y],
      [f.x + f.w, f.y + f.d],
      [f.x, f.y + f.d],
    ]) assert.ok(insideCity(x!, y!), `a filler house at ${f.x}:${f.y} is inside the city`);
  }
  for (let plot = 0; plot < maxPlotCount(balance); plot++) {
    const b = box(plotSpot(plot));
    assert.ok(b.left >= YARD_FROM || b.top >= YARD_FROM, `plot ${plot} is beyond the moat`);
    for (const [x, y] of [
      [b.left, b.top],
      [b.right, b.top],
      [b.right, b.bottom],
      [b.left, b.bottom],
    ]) assert.ok(!insideCity(x!, y!, -MOAT_TO - 0.3), `plot ${plot} keeps off the moat at its corner ${x}:${y}`);
  }
  assert.ok(insideCity(CITY / 2, CITY / 2) && !insideCity(0.5, 0.5) && !insideCity(CITY - 0.5, CITY - 0.5) && !insideCity(-1, 5));
  void WALL_THICK;
});

test('there is air between the places: no two closer than 0.8 tiles, the keep clear of its neighbours by 1.5', () => {
  const gap = (a: Spot, b: Spot): number => {
    const dx = Math.max(a.x - (b.x + b.size), b.x - (a.x + a.size));
    const dy = Math.max(a.y - (b.y + b.size), b.y - (a.y + a.size));
    return Math.max(dx, dy);
  };
  const names = FIXED_BUILDINGS.filter((id) => id !== 'wall');
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = names[i]!;
      const b = names[j]!;
      const least = a === 'castle' || b === 'castle' ? 1.5 : 0.8;
      assert.ok(gap(FIXED_SPOTS[a], FIXED_SPOTS[b]) >= least - 1e-9, `${a} and ${b} have air between them`);
    }
  }
  for (const f of FILLER_SPOTS) {
    const fs: Spot = { x: f.x, y: f.y, size: Math.max(f.w, f.d), height: 1 };
    for (const id of names) assert.ok(gap(fs, FIXED_SPOTS[id]) >= 0.2, `filler ${f.x}:${f.y} keeps off ${id}`);
  }
  // The places kept for buildings to come lie inside the wall, with the same air around them, and no filler house stands there.
  for (const free of FREE_SPOTS) {
    for (const [x, y] of [
      [free.x, free.y],
      [free.x + free.size, free.y],
      [free.x + free.size, free.y + free.size],
      [free.x, free.y + free.size],
    ]) assert.ok(insideCity(x!, y!), `the free place at ${free.x}:${free.y} is inside the city`);
    for (const id of names) assert.ok(gap(free, FIXED_SPOTS[id]) >= (id === 'castle' ? 1.5 : 0.8) - 1e-9, `the free place at ${free.x}:${free.y} keeps off ${id}`);
    for (const f of FILLER_SPOTS) assert.ok(gap({ x: f.x, y: f.y, size: Math.max(f.w, f.d), height: 1 }, free) >= 0.2, `filler ${f.x}:${f.y} keeps off the free place`);
  }
  assert.equal(fillerCount(1), 1);
  assert.ok(fillerCount(12) > fillerCount(3));
  assert.equal(fillerCount(30), FILLER_SPOTS.length);
  // The fillers are of several kinds, and every kind has a height for the order of drawing.
  assert.ok(new Set(FILLER_SPOTS.map((f) => f.kind)).size >= 4);
  for (const f of FILLER_SPOTS) assert.ok(fillerHeight(f) > 0.5 && fillerHeight(f) < 3, `filler ${f.kind} has a sensible height`);
  assert.ok(fillerHeight({ x: 0, y: 0, w: 0.8, d: 0.7, along: 'x', kind: 'tall' }) > fillerHeight({ x: 0, y: 0, w: 0.8, d: 0.7, along: 'x', kind: 'stall' }));
});

test('the yard grows outward as plots open, on both sides of the city, and more plots than listed still have a place', () => {
  assert.ok(tileExtent(15) > tileExtent(5));
  assert.ok(scenePicture(15).width > scenePicture(5).width);
  // The first two plots lie on the two faces of the city.
  assert.ok(plotSpot(0).x >= YARD_FROM && plotSpot(1).y >= YARD_FROM);
  // The plots fill the front corner too (the bottom of the screen), not only the sides of the road.
  const listed = PLOT_SPOTS.length;
  assert.ok(listed >= maxPlotCount(balance), 'every plot the tables open has a listed place');
  assert.ok(Array.from({ length: maxPlotCount(balance) }, (_, i) => plotSpot(i)).filter((s) => s.x > CITY && s.y > CITY).length >= 5, 'several plots lie beyond the front corner');
  // Plots keep air between them: at least 0.4 tiles.
  for (let i = 0; i < listed; i++) {
    for (let j = i + 1; j < listed; j++) {
      const a = plotSpot(i);
      const b = plotSpot(j);
      const gap = Math.max(a.x - (b.x + b.size), b.x - (a.x + a.size), a.y - (b.y + b.size), b.y - (a.y + a.size));
      assert.ok(gap >= 0.4 - 1e-9, `plots ${i} and ${j} have air between them`);
    }
  }
  // Plots past the list keep going along the road without overlapping.
  const a = plotSpot(listed);
  const b = plotSpot(listed + 1);
  const c = plotSpot(listed + 2);
  assert.ok(a.x >= YARD_FROM && !overlap(a, b) && !overlap(a, c) && !overlap(b, c));
  for (let i = 0; i < listed; i++) assert.ok(!overlap(plotSpot(i), a), `plot ${i} and plot ${listed} do not overlap`);
  // Every lane inside the city stays inside it.
  for (const lane of cityLanes()) for (const [x, y] of lane) assert.ok(insideCity(x, y, -0.4), `lane point ${x}:${y} is in the city`);
  assert.ok(cityLanes().length >= 2 + FIXED_BUILDINGS.length - 2 - OUTSIDE_WALL.length);
});

test('a tile projected onto the picture comes back as the same tile', () => {
  const picture = scenePicture(15);
  for (const [x, y] of [
    [0, 0],
    [10, 10],
    [3.5, 7.25],
    [-0.5, 12],
  ]) {
    const p = project(x!, y!, 0, picture);
    const back = unproject(p.x, p.y, picture);
    assert.ok(Math.abs(back.x - x!) < 1e-9 && Math.abs(back.y - y!) < 1e-9);
  }
  // The top corner of the city is the top of the picture, under the headroom; the picture is symmetric.
  const top = project(0, 0, 0, picture);
  assert.equal(top.x, picture.width / 2);
  assert.equal(top.y, picture.originY);
  // The camera is steeper than classic isometry (Р-131).
  assert.ok(HALF_H / HALF_W > 0.6 && HALF_H / HALF_W < 0.75);
});

test('the silhouette of a place holds its roof and its foot, and not the ground beside it', () => {
  const picture = scenePicture(15);
  const spot = FIXED_SPOTS.castle;
  const polygon = spotPolygon(spot, picture);
  const middle = project(spot.x + 2, spot.y + 2, spot.height / 2, picture);
  assert.ok(pointInPolygon(middle, polygon));
  const roof = project(spot.x + 2, spot.y + 2, spot.height - 0.1, picture);
  assert.ok(pointInPolygon(roof, polygon));
  const foot = project(spot.x + 2, spot.y + 2, 0, picture);
  assert.ok(pointInPolygon(foot, polygon));
  // Beside the right corner there is only ground.
  const beside = project(spot.x + spot.size + 0.8, spot.y - 0.8, 0, picture);
  assert.ok(!pointInPolygon(beside, polygon));
  const below = project(spot.x + spot.size + 0.3, spot.y + spot.size + 0.3, 0, picture);
  assert.ok(!pointInPolygon(below, polygon));
});

test('what stands behind is drawn first', () => {
  const stable: Standing = { x0: 0.4, y0: 8, x1: 2.4, y1: 10, height: 1.3 };
  const frontWall: Standing = { x0: 0, y0: 10, x1: 1, y1: 10.5, height: 0.9 };
  const backWall: Standing = { x0: 0, y0: -0.5, x1: 1, y1: 0, height: 0.9 };
  const academy: Standing = { x0: 0, y0: 0, x1: 2, y1: 2, height: 2.1 };
  const farAway: Standing = { x0: 20, y0: 0, x1: 22, y1: 2, height: 1 };
  const order = drawOrder([frontWall, stable, academy, backWall, farAway]);
  const at = (i: number): number => order.indexOf(i);
  assert.ok(at(3) < at(2), 'the north wall before the academy');
  assert.ok(at(1) < at(0), 'the stable before the south wall in front of it');
  assert.ok(at(2) < at(1), 'the academy before the stable');
  assert.equal(order.length, 5);
  assert.deepEqual([...order].sort(), [0, 1, 2, 3, 4]);
});

test('the keep is drawn after what stands behind it and before what stands in front', () => {
  const picture = scenePicture(15);
  void picture;
  const keys = allKeys(15);
  const order = drawOrder(keys.map((key) => standingOf(spotOf(key))));
  const at = (id: string): number => order.indexOf(keys.findIndex((key) => spotId(key) === id));
  assert.ok(at('b:academy') < at('b:castle'));
  assert.ok(at('b:castle') < at('b:siegeWorkshop'));
  assert.ok(at('b:stable') < at('b:wall'));
  assert.ok(at('b:wall') < at('p:6'));
});

test('a tap picks the surface under the finger, not the tall silhouette behind it', () => {
  const picture = scenePicture(15);
  const places = FIXED_BUILDINGS.map((building) => ({ building, spot: FIXED_SPOTS[building] }));
  // The roofs of the buildings behind the keep may lie inside the keep's silhouette; the tap still means them.
  let covered = 0;
  for (const building of ['academy', 'embassy', 'warehouse', 'heroHall'] as const) {
    const spot = FIXED_SPOTS[building];
    const roof = project(spot.x + spot.size / 2, spot.y + spot.size / 2, spot.height * 0.7, picture);
    if (pointInPolygon(roof, spotPolygon(FIXED_SPOTS.castle, picture))) covered++;
    assert.equal(pickSpot(roof, places, picture)?.building, building);
    // Low on the wall, over the middle of the footprint: the hall of the keep may hide the very foot of a building behind it.
    const low = project(spot.x + spot.size / 2, spot.y + spot.size / 2, 0.3, picture);
    assert.equal(pickSpot(low, places, picture)?.building, building);
  }
  // The keep itself, at its donjon and at its foot.
  const keep = FIXED_SPOTS.castle;
  assert.equal(pickSpot(project(keep.x + 2, keep.y + 2, 2.5, picture), places, picture)?.building, 'castle');
  assert.equal(pickSpot(project(keep.x + 2, keep.y + 4, 0.2, picture), places, picture)?.building, 'castle');
  // A slim tower in front of a hall: the tower, even high up its body.
  const tower = FIXED_SPOTS.watchtower;
  assert.equal(pickSpot(project(tower.x + 0.6, tower.y + 1.2, tower.height * 0.6, picture), places, picture)?.building, 'watchtower');
  // The gate before the stable: the gate.
  const gate = FIXED_SPOTS.wall;
  assert.equal(pickSpot(project(gate.x + 1.4, gate.y + 0.7, gate.height * 0.6, picture), places, picture)?.building, 'wall');
  void covered;
  // Grass beside the city belongs to no place.
  assert.equal(pickSpot(project(-3, 16, 0, picture), places, picture), null);
});

test('the surface height of a place grows from its foot to its roof and is unknown beside it', () => {
  const picture = scenePicture(15);
  const spot = FIXED_SPOTS.barracks;
  const foot = surfaceHeight(project(spot.x + 1, spot.y + 2, 0, picture), spot, picture);
  // Over the back corner nothing of the place lies lower than its roof.
  const roof = surfaceHeight(project(spot.x, spot.y, 1.2, picture), spot, picture);
  assert.ok(foot !== null && Math.abs(foot) < 1e-9);
  assert.ok(roof !== null && Math.abs(roof - 1.2) < 1e-9);
  assert.equal(surfaceHeight(project(spot.x, spot.y, 5, picture), spot, picture), null);
  assert.equal(surfaceHeight(project(spot.x + 3, spot.y - 1, 0, picture), spot, picture), null);
});

test('the gate stands in the middle of the front-right face, and the road between the plots is clear', () => {
  const gate = FIXED_SPOTS.wall;
  assert.ok(gate.y < CITY / 2 && gate.y + gate.size > CITY / 2, 'the gate is centred on the face');
  assert.ok(gate.x + gate.size > CITY + WALL_THICK, 'the gate reaches through the wall');
  const roads = yardRoads();
  for (let plot = 0; plot < maxPlotCount(balance) + 2; plot++) {
    const b = box(plotSpot(plot));
    const onRoadFace = b.left >= CITY + WALL_THICK;
    if (onRoadFace) assert.ok(b.bottom <= CITY / 2 - 0.5 || b.top >= CITY / 2 + 0.4, `plot ${plot} keeps clear of the road`);
    // No road runs over a plot: its edges keep 0.7 tiles from every road.
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      for (const pt of [
        [b.left + (b.right - b.left) * t, b.top],
        [b.left + (b.right - b.left) * t, b.bottom],
        [b.left, b.top + (b.bottom - b.top) * t],
        [b.right, b.top + (b.bottom - b.top) * t],
      ] as const) assert.ok(nearestRoad(pt, roads).d >= 0.7 - 1e-9, `plot ${plot} keeps off the roads at ${pt[0]}:${pt[1]}`);
    }
    // Its footpath starts at the plot's edge and ends on a road.
    const path = footpathOf(plotSpot(plot), roads);
    const [sx, sy] = path[0]!;
    const near = (u: number, v: number): boolean => Math.abs(u - v) < 1e-9;
    const onEdge = near(sx, b.left) || near(sx, b.right) || near(sy, b.top) || near(sy, b.bottom);
    assert.ok(onEdge && sx >= b.left - 1e-9 && sx <= b.right + 1e-9 && sy >= b.top - 1e-9 && sy <= b.bottom + 1e-9, `footpath of plot ${plot} leaves its edge`);
    assert.ok(nearestRoad(path[path.length - 1]!, roads).d < 1e-6, `footpath of plot ${plot} reaches a road`);
  }
  // Every listed plot has a road at its side: its nearest edge is no further than 0.9 from the road's middle.
  for (let plot = 0; plot < PLOT_SPOTS.length; plot++) {
    const b = box(plotSpot(plot));
    let nearest = Infinity;
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      for (const pt of [
        [b.left + (b.right - b.left) * t, b.top],
        [b.left + (b.right - b.left) * t, b.bottom],
        [b.left, b.top + (b.bottom - b.top) * t],
        [b.right, b.top + (b.bottom - b.top) * t],
      ] as const) nearest = Math.min(nearest, nearestRoad(pt, roads).d);
    }
    assert.ok(nearest <= 0.9, `plot ${plot} has a road at its side (${nearest.toFixed(2)})`);
  }
  // The roads begin at the gate and go round the front corner.
  assert.ok(roads.length >= 3 && roads[0]![0]![1] === GATE_Y && roads[1]!.some(([x, y]) => x + y > 2 * CITY));
});
