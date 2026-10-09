import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAP_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, tileLevel, tileObject, tileSubtype } from '../../shared/src/map/tiles.ts';
import { advance, buildingLevel, createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { monsterGroups, resolveBattle, troopGroups } from '../../shared/src/battle.ts';
import { armyTravelMs, monsterOf, planHunt } from '../../shared/src/hunt.ts';
import { monsterDrop } from '../../shared/src/items.ts';
import { caravanCapacity, gatherMs, planGather, tileDistance, travelMs } from '../../shared/src/march.ts';
import type { HuntReport } from '../../shared/src/hunt.ts';
import type { Report } from '../../shared/src/protocol.ts';
import { isShielded, planAttack, planExplore, planScout, scoutTravelMs } from '../../shared/src/siege.ts';
import type { AttackReport, DefenseReport } from '../../shared/src/siege.ts';
import { staminaAt } from '../../shared/src/stamina.ts';
import { armySize } from '../../shared/src/troops.ts';
import { createGame } from './game.ts';
import type { NotifyEvent } from './notify/messages.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const SEED = 777;
/** What a caravan of a new castle carries. */
const LOAD = caravanCapacity(balance, 1);

/** A report of a battle or of an attack, never one of a scout. */
function fight(report: Report | undefined): HuntReport | AttackReport | DefenseReport {
  assert.ok(report && report.kind !== 'scout' && report.kind !== 'scouted' && report.kind !== 'explore' && report.kind !== 'reinforce' && report.kind !== 'plague' && report.kind !== 'event' && report.kind !== 'boss' && report.kind !== 'fort' && report.kind !== 'ship' && report.kind !== 'gather');
  return report;
}

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
}

function world(): World {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now });
  return { game, store, clock };
}

/** Nearest resource node of the given kind (0 = food, 1 = wood) to a tile. */
function nearestNode(
  from: { x: number; y: number },
  subtype: number,
  skip = 0,
  radius = 30,
): { x: number; y: number; level: number } {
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

test('a caravan brings the load home, and only when it is back', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  const home = game.getCity(1).position;
  const node = nearestNode(home, 0);
  const sent = game.sendGather(1, node.x, node.y);
  assert.ok(sent.ok);
  assert.equal(sent.view.marches.length, 1);
  assert.equal(sent.view.city.caravansSent, 0, 'a caravan counts for quests when it starts loading');
  const march = sent.view.marches[0]!;
  const travel = travelMs(balance, tileDistance(home.x, home.y, node.x, node.y));
  assert.equal(march.arriveAt, clock.now + travel);
  assert.equal(march.state, 'going');
  assert.ok(!('playerId' in march), 'the account id is not sent to the client');
  const foodBefore = sent.view.city.resources.food;

  clock.now = march.arriveAt;
  const loading = game.getCity(1).marches[0]!;
  assert.equal(loading.state, 'gathering');
  assert.equal(loading.amount, LOAD);
  assert.equal(loading.gatherUntil, march.arriveAt + gatherMs(balance, LOAD, 'gather', node.level));
  assert.equal(store.getNode(node.x, node.y)?.busyBy, march.id);

  clock.now = loading.gatherUntil!;
  const returning = game.getCity(1).marches[0]!;
  assert.equal(returning.state, 'returning');
  assert.equal(returning.returnAt, loading.gatherUntil! + travel);
  assert.equal(store.getNode(node.x, node.y)?.busyBy, null);
  assert.equal(game.getCity(1).city.resources.food, foodBefore, 'nothing is credited before the caravan is home');

  clock.now = returning.returnAt! - 1;
  assert.equal(game.getCity(1).marches.length, 1);
  clock.now = returning.returnAt!;
  const done = game.getCity(1);
  assert.equal(done.marches.length, 0);
  assert.equal(done.city.resources.food, foodBefore + LOAD);
  // Settling again changes nothing: the load is credited once.
  game.processDue();
  assert.equal(game.getCity(1).city.resources.food, foodBefore + LOAD);
  store.close();
});

test('a whole trip settles correctly even if nobody looked in between', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  const home = game.getCity(1).position;
  const node = nearestNode(home, 1);
  const before = game.getCity(1).city.resources.wood;
  assert.ok(game.sendGather(1, node.x, node.y).ok);
  clock.now += 24 * 3_600_000;
  const view = game.getCity(1);
  assert.equal(view.marches.length, 0);
  assert.equal(view.city.resources.wood, before + LOAD);
  assert.equal(store.getNode(node.x, node.y)?.remaining, balance.nodes.capacityByLevel[node.level - 1]! - LOAD);
  store.close();
});

test('sending is refused without a free caravan, to a non-node, a busy node or a dry node', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  const home = game.getCity(1).position;
  const node = nearestNode(home, 0);
  const other = nearestNode(home, 0, 1);

  assert.deepEqual(game.sendGather(1, home.x, home.y), { ok: false, reason: 'not_a_node' });
  assert.deepEqual(game.sendGather(1, -5, 3), { ok: false, reason: 'not_a_node' });
  assert.deepEqual(game.sendGather(1, 1.5, 3), { ok: false, reason: 'not_a_node' });
  assert.deepEqual(game.sendGather(1, Number.NaN, 3), { ok: false, reason: 'not_a_node' });

  const first = game.sendGather(1, node.x, node.y);
  assert.ok(first.ok);
  assert.deepEqual(game.sendGather(1, other.x, other.y), { ok: false, reason: 'no_free_caravan' });
  assert.equal(game.getCity(1).city.caravansSent, 0, 'nothing is counted before a caravan loads');

  // While the first caravan is loading, the node is busy for everyone else.
  clock.now = first.view.marches[0]!.arriveAt;
  assert.deepEqual(game.sendGather(2, node.x, node.y), { ok: false, reason: 'node_busy' });

  // A dry node is refused until it comes back.
  store.saveNode(other.x, other.y, { remaining: 0, busyBy: null, depletedAt: clock.now });
  assert.deepEqual(game.sendGather(2, other.x, other.y), { ok: false, reason: 'node_depleted' });
  clock.now += balance.nodes.respawnSec * 1000;
  assert.ok(game.sendGather(2, other.x, other.y).ok);
  store.close();
});

/** A caravan of another player that sets out from a tile next to the node, so the timing is exact. */
function rival(w: World, playerId: number, node: { x: number; y: number; level: number }, arriveAt: number): number {
  const from = { x: node.x + 3, y: node.y };
  const travel = travelMs(balance, tileDistance(from.x, from.y, node.x, node.y));
  const plan = planGather(balance, {
    playerId,
    from,
    to: node,
    resource: 'food',
    nodeLevel: node.level,
    city: createCity(balance, 0),
    now: arriveAt - travel,
  });
  assert.equal(plan.arriveAt, arriveAt);
  return w.store.insertMarch(plan).id;
}

test('a caravan that arrives while another one is loading comes home empty', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  const node = nearestNode(game.getCity(1).position, 0);
  const a = game.sendGather(1, node.x, node.y);
  assert.ok(a.ok);
  const arriveA = a.view.marches[0]!.arriveAt;
  const loadedUntil = arriveA + gatherMs(balance, LOAD, 'gather', node.level);
  const food2 = game.getCity(2).city.resources.food;
  rival(w, 2, node, arriveA + 1000);
  assert.ok(arriveA + 1000 < loadedUntil, 'the rival really arrives during the loading');

  // Nobody looks until both trips are long over. Events must still be settled in time order.
  clock.now += 48 * 3_600_000;
  assert.equal(game.getCity(1).city.resources.food, a.view.city.resources.food + LOAD);
  const second = game.getCity(2);
  assert.equal(second.marches.length, 0);
  assert.equal(second.city.resources.food, food2, 'the node was busy: nothing was loaded');
  assert.equal(store.getNode(node.x, node.y)?.remaining, balance.nodes.capacityByLevel[node.level - 1]! - LOAD);
  store.close();
});

test('a caravan that arrives in the very millisecond another one leaves finds the node free', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  const node = nearestNode(game.getCity(1).position, 0);
  // The rival gets the smaller march id, so the id alone would settle its arrival first.
  const a0 = game.sendGather(1, node.x, node.y);
  assert.ok(a0.ok);
  const arriveA = a0.view.marches[0]!.arriveAt;
  const loadedUntil = arriveA + gatherMs(balance, LOAD, 'gather', node.level);
  store.deleteMarch(a0.view.marches[0]!.id);
  const rivalId = rival(w, 2, node, loadedUntil);
  const a = store.insertMarch({ ...a0.view.marches[0]!, playerId: 1 });
  assert.ok(rivalId < a.id);
  const food2 = game.getCity(2).city.resources.food;

  clock.now += 48 * 3_600_000;
  assert.equal(game.getCity(2).city.resources.food, food2 + LOAD);
  assert.equal(store.getNode(node.x, node.y)?.remaining, balance.nodes.capacityByLevel[node.level - 1]! - 2 * LOAD);
  store.close();
});

test('a node is emptied trip by trip, refuses caravans while dry and comes back full', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  const home = game.getCity(1).position;
  const node = nearestNode(home, 0);
  const capacity = balance.nodes.capacityByLevel[node.level - 1]!;
  const foodAtStart = game.getCity(1).city.resources.food;
  const farmless = (): number => game.getCity(1).city.resources.food;

  let trips = 0;
  for (;;) {
    const sent = game.sendGather(1, node.x, node.y);
    if (!sent.ok) {
      assert.equal(sent.reason, 'node_depleted');
      break;
    }
    trips++;
    assert.ok(trips <= 1000, 'the node must run dry');
    const march = sent.view.marches[0]!;
    // Long enough for any trip, far shorter than the respawn.
    clock.now = march.arriveAt + gatherMs(balance, LOAD, 'gather', node.level) + (march.arriveAt - march.departAt);
  }
  assert.equal(trips, Math.ceil(capacity / LOAD));
  assert.equal(farmless(), foodAtStart + capacity, 'exactly what the node held came home');
  const cx = Math.floor(node.x / 25);
  const cy = Math.floor(node.y / 25);
  assert.deepEqual(game.mapState(cx, cy, 1).nodes, [{ x: node.x, y: node.y, remaining: 0, busy: false, depleted: true }]);

  const depletedAt = store.getNode(node.x, node.y)!.depletedAt!;
  clock.now = depletedAt + balance.nodes.respawnSec * 1000 - 1;
  assert.deepEqual(game.sendGather(1, node.x, node.y), { ok: false, reason: 'node_depleted' });
  clock.now += 1;
  assert.deepEqual(game.mapState(cx, cy, 1).nodes, [], 'a node that is back looks untouched');
  const again = game.sendGather(1, node.x, node.y);
  assert.ok(again.ok);
  clock.now = again.view.marches[0]!.arriveAt;
  game.processDue();
  assert.equal(store.getNode(node.x, node.y)?.remaining, capacity - LOAD);
  store.close();
});

test('a resource the castle has not unlocked cannot be gathered', () => {
  const { game, store } = world();
  game.ensurePlayer(1, 'А');
  const home = game.getCity(1).position;
  const stone = nearestNode(home, 2, 0, 200);
  assert.ok(balance.resources.stone.unlockCastleLevel > 1);
  assert.deepEqual(game.sendGather(1, stone.x, stone.y), { ok: false, reason: 'resource_locked' });
  assert.equal(store.countMarches(1, 'gather'), 0);
  store.close();
});

test('a second caravan is not sent to the node the first one is heading to', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  const record = store.getCity(1)!;
  const twoSlots = balance.caravan.slotsByCastleLevel.findIndex((slots) => slots >= 2) + 1;
  assert.ok(twoSlots >= 1);
  store.saveCity(1, { ...record.city, buildings: { ...record.city.buildings, castle: twoSlots } }, clock.now);
  const home = game.getCity(1).position;
  const node = nearestNode(home, 0);
  const other = nearestNode(home, 1);
  const first = game.sendGather(1, node.x, node.y);
  assert.ok(first.ok);
  assert.deepEqual(game.sendGather(1, node.x, node.y), { ok: false, reason: 'already_sent' });
  assert.ok(game.sendGather(1, other.x, other.y).ok, 'the second caravan is free for another node');
  store.close();
});

test('an event that fails is put off and reported, and the rest of the world goes on', () => {
  const real = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  let poisoned = -1;
  const store: Store = {
    ...real,
    updateMarch(march) {
      if (march.id === poisoned) throw new Error('boom');
      real.updateMarch(march);
    },
  };
  const failures: number[] = [];
  const game = createGame({
    store,
    balance,
    worldSeed: SEED,
    now: () => clock.now,
    onEventError: (march) => failures.push(march.id),
  });
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  const node1 = nearestNode(game.getCity(1).position, 0);
  const node2 = nearestNode(game.getCity(2).position, 0);
  assert.notDeepEqual(node1, node2);
  const bad = game.sendGather(1, node1.x, node1.y);
  const good = game.sendGather(2, node2.x, node2.y);
  assert.ok(bad.ok && good.ok);
  poisoned = bad.view.marches[0]!.id;
  const food1 = bad.view.city.resources.food;
  const food2 = good.view.city.resources.food;

  clock.now += 24 * 3_600_000;
  const after = game.getCity(2);
  assert.equal(after.marches.length, 0);
  assert.equal(after.city.resources.food, food2 + LOAD, 'the healthy caravan came home');
  assert.deepEqual(failures, [poisoned]);
  const stuck = game.getCity(1).marches[0]!;
  assert.equal(stuck.state, 'going');
  assert.ok(stuck.nextEventAt > clock.now, 'the broken event waits for its retry');
  assert.equal(real.getNode(node1.x, node1.y), null, 'the failed step left nothing half-written');
  assert.deepEqual(failures, [poisoned], 'it is not retried on every request');

  // The cause is fixed: the retry finishes the trip.
  poisoned = -1;
  clock.now += 24 * 3_600_000;
  const healed = game.getCity(1);
  assert.equal(healed.marches.length, 0);
  assert.equal(healed.city.resources.food, food1 + LOAD);
  real.close();
});

test('a caravan that leaves frees the node for one that arrives later, even when settled in one go', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  const home = game.getCity(1).position;
  const node = nearestNode(home, 0);
  const first = game.sendGather(1, node.x, node.y);
  assert.ok(first.ok);
  const travel = first.view.marches[0]!.arriveAt - clock.now;
  const backAt = first.view.marches[0]!.arriveAt + gatherMs(balance, LOAD, 'gather', node.level) + travel;
  const food = first.view.city.resources.food;

  // The same player sends the caravan again the moment it is home.
  clock.now = backAt;
  const second = game.sendGather(1, node.x, node.y);
  assert.ok(second.ok);
  clock.now += 24 * 3_600_000;
  assert.equal(game.getCity(1).city.resources.food, food + 2 * LOAD);
  assert.equal(store.getNode(node.x, node.y)?.remaining, balance.nodes.capacityByLevel[node.level - 1]! - 2 * LOAD);
  store.close();
});

test('the map shows touched nodes and hides them again once they are back to full', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  const home = game.getCity(1).position;
  const node = nearestNode(home, 0);
  const cx = Math.floor(node.x / 25);
  const cy = Math.floor(node.y / 25);
  assert.deepEqual(game.mapState(cx, cy, 1).nodes, []);
  const sent = game.sendGather(1, node.x, node.y);
  assert.ok(sent.ok);
  clock.now = sent.view.marches[0]!.arriveAt;
  const capacity = balance.nodes.capacityByLevel[node.level - 1]!;
  assert.deepEqual(game.mapState(cx, cy, 1).nodes, [
    { x: node.x, y: node.y, remaining: capacity - LOAD, busy: true, depleted: false },
  ]);
  clock.now += 3_600_000;
  assert.deepEqual(game.mapState(cx, cy, 1).nodes, [
    { x: node.x, y: node.y, remaining: capacity - LOAD, busy: false, depleted: false },
  ]);
  assert.deepEqual(game.mapState(99, 0, 1), { castles: [], flags: [], nodes: [], deadMonsters: [] });
  store.close();
});

