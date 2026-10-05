import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { decodeFog, sees } from '../../shared/src/fog.ts';
import { CHUNK_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, TERRAIN, tileObject, tileTerrain } from '../../shared/src/map/tiles.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const SEED = 4242;
const T0 = 1_000_000;

/** Anna at X:50 Y:50, Boris far away at X:300 Y:60, Vera at X:60 Y:300. Nobody in an alliance, no shields. */
const HOMES: Record<number, { x: number; y: number }> = { 1: { x: 50, y: 50 }, 2: { x: 300, y: 60 }, 3: { x: 60, y: 300 } };

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
}

function world(): World {
  const store = openStore(':memory:');
  const clock = { now: T0 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now });
  const names = ['', 'Анна', 'Борис', 'Вера'];
  for (const [id, home] of Object.entries(HOMES)) {
    const city: CityState = { ...createCity(balance, T0), buildings: { castle: 6, embassy: 1 }, troops: { inf1: 100 } };
    store.createPlayerWithCity(Number(id), names[Number(id)]!, city, home.x, home.y, T0);
  }
  return { game, store, clock };
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome as Extract<T, { ok: true }>;
}

const fogOf = (w: World, id: number) => decodeFog(w.game.fog(id).cells);
const chunkOf = (x: number, y: number): [number, number] => [Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)];
const castlesSeen = (w: World, viewer: number, at: { x: number; y: number }) =>
  w.game.mapState(...chunkOf(at.x, at.y), viewer).castles.filter((c) => c.x === at.x && c.y === at.y);

/** A resource node close to the tile, for a caravan. */
function nodeNear(at: { x: number; y: number }): { x: number; y: number } {
  for (let r = 1; r < 20; r++) {
    for (let y = at.y - r; y <= at.y + r; y++) {
      for (let x = at.x - r; x <= at.x + r; x++) {
        if (x >= 0 && y >= 0 && tileObject(tileAt(SEED, x, y)) === OBJECT.resource) return { x, y };
      }
    }
  }
  throw new Error('no node');
}

/** Sends a scout of `id` into the fog and lets him come home. */
function explore(w: World, id: number, to: { x: number; y: number }): void {
  const view = ok(w.game.sendExplore(id, to.x, to.y)).view;
  const march = view.marches.find((m) => m.kind === 'scout')!;
  w.clock.now = march.arriveAt;
  w.game.processDue();
  w.clock.now = march.returnAt ?? march.arriveAt * 2;
  w.game.processDue();
}

test('a new player sees the land around his castle and nothing else', () => {
  const w = world();
  const fog = fogOf(w, 1);
  assert.ok(sees(fog, 50, 50));
  assert.ok(sees(fog, 50 + balance.fog.homeRadius - 3, 50));
  assert.ok(!sees(fog, 300, 60), 'the castle of another player far away is under the fog');
  assert.deepEqual(w.game.fog(1).cell, 5);
  assert.deepEqual(w.game.fog(1).side, 200);
  // The neighbour's castle is not on the map he is given; his own is.
  assert.equal(castlesSeen(w, 1, HOMES[2]!).length, 0);
  assert.equal(castlesSeen(w, 1, HOMES[1]!).length, 1);
  // Nor is the march of a stranger who rides in the fog at both ends.
  assert.equal(castlesSeen(w, 2, HOMES[2]!).length, 1);
});

test('nothing is sent into the fog but a scout; what he saw stays open', () => {
  const w = world();
  const node = nodeNear(HOMES[2]!);
  assert.deepEqual(w.game.sendAttack(1, HOMES[2]!.x, HOMES[2]!.y), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendScout(1, HOMES[2]!.x, HOMES[2]!.y), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendGather(1, node.x, node.y), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendHunt(1, node.x, node.y), { ok: false, reason: 'fogged' });
  // An empty tile in the fog is refused the same way as a castle: the answer tells nothing of what is there.
  assert.deepEqual(w.game.sendAttack(1, 200, 200), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendExplore(1, 1000, 5), { ok: false, reason: 'bad_tile' });
  assert.deepEqual(w.game.sendExplore(1, 1.5, 5), { ok: false, reason: 'bad_tile' });

  const view = ok(w.game.sendExplore(1, HOMES[2]!.x, HOMES[2]!.y)).view;
  const scout = view.marches.find((m) => m.kind === 'scout')!;
  assert.equal(scout.state, 'going');
  assert.deepEqual(w.game.sendExplore(1, 10, 10), { ok: false, reason: 'no_free_scout' }, 'one scout at a time, as for castles');
  // On the way he has seen his road, not yet the land around the place.
  w.clock.now = scout.arriveAt - 1;
  w.game.processDue();
  assert.ok(sees(fogOf(w, 1), 200, 56), 'on the road');
  assert.ok(!sees(fogOf(w, 1), HOMES[2]!.x + 10, HOMES[2]!.y));

  w.clock.now = scout.arriveAt;
  w.game.processDue();
  const fog = fogOf(w, 1);
  assert.ok(sees(fog, HOMES[2]!.x, HOMES[2]!.y), 'the tile he rode to');
  assert.ok(sees(fog, 175, 55), 'his road');
  assert.ok(!sees(fog, 175, 120), 'not far off his road');
  assert.equal(castlesSeen(w, 1, HOMES[2]!).length, 1, 'the castle shows on the map now');
  // He looked at no castle: no report, and he turns home.
  assert.equal(w.game.reports(1).length, 0);
  assert.equal(w.game.getCity(1).marches[0]!.state, 'returning');
  w.clock.now = scout.arriveAt * 2;
  w.game.processDue();
  assert.equal(w.game.getCity(1).marches.length, 0);
  // What was seen stays seen, and the targets there can be reached.
  assert.ok(sees(fogOf(w, 1), HOMES[2]!.x, HOMES[2]!.y));
  assert.notEqual((w.game.sendGather(1, node.x, node.y) as { reason?: string }).reason, 'fogged');
  assert.notEqual((w.game.sendScout(1, HOMES[2]!.x, HOMES[2]!.y) as { reason?: string }).reason, 'fogged');
  // Boris has seen nothing of Anna for all that.
  assert.ok(!sees(fogOf(w, 2), HOMES[1]!.x, HOMES[1]!.y));
});

