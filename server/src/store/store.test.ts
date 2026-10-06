import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { advance, buildingLevel, createCity, startUpgrade } from '../../../shared/src/city.ts';
import { tileAt } from '../../../shared/src/map/generator.ts';
import { isBuildable } from '../../../shared/src/map/tiles.ts';
import { zoneAt } from '../../../shared/src/map/zones.ts';
import { createRng } from '../../../shared/src/rng.ts';
import { GameError, createGame } from '../game.ts';
import { loadBalance } from '../loadBalance.ts';
import { OUTSKIRTS_CHUNK_COUNT, findCastleSpot } from '../world/placement.ts';
import { CLIENT_ERROR_KINDS, openStore } from './store.ts';

const balance = loadBalance();
const SEED = 777;

test('a city with a running build survives a restart of the server', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-'));
  const path = join(dir, 'nested', 'game.db');
  try {
    let store = openStore(path);
    const started = startUpgrade(createCity(balance, 1000), balance, 'farm', 1000);
    assert.ok(started.ok);
    store.createPlayerWithCity(7, 'Лев', started.city, 10, 20, 1000);
    store.close();

    store = openStore(path);
    assert.deepEqual(store.getPlayer(7), { id: 7, name: 'Лев', createdAt: 1000, lastSeenAt: 1000 });
    const record = store.getCity(7);
    assert.ok(record);
    assert.deepEqual(record.city, started.city);
    assert.deepEqual([record.x, record.y], [10, 20]);
    // The build finishes on schedule after the restart.
    const done = advance(record.city, balance, started.order.finishAt);
    assert.equal(buildingLevel(done, 'farm'), 1);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('two castles never share a tile and a failed creation leaves nothing behind', () => {
  const store = openStore(':memory:');
  const city = createCity(balance, 0);
  store.createPlayerWithCity(1, 'А', city, 5, 5, 0);
  assert.throws(() => store.createPlayerWithCity(2, 'Б', city, 5, 5, 0));
  assert.equal(store.getPlayer(2), null, 'the player row is rolled back with the city');
  assert.throws(() => store.createPlayerWithCity(1, 'А', city, 6, 6, 0));
  assert.equal(store.totalCastles(), 1);
  assert.equal(store.isOccupied(5, 5), true);
  assert.equal(store.isOccupied(6, 6), false);
  store.close();
});

test('castle queries respect the rectangle and report the saved level', () => {
  const store = openStore(':memory:');
  const city = createCity(balance, 0);
  store.createPlayerWithCity(1, 'А', city, 0, 0, 0);
  store.createPlayerWithCity(2, 'Б', city, 24, 24, 0);
  store.createPlayerWithCity(3, 'В', city, 25, 0, 0);
  assert.equal(store.countCastles(0, 0, 24, 24), 2);
  assert.deepEqual(
    store.castlesIn(0, 0, 24, 24, 0).map((c) => c.playerId),
    [1, 2],
  );
  store.saveCity(2, { ...city, buildings: { castle: 4 } }, 50);
  assert.equal(store.castlesIn(24, 24, 24, 24, 50)[0]?.level, 4);
  assert.throws(() => store.saveCity(99, city, 0), /does not exist/);
  store.touchPlayer(1, 'Новое имя', 77);
  assert.deepEqual(store.getPlayer(1), { id: 1, name: 'Новое имя', createdAt: 0, lastSeenAt: 77 });
  store.close();
});

test('the map shows a castle upgrade from the moment it finishes, even if the owner is away', () => {
  const store = openStore(':memory:');
  const game = createGame({ store, balance, worldSeed: SEED, now: () => 0 });
  game.ensurePlayer(1, 'А');
  const outcome = game.upgrade(1, 'castle');
  assert.ok(outcome.ok);
  const finishAt = outcome.view.city.buildQueue!.finishAt;
  const { x, y } = outcome.view.position;
  assert.equal(store.castlesIn(x, y, x, y, finishAt - 1)[0]?.level, 1);
  assert.equal(store.castlesIn(x, y, x, y, finishAt)[0]?.level, 2);
  assert.equal(store.castlesIn(x, y, x, y, finishAt + 30 * 86_400_000)[0]?.level, 2);
  store.close();
});

test('new castles land on free buildable outskirts tiles and spread out', () => {
  assert.equal(OUTSKIRTS_CHUNK_COUNT, 682, "chunks wholly outside the bending edge of the Midlands");
  const store = openStore(':memory:');
  const game = createGame({ store, balance, worldSeed: SEED, now: () => 0 });
  const seen = new Set<string>();
  const chunks = new Set<string>();
  for (let id = 1; id <= 300; id++) {
    game.ensurePlayer(id, `Игрок ${id}`);
    const { position } = game.getCity(id);
    assert.equal(zoneAt(position.x, position.y), 'outskirts');
    assert.ok(isBuildable(tileAt(SEED, position.x, position.y)), `tile ${position.x}:${position.y} is buildable`);
    const key = `${position.x}:${position.y}`;
    assert.ok(!seen.has(key), 'no two players share a tile');
    seen.add(key);
    chunks.add(`${Math.floor(position.x / 25)}:${Math.floor(position.y / 25)}`);
  }
  assert.equal(store.totalCastles(), 300);
  assert.ok(chunks.size > 150, `300 castles spread over ${chunks.size} chunks`);
  store.close();
});

test('placement gives up cleanly when nothing is free', () => {
  const full = { seed: SEED, isOccupied: () => true, countCastles: () => 625 };
  assert.equal(findCastleSpot(full, createRng(1)), null);
  const store = openStore(':memory:');
  const blocked = { ...store, isOccupied: () => true };
  const game = createGame({ store: blocked, balance, worldSeed: SEED, now: () => 0 });
  assert.throws(
    () => game.ensurePlayer(1, 'А'),
    (error: unknown) => error instanceof GameError && error.code === 'map_full',
  );
  store.close();
});

test('names are trimmed, shortened and never empty', () => {
  const store = openStore(':memory:');
  const game = createGame({ store, balance, worldSeed: SEED, now: () => 0 });
  assert.equal(game.ensurePlayer(1, '  Лев   Николаевич  ').name, 'Лев Николаевич');
  assert.equal(game.ensurePlayer(2, '').name, 'Игрок 2');
  assert.equal(game.ensurePlayer(3, 'я'.repeat(100)).name.length, 32);
  // Emoji are cut whole, control characters are dropped, and the stored name is what is returned.
  const emoji = game.ensurePlayer(4, `A${'😀'.repeat(40)}`).name;
  assert.equal(Array.from(emoji).length, 32);
  assert.ok(!/[\ud800-\udbff]$/.test(emoji), 'the name does not end with half of an emoji');
  assert.equal(game.ensurePlayer(5, 'a\u0000b\u200b').name, 'a b');
  assert.equal(game.ensurePlayer(6, '\u0000\u0007').name, 'Игрок 6');
  assert.equal(store.getPlayer(4)?.name, emoji);
  // A returning player gets the new name, the same city.
  const before = game.getCity(1).position;
  assert.equal(game.ensurePlayer(1, 'Лев').name, 'Лев');
  assert.deepEqual(game.getCity(1).position, before);
  store.close();
});

test('page errors are counted by kind, the latest first, and the list stops growing when full', () => {
  const store = openStore(':memory:');
  assert.equal(store.recordClientError({ message: 'TypeError: a', source: 'hud.ts:1', release: 'r1', at: 10 }), 'new');
  assert.equal(store.recordClientError({ message: 'TypeError: b', source: 'map.ts:2', release: 'r1', at: 20 }), 'new');
  assert.equal(store.recordClientError({ message: 'TypeError: a', source: 'hud.ts:1', release: 'r2', at: 30 }), 'seen');
  // The same words in another place are another kind.
  assert.equal(store.recordClientError({ message: 'TypeError: a', source: 'city.ts:9', release: 'r2', at: 5 }), 'new');
  assert.deepEqual(
    store.clientErrors(10).map((e) => [e.message, e.source, e.release, e.count, e.firstAt, e.lastAt]),
    [
      ['TypeError: a', 'hud.ts:1', 'r2', 2, 10, 30],
      ['TypeError: b', 'map.ts:2', 'r1', 1, 20, 20],
      ['TypeError: a', 'city.ts:9', 'r2', 1, 5, 5],
    ],
  );
  for (let i = 3; i < CLIENT_ERROR_KINDS; i++) store.recordClientError({ message: `e${i}`, source: '', release: '', at: 40 });
  assert.equal(store.recordClientError({ message: 'one too many', source: '', release: '', at: 50 }), 'full');
  assert.equal(store.recordClientError({ message: 'TypeError: b', source: 'map.ts:2', release: 'r1', at: 60 }), 'seen', 'known kinds are still counted');
  assert.equal(store.clearClientErrors(), CLIENT_ERROR_KINDS);
  assert.deepEqual(store.clientErrors(10), []);
  store.close();
});
