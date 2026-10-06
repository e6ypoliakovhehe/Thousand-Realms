import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHUNKS_PER_SIDE, CHUNK_SIZE, DEFAULT_WORLD_SEED, MAP_SIZE, MAP_VERSION, TILES_PER_CHUNK, mapEdition } from './constants.ts';
import { STRONGHOLDS, chunkFromBytes, chunkToBytes, generateChunk, tileAt } from './generator.ts';
import {
  BOSS_LEVELS,
  MONSTER_KINDS,
  OBJECT,
  TERRAIN,
  describeTile,
  isBuildable,
  packTile,
  tileLevel,
  tileObject,
  tileSubtype,
  tileTerrain,
} from './tiles.ts';
import { zoneAt } from './zones.ts';
import { scoutRoute } from './route.ts';
import type { ZoneId } from './zones.ts';

const SEED = DEFAULT_WORLD_SEED;

test('the map splits into 1600 chunks of 625 tiles', () => {
  assert.equal(CHUNKS_PER_SIDE, 40);
  assert.equal(TILES_PER_CHUNK, 625);
  assert.equal(CHUNKS_PER_SIDE * CHUNK_SIZE, MAP_SIZE);
});

test('zone sizes stay near the plan', () => {
  const counts: Record<ZoneId, number> = { outskirts: 0, midlands: 0, heart: 0, throne: 0 };
  for (let y = 0; y < MAP_SIZE; y++) {
    for (let x = 0; x < MAP_SIZE; x++) counts[zoneAt(x, y)]++;
  }
  const near = (n: number, plan: number): boolean => Math.abs(n - plan) < plan * 0.05;
  assert.ok(near(counts.outskirts, 464_000), `outskirts ${counts.outskirts}`);
  assert.ok(near(counts.midlands, 366_000), `midlands ${counts.midlands}`);
  assert.ok(near(counts.heart, 153_000), `heart ${counts.heart}`);
  assert.ok(near(counts.throne, 17_000), `throne ${counts.throne}`);
});

test('zones are rings round the centre, with no straight edges', () => {
  assert.equal(zoneAt(0, 0), 'outskirts');
  assert.equal(zoneAt(999, 999), 'outskirts');
  assert.equal(zoneAt(500, 500), 'throne');
  // Along one row the zones come and go in order, and their edges are not where a square puts them.
  const row = (y: number): string[] => {
    const seen: string[] = [];
    for (let x = 0; x < MAP_SIZE; x++) if (seen.at(-1) !== zoneAt(x, y)) seen.push(zoneAt(x, y));
    return seen;
  };
  assert.deepEqual(row(500), ['outskirts', 'midlands', 'heart', 'throne', 'heart', 'midlands', 'outskirts']);
  const edgeAt = (y: number): number => {
    let x = 0;
    while (zoneAt(x, y) === 'outskirts') x++;
    return x;
  };
  const edges = new Set([400, 450, 500, 550, 600].map(edgeAt));
  assert.ok(edges.size >= 3, `the western edge of the Midlands bends: ${[...edges].join(', ')}`);
});

test('tile packing round-trips', () => {
  const tile = packTile(TERRAIN.plain, OBJECT.resource, 3, 17);
  assert.equal(tileTerrain(tile), TERRAIN.plain);
  assert.equal(tileObject(tile), OBJECT.resource);
  assert.equal(tileSubtype(tile), 3);
  assert.equal(tileLevel(tile), 17);
  assert.equal(describeTile(tile), 'Золотая жила, ур. 17');
  assert.equal(isBuildable(tile), false);
  assert.equal(isBuildable(packTile(TERRAIN.plain)), true);
  assert.equal(isBuildable(packTile(TERRAIN.water)), false);
});

test('generation is deterministic and depends on the seed', () => {
  const a = generateChunk(SEED, 7, 31);
  const b = generateChunk(SEED, 7, 31);
  const other = generateChunk(SEED + 1, 7, 31);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, other);
  assert.equal(a[0], tileAt(SEED, 7 * CHUNK_SIZE, 31 * CHUNK_SIZE));
  assert.equal(a[TILES_PER_CHUNK - 1], tileAt(SEED, 8 * CHUNK_SIZE - 1, 32 * CHUNK_SIZE - 1));
});