test('quests are claimed through the game and pay once', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  assert.deepEqual(game.claimQuest(1), { ok: false, reason: 'not_done' });
  const built = game.upgrade(1, 'farm');
  assert.ok(built.ok);
  clock.now = built.view.city.buildQueue!.finishAt;
  const food = game.getCity(1).city.resources.food;
  const claimed = game.claimQuest(1);
  assert.ok(claimed.ok);
  assert.equal(claimed.view.city.resources.food, food + balance.quests[0]!.reward.food!);
  assert.deepEqual(claimed.view.city.questsDone, ['farm1']);
  assert.deepEqual(store.getCity(1)?.city.questsDone, ['farm1'], 'the claim is saved');
  assert.deepEqual(game.claimQuest(1), { ok: false, reason: 'not_done' });
  store.close();
});

test('research is started through the game, saved, and refused when it cannot start', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  assert.deepEqual(game.research(1, 'alchemy'), { ok: false, reason: 'unknown_research' });
  assert.deepEqual(game.research(1, 'farming'), { ok: false, reason: 'no_academy' });

  const record = store.getCity(1)!;
  store.saveCity(1, { ...record.city, buildings: { castle: 3, farm: 1, academy: 1 } }, clock.now);
  const food = game.getCity(1).city.resources.food;
  const started = game.research(1, 'farming');
  assert.ok(started.ok);
  const level = balance.research.farming.levels[0]!;
  assert.equal(started.view.city.resources.food, food - (level.cost.food ?? 0));
  assert.equal(store.getCity(1)?.city.researchQueue?.research, 'farming', 'the order is saved');
  assert.deepEqual(game.research(1, 'forestry'), { ok: false, reason: 'queue_busy' });

  clock.now += level.timeSec * 1000;
  const done = game.getCity(1).city;
  assert.equal(done.research?.farming, 1);
  assert.equal(done.researchQueue, null);
  assert.ok(game.research(1, 'forestry').ok);
  store.close();
});

test('a caravan called back from the road comes home empty after the time it travelled', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  const node = nearestNode(game.getCity(1).position, 0, 3);
  const sent = game.sendGather(1, node.x, node.y);
  assert.ok(sent.ok);
  const march = sent.view.marches[0]!;
  const food = sent.view.city.resources.food;
  assert.deepEqual(game.recallMarch(2, march.id), { ok: false, reason: 'no_such_march' }, 'not your caravan');
  assert.deepEqual(game.recallMarch(1, 9999), { ok: false, reason: 'no_such_march' });
  assert.deepEqual(game.recallMarch(1, Number.NaN), { ok: false, reason: 'no_such_march' });

  const travelled = Math.floor((march.arriveAt - march.departAt) / 2);
  clock.now += travelled;
  const back = game.recallMarch(1, march.id);
  assert.ok(back.ok);
  assert.equal(back.view.marches[0]!.state, 'returning');
  assert.equal(back.view.marches[0]!.returnAt, clock.now + travelled);
  assert.deepEqual(game.recallMarch(1, march.id), { ok: false, reason: 'already_returning' });
  assert.equal(store.getNode(node.x, node.y), null, 'the node was never touched');

  clock.now += travelled - 1;
  assert.equal(game.getCity(1).marches.length, 1);
  clock.now += 1;
  const home = game.getCity(1);
  assert.equal(home.marches.length, 0);
  assert.equal(home.city.resources.food, food);
  assert.equal(home.city.caravansSent, 0, 'a caravan that never loaded does not count for quests');
  assert.ok(game.sendGather(1, node.x, node.y).ok, 'the caravan is free again');
  store.close();
});

test('sending a caravan and calling it back at once earns nothing and is not instant', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  const node = nearestNode(game.getCity(1).position, 0);
  const turn = balance.march.minTravelSec * 1000;
  assert.ok(turn > 0);
  for (let i = 0; i < 3; i++) {
    const sent = game.sendGather(1, node.x, node.y);
    assert.ok(sent.ok, `send ${i}`);
    const back = game.recallMarch(1, sent.view.marches[0]!.id);
    assert.ok(back.ok);
    assert.equal(back.view.marches[0]!.returnAt, clock.now + turn, 'turning around takes the shortest travel time');
    assert.deepEqual(game.sendGather(1, node.x, node.y), { ok: false, reason: 'no_free_caravan' });
    clock.now += turn;
  }
  const view = game.getCity(1);
  assert.equal(view.marches.length, 0);
  assert.equal(view.city.caravansSent, 0);
  assert.equal(store.getNode(node.x, node.y), null);
  store.close();
});

test('recall at the very moment of arrival and at the very end of loading', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  const node = nearestNode(game.getCity(1).position, 0);
  const capacity = balance.nodes.capacityByLevel[node.level - 1]!;
  const sent = game.sendGather(1, node.x, node.y);
  assert.ok(sent.ok);
  const march = sent.view.marches[0]!;
  const food = sent.view.city.resources.food;

  // Arrived this millisecond: the caravan is on the node, nothing is loaded yet, the node gets all of it back.
  clock.now = march.arriveAt;
  const atArrival = game.recallMarch(1, march.id);
  assert.ok(atArrival.ok);
  assert.equal(atArrival.view.marches[0]!.amount, 0);
  assert.deepEqual(store.getNode(node.x, node.y), { remaining: capacity, busyBy: null, depletedAt: null });
  clock.now += march.arriveAt - march.departAt;
  assert.equal(game.getCity(1).city.resources.food, food);
  assert.equal(game.getCity(1).city.caravansSent, 1, 'it did reach the node');

  // Loaded this millisecond: the caravan has already left by itself with the full load.
  const again = game.sendGather(1, node.x, node.y);
  assert.ok(again.ok);
  clock.now = again.view.marches[0]!.arriveAt + gatherMs(balance, LOAD, 'gather', node.level);
  assert.deepEqual(game.recallMarch(1, again.view.marches[0]!.id), { ok: false, reason: 'already_returning' });
  assert.equal(game.getCity(1).marches[0]!.amount, LOAD);
  assert.equal(store.getNode(node.x, node.y)?.remaining, capacity - LOAD);
  store.close();
});

test('a caravan called back from the node brings what it loaded; the rest stays in the node', () => {
  const { game, store, clock } = world();
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  const node = nearestNode(game.getCity(1).position, 0);
  const capacity = balance.nodes.capacityByLevel[node.level - 1]!;
  const sent = game.sendGather(1, node.x, node.y);
  assert.ok(sent.ok);
  const march = sent.view.marches[0]!;
  const food = sent.view.city.resources.food;

  clock.now = march.arriveAt + gatherMs(balance, LOAD, 'gather', node.level) / 3;
  const back = game.recallMarch(1, march.id);
  assert.ok(back.ok);
  assert.equal(back.view.marches[0]!.amount, LOAD / 3);
  assert.deepEqual(store.getNode(node.x, node.y), { remaining: capacity - LOAD / 3, busyBy: null, depletedAt: null });
  assert.ok(game.sendGather(2, node.x, node.y).ok, 'the node is free for others at once');

  clock.now += march.arriveAt - march.departAt;
  const home = game.getCity(1);
  assert.equal(home.marches.length, 0);
  assert.equal(home.city.resources.food, food + LOAD / 3);
  // The loading that was cut short must not fire later and touch the node again.
  clock.now += 24 * 3_600_000;
  game.processDue();
  assert.equal(game.getCity(1).city.resources.food, food + LOAD / 3);
  store.close();
});

/** Nearest monster camp to a tile with a level in the given range. */
/** The nearest camp of these levels and of one kind: infantry unless told otherwise, as every camp was before kinds. */
function nearestCamp(from: { x: number; y: number }, minLevel: number, maxLevel: number, skip = 0, kind = 0): { x: number; y: number; level: number } {
  const found: { x: number; y: number; level: number; d: number }[] = [];
  for (let y = Math.max(0, from.y - 60); y < Math.min(MAP_SIZE, from.y + 60); y++) {
    for (let x = Math.max(0, from.x - 60); x < Math.min(MAP_SIZE, from.x + 60); x++) {
      const tile = tileAt(SEED, x, y);
      const level = tileLevel(tile);
      if (tileObject(tile) === OBJECT.monster && tileSubtype(tile) === kind && level >= minLevel && level <= maxLevel) {
        found.push({ x, y, level, d: tileDistance(from.x, from.y, x, y) });
      }
    }
  }
  found.sort((a, b) => a.d - b.d);
  return found[skip]!;
}

/** Gives the player's city buildings and soldiers directly, as if they had been built and trained. */
function equip(w: World, playerId: number, patch: Partial<CityState>): void {
  const record = w.store.getCity(playerId)!;
  w.store.saveCity(playerId, { ...record.city, ...patch }, w.clock.now);
}

test('soldiers are trained through the game and refused when they cannot be', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  assert.deepEqual(game.train(1, 'dragon', 5), { ok: false, reason: 'unknown_troop' });
  assert.deepEqual(game.train(1, 'inf1', 5), { ok: false, reason: 'no_building' });
  equip(w, 1, { buildings: { castle: 2, barracks: 1 } });
  assert.deepEqual(game.train(1, 'inf1', Number.NaN), { ok: false, reason: 'bad_count' });
  assert.deepEqual(game.train(1, 'inf1', 1e9), { ok: false, reason: 'batch_size' });

  const food = game.getCity(1).city.resources.food;
  const started = game.train(1, 'inf1', 5);
  assert.ok(started.ok);
  assert.equal(started.view.city.resources.food, food - 5 * (balance.troops.inf1.cost.food ?? 0));
  assert.equal(store.getCity(1)?.city.training?.barracks?.count, 5, 'the order is saved');
  assert.deepEqual(game.train(1, 'inf1', 1), { ok: false, reason: 'queue_busy' });

  clock.now += balance.troops.inf1.trainSec * 5 * 1000;
  const done = game.getCity(1).city;
  assert.deepEqual(done.troops, { inf1: 5 });
  assert.equal(done.troopsTrained, 5);
  store.close();
});

test('a hunt: the army leaves the castle, fights on arrival, and the survivors bring the loot home', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { castle: 3, barracks: 1 }, troops: { inf1: 3 } });
  const home = game.getCity(1).position;
  const camp = nearestCamp(home, 1, 2);
  const before = game.getCity(1).city;

  assert.deepEqual(game.sendHunt(1, home.x, home.y), { ok: false, reason: 'not_a_monster' });
  assert.deepEqual(game.sendHunt(1, -1, 5), { ok: false, reason: 'not_a_monster' });
  assert.deepEqual(game.sendHunt(1, 2.5, 5), { ok: false, reason: 'not_a_monster' });
  const node = nearestNode(home, 0);
  assert.deepEqual(game.sendHunt(1, node.x, node.y), { ok: false, reason: 'not_a_monster' }, 'a field is not a camp');

  const sent = game.sendHunt(1, camp.x, camp.y);
  assert.ok(sent.ok);
  const march = sent.view.marches[0]!;
  assert.equal(march.kind, 'hunt');
  assert.deepEqual(march.troops, { inf1: 3 });
  assert.deepEqual(sent.view.city.troops, {}, 'the soldiers are on the march, not in the castle');
  assert.deepEqual(store.getCity(1)?.city.troops, {});
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y), { ok: false, reason: 'no_troops' });
  // Caravans have their own slots: the army on the road does not take one.
  assert.ok(game.sendGather(1, node.x, node.y).ok);

  clock.now = march.arriveAt - 1;
  assert.equal(game.getCity(1).lastReportId, 0);
  clock.now = march.arriveAt;
  const fought = game.getCity(1);
  assert.ok(fought.lastReportId > 0);
  const [stored] = game.reports(1);
  assert.equal(stored!.id, fought.lastReportId);
  assert.equal(stored!.at, march.arriveAt);
  const report = fight(stored!.report);
  assert.equal(report.outcome, 'won');
  assert.ok(report.kind === 'hunt' && report.monsterLevel === camp.level);
  const returning = fought.marches.find((m) => m.kind === 'hunt')!;
  assert.equal(returning.state, 'returning');
  const lost = 3 - (returning.troops!.inf1 ?? 0);
  assert.equal(report.lost.inf1 ?? 0, lost);
  assert.deepEqual(returning.loot, report.loot);
  assert.equal(fought.city.monstersKilled, 1);
  // The camp's items are in the inventory at once and in the report.
  assert.deepEqual(report.kind === 'hunt' && report.items, monsterDrop(balance, camp.level));
  for (const [item, count] of Object.entries(monsterDrop(balance, camp.level))) assert.equal(fought.city.items?.[item], count);
  assert.deepEqual(fought.city.troops, {}, 'nobody is home before the march is back');

  // The camp is gone from the map until it comes back.
  const cx = Math.floor(camp.x / 25);
  const cy = Math.floor(camp.y / 25);
  assert.deepEqual(game.mapState(cx, cy, 1).deadMonsters, [{ x: camp.x, y: camp.y }]);

  clock.now = returning.returnAt!;
  const back = game.getCity(1);
  assert.equal(back.marches.filter((m) => m.kind === 'hunt').length, 0);
  assert.deepEqual(back.city.troops, { inf1: 3 - lost });
  const grown = advance(before, balance, clock.now).resources.food;
  assert.ok(Math.abs(back.city.resources.food - (grown + (report.loot.food ?? 0))) < 1e-6);
  assert.equal(game.reports(1).length, 1, 'coming home is not a second report');

  // A destroyed camp cannot be attacked again until it respawns.
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y), { ok: false, reason: 'monster_dead' });
  clock.now = march.arriveAt + balance.monsters.respawnSec * 1000;
  assert.deepEqual(game.mapState(cx, cy, 1).deadMonsters, []);
  assert.ok(game.sendHunt(1, camp.x, camp.y).ok);
  store.close();
});

test('two armies race for one camp: the second finds it gone and comes home whole', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 3 } });
  const camp = nearestCamp(game.getCity(1).position, 1, 2);
  const a = game.sendHunt(1, camp.x, camp.y);
  assert.ok(a.ok);
  const arriveA = a.view.marches[0]!.arriveAt;

  // Player 2's army sets out from next to the camp, timed to arrive one second after player 1's.
  const from = { x: camp.x + 3, y: camp.y };
  const troops = { inf1: 3 };
  const travel = armyTravelMs(balance, createCity(balance, 0), troops, 3);
  const rival = planHunt(balance, {
    playerId: 2,
    from,
    to: camp,
    monsterLevel: camp.level,
    troops,
    city: createCity(balance, 0),
    now: arriveA + 1000 - travel,
  });
  assert.equal(rival.arriveAt, arriveA + 1000);
  store.insertMarch(rival);

  // Nobody looks for a week. The events must still be settled each in its own time.
  clock.now += 7 * 24 * 3_600_000;
  const second = game.getCity(2);
  assert.deepEqual(second.city.troops, { inf1: 3 }, 'the whole army is home');
  assert.equal(second.city.monstersKilled ?? 0, 0);
  const [report] = game.reports(2);
  assert.equal(fight(report!.report).outcome, 'gone');
  assert.equal(fight(report!.report).battle, null);
  assert.equal(fight(game.reports(1)[0]!.report).outcome, 'won');
  store.close();
});

