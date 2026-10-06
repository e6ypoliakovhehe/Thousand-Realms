import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { BUILDING_IDS, PRODUCTION_BUILDINGS } from '../../shared/src/balance/types.ts';
import { maxPlotCount } from '../../shared/src/plots.ts';
import {
  CITY,
  FIXED_BUILDINGS,
  FIXED_SPOTS,
  WALL,
  WALL_THICK,
  boundsOf,
  drawOrder,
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
    assert.ok(spot.size >= 1.5, `${spotId(key)} is big enough to tap`);
    assert.ok(spot.height > 0, `${spotId(key)} has a silhouette`);
  }
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      assert.ok(!overlap(spotOf(keys[i]!), spotOf(keys[j]!)), `${spotId(keys[i]!)} and ${spotId(keys[j]!)} overlap`);
    }
  }
});

test('buildings with a place of their own stand inside the wall, the plots lie outside it', () => {
  for (const building of FIXED_BUILDINGS) {
    const b = box(FIXED_SPOTS[building]);
    assert.ok(b.left >= WALL.left && b.top >= WALL.top, `${building} is inside the wall`);
    // The gate is the wall itself; everything else keeps clear of it.
    if (building !== 'wall') assert.ok(b.right <= WALL.right && b.bottom <= WALL.bottom, `${building} is inside the wall`);
  }
  for (let plot = 0; plot < maxPlotCount(balance); plot++) {
    const b = box(plotSpot(plot));
    assert.ok(b.left >= CITY + WALL_THICK || b.top >= CITY + WALL_THICK, `plot ${plot} is in the yard`);
  }
});

test('the yard grows by a belt when eight plots are full, along both faces of the wall in turn', () => {
  assert.equal(tileExtent(1), tileExtent(8));
  assert.ok(tileExtent(9) > tileExtent(8));
  assert.ok(scenePicture(9).width > scenePicture(8).width);
  // Plots 0 and 1 mirror each other on the two faces; plot 8 lies behind plot 0.
  assert.equal(plotSpot(0).y, plotSpot(1).x);
  assert.equal(plotSpot(0).x, plotSpot(1).y);
  assert.equal(plotSpot(8).x, plotSpot(0).x);
  assert.ok(plotSpot(8).y > plotSpot(0).y);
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
  const beside = project(spot.x + spot.size + 0.6, spot.y - 0.6, 0, picture);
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
  assert.ok(at('b:wall') < at('p:0'));
});

test('a tap picks the surface under the finger, not the tall silhouette behind it', () => {
  const picture = scenePicture(15);
  const places = FIXED_BUILDINGS.map((building) => ({ building, spot: FIXED_SPOTS[building] }));
  // The roofs of the buildings behind the keep lie inside the keep's silhouette; the tap still means them.
  for (const building of ['academy', 'embassy', 'warehouse', 'heroHall'] as const) {
    const spot = FIXED_SPOTS[building];
    const roof = project(spot.x + spot.size / 2, spot.y + spot.size / 2, spot.height * 0.7, picture);
    assert.ok(pointInPolygon(roof, spotPolygon(FIXED_SPOTS.castle, picture)) || building === 'heroHall', `${building} is under the keep's silhouette`);
    assert.equal(pickSpot(roof, places, picture)?.building, building);
    const foot = project(spot.x + spot.size / 2, spot.y + spot.size, 0.1, picture);
    assert.equal(pickSpot(foot, places, picture)?.building, building);
  }
  // The keep itself, at its donjon and at its foot.
  const keep = FIXED_SPOTS.castle;
  assert.equal(pickSpot(project(keep.x + 2, keep.y + 2, 3, picture), places, picture)?.building, 'castle');
  assert.equal(pickSpot(project(keep.x + 2, keep.y + 4, 0.2, picture), places, picture)?.building, 'castle');
  // Grass beside the city belongs to no place.
  assert.equal(pickSpot(project(-3, 14, 0, picture), places, picture), null);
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

test('the gate stands in the middle of the front-left face, and the road between the plots is clear', () => {
  const gate = FIXED_SPOTS.wall;
  assert.ok(gate.x < CITY / 2 && gate.x + gate.size > CITY / 2, 'the gate is centred on the face');
  assert.ok(gate.y + gate.size > CITY + WALL_THICK, 'the gate reaches through the wall');
  for (let plot = 0; plot < 16; plot++) {
    const b = box(plotSpot(plot));
    const onRoadFace = b.top >= CITY + WALL_THICK;
    if (onRoadFace) assert.ok(b.right <= CITY / 2 - 0.5 || b.left >= CITY / 2 + 0.4, `plot ${plot} keeps clear of the road`);
  }
});