test('chunk bytes round-trip', () => {
  const chunk = generateChunk(SEED, 20, 20);
  const bytes = chunkToBytes(chunk);
  assert.equal(bytes.length, 1250);
  assert.deepEqual(chunkFromBytes(bytes), chunk);
  assert.throws(() => chunkFromBytes(new Uint8Array(10)));
});

test('tile budget of the whole map stays within the plan', () => {
  let impassable = 0;
  let throneRelief = 0;
  let resources = 0;
  let monsters = 0;
  let crystalMines = 0;
  let strongholds = 0;
  let bosses = 0;
  const kinds = [0, 0, 0];
  const bossLevels: Record<string, Set<number>> = { outskirts: new Set(), midlands: new Set(), heart: new Set() };
  for (let y = 0; y < MAP_SIZE; y++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      const tile = tileAt(SEED, x, y);
      const zone = zoneAt(x, y);
      if (tileTerrain(tile) !== TERRAIN.plain) impassable++;
      const object = tileObject(tile);
      if (object === OBJECT.resource) {
        resources++;
        const level = tileLevel(tile);
        if (zone === 'outskirts') {
          assert.ok(tileSubtype(tile) <= 2, 'outskirts hold food, wood and stone, no gold');
          assert.ok(level >= 1 && level <= 3);
        }
        if (zone === 'heart') assert.ok(level >= 6 && level <= 10);
      } else if (object === OBJECT.monster) {
        monsters++;
        assert.ok(tileSubtype(tile) < MONSTER_KINDS, 'a camp is of a known kind');
        kinds[tileSubtype(tile)]!++;
      } else if (object === OBJECT.boss) {
        bosses++;
        assert.ok(tileLevel(tile) >= 1 && tileLevel(tile) <= BOSS_LEVELS);
        bossLevels[zone]!.add(tileLevel(tile));
      } else if (object === OBJECT.crystalMine) {
        crystalMines++;
        assert.equal(zone, 'heart', 'crystal mines exist only in the heart zone');
      } else if (object === OBJECT.stronghold) {
        strongholds++;
      }
      if (zone === 'throne' && object !== OBJECT.stronghold) {
        assert.ok(object === OBJECT.none || object === OBJECT.gate, 'nothing to gather or hunt in the throne lands');
        if (tileTerrain(tile) !== TERRAIN.plain) throneRelief++;
      }
    }
  }
  // Mountains and lakes in the throne lands too, about as many as anywhere, and the inner side of their ridge.
  assert.ok(throneRelief > 17_000 * 0.05 && throneRelief < 17_000 * 0.22, `throne relief ${throneRelief}`);
  const total = MAP_SIZE * MAP_SIZE;
  const share = (n: number): number => n / total;
  // Noise mountains and water about 10 %, the ridges between the zones about 3 % more (Р-127).
  assert.ok(share(impassable) > 0.11 && share(impassable) < 0.145, `impassable ${share(impassable)}`);
  assert.ok(share(resources) > 0.055 && share(resources) < 0.065, `resources ${share(resources)}`);
  assert.ok(share(monsters + bosses) > 0.027 && share(monsters + bosses) < 0.033, `monsters ${share(monsters + bosses)}`);
  // Every kind of camp is common, and bosses are rare: a few hundred lairs, weak ones at the edge, strong ones in the heart.
  for (const count of kinds) assert.ok(count > monsters * 0.3 && count < monsters * 0.37, `kinds ${kinds.join(', ')}`);
  assert.ok(bosses >= 500 && bosses <= 1000, `bosses ${bosses}`);
  assert.deepEqual([...bossLevels.outskirts!].sort(), [1, 2]);
  assert.deepEqual([...bossLevels.heart!].sort(), [4, 5]);
  assert.ok(crystalMines >= 30 && crystalMines <= 100, `crystal mines ${crystalMines}`);
  assert.equal(strongholds, 29);
});

