import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { BUILDING_IDS, PRODUCTION_BUILDINGS } from '../../shared/src/balance/types.ts';
import { maxPlotCount } from '../../shared/src/plots.ts';
import { FIXED_BUILDINGS, FIXED_SPOTS, SCENE_WIDTH, WALL, plotSpot, sceneHeight, spotId, spotOf } from './cityLayout.ts';
import type { Spot, SpotKey } from './cityLayout.ts';

const balance = loadBalance();

const box = (spot: Spot): { left: number; top: number; right: number; bottom: number } => ({
  left: spot.x - spot.size / 2,
  top: spot.y - spot.size / 2,
  right: spot.x + spot.size / 2,
  bottom: spot.y + spot.size / 2,
});

function overlap(a: Spot, b: Spot): boolean {
  const p = box(a);
  const q = box(b);
  return p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom;
}

test('every building has a place: its own inside the wall, or a plot of the yard', () => {
  assert.deepEqual([...FIXED_BUILDINGS, ...PRODUCTION_BUILDINGS].sort(), [...BUILDING_IDS].sort());
  assert.deepEqual(Object.keys(FIXED_SPOTS).sort(), [...FIXED_BUILDINGS].sort());
  for (const id of PRODUCTION_BUILDINGS) assert.equal((FIXED_SPOTS as Record<string, Spot>)[id], undefined, `${id} has no place of its own`);
});

test('no two places overlap, and all of them fit into the picture', () => {
  const plots = maxPlotCount(balance);
  const keys: SpotKey[] = [
    ...FIXED_BUILDINGS.map((building) => ({ kind: 'building' as const, building })),
    ...Array.from({ length: plots }, (_, plot) => ({ kind: 'plot' as const, plot })),
  ];
  assert.equal(new Set(keys.map(spotId)).size, keys.length);
  const height = sceneHeight(plots);
  for (const key of keys) {
    const b = box(spotOf(key));
    assert.ok(b.left >= 0 && b.right <= SCENE_WIDTH && b.top >= 0 && b.bottom <= height, `${spotId(key)} is inside the picture`);
    // A finger needs room: no place is smaller than an eighth of the width.
    assert.ok(spotOf(key).size >= SCENE_WIDTH / 8, `${spotId(key)} is big enough to tap`);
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
    assert.ok(b.left >= WALL.left && b.right <= WALL.right && b.top >= WALL.top, `${building} is inside the wall`);
    // The gate is the wall itself; everything else keeps clear of it.
    if (building !== 'wall') assert.ok(b.bottom <= WALL.bottom, `${building} is above the south wall`);
  }
  for (let plot = 0; plot < maxPlotCount(balance); plot++) {
    assert.ok(box(plotSpot(plot)).top > WALL.bottom, `plot ${plot} is in the yard`);
  }
});

test('the picture grows by a row when the yard needs one more', () => {
  assert.equal(sceneHeight(1), sceneHeight(5));
  assert.ok(sceneHeight(6) > sceneHeight(5));
  assert.equal(plotSpot(5).x, plotSpot(0).x);
  assert.ok(plotSpot(5).y > plotSpot(0).y);
});