test('an army that loses to the last man is gone; a beaten one limps home with nothing', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  // A fixed seed: with it eight militia lose to a level-9 camp but a few survive.
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, battleSeed: () => 1 });
  const w: World = { game, store, clock };
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 1 } });
  const home = game.getCity(1).position;
  const strong = nearestCamp(home, 8, 10);
  const sent = game.sendHunt(1, strong.x, strong.y);
  assert.ok(sent.ok);
  clock.now = sent.view.marches[0]!.arriveAt;
  const after = game.getCity(1);
  assert.equal(after.marches.length, 0, 'nobody is left to march home');
  assert.deepEqual(after.city.troops, {});
  const [report] = game.reports(1);
  assert.equal(fight(report!.report).outcome, 'lost');
  assert.deepEqual(fight(report!.report).lost, { inf1: 1 });
  assert.deepEqual(game.mapState(Math.floor(strong.x / 25), Math.floor(strong.y / 25), 1).deadMonsters, []);
  assert.deepEqual(game.sendHunt(1, strong.x, strong.y), { ok: false, reason: 'no_troops' });

  // Eight men against a level-9 camp: beaten, but a few get away and walk home empty-handed.
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 8 } });
  const camp = nearestCamp(home, 9, 9);
  const food = game.getCity(1).city.resources.food;
  const second = game.sendHunt(1, camp.x, camp.y);
  assert.ok(second.ok);
  clock.now = second.view.marches[0]!.arriveAt;
  const beaten = game.getCity(1).marches[0]!;
  assert.equal(fight(game.reports(1)[0]!.report).outcome, 'lost');
  assert.equal(beaten.state, 'returning');
  assert.equal(beaten.loot, null);
  const survivors = beaten.troops!.inf1 ?? 0;
  assert.ok(survivors > 0 && survivors < 8);
  const before = advance(game.getCity(1).city, balance, beaten.returnAt!).resources.food;
  clock.now = beaten.returnAt!;
  const back = game.getCity(1);
  assert.deepEqual(back.city.troops, { inf1: survivors });
  assert.ok(Math.abs(back.city.resources.food - before) < 1e-6, 'no loot was added');
  assert.ok(food <= back.city.resources.food);
  assert.equal(back.city.monstersKilled ?? 0, 0);
  store.close();
});

test('the battle seed comes from the server and is kept in the report', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const asked: number[] = [];
  const game = createGame({
    store,
    balance,
    worldSeed: SEED,
    now: () => clock.now,
    battleSeed: (march) => {
      asked.push(march.id);
      return 424242;
    },
  });
  const w: World = { game, store, clock };
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 3 } });
  const camp = nearestCamp(game.getCity(1).position, 1, 2);
  const sent = game.sendHunt(1, camp.x, camp.y);
  assert.ok(sent.ok);
  assert.deepEqual(asked, [], 'the seed is not drawn before the battle');
  clock.now = sent.view.marches[0]!.arriveAt;
  const report = fight(game.reports(1)[0]!.report);
  assert.equal(report.battle!.seed, 424242);
  assert.deepEqual(asked, [sent.view.marches[0]!.id]);
  // The report is enough to replay the battle.
  const replay = resolveBattle(balance.battle, troopGroups(balance, { inf1: 3 }), monsterGroups(monsterOf(balance, camp.level)), 424242);
  assert.deepEqual(replay, report.battle);
  store.close();
});

test('both sides fall to the last fighter: the camp is destroyed, nobody brings loot', () => {
  // Found by search: six riders against a level-1 camp with this seed wipe each other out.
  const draw = resolveBattle(balance.battle, troopGroups(balance, { cav1: 1 }), monsterGroups(monsterOf(balance, 1)), 9);
  assert.equal(draw.winner, 'none');
  assert.equal(draw.attacker[0]!.after, 0);
  assert.equal(draw.defender[0]!.after, 0);

  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, battleSeed: () => 9 });
  const w: World = { game, store, clock };
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { castle: 3 }, troops: { cav1: 1 } });
  const camp = nearestCamp(game.getCity(1).position, 1, 1);
  const sent = game.sendHunt(1, camp.x, camp.y);
  assert.ok(sent.ok);
  clock.now = sent.view.marches[0]!.arriveAt;
  const view = game.getCity(1);
  assert.equal(view.marches.length, 0);
  const report = fight(game.reports(1)[0]!.report);
  assert.equal(report.outcome, 'draw');
  assert.deepEqual(report.loot, {});
  assert.deepEqual(report.lost, { cav1: 1 });
  assert.deepEqual(game.mapState(Math.floor(camp.x / 25), Math.floor(camp.y / 25), 1).deadMonsters, [{ x: camp.x, y: camp.y }]);
  store.close();
});

test('a battle that fails half-way is retried later and leaves one report, one kill and every soldier accounted for', () => {
  const real = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  let failing = true;
  const store: Store = {
    ...real,
    updateMarch(march) {
      // The report and the kill are already written when this throws: all of it must be rolled back.
      if (failing && march.kind === 'hunt') throw new Error('boom');
      real.updateMarch(march);
    },
  };
  const failures: number[] = [];
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, onEventError: (m) => failures.push(m.id) });
  const w: World = { game, store: real, clock };
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 3 } });
  const camp = nearestCamp(game.getCity(1).position, 1, 2);
  const sent = game.sendHunt(1, camp.x, camp.y);
  assert.ok(sent.ok);

  clock.now = sent.view.marches[0]!.arriveAt;
  assert.equal(game.getCity(1).marches[0]!.state, 'going');
  assert.equal(failures.length, 1);
  assert.equal(game.reports(1).length, 0, 'the report of the failed attempt was rolled back');
  assert.equal(real.monsterKilledAt(camp.x, camp.y), null);
  assert.equal(game.getCity(1).city.monstersKilled ?? 0, 0);

  failing = false;
  clock.now += 24 * 3_600_000;
  const view = game.getCity(1);
  assert.equal(view.marches.length, 0);
  assert.equal(game.reports(1).length, 1);
  const report = fight(game.reports(1)[0]!.report);
  assert.equal(report.outcome, 'won');
  assert.equal(view.city.monstersKilled, 1);
  assert.equal((view.city.troops?.inf1 ?? 0) + (report.lost.inf1 ?? 0), 3);
  real.close();
});

test('an army called back from the road returns whole; the march slots and the march size hold', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  const size = balance.army.marchSizeByCastleLevel[2]!;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: size + 15 } });
  const home = game.getCity(1).position;
  const camp = nearestCamp(home, 1, 10, 2);
  const other = nearestCamp(home, 1, 10, 3);

  const sent = game.sendHunt(1, camp.x, camp.y);
  assert.ok(sent.ok);
  const march = sent.view.marches[0]!;
  assert.deepEqual(march.troops, { inf1: size }, 'no more than the march size leaves');
  assert.deepEqual(sent.view.city.troops, { inf1: 15 });
  assert.deepEqual(game.sendHunt(1, other.x, other.y), { ok: false, reason: 'no_free_march' });

  clock.now += Math.floor((march.arriveAt - march.departAt) / 2);
  const back = game.recallMarch(1, march.id);
  assert.ok(back.ok);
  assert.equal(back.view.marches[0]!.state, 'returning');
  clock.now = back.view.marches[0]!.returnAt!;
  const view = game.getCity(1);
  assert.equal(view.marches.length, 0);
  assert.deepEqual(view.city.troops, { inf1: size + 15 });
  assert.equal(game.reports(1).length, 0, 'no battle, no report');
  assert.equal(store.monsterKilledAt(camp.x, camp.y), null);
  store.close();
});

test('with a hospital part of the losses are wounded, and healing brings them back', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, battleSeed: () => 5 });
  const w: World = { game, store, clock };
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { castle: 3, hospital: 1 }, troops: { inf1: 6 } });
  assert.deepEqual(game.heal(1), { ok: false, reason: 'no_wounded' });
  const camp = nearestCamp(game.getCity(1).position, 7, 7);
  const sent = game.sendHunt(1, camp.x, camp.y);
  assert.ok(sent.ok);
  clock.now = sent.view.marches[0]!.arriveAt;

  const fought = game.getCity(1);
  const report = fight(game.reports(1)[0]!.report);
  const lost = report.lost.inf1 ?? 0;
  const wounded = report.wounded?.inf1 ?? 0;
  assert.ok(lost >= 2, 'the fixture needs a battle with losses');
  assert.equal(wounded, Math.round((lost * balance.hospital.woundedPct) / 100));
  assert.deepEqual(fought.city.wounded, { inf1: wounded }, 'the wounded are in the hospital at once');
  const marching = fought.marches[0]!.troops!.inf1 ?? 0;
  assert.equal(marching + lost, 6);

  // Healing can start while the army is still on its way home.
  const food = fought.city.resources.food;
  const healing = game.heal(1);
  assert.ok(healing.ok);
  assert.ok(healing.view.city.resources.food < food);
  assert.deepEqual(game.heal(1), { ok: false, reason: 'queue_busy' });
  assert.equal(store.getCity(1)?.city.healing?.troops.inf1, wounded, 'the order is saved');

  clock.now += 24 * 3_600_000;
  const home = game.getCity(1);
  assert.equal(home.marches.length, 0);
  assert.deepEqual(home.city.troops, { inf1: marching + wounded });
  assert.deepEqual(home.city.wounded, {});
  assert.equal(home.city.healing, null);
  assert.equal(6 - (home.city.troops?.inf1 ?? 0), lost - wounded, 'only the dead are missing');
  store.close();
});

test('a full hospital takes no more wounded: the rest die', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, battleSeed: () => 5 });
  const w: World = { game, store, clock };
  game.ensurePlayer(1, 'А');
  const beds = balance.hospital.capacityByLevel[0]!;
  equip(w, 1, { buildings: { castle: 3, hospital: 1 }, troops: { inf1: 6 }, wounded: { inf1: beds - 1 } });
  const camp = nearestCamp(game.getCity(1).position, 7, 7);
  const sent = game.sendHunt(1, camp.x, camp.y);
  assert.ok(sent.ok);
  clock.now = sent.view.marches[0]!.arriveAt;
  const report = fight(game.reports(1)[0]!.report);
  assert.ok((report.lost.inf1 ?? 0) >= 2);
  assert.deepEqual(report.wounded, { inf1: 1 }, 'one bed was free');
  assert.deepEqual(game.getCity(1).city.wounded, { inf1: beds });
  store.close();
});

test('beds freed by a healing that ended before the battle count, even when both are settled a day later', () => {
  for (const healedBeforeBattle of [true, false]) {
    const store = clearSky(openStore(':memory:'));
    const clock = { now: 1_000_000 };
    const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, battleSeed: () => 5 });
    const w: World = { game, store, clock };
    game.ensurePlayer(1, 'А');
    const beds = balance.hospital.capacityByLevel[0]!;
    equip(w, 1, { buildings: { castle: 3, hospital: 1 }, troops: { inf1: 6 } });
    const camp = nearestCamp(game.getCity(1).position, 7, 7);
    const sent = game.sendHunt(1, camp.x, camp.y);
    assert.ok(sent.ok);
    const arriveAt = sent.view.marches[0]!.arriveAt;
    // The hospital is full of soldiers whose healing ends right at the battle, or one millisecond after it.
    const record = store.getCity(1)!;
    const finishAt = healedBeforeBattle ? arriveAt : arriveAt + 1;
    store.saveCity(1, { ...record.city, healing: { troops: { inf1: beds }, startedAt: clock.now, finishAt } }, clock.now);

    clock.now += 24 * 3_600_000;
    const view = game.getCity(1);
    const report = fight(game.reports(1)[0]!.report);
    const lost = report.lost.inf1 ?? 0;
    const wounded = report.wounded?.inf1 ?? 0;
    assert.ok(lost >= 2);
    assert.equal(wounded > 0, healedBeforeBattle, healedBeforeBattle ? 'the beds were free' : 'the beds were still taken');
    // Nobody is lost in the bookkeeping: 6 sent + the healed ones = home + wounded + dead.
    const home = view.city.troops?.inf1 ?? 0;
    const waiting = view.city.wounded?.inf1 ?? 0;
    assert.equal(home + waiting + (lost - wounded), 6 + beds);
    assert.equal(waiting, wounded);
    store.close();
  }
});

test('hunting costs action points: they are spent on leaving, not refunded, and come back with time', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  const { huntCost, regenPerHour, max } = balance.stamina;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 3 }, stamina: { value: huntCost + 1, at: clock.now } });
  const home = game.getCity(1).position;
  const camp = nearestCamp(home, 1, 2);

  const sent = game.sendHunt(1, camp.x, camp.y);
  assert.ok(sent.ok);
  assert.deepEqual(sent.view.city.stamina, { value: 1, at: clock.now });
  const back = game.recallMarch(1, sent.view.marches[0]!.id);
  assert.ok(back.ok);
  clock.now = back.view.marches[0]!.returnAt!;
  assert.ok(staminaAt(game.getCity(1).city, balance, clock.now) < huntCost, 'a recall does not give the points back');
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y), { ok: false, reason: 'no_stamina' });
  assert.deepEqual(game.getCity(1).city.troops, { inf1: 3 }, 'a refused march takes nobody');

  clock.now += Math.ceil(((huntCost - 1) / regenPerHour) * 3_600_000);
  assert.ok(game.sendHunt(1, camp.x, camp.y).ok);

  // A city saved before action points existed starts full.
  game.ensurePlayer(2, 'Б');
  const record = store.getCity(2)!;
  const { stamina: _none, ...old } = record.city;
  store.saveCity(2, { ...old, buildings: { castle: 3 }, troops: { inf1: 3 } }, clock.now);
  const first = game.sendHunt(2, camp.x, camp.y);
  assert.ok(first.ok);
  assert.equal(first.view.city.stamina?.value, max - huntCost);
  store.close();
});

test('the player may pick the army: the rest stays home, and a bad pick is refused', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  const size = balance.army.marchSizeByCastleLevel[2]!;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: size + 10, arc1: 2 } });
  const camp = nearestCamp(game.getCity(1).position, 1, 2);
  const stamina = staminaAt(game.getCity(1).city, balance, clock.now);

  for (const bad of [null, 'all', [5], { dragon: 3 }, { inf1: -2 }, { inf1: 1.5 }, { inf1: '5' }]) {
    assert.deepEqual(game.sendHunt(1, camp.x, camp.y, bad), { ok: false, reason: 'bad_army' }, JSON.stringify(bad));
  }
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, {}), { ok: false, reason: 'no_troops' });
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, { inf1: 0 }), { ok: false, reason: 'no_troops' });
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, { arc1: 3 }), { ok: false, reason: 'no_troops' }, 'more than there are');
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, { cav1: 1 }), { ok: false, reason: 'no_troops' });
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, { inf1: size + 1 }), { ok: false, reason: 'march_size' });
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, { inf1: size, arc1: 1 }), { ok: false, reason: 'march_size' });
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, { inf1: 1e21 }), { ok: false, reason: 'march_size' });
  assert.equal(staminaAt(game.getCity(1).city, balance, clock.now), stamina, 'a refused march costs nothing');
  assert.deepEqual(game.getCity(1).city.troops, { inf1: size + 10, arc1: 2 });

  const sent = game.sendHunt(1, camp.x, camp.y, { inf1: 2, arc1: 2 });
  assert.ok(sent.ok);
  assert.deepEqual(sent.view.marches[0]!.troops, { inf1: 2, arc1: 2 });
  assert.deepEqual(sent.view.city.troops, { inf1: size + 8 });
  store.close();
});

/** Two players whose castles are open to attack; player 2's castle is moved next to player 1's. */
function neighbours(seedOf?: () => number, fromDx = 3): World & { a: { x: number; y: number }; b: { x: number; y: number } } {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, battleSeed: seedOf });
  const w: World = { game, store, clock };
  game.ensurePlayer(1, 'Нападающий');
  const a = game.getCity(1).position;
  // The second castle is founded by hand on a free plain tile three tiles away, or as far as asked.
  let b = { x: a.x + fromDx, y: a.y };
  for (let dx = fromDx; dx < fromDx + 40; dx++) {
    if (tileAt(SEED, a.x + dx, a.y) === 0 && !store.isOccupied(a.x + dx, a.y)) {
      b = { x: a.x + dx, y: a.y };
      break;
    }
  }
  store.createPlayerWithCity(2, 'Защитник', createCity(balance, clock.now), b.x, b.y, clock.now);
  return { ...w, a, b };
}