test('a scout sent at a castle opens the land on his way too', () => {
  const w = world();
  explore(w, 1, { x: 296, y: 60 });
  ok(w.game.sendScout(1, HOMES[2]!.x, HOMES[2]!.y));
  const scout = w.game.getCity(1).marches[0]!;
  w.clock.now = scout.arriveAt;
  w.game.processDue();
  assert.equal(w.game.reports(1)[0]?.report.kind, 'scout');
  assert.ok(sees(fogOf(w, 1), HOMES[2]!.x + balance.fog.scoutRadius - 3, HOMES[2]!.y));
});

test('allies share what they see; who leaves takes his part with him', () => {
  const w = world();
  explore(w, 1, HOMES[2]!);
  const allianceId = ok(w.game.alliance.create(1, 'Стража', 'СТ', true)).view.alliance!.id;
  assert.ok(!sees(fogOf(w, 3), HOMES[2]!.x, HOMES[2]!.y));
  ok(w.game.alliance.join(3, allianceId));
  // Vera sees what Anna's scout saw and the land around Anna's castle; Anna sees around Vera's.
  assert.ok(sees(fogOf(w, 3), HOMES[2]!.x, HOMES[2]!.y));
  assert.ok(sees(fogOf(w, 3), HOMES[1]!.x, HOMES[1]!.y));
  assert.ok(sees(fogOf(w, 1), HOMES[3]!.x, HOMES[3]!.y));
  assert.equal(castlesSeen(w, 3, HOMES[2]!).length, 1);
  ok(w.game.alliance.leave(3));
  assert.ok(!sees(fogOf(w, 3), HOMES[2]!.x, HOMES[2]!.y));
  assert.ok(!sees(fogOf(w, 1), HOMES[3]!.x, HOMES[3]!.y));
});

test('marches of others show where one of their ends is seen', () => {
  const w = world();
  const node = nodeNear(HOMES[2]!);
  const caravan = ok(w.game.sendGather(2, node.x, node.y)).view.marches[0]!;
  assert.equal(w.game.mapMarches(1, 0, 0, 999, 999).length, 0, 'both ends in the fog');
  explore(w, 1, HOMES[2]!);
  // The caravan is loading at the node by now: called back, it is on the road again.
  ok(w.game.recallMarch(2, caravan.id));
  assert.equal(w.game.mapMarches(1, 0, 0, 999, 999).length, 1);
  assert.equal(w.game.mapMarches(3, 0, 0, 999, 999).length, 0, 'Vera has seen neither end');
});

test('a deleted account takes what its scouts saw with it', () => {
  const w = world();
  explore(w, 1, HOMES[2]!);
  assert.ok(w.store.fogRows([1]).length > 0);
  w.store.deletePlayer(1);
  assert.deepEqual(w.store.fogRows([1]), []);
});

test('the fog clears behind the scout as he rides, not only where he arrives', () => {
  const w = world();
  const to = { x: 450, y: 50 };
  const scout = ok(w.game.sendExplore(1, to.x, to.y)).view.marches[0]!;
  const along = (k: number) => Math.round(50 + (to.x - 50) * k);
  w.clock.now = scout.departAt + (scout.arriveAt - scout.departAt) / 2;
  const half = fogOf(w, 1);
  assert.ok(sees(half, along(0.3), 50) && sees(half, along(0.45), 50), 'the road behind him');
  assert.ok(!sees(half, along(0.6), 50) && !sees(half, along(0.9), 50), 'not the road ahead');
  // What he has passed is open to the server's rules too: a march may go there already.
  assert.notDeepEqual(w.game.sendAttack(1, along(0.4), 50), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendAttack(1, along(0.8), 50), { ok: false, reason: 'fogged' });
  // Nothing has been written down yet: the ride is counted from the clock.
  assert.deepEqual(w.store.fogRows([1]), []);
});

/** The first tile of the terrain, scanning the map's outskirts from (x0, y0). */
function terrainNear(terrain: number, x0: number, y0: number): { x: number; y: number } {
  for (let y = y0; y < y0 + 200; y++) for (let x = x0; x < x0 + 200; x++) if (tileTerrain(tileAt(SEED, x, y)) === terrain) return { x, y };
  throw new Error('no such terrain');
}

test('a scout rides to a mountain or to water like to any tile: he only looks', () => {
  for (const terrain of [TERRAIN.mountain, TERRAIN.water]) {
    const w = world();
    const to = terrainNear(terrain, 120, 120);
    assert.ok(!sees(fogOf(w, 1), to.x, to.y));
    const scout = ok(w.game.sendExplore(1, to.x, to.y)).view.marches[0]!;
    w.clock.now = scout.arriveAt;
    w.game.processDue();
    assert.ok(sees(fogOf(w, 1), to.x, to.y), `terrain ${terrain}`);
    assert.ok(sees(fogOf(w, 1), Math.min(999, to.x + balance.fog.scoutRadius - 3), to.y));
    assert.equal(w.game.getCity(1).marches[0]!.state, 'returning');
  }
});
