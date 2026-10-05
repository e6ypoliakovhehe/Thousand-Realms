import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { MAP_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, tileObject } from '../../shared/src/map/tiles.ts';
import { tileDistance } from '../../shared/src/march.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const SEED = 777;

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
  at: Record<number, { x: number; y: number }>;
  allianceId: number;
}

/** Players 1..4 with castles of level 6 and an army; 1..3 are allies led by player 1. No shields. */
function world(): World {
  const store = openStore(':memory:');
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now });
  const at: Record<number, { x: number; y: number }> = {};
  for (let id = 1; id <= 4; id++) {
    // Allies live next door to each other, as those who guard and rally together do.
    store.createPlayerWithCity(id, `Игрок ${id}`, createCity(balance, clock.now), 300 + id * 12, 300 + (id % 2) * 10, clock.now);
    const { shieldUntil: _u, shieldNewbie: _n, ...open } = store.getCity(id)!.city;
    const patch: Partial<CityState> = { buildings: { castle: 6, embassy: 3, hospital: 3, wall: 2, watchtower: 1 }, troops: { inf1: 100, arc1: 40 } };
    store.saveCity(id, { ...open, ...patch }, clock.now);
    at[id] = game.getCity(id).position;
  }
  const created = game.alliance.create(1, 'Стража', 'СТ', true);
  assert.ok(created.ok);
  const allianceId = created.view.alliance!.id;
  for (let id = 2; id <= 3; id++) assert.ok(game.alliance.join(id, allianceId).ok);
  return { game, store, clock, at, allianceId };
}

function nearestNode(from: { x: number; y: number }): { x: number; y: number } {
  let best: { x: number; y: number; d: number } | null = null;
  for (let y = Math.max(0, from.y - 20); y < Math.min(MAP_SIZE, from.y + 20); y++) {
    for (let x = Math.max(0, from.x - 20); x < Math.min(MAP_SIZE, from.x + 20); x++) {
      if (tileObject(tileAt(SEED, x, y)) !== OBJECT.resource) continue;
      const d = tileDistance(from.x, from.y, x, y);
      if (!best || d < best.d) best = { x, y, d };
    }
  }
  return best!;
}

test('a deleted account leaves no trace, and the others are not hurt by it', () => {
  const { game, store, clock, at } = world();
  // An ally's guard stands in player 2's castle, and player 2's guard in the leader's.
  assert.ok(game.sendReinforce(3, at[2]!.x, at[2]!.y, { inf1: 10 }).ok);
  assert.ok(game.sendReinforce(2, at[1]!.x, at[1]!.y, { inf1: 10 }).ok);
  // A caravan of player 2 loads on a node.
  const node = nearestNode(at[2]!);
  assert.ok(game.sendGather(2, node.x, node.y).ok);
  const guard = store.marchesOf(3).find((m) => m.kind === 'reinforce')!;
  const caravan = store.marchesOf(2).find((m) => m.kind === 'gather')!;
  clock.now = Math.max(guard.arriveAt, caravan.arriveAt) + 1;
  game.processDue();
  assert.ok(store.marchesOf(2).some((m) => m.state === 'gathering'));
  assert.equal(store.getNode(node.x, node.y)?.busyBy, store.marchesOf(2).find((m) => m.kind === 'gather')!.id);
  assert.equal(store.reinforcementsAt(at[2]!.x, at[2]!.y)[0]?.state, 'stationed');
  // He talks in the chat and calls a rally on the stranger.
  { const r = game.alliance.say(2, 'Привет всем'); assert.ok(r.ok, JSON.stringify(r)); }
  assert.ok(game.alliance.say(1, 'Привет').ok);
  assert.ok(game.callRally(2, at[4]!.x, at[4]!.y, { inf1: 20 }, undefined, 10).ok);
  store.addReport(2, clock.now, { kind: 'scout' } as never);
  assert.equal(game.reports(2).length, 1);

  assert.deepEqual(game.deleteAccount(2), { ok: true });

  assert.equal(store.getPlayer(2), null);
  assert.equal(store.getCity(2), null);
  assert.deepEqual(store.marchesOf(2), []);
  assert.throws(() => game.reports(2), /unknown_player/);
  assert.equal(store.counts().reports, 0);
  assert.equal(store.alliances.membership(2), null);
  assert.equal(store.cityAt(at[2]!.x, at[2]!.y), null, 'the tile is free');
  assert.equal(store.getNode(node.x, node.y)?.busyBy ?? null, null, 'the node is free');
  // The ally's guard is on its way home; the leader's castle has no guard of player 2 any more.
  assert.equal(store.marchesOf(3).find((m) => m.kind === 'reinforce')?.state, 'returning');
  assert.deepEqual(store.reinforcementsAt(at[1]!.x, at[1]!.y), []);
  const chat = game.alliance.messages(1, 0)!;
  assert.deepEqual(
    chat.map((m) => m.text),
    ['Привет'],
  );
  assert.equal(store.alliances.countMembers(game.alliance.view(1).alliance!.id), 2);
  assert.ok(!store.analyticsRows().activity.some((a) => a.playerId === 2));
  assert.ok(!store.analyticsRows().milestones.some((m) => m.playerId === 2));

  // The world goes on: the ally's guard comes home whole.
  clock.now += 24 * 3_600_000;
  game.processDue();
  assert.deepEqual(store.marchesOf(3), []);
  assert.equal(game.getCity(3).city.troops?.inf1, 100);

  // Coming back with the same account is a fresh start.
  game.ensurePlayer(2, 'Игрок 2');
  assert.equal(game.getCity(2).city.buildings.castle, 1);
});

test('a leader with allies hands the alliance over first; a rally on its way cannot be unmade', () => {
  const { game, store, clock, at } = world();
  assert.deepEqual(game.deleteAccount(1), { ok: false, reason: 'leader_must_transfer' });
  assert.ok(store.getPlayer(1));
  assert.equal(store.alliances.countMembers(game.alliance.view(1).alliance!.id), 3);

  // The rally of player 3 sets out with player 2's army in it.
  const called = game.callRally(3, at[4]!.x, at[4]!.y, { inf1: 20 }, undefined, Math.max(...balance.alliance.rallyWaitMinutes));
  assert.ok(called.ok, JSON.stringify(called));
  const rally = store.marchesOf(3).find((m) => m.kind === 'rally')!;
  const joined = game.joinRally(2, rally.id, { inf1: 20 });
  assert.ok(joined.ok, JSON.stringify(joined));
  clock.now = store.marchesOf(3).find((m) => m.kind === 'rally')!.nextEventAt;
  game.processDue();
  assert.equal(store.getMarch(rally.id)?.state, 'going');
  assert.deepEqual(game.deleteAccount(3), { ok: false, reason: 'rally_marching' });
  assert.ok(store.getPlayer(3));

  // A lone leader may go: the alliance goes with him.
  for (const id of [2, 3]) assert.ok(game.alliance.leave(id).ok);
  assert.deepEqual(game.deleteAccount(1), { ok: true });
  assert.equal(store.alliances.total(), 0);
});