/** Removes the newcomer's shield, so the castle can be attacked in a test. */
function unshield(w: World, playerId: number, patch: Partial<CityState> = {}): void {
  const record = w.store.getCity(playerId)!;
  const { shieldUntil: _u, shieldNewbie: _n, ...open } = record.city;
  w.store.saveCity(playerId, { ...open, ...patch }, w.clock.now);
}

test('an attack on a castle: refusals', () => {
  const w = neighbours();
  const { game, store, clock, a, b } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 8 } });
  const size = balance.army.marchSizeByCastleLevel[2]!;

  assert.deepEqual(game.sendAttack(1, a.x, a.y), { ok: false, reason: 'own_castle' });
  assert.deepEqual(game.sendAttack(1, -1, 2), { ok: false, reason: 'not_a_castle' });
  assert.deepEqual(game.sendAttack(1, 1.5, 2), { ok: false, reason: 'not_a_castle' });
  const camp = nearestCamp(a, 1, 10);
  assert.deepEqual(game.sendAttack(1, camp.x, camp.y), { ok: false, reason: 'not_a_castle' }, 'a camp is not a castle');
  assert.deepEqual(game.sendAttack(1, b.x, b.y), { ok: false, reason: 'shielded' }, 'a newcomer is protected');
  assert.equal(game.mapState(Math.floor(b.x / 25), Math.floor(b.y / 25), 1).castles.find((c) => c.x === b.x)!.shielded, true);

  unshield(w, 2);
  assert.equal(game.mapState(Math.floor(b.x / 25), Math.floor(b.y / 25), 1).castles.find((c) => c.x === b.x)!.shielded, false);
  assert.deepEqual(game.sendAttack(1, b.x, b.y, 'everyone'), { ok: false, reason: 'bad_army' });
  assert.deepEqual(game.sendAttack(1, b.x, b.y, {}), { ok: false, reason: 'no_troops' });
  assert.deepEqual(game.sendAttack(1, b.x, b.y, { arc1: 1 }), { ok: false, reason: 'no_troops' });
  assert.deepEqual(game.sendAttack(1, b.x, b.y, { inf1: size + 1 }), { ok: false, reason: 'march_size' });
  assert.equal(isShielded(game.getCity(1).city, balance, clock.now), true, 'a refused attack does not cost the shield');

  // The march slot is shared with hunts.
  assert.ok(game.sendHunt(1, camp.x, camp.y, { inf1: 1 }).ok);
  assert.deepEqual(game.sendAttack(1, b.x, b.y, { inf1: 1 }), { ok: false, reason: 'no_free_march' });
  store.close();
});

test('an undefended castle is looted: the loot comes home, both sides get a report, the victim a shield', () => {
  const w = neighbours();
  const { game, store, clock, a, b } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  // Twenty militia carry 20: exactly what lies above the protected amount here.
  unshield(w, 2, { resources: { food: 62, wood: 58, stone: 0, gold: 0 } });
  assert.equal(isShielded(game.getCity(1).city, balance, clock.now), true);

  const sent = game.sendAttack(1, b.x, b.y);
  assert.ok(sent.ok);
  const march = sent.view.marches[0]!;
  assert.equal(march.kind, 'attack');
  assert.equal(march.targetName, 'Защитник');
  assert.deepEqual(march.troops, { inf1: 2 });
  assert.deepEqual(sent.view.city.troops, {});
  assert.equal(isShielded(sent.view.city, balance, clock.now), false, 'the attacker gave up his shield');
  assert.equal(game.mapState(Math.floor(a.x / 25), Math.floor(a.y / 25), 2).castles.find((c) => c.x === a.x)!.shielded, false);

  // The defender is warned: without a watchtower he sees who and when, not how many.
  const warned = game.getCity(2);
  assert.deepEqual(warned.incoming, [
    { kind: 'attack', attackerName: 'Нападающий', fromX: a.x, fromY: a.y, departAt: march.departAt, arriveAt: march.arriveAt, soldiers: null },
  ]);
  assert.deepEqual(game.getCity(1).incoming, []);
  assert.ok(!('playerId' in warned.incoming[0]!), 'no account ids');
  equip(w, 2, { buildings: { castle: 4, watchtower: 1 } });
  assert.equal(game.getCity(2).incoming[0]!.soldiers, 2);

  const defenderBefore = advance(store.getCity(2)!.city, balance, march.arriveAt);
  clock.now = march.arriveAt;
  const attackerView = game.getCity(1);
  const report = fight(game.reports(1)[0]!.report);
  assert.ok(report.kind === 'attack');
  assert.equal(report.outcome, 'won');
  assert.equal(report.defenderName, 'Защитник');
  const safe = balance.pvp.protectedWithoutWarehouse;
  const expectFood = Math.floor(defenderBefore.resources.food) - safe;
  const expectWood = Math.floor(defenderBefore.resources.wood) - safe;
  assert.deepEqual(report.loot, { food: expectFood, wood: expectWood }, '20 men carry everything above the protected amount');
  assert.deepEqual(attackerView.marches[0]!.loot, report.loot);

  const victim = game.getCity(2);
  assert.deepEqual(victim.incoming, [], 'the army has arrived');
  assert.ok(Math.abs(victim.city.resources.food - (defenderBefore.resources.food - expectFood)) < 1e-6);
  assert.ok(victim.city.resources.food >= safe && victim.city.resources.wood >= safe);
  const defence = fight(game.reports(2)[0]!.report);
  assert.ok(defence.kind === 'defense');
  assert.equal(defence.outcome, 'broken');
  assert.equal(defence.attackerName, 'Нападающий');
  assert.deepEqual({ x: defence.fromX, y: defence.fromY }, a);
  assert.deepEqual(defence.loot, report.loot);
  assert.equal(isShielded(victim.city, balance, clock.now), false, 'a raid is not a shield against everyone else');
  assert.ok(!('raided' in victim.city), 'the victim\'s city does not store who attacked it');

  // The loot is in the attacker's stores only when the army is back.
  const foodBefore = attackerView.city.resources.food;
  clock.now = attackerView.marches[0]!.returnAt!;
  const home = game.getCity(1);
  assert.equal(home.marches.length, 0);
  assert.deepEqual(home.city.troops, { inf1: 2 });
  assert.ok(home.city.resources.food >= foodBefore + expectFood - 1e-6);
  // The same attacker must leave the castle alone for a while; the wait counts from the battle.
  assert.deepEqual(game.sendAttack(1, b.x, b.y), { ok: false, reason: 'cooldown' }, 'no second helping');
  assert.deepEqual(home.city.troops, { inf1: 2 }, 'a refused attack takes nobody');
  clock.now = march.arriveAt + balance.pvp.repeatAttackCooldownSec * 1000 - 1;
  assert.deepEqual(game.sendAttack(1, b.x, b.y), { ok: false, reason: 'cooldown' });
  clock.now += 1;
  assert.ok(game.sendAttack(1, b.x, b.y).ok);
  store.close();
});

test('a garrison behind a wall holds: nothing is taken, the wounded lie in both hospitals', () => {
  const w = neighbours(() => 3);
  const { game, store, clock, b } = w;
  equip(w, 1, { buildings: { castle: 3, hospital: 1 }, troops: { inf1: 3 } });
  unshield(w, 2, { buildings: { castle: 3, wall: 2, hospital: 1 }, troops: { arc1: 4 }, resources: { food: 2500, wood: 1500, stone: 0, gold: 0 } });
  const sent = game.sendAttack(1, b.x, b.y);
  assert.ok(sent.ok);
  clock.now = sent.view.marches[0]!.arriveAt;

  const attack = fight(game.reports(1)[0]!.report);
  const defence = fight(game.reports(2)[0]!.report);
  assert.ok(attack.kind === 'attack' && defence.kind === 'defense');
  assert.equal(attack.outcome, 'lost');
  assert.equal(defence.outcome, 'held');
  assert.deepEqual(attack.battle, defence.battle, 'both sides read the same battle');

  const attacker = game.getCity(1);
  const marching = attacker.marches[0] ? armySize(attacker.marches[0].troops!) : 0;
  assert.equal(marching + armySize(attack.lost), 3);
  assert.deepEqual(attacker.city.wounded ?? {}, attack.wounded);

  const defender = game.getCity(2);
  assert.equal(armySize(defender.city.troops) + armySize(defence.lost), 4);
  assert.deepEqual(defender.city.wounded ?? {}, defence.wounded);
  assert.ok(defender.city.resources.food >= 2500, 'the stores are whole');
  assert.equal(isShielded(defender.city, balance, clock.now), false);
  store.close();
});

test('two attackers on one castle: the second finds the stores already emptied, even settled a day later', () => {
  const w = neighbours();
  const { game, store, clock, b } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2, { resources: { food: 62, wood: 58, stone: 0, gold: 0 } });
  game.ensurePlayer(3, 'Третий');
  equip(w, 3, { buildings: { castle: 3 }, troops: { inf1: 3 } });

  const first = game.sendAttack(1, b.x, b.y);
  assert.ok(first.ok);
  const arriveFirst = first.view.marches[0]!.arriveAt;
  // Player 3's army is planted on the road so that it arrives one second after player 1's.
  const from = { x: b.x, y: b.y + 3 };
  const troops = { inf1: 3 };
  const travel = armyTravelMs(balance, createCity(balance, 0), troops, 3);
  const rival = planAttack(balance, {
    playerId: 3,
    from,
    to: b,
    targetLevel: 1,
    troops,
    city: createCity(balance, 0),
    now: arriveFirst + 1000 - travel,
  });
  store.saveCity(3, { ...store.getCity(3)!.city, troops: {} }, clock.now);
  store.insertMarch(rival);

  clock.now += 24 * 3_600_000;
  const early = fight(game.reports(1)[0]!.report);
  const late = fight(game.reports(3)[0]!.report);
  assert.ok(early.kind === 'attack' && late.kind === 'attack');
  assert.deepEqual(early.loot, { food: 12, wood: 8 });
  assert.equal(late.outcome, 'won');
  assert.deepEqual(late.loot, {}, 'nothing was left above the protected amount');
  assert.deepEqual(game.getCity(3).city.troops, { inf1: 3 });
  assert.equal(game.reports(2).length, 2, 'the victim reads about both');
  const victim = game.getCity(2).city;
  assert.ok(victim.resources.food >= balance.pvp.protectedWithoutWarehouse);
  // Both raiders must leave this castle alone for a while, each counted from his own battle.
  const span = balance.pvp.repeatAttackCooldownSec * 1000;
  assert.deepEqual(game.getCity(1).city.raided, { [`${b.x}:${b.y}`]: arriveFirst + span });
  assert.deepEqual(game.getCity(3).city.raided, { [`${b.x}:${b.y}`]: arriveFirst + 1000 + span });
  store.close();
});

test('what the defender does before the battle counts, what he does after it does not', () => {
  // The castles stand far enough apart for the road to outlast the training of one soldier.
  const w = neighbours(() => 3, 25);
  const { game, store, clock, b } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 3 } });
  unshield(w, 2, { buildings: { castle: 3, barracks: 1 }, resources: { food: 3000, wood: 3000, stone: 0, gold: 0 } });
  const sent = game.sendAttack(1, b.x, b.y);
  assert.ok(sent.ok);
  const arriveAt = sent.view.marches[0]!.arriveAt;

  // The defender starts training in time: the soldier is ready one millisecond before the enemy arrives.
  const batch = balance.troops.inf1.trainSec * 1000;
  assert.ok(batch < arriveAt - clock.now, 'the fixture needs a road longer than the training of one soldier');
  clock.now = arriveAt - batch - 1;
  assert.ok(game.train(2, 'inf1', 1).ok);

  // Nobody looks for a day; then the defender spends what he has left on more soldiers.
  clock.now = arriveAt + 24 * 3_600_000;
  const after = game.getCity(2);
  const defence = fight(game.reports(2)[0]!.report);
  assert.ok(defence.kind === 'defense');
  assert.equal(defence.battle.defender[0]!.before, 1, 'the one trained in time stood on the wall');
  assert.equal(defence.battle.attacker[0]!.before, 3);
  assert.equal(game.reports(2).length, 1);
  assert.equal(armySize(after.city.troops) + armySize(defence.lost), 1);
  store.close();
});

test('an army that comes home in the very millisecond of the attack is in time to defend', () => {
  const w = neighbours(() => 3);
  const { game, store, clock, b } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 3 } });
  unshield(w, 2, { buildings: { castle: 3 } });
  const sent = game.sendAttack(1, b.x, b.y);
  assert.ok(sent.ok);
  const arriveAt = sent.view.marches[0]!.arriveAt;
  // The defender's own army is on its way home and gets there exactly when the enemy does.
  const back = planAttack(balance, {
    playerId: 2,
    from: b,
    to: { x: b.x, y: b.y + 5 },
    targetLevel: 1,
    troops: { arc1: 1 },
    city: createCity(balance, 0),
    now: clock.now,
  });
  store.insertMarch({ ...back, state: 'returning', returnAt: arriveAt, nextEventAt: arriveAt });

  clock.now = arriveAt;
  const defence = fight(game.reports(2)[0]!.report);
  assert.ok(defence.kind === 'defense');
  assert.equal(defence.battle.defender[0]!.before, 1, 'coming home is settled before an arrival of the same instant');
  store.close();
});

test('a siege that fails half-way is retried later: one battle, one report each, the loot taken once', () => {
  const real = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  let failing = true;
  const store: Store = {
    ...real,
    updateMarch(march) {
      // By now the reports, the looted city and the cooldown are written: all of it must be rolled back.
      if (failing && march.kind === 'attack') throw new Error('boom');
      real.updateMarch(march);
    },
  };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now });
  const w: World = { game, store: real, clock };
  game.ensurePlayer(1, 'Нападающий');
  const a = game.getCity(1).position;
  let b = { x: a.x + 3, y: a.y };
  for (let dx = 3; dx < 40; dx++) {
    if (tileAt(SEED, a.x + dx, a.y) === 0) {
      b = { x: a.x + dx, y: a.y };
      break;
    }
  }
  real.createPlayerWithCity(2, 'Защитник', createCity(balance, clock.now), b.x, b.y, clock.now);
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2, { resources: { food: 62, wood: 58, stone: 0, gold: 0 } });

  const sent = game.sendAttack(1, b.x, b.y);
  assert.ok(sent.ok);
  clock.now = sent.view.marches[0]!.arriveAt;
  assert.equal(game.getCity(1).marches[0]!.state, 'going');
  assert.equal(game.reports(1).length, 0);
  assert.equal(game.reports(2).length, 0);
  assert.equal(game.getCity(2).city.resources.food, 62, 'nothing was taken by the failed attempt');
  assert.equal(game.getCity(1).city.raided, undefined);

  failing = false;
  clock.now += 24 * 3_600_000;
  const home = game.getCity(1);
  assert.equal(home.marches.length, 0);
  assert.equal(game.reports(1).length, 1);
  assert.equal(game.reports(2).length, 1);
  assert.equal(game.getCity(2).city.resources.food, balance.pvp.protectedWithoutWarehouse);
  assert.deepEqual(home.city.troops, { inf1: 2 });
  real.close();
});

test('a newcomer whose castle grows out of the shield while he is away can be attacked from that moment', () => {
  const w = neighbours();
  const { game, store, clock, b } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  // Player 2 keeps his newcomer's shield, and the castle upgrade to the limit level is in the queue.
  const limit = balance.pvp.newbieShieldMaxCastle;
  const record = store.getCity(2)!;
  const finishAt = clock.now + 60_000;
  store.saveCity(
    2,
    { ...record.city, buildings: { castle: limit - 1 }, buildQueue: { building: 'castle', toLevel: limit, startedAt: clock.now, finishAt } },
    clock.now,
  );
  const onMap = (): boolean => game.mapState(Math.floor(b.x / 25), Math.floor(b.y / 25), 1).castles.find((c) => c.x === b.x)!.shielded;

  clock.now = finishAt - 1;
  assert.equal(onMap(), true);
  assert.deepEqual(game.sendAttack(1, b.x, b.y), { ok: false, reason: 'shielded' });
  clock.now = finishAt;
  assert.equal(onMap(), false, 'the map and the rule agree');
  assert.ok(game.sendAttack(1, b.x, b.y).ok);
  store.close();
});

