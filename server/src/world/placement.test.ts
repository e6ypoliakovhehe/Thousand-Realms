import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tileAt } from '../../../shared/src/map/generator.ts';
import { isBuildable } from '../../../shared/src/map/tiles.ts';
import { zoneAt } from '../../../shared/src/map/zones.ts';
import type { ZoneId } from '../../../shared/src/map/zones.ts';
import { createRng } from '../../../shared/src/rng.ts';
import { findSpotInZone } from './placement.ts';

const world = { seed: 777, isOccupied: () => false, countCastles: () => 0 };

test('a teleport’s random tile is flat free ground of the asked zone, and only what the caller accepts', () => {
  for (const zone of ['outskirts', 'midlands', 'heart'] as ZoneId[]) {
    const rng = createRng(42);
    for (let i = 0; i < 5; i++) {
      const spot = findSpotInZone(world, zone, rng, (x) => x % 2 === 0);
      assert.ok(spot, zone);
      assert.equal(zoneAt(spot.x, spot.y), zone);
      assert.ok(isBuildable(tileAt(world.seed, spot.x, spot.y)));
      assert.equal(spot.x % 2, 0);
    }
  }
  assert.equal(findSpotInZone(world, 'outskirts', createRng(1), () => false), null);
});
