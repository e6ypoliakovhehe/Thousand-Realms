import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_WORLD_SEED, MAP_SIZE } from './constants.ts';
import { GATES } from './borders.ts';
import { tileAt } from './generator.ts';
import { scoutRoute } from './route.ts';
import { OBJECT, TERRAIN, tileObject, tileTerrain } from './tiles.ts';
import { ZONE_IDS, zoneAt } from './zones.ts';

const SEED = DEFAULT_WORLD_SEED;

test('every gate stands whole: towers of wall and a way through of open ground', () => {
  // Twelve gates out of the Outskirts, eight into the Heart, four into the throne lands: each has a way through.
  for (const [zone, count] of [['midlands', 12], ['heart', 8], ['throne', 4]] as const) {
    const ways = GATES.filter((g) => g.zone === zone && tileTerrain(tileAt(SEED, g.x, g.y)) === TERRAIN.plain);
    assert.ok(ways.length >= count * 2, `${zone}: ${ways.length} tiles of way through`);
  }
  for (const seed of [SEED, 777]) {
    for (const g of GATES) {
      const tile = tileAt(seed, g.x, g.y);
      assert.equal(tileObject(tile), OBJECT.gate, `${g.x}:${g.y}`);
      const way = tileTerrain(tile) === TERRAIN.plain;
      assert.equal(way, (tile >> 6 & 3) === 0, `${g.x}:${g.y}: the middle of the gate is the way, the sides are towers`);
    }
  }
});

test('ridges and walls close every zone off: shut the gates and no road leads from one zone to another', () => {
  const open = new Uint8Array(MAP_SIZE * MAP_SIZE);
  for (let y = 0; y < MAP_SIZE; y++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      const tile = tileAt(SEED, x, y);
      open[y * MAP_SIZE + x] = tileTerrain(tile) === TERRAIN.plain && tileObject(tile) !== OBJECT.gate ? 1 : 0;
    }
  }
  const queue = new Int32Array(MAP_SIZE * MAP_SIZE);
  const regions: string[] = [];
  for (let start = 0; start < open.length; start++) {
    if (!open[start]) continue;
    const zones = new Set<string>();
    let tail = 0;
    queue[tail++] = start;
    open[start] = 0;
    for (let head = 0; head < tail; head++) {
      const at = queue[head]!;
      const x = at % MAP_SIZE;
      zones.add(zoneAt(x, (at - x) / MAP_SIZE));
      for (const n of [x + 1 < MAP_SIZE ? at + 1 : -1, x > 0 ? at - 1 : -1, at + MAP_SIZE, at - MAP_SIZE]) {
        if (n >= 0 && n < open.length && open[n]) {
          open[n] = 0;
          queue[tail++] = n;
        }
      }
    }
    assert.equal(zones.size, 1, `a region at ${start % MAP_SIZE}:${Math.floor(start / MAP_SIZE)} spans ${[...zones].join(', ')}`);
    regions.push([...zones][0]!);
  }
  assert.deepEqual(regions.sort(), [...ZONE_IDS].sort(), 'one region of open ground in each zone');
});

test('a scout rides from the Outskirts to the Throne: through the gates, the only way in', () => {
  for (const [x, y] of [[500, 20], [20, 300], [980, 980]] as const) {
    assert.ok(scoutRoute(SEED, x, y, 500, 500).reached, `from ${x}:${y}`);
  }
});