test('an attack called back from the road leaves the target untouched, but the attacker stays unshielded', () => {
  const w = neighbours();
  const { game, store, clock, b } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2);
  const before = store.getCity(2)!.city;
  const sent = game.sendAttack(1, b.x, b.y);
  assert.ok(sent.ok);
  clock.now += 1000;
  const back = game.recallMarch(1, sent.view.marches[0]!.id);
  assert.ok(back.ok);
  assert.deepEqual(game.getCity(2).incoming, [], 'an army that turned back is no threat');
  clock.now = back.view.marches[0]!.returnAt!;
  const home = game.getCity(1);
  assert.deepEqual(home.city.troops, { inf1: 2 });
  assert.equal(isShielded(home.city, balance, clock.now), false);
  assert.equal(game.reports(1).length, 0);
  assert.equal(game.reports(2).length, 0);
  assert.deepEqual(store.getCity(2)!.city, before);
  store.close();
});

test('letters stay until the player deletes them; the mail comes in pages', () => {
  const w = world();
  const { game, store } = w;
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  const report = { kind: 'hunt' as const, x: 1, y: 1, monsterLevel: 1, monsterName: 'x', outcome: 'gone' as const, battle: null, loot: {}, lost: {} };
  for (let i = 0; i < 60; i++) store.addReport(1, i, report);
  store.addReport(2, 5, report);
  for (let i = 60; i < 120; i++) store.addReport(1, i, report);
  assert.equal(store.countReports(1), 120, 'nothing is deleted by itself');
  const first = game.mailPage(1);
  assert.equal(first.reports.length, 50);
  assert.equal(first.reports[0]!.at, 119, 'newest first');
  assert.ok(first.more);
  const second = game.mailPage(1, first.reports.at(-1)!.id);
  assert.deepEqual([second.reports.length, second.reports[0]!.at, second.more], [50, 69, true]);
  const third = game.mailPage(1, second.reports.at(-1)!.id);
  assert.deepEqual([third.reports.length, third.reports.at(-1)!.at, third.more], [20, 0, false]);
  assert.deepEqual(game.mailPage(1, 'x'), { reports: [], more: false }, 'not a number: an empty page');
  assert.equal(game.getCity(1).lastReportId, first.reports[0]!.id);

  // The player deletes his own letters; another player's ids are left alone.
  const theirs = game.reports(2)[0]!.id;
  assert.deepEqual(game.deleteReports(1, [first.reports[0]!.id, first.reports[1]!.id, theirs]), { ok: true, deleted: 2 });
  assert.equal(store.countReports(1), 118);
  assert.equal(game.reports(2).length, 1, 'another player\'s reports are untouched');
  assert.equal(game.reports(1)[0]!.at, 117);
  for (const bad of [[], 'x', [1.5], [-1], [first.reports[2]!.id, '7'], Array.from({ length: 501 }, (_, i) => i + 1)]) {
    assert.deepEqual(game.deleteReports(1, bad), { ok: false, reason: 'bad_ids' });
  }
  assert.equal(store.countReports(1), 118);
  store.close();
});

test('a database from the previous version is upgraded in place', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'thegame-'));
  const path = join(dir, 'old.db');
  try {
    const old = new DatabaseSync(path);
    old.exec(`
      CREATE TABLE players (id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL);
      CREATE TABLE cities (player_id INTEGER PRIMARY KEY REFERENCES players(id), x INTEGER NOT NULL, y INTEGER NOT NULL,
        castle_level INTEGER NOT NULL, castle_next_level INTEGER, castle_next_at INTEGER, state TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE UNIQUE INDEX cities_xy ON cities (x, y);
      INSERT INTO players VALUES (5, 'Старый', 1, 1);
      INSERT INTO cities VALUES (5, 10, 10, 2, NULL, NULL,
        '{"resources":{"food":50,"wood":60,"stone":0,"gold":0},"resourcesAt":1,"buildings":{"castle":2},"buildQueue":null}', 1);
      PRAGMA user_version = 1;
    `);
    old.close();

    const store = openStore(path);
    const game = createGame({ store, balance, worldSeed: SEED, now: () => 1000 });
    const view = game.getCity(5);
    assert.equal(view.player.name, 'Старый');
    assert.equal(view.city.buildings.castle, 2);
    // A player from before languages existed is spoken to in Russian until he picks another one.
    assert.equal(store.playerLang(5), null);
    assert.equal(game.lang(5), 'ru');
    assert.deepEqual(view.marches, []);
    assert.equal(store.countMarches(5, 'gather'), 0);
    assert.equal(store.countMarches(5, 'army'), 0);
    assert.equal(view.lastReportId, 0);
    assert.deepEqual(game.reports(5), []);
    // The old city has no quest fields: the chain starts from the beginning.
    assert.deepEqual(game.claimQuest(5), { ok: false, reason: 'not_done' });
    store.close();

    // A database of the caravans release, with a caravan on the road, gets the army columns.
    const v2path = join(dir, 'v2.db');
    const fresh = openStore(v2path);
    fresh.close();
    const v2 = new DatabaseSync(v2path);
    v2.exec(`
      DROP TRIGGER march_boxes_insert; DROP TRIGGER march_boxes_update; ALTER TABLE marches DROP COLUMN via;
      DROP TABLE suspects; DROP TABLE transfers; DROP TABLE action_log;
      DROP TABLE player_sources; DROP TABLE source_pending;
      DROP TABLE email_limits; DROP TABLE server_keys;
      DROP TABLE push_subs;
      DROP TABLE link_codes;
      DROP TABLE email_codes;
      DROP TABLE logins;
      ALTER TABLE players DROP COLUMN sessions_from;
      DROP TABLE alliance_points_log;
      DROP TABLE alliance_flags;
      DROP TABLE feedback; DROP TABLE fog; DROP TABLE forts; DROP TABLE bosses;
      DROP TABLE asleep;
      DROP TABLE announcements;
      DROP TABLE bot_outbox;
      DROP TABLE invite_pending;
      DROP TABLE referrals;
      DROP TABLE invite_codes;
      DROP TABLE event_points;
      DROP TABLE events_ended;
      DROP TABLE star_payments;
      DROP TABLE star_orders;
      DROP TABLE weeks;
      DROP TABLE player_nets; DROP TABLE identity_changes; DROP TABLE gift_letters; DROP TABLE gifts;
      DROP TABLE client_errors;
      DROP TABLE crystal_fund;
      DROP TABLE crystal_ledger;
      ALTER TABLE players DROP COLUMN crystals;
      DROP TABLE chat_complaints;
      ALTER TABLE players DROP COLUMN banned_until;
      ALTER TABLE players DROP COLUMN muted_until;
      ALTER TABLE players DROP COLUMN name_locked;
      DROP TABLE support_messages;
      DROP TABLE milestones;
      DROP TABLE activity;
      DROP INDEX marches_rally_callers;
      DROP INDEX marches_rally;
      ALTER TABLE marches DROP COLUMN rally_id;
      ALTER TABLE players DROP COLUMN lang;
      DROP INDEX marches_target;
      DROP INDEX cities_notice;
      ALTER TABLE cities DROP COLUMN notice_at;
      ALTER TABLE marches DROP COLUMN hero;
      DROP TABLE alliance_help_given;
      DROP TABLE alliance_helps;
      DROP TABLE alliance_messages;
      DROP TABLE alliance_requests;
      DROP TABLE alliance_bans;
      DROP TABLE alliance_members;
      DROP TABLE alliances;
      ALTER TABLE cities DROP COLUMN shield_until;
      ALTER TABLE cities DROP COLUMN shield_newbie;
      ALTER TABLE marches DROP COLUMN kind;
      ALTER TABLE marches DROP COLUMN troops;
      ALTER TABLE marches DROP COLUMN loot;
      DROP TABLE monsters;
      DROP TABLE reports;
      INSERT INTO players VALUES (7, 'Обозник', 1, 1);
      INSERT INTO cities VALUES (7, 20, 20, 1, NULL, NULL,
        '{"resources":{"food":10,"wood":10,"stone":0,"gold":0},"resourcesAt":1,"buildings":{"castle":1},"buildQueue":null}', 1);
      INSERT INTO marches (player_id, state, from_x, from_y, to_x, to_y, resource, node_level, capacity, amount,
                           depart_at, arrive_at, gather_until, return_at, next_event_at)
        VALUES (7, 'returning', 20, 20, 22, 20, 'wood', 1, 600, 600, 100, 200, 300, 5000, 5000);
      PRAGMA user_version = 2;
    `);
    v2.close();
    const upgraded = openStore(v2path);
    const [caravan] = upgraded.marchesOf(7);
    assert.equal(caravan!.kind, 'gather');
    assert.equal(caravan!.troops, null);
    assert.equal(caravan!.loot, null);
    assert.equal(upgraded.countMarches(7, 'gather'), 1);
    const later = createGame({ store: upgraded, balance, worldSeed: SEED, now: () => 6000 });
    const arrived = later.getCity(7);
    assert.equal(arrived.marches.length, 0);
    // The denomination (Р-103) divides both the stores and the load by 10 at castle 1.
    assert.ok(arrived.city.resources.wood >= 61, 'the old caravan still delivers');
    upgraded.close();

    // A database of the release before shields: its castles get the newcomer's shield they would have had.
    const v3path = join(dir, 'v3.db');
    openStore(v3path).close();
    const v3 = new DatabaseSync(v3path);
    v3.exec(`
      DROP TRIGGER march_boxes_insert; DROP TRIGGER march_boxes_update; ALTER TABLE marches DROP COLUMN via;
      DROP TABLE suspects; DROP TABLE transfers; DROP TABLE action_log;
      DROP TABLE player_sources; DROP TABLE source_pending;
      DROP TABLE email_limits; DROP TABLE server_keys;
      DROP TABLE push_subs;
      DROP TABLE link_codes;
      DROP TABLE email_codes;
      DROP TABLE logins;
      ALTER TABLE players DROP COLUMN sessions_from;
      DROP TABLE alliance_points_log;
      DROP TABLE alliance_flags;
      DROP TABLE feedback; DROP TABLE fog; DROP TABLE forts; DROP TABLE bosses;
      DROP TABLE asleep;
      DROP TABLE announcements;
      DROP TABLE bot_outbox;
      DROP TABLE invite_pending;
      DROP TABLE referrals;
      DROP TABLE invite_codes;
      DROP TABLE event_points;
      DROP TABLE events_ended;
      DROP TABLE star_payments;
      DROP TABLE star_orders;
      DROP TABLE weeks;
      DROP TABLE player_nets; DROP TABLE identity_changes; DROP TABLE gift_letters; DROP TABLE gifts;
      DROP TABLE client_errors;
      DROP TABLE crystal_fund;
      DROP TABLE crystal_ledger;
      ALTER TABLE players DROP COLUMN crystals;
      DROP TABLE chat_complaints;
      ALTER TABLE players DROP COLUMN banned_until;
      ALTER TABLE players DROP COLUMN muted_until;
      ALTER TABLE players DROP COLUMN name_locked;
      DROP TABLE support_messages;
      DROP TABLE milestones;
      DROP TABLE activity;
      DROP INDEX marches_rally_callers;
      DROP INDEX marches_rally;
      ALTER TABLE marches DROP COLUMN rally_id;
      ALTER TABLE players DROP COLUMN lang;
      DROP INDEX marches_target;
      DROP INDEX cities_notice;
      ALTER TABLE cities DROP COLUMN notice_at;
      ALTER TABLE marches DROP COLUMN hero;
      DROP TABLE alliance_help_given;
      DROP TABLE alliance_helps;
      DROP TABLE alliance_messages;
      DROP TABLE alliance_requests;
      DROP TABLE alliance_bans;
      DROP TABLE alliance_members;
      DROP TABLE alliances;
      ALTER TABLE cities DROP COLUMN shield_until;
      ALTER TABLE cities DROP COLUMN shield_newbie;
      INSERT INTO players VALUES (8, 'Давний', 5000, 5000);
      INSERT INTO cities VALUES (8, 30, 30, 2, NULL, NULL,
        '{"resources":{"food":900,"wood":900,"stone":0,"gold":0},"resourcesAt":5000,"buildings":{"castle":2},"buildQueue":null}', 5000);
      PRAGMA user_version = 3;
    `);
    v3.close();
    const shielded = clearSky(openStore(v3path));
    const veteran = shielded.getCity(8)!.city;
    assert.equal(veteran.shieldUntil, 5000 + 72 * 3_600_000);
    assert.equal(veteran.shieldNewbie, true);
    assert.ok(Math.abs(veteran.resources.food - 900 / 12.9155) < 1e-6, 'the rest of the saved city is only denominated');
    const shieldedGame = createGame({ store: shielded, balance, worldSeed: SEED, now: () => 10_000 });
    assert.equal(shieldedGame.mapState(1, 1, 8).castles[0]!.shielded, true);
    shieldedGame.ensurePlayer(9, 'Новый');
    shielded.saveCity(9, { ...shielded.getCity(9)!.city, buildings: { castle: 3 }, troops: { inf1: 1 } }, 10_000);
    assert.deepEqual(shieldedGame.sendAttack(9, 30, 30), { ok: false, reason: 'shielded' });
    shielded.close();

    // A database of the release before city notices: orders already running get their moment.
    const v4path = join(dir, 'v4.db');
    openStore(v4path).close();
    const v4 = new DatabaseSync(v4path);
    const busy = {
      resources: { food: 0, wood: 0, stone: 0, gold: 0 },
      resourcesAt: 5000,
      buildings: { castle: 3, barracks: 1, range: 1 },
      buildQueue: { building: 'farm', toLevel: 1, startedAt: 5000, finishAt: 90_000 },
      researchQueue: null,
      training: {
        barracks: { troop: 'inf1', count: 5, startedAt: 5000, finishAt: 70_000 },
        range: { troop: 'arc1', count: 2, startedAt: 5000, finishAt: 60_000 },
      },
    };
    const idle = { resources: { food: 0, wood: 0, stone: 0, gold: 0 }, resourcesAt: 5000, buildings: { castle: 1 }, buildQueue: null };
    v4.exec(`
      DROP TRIGGER march_boxes_insert; DROP TRIGGER march_boxes_update; ALTER TABLE marches DROP COLUMN via;
      DROP TABLE suspects; DROP TABLE transfers; DROP TABLE action_log;
      DROP TABLE player_sources; DROP TABLE source_pending;
      DROP TABLE email_limits; DROP TABLE server_keys;
      DROP TABLE push_subs;
      DROP TABLE link_codes;
      DROP TABLE email_codes;
      DROP TABLE logins;
      ALTER TABLE players DROP COLUMN sessions_from;
      DROP TABLE alliance_points_log;
      DROP TABLE alliance_flags;
      DROP TABLE feedback; DROP TABLE fog; DROP TABLE forts; DROP TABLE bosses;
      DROP TABLE asleep;
      DROP TABLE announcements;
      DROP TABLE bot_outbox;
      DROP TABLE invite_pending;
      DROP TABLE referrals;
      DROP TABLE invite_codes;
      DROP TABLE event_points;
      DROP TABLE events_ended;
      DROP TABLE star_payments;
      DROP TABLE star_orders;
      DROP TABLE weeks;
      DROP TABLE player_nets; DROP TABLE identity_changes; DROP TABLE gift_letters; DROP TABLE gifts;
      DROP TABLE client_errors;
      DROP TABLE crystal_fund;
      DROP TABLE crystal_ledger;
      ALTER TABLE players DROP COLUMN crystals;
      DROP TABLE chat_complaints;
      ALTER TABLE players DROP COLUMN banned_until;
      ALTER TABLE players DROP COLUMN muted_until;
      ALTER TABLE players DROP COLUMN name_locked;
      DROP TABLE support_messages;
      DROP TABLE milestones;
      DROP TABLE activity;
      DROP INDEX marches_rally_callers;
      DROP INDEX marches_rally;
      ALTER TABLE marches DROP COLUMN rally_id;
      ALTER TABLE players DROP COLUMN lang;
      DROP INDEX cities_notice;
      ALTER TABLE cities DROP COLUMN notice_at;
      ALTER TABLE marches DROP COLUMN hero;
      DROP TABLE alliance_help_given;
      DROP TABLE alliance_helps;
      DROP TABLE alliance_messages;
      DROP TABLE alliance_requests;
      DROP TABLE alliance_bans;
      DROP TABLE alliance_members;
      DROP TABLE alliances;
      INSERT INTO players VALUES (10, 'Занятой', 5000, 5000), (11, 'Праздный', 5000, 5000);
      INSERT INTO cities VALUES (10, 40, 40, 3, NULL, NULL, '${JSON.stringify(busy)}', 5000, NULL, 0);
      INSERT INTO cities VALUES (11, 41, 40, 1, NULL, NULL, '${JSON.stringify(idle)}', 5000, NULL, 0);
      PRAGMA user_version = 4;
    `);
    v4.close();
    const noticed = openStore(v4path);
    assert.equal(noticed.nextCityNotice(59_999), null);
    assert.equal(noticed.nextCityNotice(60_000), 10, 'the archers end first');
    const told: string[] = [];
    const clock = { now: 60_000 };
    const noticedGame = createGame({ store: noticed, balance, worldSeed: SEED, now: () => clock.now, notify: (to, e) => told.push(`${to}:${e.kind}`) });
    noticedGame.processDue();
    clock.now = 100_000;
    noticedGame.processDue();
    assert.deepEqual(told, ['10:trained', '10:trained', '10:built']);
    assert.equal(noticed.nextCityNotice(1e15), null);
    assert.deepEqual(noticed.getCity(10)!.city.troops, { arc1: 1, inf1: 1 });
    noticed.close();

    // A database of the release before heroes: an army already on the road comes home as it left.
    const v5path = join(dir, 'v5.db');
    openStore(v5path).close();
    const v5 = new DatabaseSync(v5path);
    v5.exec(`
      DROP TRIGGER march_boxes_insert; DROP TRIGGER march_boxes_update; ALTER TABLE marches DROP COLUMN via;
      DROP TABLE suspects; DROP TABLE transfers; DROP TABLE action_log;
      DROP TABLE player_sources; DROP TABLE source_pending;
      DROP TABLE email_limits; DROP TABLE server_keys;
      DROP TABLE push_subs;
      DROP TABLE link_codes;
      DROP TABLE email_codes;
      DROP TABLE logins;
      ALTER TABLE players DROP COLUMN sessions_from;
      DROP TABLE alliance_points_log;
      DROP TABLE alliance_flags;
      DROP TABLE feedback; DROP TABLE fog; DROP TABLE forts; DROP TABLE bosses;
      DROP TABLE asleep;
      DROP TABLE announcements;
      DROP TABLE bot_outbox;
      DROP TABLE invite_pending;
      DROP TABLE referrals;
      DROP TABLE invite_codes;
      DROP TABLE event_points;
      DROP TABLE events_ended;
      DROP TABLE star_payments;
      DROP TABLE star_orders;
      DROP TABLE weeks;
      DROP TABLE player_nets; DROP TABLE identity_changes; DROP TABLE gift_letters; DROP TABLE gifts;
      DROP TABLE client_errors;
      DROP TABLE crystal_fund;
      DROP TABLE crystal_ledger;
      ALTER TABLE players DROP COLUMN crystals;
      DROP TABLE chat_complaints;
      ALTER TABLE players DROP COLUMN banned_until;
      ALTER TABLE players DROP COLUMN muted_until;
      ALTER TABLE players DROP COLUMN name_locked;
      DROP TABLE support_messages;
      DROP TABLE milestones;
      DROP TABLE activity;
      DROP INDEX marches_rally_callers;
      DROP INDEX marches_rally;
      ALTER TABLE marches DROP COLUMN rally_id;
      ALTER TABLE players DROP COLUMN lang;
      ALTER TABLE marches DROP COLUMN hero;
      DROP TABLE alliance_help_given;
      DROP TABLE alliance_helps;
      DROP TABLE alliance_messages;
      DROP TABLE alliance_requests;
      DROP TABLE alliance_bans;
      DROP TABLE alliance_members;
      DROP TABLE alliances;
      INSERT INTO players VALUES (12, 'Охотник', 5000, 5000);
      INSERT INTO cities VALUES (12, 50, 50, 3, NULL, NULL,
        '{"resources":{"food":0,"wood":0,"stone":0,"gold":0},"resourcesAt":5000,"buildings":{"castle":3},"buildQueue":null}', 5000, NULL, 0, NULL);
      INSERT INTO marches (player_id, kind, state, from_x, from_y, to_x, to_y, resource, node_level, capacity, amount, troops, loot,
                           depart_at, arrive_at, gather_until, return_at, next_event_at)
        VALUES (12, 'hunt', 'returning', 50, 50, 52, 50, 'food', 1, 0, 0, '{"inf1":7}', '{"food":90}', 100, 200, NULL, 6000, 6000);
      PRAGMA user_version = 5;
    `);
    v5.close();
    const heroic = openStore(v5path);
    assert.equal(heroic.marchesOf(12)[0]!.hero, undefined);
    const heroicGame = createGame({ store: heroic, balance, worldSeed: SEED, now: () => 7000 });
    const back = heroicGame.getCity(12);
    assert.deepEqual(back.marches, []);
    assert.deepEqual(back.city.troops, { inf1: 1 });
    assert.equal(back.city.heroes, undefined, 'no hero went, none is touched');
    heroic.close();

    const newer = new DatabaseSync(path);
    newer.exec('PRAGMA user_version = 99');
    newer.close();
    assert.throws(() => openStore(path), /newer than this build/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Scouting

test('a scout: sent for free, one at a time, reports what he saw and rides home', () => {
  const w = neighbours();
  const { game, store, clock, a, b } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 1 } });
  assert.deepEqual(game.sendScout(1, a.x, a.y), { ok: false, reason: 'own_castle' });
  assert.deepEqual(game.sendScout(1, a.x + 1, a.y), { ok: false, reason: 'not_a_castle' });
  assert.deepEqual(game.sendScout(1, Number.NaN, 5), { ok: false, reason: 'not_a_castle' });
  assert.deepEqual(game.sendScout(1, b.x, b.y), { ok: false, reason: 'shielded' });

  unshield(w, 2, { buildings: { castle: 4, wall: 1 }, troops: { arc1: 1 }, resources: { food: 2500.7, wood: 100, stone: 0, gold: 0 } });
  const before = game.getCity(1).city;
  const sent = game.sendScout(1, b.x, b.y);
  assert.ok(sent.ok);
  const march = sent.view.marches[0]!;
  assert.equal(march.kind, 'scout');
  assert.equal(march.targetName, 'Защитник');
  assert.equal(march.arriveAt - march.departAt, scoutTravelMs(balance, before, tileDistance(a.x, a.y, b.x, b.y)));
  // Scouting costs nothing, takes no soldiers and leaves the scout's own shield in place.
  assert.deepEqual(sent.view.city, before);
  assert.equal(isShielded(game.getCity(1).city, balance, clock.now), true);
  assert.deepEqual(game.sendScout(1, b.x, b.y), { ok: false, reason: 'no_free_scout' });
  // The army slot is still free: the scout is not an army.
  assert.equal(store.countMarches(1, 'army'), 0);
  assert.equal(store.countMarches(1, 'scout'), 1);

  // The defender has no watchtower: he is not warned.
  assert.deepEqual(game.getCity(2).incoming, []);

  clock.now = march.arriveAt;
  const back = game.getCity(1).marches[0]!;
  assert.equal(back.state, 'returning');
  const report = game.reports(1)[0]!.report;
  assert.ok(report.kind === 'scout');
  assert.equal(report.outcome, 'done');
  assert.equal(report.defenderName, 'Защитник');
  assert.deepEqual(report.troops, { arc1: 1 });
  assert.equal(report.wallLevel, 1);
  assert.ok(report.resources!.food >= 2500 && Number.isInteger(report.resources!.food));
  assert.equal(report.resources!.wood, 100);
  assert.deepEqual(game.reports(2), [], 'no watchtower: the owner never learns');
  assert.ok(!JSON.stringify(report).includes('playerId'));

  clock.now = back.returnAt!;
  assert.deepEqual(game.getCity(1).marches, []);
  assert.equal(store.countMarches(1, 'scout'), 0);
  assert.ok(game.sendScout(1, b.x, b.y).ok, 'the scout is free again');
  store.close();
});

