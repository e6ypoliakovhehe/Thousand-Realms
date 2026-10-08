import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tileAt } from './map/generator.ts';
import { isBuildable } from './map/tiles.ts';
import { zoneAt } from './map/zones.ts';
import { teleportTileBlock } from './teleport.ts';
import type { TeleportTile } from './teleport.ts';

const SEED = 777;

/** A flat empty tile of the zone, found by walking a row of the map. */
function ground(zone: string, y: number): { x: number; y: number; tile: number } {
  for (let x = 0; x < 1000; x++) {
    const tile = tileAt(SEED, x, y);
    if (zoneAt(x, y) === zone && isBuildable(tile)) return { x, y, tile };
  }
  throw new Error(`no ground in ${zone}`);
}

function tile(over: Partial<TeleportTile> = {}): TeleportTile {
  const at = ground('outskirts', 100);
  return { ...at, from: { x: 1, y: 1 }, occupied: false, landOwner: null, allianceId: null, castleLevel: 1, reachable: true, ...over };
}

test('a free flat tile of an open zone takes the castle', () => {
  assert.equal(teleportTileBlock(tile()), null);
  assert.equal(teleportTileBlock(tile({ landOwner: 5, allianceId: 5 })), null, 'its own alliance’s land');
});

test('the castle’s own tile, a tile off the map, rough or taken ground and foreign land are refused', () => {
  const t = tile();
  assert.equal(teleportTileBlock({ ...t, from: { x: t.x, y: t.y } }), 'bad_tile');
  assert.equal(teleportTileBlock({ ...t, x: -1 }), 'bad_tile');
  assert.equal(teleportTileBlock({ ...t, x: 1.5 }), 'bad_tile');
  assert.equal(teleportTileBlock({ ...t, tile: 0xffffffff }), 'not_ground');
  assert.equal(teleportTileBlock({ ...t, occupied: true }), 'occupied');
  assert.equal(teleportTileBlock({ ...t, landOwner: 3 }), 'foreign_land');
  assert.equal(teleportTileBlock({ ...t, landOwner: 3, allianceId: 4 }), 'foreign_land');
  assert.equal(teleportTileBlock({ ...t, reachable: false }), 'no_road');
});

test('inner zones open with the castle level, the Throne lands never', () => {
  const mid = ground('midlands', 500);
  assert.equal(teleportTileBlock(tile({ ...mid, castleLevel: 9 })), 'zone_closed');
  assert.equal(teleportTileBlock(tile({ ...mid, castleLevel: 10 })), null);
  const throne = ground('throne', 500);
  assert.equal(teleportTileBlock(tile({ ...throne, castleLevel: 30 })), 'zone_closed');
});
