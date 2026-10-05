import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { MAP_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, tileLevel, tileObject, tileSubtype } from '../../shared/src/map/tiles.ts';
import { armyLoad, armyTravelMs } from '../../shared/src/hunt.ts';
import { gatherMs, gatherRate, tileDistance } from '../../shared/src/march.ts';
import { createGame } from './game.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';

/** Gathering by troops through the game (А-10, Р-099). */

const balance = loadBalance();
const SEED = 777;

function world() {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const told: { to: number; event: NotifyEvent }[] = [];
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, notify: (to, event) => told.push({ to, event }) });
  return { game, store, clock, told };
}

function equip(w: ReturnType<typeof world>, playerId: number, patch: Partial<CityState>): void {
  const record = w.store.getCity(playerId)!;
  w.store.saveCity(playerId, { ...record.city, ...patch }, w.clock.now);
}

/** Nearest resource node of the given kind (0 = food, 1 = wood) to a tile. */
function nearestNode(from: { x: number; y: number }, subtype: number, skip = 0, radius = 30): { x: number; y: number; level: number } {
  const found: { x: number; y: number; level: number; d: number }[] = [];
  for (let y = Math.max(0, from.y - radius); y < Math.min(MAP_SIZE, from.y + radius); y++) {
    for (let x = Math.max(0, from.x - radius); x < Math.min(MAP_SIZE, from.x + radius); x++) {
      const tile = tileAt(SEED, x, y);
      if (tileObject(tile) === OBJECT.resource && tileSubtype(tile) === subtype) {
        found.push({ x, y, level: tileLevel(tile), d: tileDistance(from.x, from.y, x, y) });
      }
    }
  }
  found.sort((a, b) => a.d - b.d);
  return found[skip]!;
}

test('an army gathers at a node and brings soldiers and load home', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { ...store.getCity(1)!.city.buildings, castle: 3 }, troops: { inf1: 30 } });
  const home = game.getCity(1).position;
  const node = nearestNode(home, 1);
  const before = game.getCity(1).city;

  const sent = game.sendForage(1, node.x, node.y, { inf1: 20 });
  assert.ok(sent.ok, JSON.stringify(sent.ok ? null : sent));
  assert.equal(sent.view.city.foragesSent ?? 0, 0, 'sending alone earns nothing');
  assert.deepEqual(sent.view.city.troops, { inf1: 10 }, 'the soldiers leave the castle');
  assert.equal(sent.view.city.stamina?.value ?? null, before.stamina?.value ?? null, 'gathering costs no action points');
  const march = sent.view.marches[0]!;
  assert.equal(march.kind, 'forage');
  assert.equal(march.capacity, armyLoad(balance, { inf1: 20 }));
  const travel = armyTravelMs(balance, before, { inf1: 20 }, tileDistance(home.x, home.y, node.x, node.y));
  assert.equal(march.arriveAt, clock.now + travel);

  clock.now = march.arriveAt;
  const loading = game.getCity(1).marches[0]!;
  assert.equal(loading.state, 'gathering');
  const amount = Math.min(march.capacity, balance.nodes.capacityByLevel[node.level - 1]!);
  assert.equal(loading.amount, amount);
  assert.equal(loading.gatherUntil, march.arriveAt + gatherMs(balance, amount, 'forage', node.level));
  assert.equal(store.getNode(node.x, node.y)?.busyBy, march.id);
  assert.equal(game.getCity(1).city.caravansSent ?? 0, 0, 'an army is not a caravan for the quests');
  assert.equal(game.getCity(1).city.foragesSent, 1, 'it counts as foragers once it loads');

  // A caravan of another player finds the node taken.
  game.ensurePlayer(2, 'Б');
  assert.deepEqual(game.sendGather(2, node.x, node.y), { ok: false, reason: 'node_busy' });

  clock.now = loading.gatherUntil! + travel;
  const done = game.getCity(1);
  assert.equal(done.marches.length, 0);
  assert.deepEqual(done.city.troops, { inf1: 30 }, 'every soldier is back');
  assert.equal(done.city.resources.wood, before.resources.wood + amount);
  assert.equal(done.city.resourcesGathered ?? 0, (before.resourcesGathered ?? 0) + amount);
  store.close();
});

test('an army sent to gather takes an army slot, and a recall leaves the rest in the node', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { ...store.getCity(1)!.city.buildings, castle: 3 }, troops: { inf1: 200 } });
  const home = game.getCity(1).position;
  const node = nearestNode(home, 0);
  const other = nearestNode(home, 0, 1);
  const sent = game.sendForage(1, node.x, node.y, { inf1: 60 });
  assert.ok(sent.ok, JSON.stringify(sent.ok ? null : sent));
  // Castle 3 has one army slot: it is taken.
  assert.deepEqual(game.sendForage(1, other.x, other.y, { inf1: 10 }), { ok: false, reason: 'no_free_march' });
  // The caravan is free: it may go to another node, not to this one.
  assert.deepEqual(game.sendGather(1, node.x, node.y), { ok: false, reason: 'already_sent' });
  assert.ok(game.sendGather(1, other.x, other.y).ok);

  const march = sent.view.marches[0]!;
  clock.now = march.arriveAt + 1_800_000;
  const recalled = game.recallMarch(1, march.id);
  assert.ok(recalled.ok);
  const back = recalled.view.marches.find((m) => m.id === march.id)!;
  const loaded = Math.floor(gatherRate(balance, 'forage', node.level) / 2);
  assert.equal(back.state, 'returning');
  assert.equal(back.amount, loaded);
  assert.equal(store.getNode(node.x, node.y)?.remaining, balance.nodes.capacityByLevel[node.level - 1]! - loaded);
  assert.equal(store.getNode(node.x, node.y)?.busyBy, null);
  store.close();
});

test('sending an army to gather is refused when it cannot go', () => {
  const w = world();
  const { game, store } = w;
  game.ensurePlayer(1, 'А');
  const home = game.getCity(1).position;
  const node = nearestNode(home, 0);
  assert.deepEqual(game.sendForage(1, home.x, home.y), { ok: false, reason: 'not_a_node' });
  assert.deepEqual(game.sendForage(1, node.x, node.y), { ok: false, reason: 'no_troops' });
  equip(w, 1, { troops: { inf1: 5 } });
  assert.deepEqual(game.sendForage(1, node.x, node.y, { inf1: 6 }), { ok: false, reason: 'no_troops' });
  assert.deepEqual(game.sendForage(1, node.x, node.y, { inf1: -1 }), { ok: false, reason: 'bad_army' });
  assert.deepEqual(game.sendForage(1, node.x, node.y, { inf1: 5 }, 'nobody'), { ok: false, reason: 'unknown_hero' });
  assert.ok(game.sendForage(1, node.x, node.y, { inf1: 5 }).ok);
  store.close();
});