test('a watchtower sees the scout coming and writes down who looked', () => {
  const w = neighbours();
  const { game, store, clock, a, b } = w;
  unshield(w, 2, { buildings: { castle: 4, watchtower: 1 } });
  const sent = game.sendScout(1, b.x, b.y);
  assert.ok(sent.ok);
  const march = sent.view.marches[0]!;
  assert.deepEqual(game.getCity(2).incoming, [
    { kind: 'scout', attackerName: 'Нападающий', fromX: a.x, fromY: a.y, departAt: march.departAt, arriveAt: march.arriveAt, soldiers: null },
  ]);
  clock.now = march.arriveAt;
  assert.deepEqual(game.getCity(2).incoming, []);
  assert.deepEqual(game.reports(2)[0]!.report, { kind: 'scouted', attackerName: 'Нападающий', fromX: a.x, fromY: a.y });
  store.close();
});

test('a scout who finds the shield up, or is called back, brings nothing', () => {
  const w = neighbours();
  const { game, store, clock, b } = w;
  unshield(w, 2, { buildings: { castle: 4, watchtower: 1 } });
  const sent = game.sendScout(1, b.x, b.y);
  assert.ok(sent.ok);
  // The shield goes up while the scout is on the road.
  equip(w, 2, { shieldUntil: clock.now + 3_600_000 });
  clock.now = sent.view.marches[0]!.arriveAt;
  const report = game.reports(1)[0]!.report;
  assert.ok(report.kind === 'scout');
  assert.equal(report.outcome, 'shielded');
  assert.equal(report.resources, null);
  assert.deepEqual(game.reports(2), []);

  clock.now = game.getCity(1).marches[0]!.returnAt!;
  equip(w, 2, { shieldUntil: 0 });
  const again = game.sendScout(1, b.x, b.y);
  assert.ok(again.ok);
  const id = again.view.marches[0]!.id;
  clock.now += 1000;
  const recalled = game.recallMarch(1, id);
  assert.ok(recalled.ok);
  assert.deepEqual(game.getCity(2).incoming, [], 'a scout riding home is no news');
  clock.now = recalled.view.marches[0]!.returnAt!;
  assert.deepEqual(game.getCity(1).marches, []);
  assert.equal(game.reports(1).length, 1, 'no second report');
  assert.deepEqual(game.reports(2), []);
  store.close();
});

// ---- Other players' marches on the map

test('the map shows other players on the road: no owners, no cargo, no scouts, not the viewer own', () => {
  const w = neighbours();
  const { game, store, clock, a, b } = w;
  game.ensurePlayer(3, 'Зритель');
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2);
  const attack = game.sendAttack(1, b.x, b.y, { inf1: 1 });
  assert.ok(attack.ok);
  assert.ok(game.sendScout(1, b.x, b.y).ok);
  const node = nearestNode(a, 0);
  assert.ok(game.sendGather(1, node.x, node.y).ok);

  const around = (viewer: number) => game.mapMarches(viewer, Math.max(0, a.x - 40), Math.max(0, a.y - 40), a.x + 40, a.y + 40);
  const seen = around(3);
  assert.deepEqual(seen.map((m) => m.kind).sort(), ['attack', 'gather']);
  const army = seen.find((m) => m.kind === 'attack')!;
  assert.deepEqual(army, {
    kind: 'attack',
    state: 'going',
    fromX: a.x,
    fromY: a.y,
    toX: b.x,
    toY: b.y,
    departAt: attack.view.marches[0]!.departAt,
    arriveAt: attack.view.marches[0]!.arriveAt,
    returnAt: null,
  });
  assert.deepEqual(around(1), [], 'the viewer has his own marches already');
  assert.equal(around(2).length, 2, 'the defender sees the army like everyone else');
  // Far away nothing is on the road.
  assert.deepEqual(game.mapMarches(3, 900, 900, 950, 950), []);
  assert.deepEqual(game.mapMarches(3, 0.5, 0, 10, 10), []);

  // A returning army is on the road; a caravan standing on its node is not.
  const caravan = game.getCity(1).marches.find((m) => m.kind === 'gather')!;
  clock.now = attack.view.marches[0]!.arriveAt + 1;
  game.processDue();
  const later = around(3).filter((m) => m.kind === 'attack');
  assert.deepEqual(later.map((m) => `${m.kind}:${m.state}`), ['attack:returning']);
  clock.now = Math.max(clock.now, caravan.arriveAt + 1);
  game.processDue();
  assert.equal(around(3).some((m) => m.kind === 'gather'), false, 'the caravan stands on its node');
  assert.equal(typeof later[0]!.returnAt, 'number');
  store.close();
});

// ---- Notifications

function notified(): World & { a: { x: number; y: number }; b: { x: number; y: number }; sent: { to: number; event: NotifyEvent }[]; breakNotify: { on: boolean } } {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const sent: { to: number; event: NotifyEvent }[] = [];
  const breakNotify = { on: false };
  const game = createGame({
    store,
    balance,
    worldSeed: SEED,
    now: () => clock.now,
    notify: (to, event) => {
      if (breakNotify.on) throw new Error('bot is down');
      sent.push({ to, event });
    },
  });
  game.ensurePlayer(1, 'Нападающий');
  const a = game.getCity(1).position;
  let b = { x: a.x + 3, y: a.y };
  for (let dx = 3; dx < 40; dx++) {
    if (tileAt(SEED, a.x + dx, a.y) === 0 && !store.isOccupied(a.x + dx, a.y)) {
      b = { x: a.x + dx, y: a.y };
      break;
    }
  }
  store.createPlayerWithCity(2, 'Защитник', createCity(balance, clock.now), b.x, b.y, clock.now);
  return { game, store, clock, a, b, sent, breakNotify };
}

test('the defender is told about the army and about the outcome; the attacker about the outcome', () => {
  const w = notified();
  const { game, store, clock, b, sent } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2, { resources: { food: 3000, wood: 0, stone: 0, gold: 0 } });
  // The attacker was in the game a minute ago; the defender has never opened it.
  clock.now += 60_000;
  const attack = game.sendAttack(1, b.x, b.y);
  assert.ok(attack.ok);
  const march = attack.view.marches[0]!;
  assert.deepEqual(sent, [{ to: 2, event: { kind: 'incoming', attackerName: 'Нападающий', arriveAt: march.arriveAt, at: clock.now } }]);
  // A scout is nobody's alarm.
  sent.length = 0;
  assert.ok(game.sendScout(1, b.x, b.y).ok);
  assert.equal(sent.length, 0);

  clock.now = march.arriveAt + 120_000;
  game.processDue();
  // The road home is shorter than the two minutes that have passed: the army is back as well.
  assert.deepEqual(sent.map((n) => `${n.to}:${n.event.kind}`), ['2:defense', '1:attack', '1:army_home']);
  const home = sent[2]!.event;
  assert.ok(home.kind === 'army_home');
  assert.equal(home.soldiers, 2);
  const defense = sent[0]!.event;
  const result = sent[1]!.event;
  assert.ok(defense.kind === 'defense' && result.kind === 'attack');
  assert.equal(defense.outcome, 'broken');
  assert.equal(defense.attackerName, 'Нападающий');
  assert.equal(result.outcome, 'won');
  assert.equal(result.defenderName, 'Защитник');
  assert.deepEqual(result.loot, defense.loot);
  assert.deepEqual(home.loot, result.loot);
  assert.ok((result.loot.food ?? 0) > 0);
  // What the message says is saved already.
  assert.equal(game.reports(2).length, 1);
  store.close();
});