test('strongholds stand in their zones with clear ground around', () => {
  const byType = { fort: 0, fortress: 0, citadel: 0, throne: 0 };
  const expectedZone = { fort: 'midlands', fortress: 'heart', citadel: 'throne', throne: 'throne' } as const;
  for (const s of STRONGHOLDS) {
    byType[s.type]++;
    assert.equal(zoneAt(s.x, s.y), expectedZone[s.type], `${s.type} at ${s.x}:${s.y}`);
    assert.equal(tileObject(tileAt(SEED, s.x, s.y)), OBJECT.stronghold);
    assert.equal(tileAt(SEED, s.x + 1, s.y), packTile(TERRAIN.plain));
    assert.equal(tileAt(SEED, s.x - 1, s.y - 1), packTile(TERRAIN.plain));
  }
  assert.deepEqual(byType, { fort: 16, fortress: 8, citadel: 4, throne: 1 });
  assert.equal(new Set(STRONGHOLDS.map((s) => `${s.x}:${s.y}`)).size, STRONGHOLDS.length);
});

test('the generator makes the map of its version: a change of the map raises MAP_VERSION', () => {
  // Pages and browsers keep chunks under the version (Р-091). If this fails, the generator now
  // makes another map: raise MAP_VERSION in constants.ts and write the new pair here.
  const pinned: Record<number, string> = { 1: '23458f52', 2: '300a07f6', 3: 'a44d3cb6', 4: '5273b630', 5: 'a462ce04', 6: '36357619', 7: 'af8ba493' };
  let hash = 0x811c9dc5;
  for (let cy = 0; cy < CHUNKS_PER_SIDE; cy++) {
    for (let cx = 0; cx < CHUNKS_PER_SIDE; cx++) {
      for (const tile of generateChunk(SEED, cx, cy)) hash = Math.imul(hash ^ tile, 0x01000193) >>> 0;
    }
  }
  assert.equal(hash.toString(16), pinned[MAP_VERSION]);
  assert.equal(mapEdition(SEED), `${SEED}-${MAP_VERSION}`);
});

test('every tile of open ground joins every other: no stronghold, node or camp is shut in by rock or water', () => {
  for (const seed of [SEED, 777]) {
    const open = new Uint8Array(MAP_SIZE * MAP_SIZE);
    let total = 0;
    for (let cy = 0; cy < CHUNKS_PER_SIDE; cy++) {
      for (let cx = 0; cx < CHUNKS_PER_SIDE; cx++) {
        const chunk = generateChunk(seed, cx, cy);
        for (let i = 0; i < TILES_PER_CHUNK; i++) {
          if (tileTerrain(chunk[i]!) !== TERRAIN.plain) continue;
          open[(cy * CHUNK_SIZE + Math.floor(i / CHUNK_SIZE)) * MAP_SIZE + cx * CHUNK_SIZE + (i % CHUNK_SIZE)] = 1;
          total++;
        }
      }
    }
    // One flood from the Throne must cover all open ground.
    const start = 500 * MAP_SIZE + 500;
    const queue = new Int32Array(total);
    let tail = 0;
    queue[tail++] = start;
    open[start] = 0;
    for (let head = 0; head < tail; head++) {
      const at = queue[head]!;
      const x = at % MAP_SIZE;
      for (const n of [x + 1 < MAP_SIZE ? at + 1 : -1, x > 0 ? at - 1 : -1, at + MAP_SIZE, at - MAP_SIZE]) {
        if (n >= 0 && n < open.length && open[n]) {
          open[n] = 0;
          queue[tail++] = n;
        }
      }
    }
    assert.equal(tail, total, `seed ${seed}: ${total - tail} tiles of open ground shut in`);
  }
});

test('a stronghold the noise shut in gets a pass cut to open land', () => {
  // The fortress at X:370 Y:630 stood in a closed valley of the default world.
  const route = scoutRoute(SEED, 500, 630, 370, 630);
  assert.ok(route.reached);
  for (const s of STRONGHOLDS) assert.equal(tileObject(tileAt(SEED, s.x, s.y)), OBJECT.stronghold);
});