test('a player who is looking at the game gets no message from the bot', () => {
  const w = notified();
  const { game, store, clock, b, sent } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2);
  game.getCity(2);
  clock.now += 10_000;
  const attack = game.sendAttack(1, b.x, b.y);
  assert.ok(attack.ok);
  assert.deepEqual(sent, [], 'the alarm is on his screen');
  // Both keep the game open until the battle.
  clock.now = attack.view.marches[0]!.arriveAt - 5_000;
  game.getCity(1);
  game.getCity(2);
  clock.now += 5_000;
  game.processDue();
  assert.deepEqual(sent, []);
  assert.equal(game.reports(2).length, 1);
  store.close();
});

test('a broken bot never breaks the game, and a failed event tells nobody', () => {
  const w = notified();
  const { game, store, clock, b, sent, breakNotify } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2);
  clock.now += 60_000;
  breakNotify.on = true;
  const attack = game.sendAttack(1, b.x, b.y);
  assert.ok(attack.ok, 'the army left although the bot threw');
  breakNotify.on = false;

  // The battle fails half-way: the report of the defender cannot be saved.
  const addReport = store.addReport.bind(store);
  let fail = true;
  store.addReport = (playerId, at, report) => {
    if (fail && playerId === 2) throw new Error('disk full');
    return addReport(playerId, at, report);
  };
  clock.now = attack.view.marches[0]!.arriveAt + 120_000;
  game.processDue();
  assert.equal(sent.length, 0, 'nothing happened, nobody is told');
  fail = false;
  clock.now += 61_000;
  game.processDue();
  assert.deepEqual(sent.map((n) => `${n.to}:${n.event.kind}`), ['2:defense', '1:attack', '1:army_home']);
  store.close();
});

test('any request marks the player as present, and the mark is set before due events are settled', () => {
  const w = notified();
  const { game, store, clock, a, b, sent } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2);
  // The defender last asked for his city long ago, but he is on the map right now.
  clock.now += 10 * 60_000;
  game.mapState(Math.floor(b.x / 25), Math.floor(b.y / 25), 2);
  clock.now += 50_000;
  game.mapMarches(2, Math.max(0, a.x - 10), Math.max(0, a.y - 10), a.x + 10, a.y + 10);
  clock.now += 50_000;
  game.reports(2);
  clock.now += 50_000;
  const attack = game.sendAttack(1, b.x, b.y);
  assert.ok(attack.ok);
  assert.equal(sent.length, 0, 'he is playing');

  // He comes back in the very second the battle is due: the report is on his screen, not in the bot.
  clock.now = attack.view.marches[0]!.arriveAt + 30 * 60_000;
  game.getCity(2);
  assert.deepEqual(sent.map((n) => `${n.to}:${n.event.kind}`), ['1:attack', '1:army_home']);
  store.close();
});

test('feints cannot ring the phone all night: alarms come with growing pauses until the player returns', () => {
  const w = notified();
  const { game, store, clock, b, sent } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2, { troops: { inf4: 5 } });
  clock.now += 10 * 60_000;
  const start = clock.now;
  // Eight hours of sending one soldier and calling him back.
  while (clock.now - start < 8 * 3600_000) {
    const feint = game.sendAttack(1, b.x, b.y, { inf1: 1 });
    assert.ok(feint.ok);
    clock.now += 1000;
    const back = game.recallMarch(1, feint.view.marches[0]!.id);
    assert.ok(back.ok);
    clock.now = back.view.marches[0]!.returnAt!;
    game.getCity(1);
  }
  const alarmsSent = sent.filter((n) => n.to === 2 && n.event.kind === 'incoming').length;
  // At once, then after 2, 4, 8, 16, 32, 64 minutes and every two hours: nine in eight hours.
  assert.equal(alarmsSent, 9);

  // A real raid still gets through at once: a looted castle cannot be made up for free.
  equip(w, 2, { troops: {}, resources: { food: 3000, wood: 0, stone: 0, gold: 0 } });
  sent.length = 0;
  const raid = game.sendAttack(1, b.x, b.y, { inf1: 2 });
  assert.ok(raid.ok);
  clock.now = raid.view.marches[0]!.arriveAt;
  game.processDue();
  assert.deepEqual(sent.filter((n) => n.to === 2).map((n) => (n.event.kind === 'defense' ? n.event.outcome : n.event.kind)), ['broken']);

  // The defender looks into the game and leaves: the next army is announced at once again.
  clock.now = game.getCity(1).marches[0]!.returnAt!;
  game.getCity(2);
  clock.now += 5 * 60_000;
  sent.length = 0;
  equip(w, 1, { troops: { inf1: 1 }, raided: {} });
  assert.ok(game.sendAttack(1, b.x, b.y, { inf1: 1 }).ok);
  assert.deepEqual(sent.map((n) => `${n.to}:${n.event.kind}`), ['2:incoming']);
  store.close();
});

test('scouts do not push battle reports out: every look is a letter on each side', () => {
  const w = neighbours();
  const { game, store, clock, a, b } = w;
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2, { buildings: { castle: 4, watchtower: 1 }, resources: { food: 3000, wood: 0, stone: 0, gold: 0 } });
  const raid = game.sendAttack(1, b.x, b.y);
  assert.ok(raid.ok);
  clock.now = raid.view.marches[0]!.arriveAt;
  game.processDue();
  for (let i = 0; i < 60; i++) {
    const sent = game.sendScout(1, b.x, b.y);
    assert.ok(sent.ok);
    clock.now = sent.view.marches.find((m) => m.kind === 'scout')!.arriveAt;
    clock.now = game.getCity(1).marches.find((m) => m.kind === 'scout')!.returnAt!;
    game.processDue();
  }
  const victim = store.allReportsOf(2).map((r) => r.report.kind);
  assert.deepEqual(victim, [...Array<string>(60).fill('scouted'), 'defense'], 'the raid is still there');
  const scout = store.allReportsOf(1).map((r) => r.report.kind);
  assert.deepEqual(scout, [...Array<string>(60).fill('scout'), 'attack']);
  assert.equal(game.reports(1)[0]!.at, clock.now - scoutTravelMs(balance, game.getCity(1).city, tileDistance(a.x, a.y, b.x, b.y)), 'the latest look');
  store.close();
});

test('a crowd of scouts on the road hides nobody else from the map', () => {
  const w = neighbours();
  const { game, store, clock, a, b } = w;
  game.ensurePlayer(3, 'Зритель');
  equip(w, 1, { buildings: { castle: 3 }, troops: { inf1: 2 } });
  unshield(w, 2);
  const army = game.sendAttack(1, b.x, b.y, { inf1: 1 });
  assert.ok(army.ok);
  const city = game.getCity(2).city;
  for (let i = 0; i < 250; i++) {
    store.insertMarch(planScout(balance, { playerId: 2, from: b, to: a, targetLevel: 3, city, now: clock.now }));
  }
  const seen = game.mapMarches(3, Math.max(0, a.x - 20), Math.max(0, a.y - 20), a.x + 20, a.y + 20);
  assert.deepEqual(seen.map((m) => m.kind), ['attack']);
  store.close();
});

// ---- Notices about the player's own city

test('a player who is away is told when his builders, scholars, trainers and healers are done', () => {
  const w = notified();
  const { game, store, clock, sent } = w;
  equip(w, 1, {
    buildings: { castle: 3, farm: 1, barracks: 1, academy: 1, hospital: 1 },
    resources: { food: 50_000, wood: 50_000, stone: 50_000, gold: 50_000 },
    wounded: { inf1: 1 },
  });
  assert.ok(game.upgrade(1, 'farm').ok);
  assert.ok(game.research(1, 'farming').ok);
  assert.ok(game.train(1, 'inf1', 5).ok);
  assert.ok(game.heal(1).ok);
  const city = game.getCity(1).city;
  const ends = [city.buildQueue!.finishAt, city.researchQueue!.finishAt, city.training!.barracks!.finishAt, city.healing!.finishAt];
  assert.equal(store.nextCityNotice(Math.min(...ends) - 1), null);

  // The ticker runs every second; the player has closed the game.
  const last = Math.max(...ends);
  const heard: string[] = [];
  for (clock.now += 100_000; clock.now <= last + 100_000; clock.now += 1000) {
    game.processDue();
    for (const n of sent.splice(0)) {
      assert.equal(n.to, 1);
      heard.push(n.event.kind);
      // The saved city already shows what the message says.
      const saved = store.getCity(1)!.city;
      if (n.event.kind === 'built') {
        assert.deepEqual(n.event, { kind: 'built', building: balance.buildings.farm.name, level: 2 });
        assert.equal(buildingLevel(saved, 'farm'), 2);
        assert.ok(clock.now >= city.buildQueue!.finishAt);
      }
      if (n.event.kind === 'researched') assert.deepEqual(n.event, { kind: 'researched', research: balance.research.farming.name, level: 1 });
      if (n.event.kind === 'trained') {
        assert.deepEqual(n.event, { kind: 'trained', troop: balance.troops.inf1.name, count: 5 });
        assert.equal(saved.troops?.inf1, saved.healing ? 5 : 6);
      }
      if (n.event.kind === 'healed') assert.deepEqual(n.event, { kind: 'healed', count: 1 });
    }
  }
  assert.deepEqual([...heard].sort(), ['built', 'healed', 'researched', 'trained']);
  assert.equal(store.nextCityNotice(clock.now), null, 'nothing is left to tell');
  store.close();
});

test('a player in the game hears nothing from the bot, but his finished orders are written down all the same', () => {
  const w = notified();
  const { game, store, clock, sent } = w;
  equip(w, 1, { resources: { food: 50_000, wood: 50_000, stone: 0, gold: 0 } });
  const started = game.upgrade(1, 'farm');
  assert.ok(started.ok);
  const level = started.view.city.buildQueue!.toLevel;
  clock.now = started.view.city.buildQueue!.finishAt;
  game.getCity(1);
  assert.equal(sent.length, 0);
  assert.equal(buildingLevel(store.getCity(1)!.city, 'farm'), level);
  assert.equal(store.getCity(1)!.city.buildQueue, null);
  // Starting the next build right over the finished one tells nothing either.
  clock.now += 200_000;
  const next = game.upgrade(1, 'sawmill');
  assert.ok(next.ok);
  clock.now = next.view.city.buildQueue!.finishAt - 1;
  game.processDue();
  assert.equal(sent.length, 0, 'not finished yet');
  store.close();
});

test('an order that ends while an army comes home is told once, by whoever saves the city first', () => {
  const w = notified();
  const { game, store, clock, sent } = w;
  equip(w, 1, { buildings: { castle: 3, barracks: 1 }, troops: { inf1: 2 }, resources: { food: 50_000, wood: 50_000, stone: 0, gold: 0 } });
  const camp = nearestCamp(game.getCity(1).position, 1, 1);
  const hunt = game.sendHunt(1, camp.x, camp.y);
  assert.ok(hunt.ok);
  assert.ok(game.train(1, 'inf1', 5).ok);
  // The server was down for a while: the training and the whole hunt are overdue at once.
  const march = hunt.view.marches[0]!;
  clock.now = Math.max(march.arriveAt + (march.arriveAt - march.departAt), store.getCity(1)!.city.training!.barracks!.finishAt) + 60_000;
  game.processDue();
  const kinds = sent.map((n) => n.event.kind);
  assert.deepEqual([...kinds].sort(), ['army_home', 'trained']);
  const home = sent.find((n) => n.event.kind === 'army_home')!.event;
  assert.ok(home.kind === 'army_home' && home.soldiers > 0 && (home.loot.food ?? 0) > 0);
  game.processDue();
  assert.equal(sent.length, 2, 'told once');
  store.close();
});

test('after a long downtime the world catches up in silence: old news is not told', () => {
  const w = notified();
  const { game, store, clock, b, sent } = w;
  equip(w, 1, { buildings: { castle: 3, barracks: 1 }, troops: { inf1: 3 }, resources: { food: 50_000, wood: 50_000, stone: 0, gold: 0 } });
  unshield(w, 2, { resources: { food: 3000, wood: 0, stone: 0, gold: 0 } });
  const home = game.getCity(1).position;
  assert.ok(game.upgrade(1, 'farm').ok);
  assert.ok(game.train(1, 'inf1', 5).ok);
  assert.ok(game.sendGather(1, nearestNode(home, 0).x, nearestNode(home, 0).y).ok);
  assert.ok(game.sendAttack(1, b.x, b.y, { inf1: 2 }).ok);
  sent.length = 0;
  // The server is started again a day later.
  clock.now += 24 * 3_600_000;
  game.processDue();
  assert.equal(sent.length, 0, 'nobody is woken up with yesterday news');
  const city = store.getCity(1)!.city;
  assert.equal(city.buildQueue, null);
  assert.ok((city.troops?.inf1 ?? 0) >= 6, 'the trained and the returned soldiers are home');
  assert.deepEqual(store.marchesOf(1), []);
  assert.equal(game.reports(2).length, 1, 'the battle happened and is in the reports');
  // Fresh news is told as before.
  clock.now += 10 * 60_000;
  const next = game.upgrade(1, 'sawmill');
  assert.ok(next.ok);
  clock.now = next.view.city.buildQueue!.finishAt + 100_000;
  game.processDue();
  assert.deepEqual(sent.map((n) => `${n.to}:${n.event.kind}`), ['1:built']);
  store.close();
});

test('the last caravan home is worth a message, the others are not', () => {
  const w = notified();
  const { game, store, clock, sent } = w;
  equip(w, 1, { buildings: { castle: 6 } });
  const home = game.getCity(1).position;
  const first = game.sendGather(1, nearestNode(home, 0).x, nearestNode(home, 0).y);
  const second = game.sendGather(1, nearestNode(home, 1).x, nearestNode(home, 1).y);
  assert.ok(first.ok && second.ok);
  clock.now += 100_000;
  let told = 0;
  for (let i = 0; i < 2000 && game.getCity(1).marches.length > 0; i++) {
    const left = store.marchesOf(1);
    clock.now = Math.min(...left.map((m) => m.nextEventAt)) + 100_000;
    game.processDue();
    told += sent.splice(0).filter((n) => n.event.kind === 'caravans_home').length;
    if (store.marchesOf(1).length > 0) assert.equal(told, 0, 'a caravan is still out');
    clock.now += 100_000;
  }
  assert.equal(told, 1);
  store.close();
});

test('a city that cannot be saved is looked at again later; its owner is told when it works', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const sent: string[] = [];
  const errors: number[] = [];
  const game = createGame({
    store,
    balance,
    worldSeed: SEED,
    now: () => clock.now,
    notify: (to, event) => sent.push(`${to}:${event.kind}`),
    onNoticeError: (playerId) => errors.push(playerId),
  });
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  for (const id of [1, 2]) assert.ok(game.upgrade(id, 'farm').ok);
  const save = store.saveCity.bind(store);
  let broken = true;
  store.saveCity = (playerId, city, at) => {
    if (broken && playerId === 1) throw new Error('disk full');
    save(playerId, city, at);
  };
  clock.now += 20 * 60_000;
  game.processDue();
  assert.deepEqual(errors, [1]);
  assert.deepEqual(sent, ['2:built'], 'one broken city does not hold up the other');
  game.processDue();
  assert.deepEqual(errors, [1], 'not retried in a loop');
  broken = false;
  clock.now += 61_000;
  game.processDue();
  assert.deepEqual(sent, ['2:built', '1:built']);
  store.close();
});

test('another writer of the database cannot be overwritten by a request or by the clock', () => {
  // The admin tool writes between the moment the game looks for work and the moment it saves.
  const w = notified();
  const { game, store, clock } = w;
  equip(w, 1, { resources: { food: 5000, wood: 5000, stone: 0, gold: 0 } });
  assert.ok(game.upgrade(1, 'farm').ok);
  const finishAt = game.getCity(1).city.buildQueue!.finishAt;
  clock.now = finishAt + 1000;
  const next = store.nextCityNotice.bind(store);
  let granted = false;
  store.nextCityNotice = (at) => {
    const due = next(at);
    if (due === 1 && !granted) {
      granted = true;
      const record = store.getCity(1)!;
      store.saveCity(1, { ...record.city, resources: { ...record.city.resources, gold: 777 } }, clock.now);
    }
    return due;
  };
  game.processDue();
  assert.equal(granted, true);
  assert.equal(game.getCity(1).city.resources.gold, 777, 'the grant survived the tick');
  assert.equal(game.getCity(1).city.buildQueue, null);
  store.close();
});

test('a city row that cannot be read or finished stops nobody else', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const errors: number[] = [];
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, onNoticeError: (id) => errors.push(id) });
  game.ensurePlayer(1, 'А');
  game.ensurePlayer(2, 'Б');
  // A hand-edited order whose end is not a number: the rules leave it alone instead of spinning on it.
  const record = store.getCity(1)!;
  const broken = { ...record.city, buildQueue: { building: 'farm', toLevel: 1, startedAt: 0, finishAt: '5000' } } as unknown as CityState;
  store.saveCity(1, broken, clock.now);
  store.postponeCityNotice(1, 5000);
  assert.ok(game.upgrade(2, 'farm').ok);
  clock.now += 3_600_000;
  const view = game.getCity(2);
  assert.equal(view.city.buildQueue, null, 'the neighbour is served');
  game.processDue();
  game.processDue();
  assert.ok(store.nextCityNotice(clock.now) === null, 'the broken city waits for its retry, it does not spin');
  store.close();
});

// ---- Heroes

test('a hero leads a hunt: he leaves with the army, learns from the battle and comes home with it', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { castle: 4, barracks: 1, heroHall: 1 }, troops: { inf1: 4 } });
  const camp = nearestCamp(game.getCity(1).position, 1, 2);

  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, { inf1: 1 }, 'dragon'), { ok: false, reason: 'unknown_hero' });
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, { inf1: 1 }, 7), { ok: false, reason: 'unknown_hero' });
  assert.deepEqual(game.sendHunt(1, camp.x, camp.y, { inf1: 1 }, 'huntress'), { ok: false, reason: 'hero_locked' });
  assert.equal(staminaAt(game.getCity(1).city, balance, clock.now), balance.stamina.max, 'a refused march costs nothing');
  assert.deepEqual(game.getCity(1).city.troops, { inf1: 4 });

  const sent = game.sendHunt(1, camp.x, camp.y, { inf1: 2 }, 'warlord');
  assert.ok(sent.ok);
  const march = sent.view.marches[0]!;
  assert.deepEqual(march.hero, { id: 'warlord', level: 1 });
  assert.deepEqual(sent.view.city.heroes, { warlord: { xp: 0, away: true } });
  assert.deepEqual(store.marchesOf(1)[0]!.hero, { id: 'warlord', level: 1 }, 'the march is saved with its hero');

  // He cannot lead a second army while he is away; the army may still go without him.
  const other = nearestCamp(game.getCity(1).position, 1, 2, 1);
  equip(w, 1, { buildings: { castle: 6, barracks: 1, heroHall: 1 } });
  assert.deepEqual(game.sendHunt(1, other.x, other.y, { inf1: 1 }, 'warlord'), { ok: false, reason: 'hero_away' });
  const alone = game.sendHunt(1, other.x, other.y, { inf1: 1 }, null);
  assert.ok(alone.ok);
  assert.equal(alone.view.marches.find((m) => m.toX === other.x && m.toY === other.y)!.hero, undefined);

  clock.now = march.arriveAt;
  const fought = game.getCity(1);
  const report = fight(game.reports(1).find((r) => r.report.kind === 'hunt' && r.report.x === camp.x && r.report.y === camp.y)!.report);
  assert.ok(report.kind === 'hunt' && report.hero);
  assert.equal(report.outcome, 'won');
  assert.equal(report.hero.id, 'warlord');
  assert.ok(report.hero.xp > 0);
  assert.deepEqual(fought.city.heroes!.warlord, { xp: report.hero.xp, away: true }, 'still on the road home');

  clock.now = fought.marches.find((m) => m.id === march.id)!.returnAt!;
  const home = game.getCity(1);
  assert.deepEqual(home.city.heroes!.warlord, { xp: report.hero.xp });
  const again = game.sendHunt(1, camp.x, camp.y, { inf1: 1 }, 'warlord');
  assert.ok(again.ok || again.reason !== 'hero_away');
  store.close();
});

test('a hero is hired and his gear forged through the game; the march carries the gear, and it is kept', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  const hall = balance.heroes.list.guardian.hallLevel;
  equip(w, 1, { buildings: { castle: 10, barracks: 1, heroHall: hall - 1 }, troops: { inf1: 4 }, resources: { food: 1e7, wood: 1e7, stone: 1e7, gold: 1e7 } });
  assert.deepEqual(game.hireHero(1, 'dragon'), { ok: false, reason: 'unknown_hero' });
  assert.deepEqual(game.hireHero(1, 'guardian'), { ok: false, reason: 'hall_level' });
  equip(w, 1, { buildings: { castle: 10, barracks: 1, heroHall: hall } });
  const food = game.getCity(1).city.resources.food;
  const hired = game.hireHero(1, 'guardian');
  assert.ok(hired.ok);
  assert.equal(hired.view.city.resources.food, food - (balance.heroes.list.guardian.hireCost!.food ?? 0));
  assert.deepEqual(store.getCity(1)!.city.heroes!.guardian, { xp: 0, hired: true }, 'the hiring is saved');
  assert.deepEqual(game.hireHero(1, 'guardian'), { ok: false, reason: 'hero_hired' });

  assert.deepEqual(game.forgeGear(1, 'guardian', 'helmet'), { ok: false, reason: 'bad_slot' });
  const forged = game.forgeGear(1, 'guardian', 'armor');
  assert.ok(forged.ok);
  assert.deepEqual(store.getCity(1)!.city.heroes!.guardian!.gear, { armor: 1 });

  const camp = nearestCamp(game.getCity(1).position, 1, 2);
  const sent = game.sendHunt(1, camp.x, camp.y, { inf1: 2 }, 'guardian');
  assert.ok(sent.ok);
  assert.deepEqual(store.marchesOf(1)[0]!.hero, { id: 'guardian', level: 1, gear: { armor: 1 } }, 'the march is saved with the gear he wore');
  // Gear forged while he is away waits for him: the march goes on with what he wore.
  assert.ok(game.forgeGear(1, 'guardian', 'armor').ok);
  assert.deepEqual(store.marchesOf(1)[0]!.hero!.gear, { armor: 1 });
  clock.now = sent.view.marches[0]!.arriveAt;
  clock.now = game.getCity(1).marches[0]!.returnAt!;
  const home = game.getCity(1).city.heroes!.guardian!;
  assert.equal(home.away, undefined);
  assert.equal(home.hired, true);
  assert.deepEqual(home.gear, { armor: 2 });
  store.close();
});

test('a hero whose army is wiped out or called back is home again', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { castle: 4, barracks: 1, heroHall: 1 }, troops: { inf1: 3 } });
  const strong = nearestCamp(game.getCity(1).position, 8, 30);
  const doomed = game.sendHunt(1, strong.x, strong.y, { inf1: 1 }, 'warlord');
  assert.ok(doomed.ok);
  clock.now = doomed.view.marches[0]!.arriveAt;
  const after = game.getCity(1);
  assert.deepEqual(after.marches, []);
  assert.equal(after.city.heroes!.warlord!.away, undefined, 'nobody lived, the hero walked home alone');
  assert.ok(after.city.heroes!.warlord!.xp >= 0);

  clock.now += 10 * 3_600_000;
  const camp = nearestCamp(game.getCity(1).position, 1, 2);
  const sent = game.sendHunt(1, camp.x, camp.y, { inf1: 1 }, 'warlord');
  assert.ok(sent.ok);
  clock.now += 1000;
  const recalled = game.recallMarch(1, sent.view.marches[0]!.id);
  assert.ok(recalled.ok);
  assert.equal(game.getCity(1).city.heroes!.warlord!.away, true, 'still walking back');
  clock.now = recalled.view.marches[0]!.returnAt!;
  assert.equal(game.getCity(1).city.heroes!.warlord!.away, undefined);
  assert.deepEqual(game.getCity(1).city.troops, { inf1: 2 });
  store.close();
});

test('a siege with heroes on both sides: reports name them, both learn, the scout saw the defender coming', () => {
  const w = neighbours(() => 99);
  const { game, store, clock, b } = w;
  equip(w, 1, { buildings: { castle: 5, heroHall: 5 }, troops: { cav1: 6 }, heroes: { rider: { xp: balance.heroes.xpByLevel[4]! } } });
  unshield(w, 2, { buildings: { castle: 5, heroHall: 1, wall: 1 }, troops: { inf1: 2 }, resources: { food: 4000, wood: 0, stone: 0, gold: 0 } });

  const scouted = game.sendScout(1, b.x, b.y);
  assert.ok(scouted.ok);
  clock.now = scouted.view.marches[0]!.arriveAt;
  const look = game.reports(1)[0]!.report;
  assert.ok(look.kind === 'scout');
  assert.deepEqual(look.heroes, [{ id: 'warlord', level: 1 }]);

  assert.deepEqual(game.sendAttack(1, b.x, b.y, { cav1: 6 }, 'nobody'), { ok: false, reason: 'unknown_hero' });
  const sent = game.sendAttack(1, b.x, b.y, { cav1: 6 }, 'rider');
  assert.ok(sent.ok);
  const march = sent.view.marches.find((m) => m.kind === 'attack')!;
  assert.deepEqual(march.hero, { id: 'rider', level: 5 });
  assert.equal(sent.view.city.heroes!.rider!.away, true);
  // The hero who left does not defend his own castle.
  assert.equal(isShielded(sent.view.city, balance, clock.now), false);

  clock.now = march.arriveAt;
  const attackerView = game.getCity(1);
  const attackReport = game.reports(1).find((r) => r.report.kind === 'attack')!.report;
  const defenseReport = game.reports(2).find((r) => r.report.kind === 'defense')!.report;
  assert.ok(attackReport.kind === 'attack' && defenseReport.kind === 'defense');
  assert.equal(attackReport.outcome, 'won');
  assert.deepEqual(attackReport.defenderHeroes, [{ id: 'warlord', level: 1 }]);
  assert.deepEqual(defenseReport.attackerHero, { id: 'rider', level: 5 });
  assert.ok(attackReport.hero!.xp > 0 && defenseReport.heroes![0]!.xp >= 0);
  assert.equal(attackerView.city.heroes!.rider!.xp, balance.heroes.xpByLevel[4]! + attackReport.hero!.xp);
  assert.equal(store.getCity(2)!.city.heroes?.warlord?.xp ?? 0, defenseReport.heroes![0]!.xp);
  assert.ok(!JSON.stringify([attackReport, defenseReport, look]).includes('playerId'));

  clock.now = attackerView.marches.find((m) => m.kind === 'attack')!.returnAt!;
  assert.equal(game.getCity(1).city.heroes!.rider!.away, undefined);
  store.close();
});

test('a camp fights as the kind the map gives it: its name and troops in the report are that kind\'s', () => {
  const w = world();
  const { game, store, clock } = w;
  game.ensurePlayer(1, 'А');
  equip(w, 1, { buildings: { castle: 6 }, troops: { inf2: 20 } });
  const home = game.getCity(1).position;
  for (const kind of [1, 2]) {
    const camp = nearestCamp(home, 1, 3, 0, kind);
    const sent = game.sendHunt(1, camp.x, camp.y, { inf2: 10 });
    assert.ok(sent.ok);
    clock.now = sent.view.marches.find((m) => m.toX === camp.x && m.toY === camp.y)!.arriveAt;
    const report = fight(game.reports(1)[0]!.report) as HuntReport;
    const expected = monsterOf(balance, camp.level, kind);
    assert.equal(report.monsterName, expected.name);
    assert.equal(report.battle!.defender[0]!.name, expected.name);
    clock.now += 3_600_000;
    game.getCity(1);
  }
  store.close();
});

test('military research: the game refuses tier 5 without it and fights with it (Р-108)', () => {
  const w = world();
  const { game, store } = w;
  game.ensurePlayer(1, 'А');
  const rich = { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 };
  equip(w, 1, { buildings: { castle: 15, barracks: 15 }, resources: rich });
  assert.deepEqual(game.train(1, 'inf5', 1), { ok: false, reason: 'research' });
  equip(w, 1, { research: { guards: 1 } });
  assert.ok(game.train(1, 'inf5', 1).ok);
  store.close();

  // The same army against the same camp with the same seed: the research keeps more soldiers alive.
  const lost = (research: CityState['research']): number => {
    const v = world();
    v.game.ensurePlayer(1, 'А');
    equip(v, 1, { buildings: { castle: 3, barracks: 1 }, troops: { inf1: 6 }, research });
    const home = v.game.getCity(1).position;
    const camp = nearestCamp(home, 7, 7);
    const sent = v.game.sendHunt(1, camp.x, camp.y);
    assert.ok(sent.ok);
    v.clock.now = sent.view.marches[0]!.arriveAt;
    v.game.getCity(1);
    const report = fight(v.game.reports(1)[0]!.report);
    v.store.close();
    return armySize(report.lost);
  };
  const raw = lost({});
  assert.ok(raw > 0, 'the camp is strong enough to kill somebody');
  const trained = lost({ infAttack: 10, infDefense: 10, infHealth: 10 });
  assert.ok(trained < raw, `${trained} < ${raw}`);
});

test('a pass over the due events keeps to its budget, settles at least one and asks to be continued (Р-157)', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  let resumed = 0;
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, resumeDue: () => resumed++ });
  // Three scouts of the same ride: all of them are due at the same moment, and none is home before the clock.
  let arriveAt = 0;
  for (const id of [1, 2, 3]) {
    game.ensurePlayer(id, `Игрок ${id}`);
    const home = game.getCity(id).position;
    const plan = planExplore(balance, { playerId: id, from: home, to: { x: home.x + 5, y: home.y }, city: game.getCity(id).city, now: clock.now });
    arriveAt = store.insertMarch(plan).arriveAt;
  }
  clock.now = arriveAt;
  const settled = (): number => [1, 2, 3].filter((id) => store.marchesOf(id)[0]!.state === 'returning').length;
  // A budget of 0 settles exactly one event per pass and asks for the next pass.
  assert.equal(game.processDue(0), true);
  assert.equal(settled(), 1);
  assert.equal(resumed, 1);
  assert.equal(game.processDue(0), true);
  assert.equal(settled(), 2);
  assert.equal(resumed, 2);
  // The clock of the tests stands still: the usual budget never runs out, and the pass settles the rest.
  assert.equal(game.processDue(), false);
  assert.equal(settled(), 3);
  assert.equal(resumed, 2);
  assert.equal(game.processDue(0), false, 'nothing due: nothing to continue');
  assert.equal(resumed, 2);
  store.close();
});
