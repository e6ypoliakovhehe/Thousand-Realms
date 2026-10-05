import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { validateBalance } from './balance/validate.ts';
import { advance, createCity, startUpgrade } from './city.ts';
import {
  arrive,
  caravanCapacity,
  caravanSlots,
  cityCaravanCapacity,
  cityTravelMs,
  currentNode,
  finishGathering,
  gatherMs,
  marchPosition,
  nodeAvailability,
  nodeCapacity,
  planGather,
  recall,
  tileDistance,
  travelMs,
} from './march.ts';
import type { March, NodeState } from './march.ts';
import { claimQuest, claimedQuests, currentQuest, isQuestDone, questProgress } from './quests.ts';

const balance = loadBalance();

function plan(overrides: Partial<Parameters<typeof planGather>[1]> = {}): March {
  return {
    id: 1,
    ...planGather(balance, {
      playerId: 7,
      from: { x: 0, y: 0 },
      to: { x: 30, y: 40 },
      resource: 'food',
      nodeLevel: 1,
      city: createCity(balance, 0),
      now: 1000,
      ...overrides,
    }),
  };
}

test('travel time follows distance and speed, with a floor', () => {
  assert.equal(tileDistance(0, 0, 30, 40), 50);
  // 50 tiles at 10 tiles per minute = 5 minutes; the plan says 100 tiles take about 10 minutes.
  assert.equal(travelMs(balance, 50), 300_000);
  assert.equal(travelMs(balance, 100), 600_000);
  assert.equal(travelMs(balance, 0.1), balance.march.minTravelSec * 1000);
});

test('caravan and node tables are read by level and clamp at the ends', () => {
  assert.equal(caravanSlots(balance, 1), 1);
  assert.equal(caravanSlots(balance, 5), 2);
  assert.equal(caravanSlots(balance, 10), 3);
  assert.equal(caravanSlots(balance, 30), 5);
  assert.equal(caravanSlots(balance, 45), 5);
  assert.equal(caravanCapacity(balance, 1), 60);
  assert.equal(caravanCapacity(balance, 0), 60);
  assert.equal(nodeCapacity(balance, 3), balance.nodes.capacityByLevel[2]);
  for (let i = 1; i < balance.maxLevel; i++) {
    assert.ok(balance.caravan.capacityByCastleLevel[i]! > balance.caravan.capacityByCastleLevel[i - 1]!);
  }
  for (let i = 1; i < balance.nodes.capacityByLevel.length; i++) {
    assert.ok(balance.nodes.capacityByLevel[i]! > balance.nodes.capacityByLevel[i - 1]!);
  }
});

test('a caravan goes, loads and returns on schedule', () => {
  const march = plan();
  assert.equal(march.state, 'going');
  assert.equal(march.arriveAt, 1000 + 300_000);
  assert.equal(march.nextEventAt, march.arriveAt);
  assert.equal(march.capacity, 60);

  const full = balance.nodes.capacityByLevel[0]!;
  const fresh = currentNode(balance, 1, null, march.arriveAt);
  assert.deepEqual(fresh, { remaining: full, busyBy: null, depletedAt: null });
  const loading = arrive(balance, march, fresh);
  assert.equal(loading.march.state, 'gathering');
  assert.equal(loading.march.amount, 60);
  assert.equal(loading.march.gatherUntil, march.arriveAt + gatherMs(balance, 60));
  assert.equal(gatherMs(balance, 60), Math.ceil((60 / balance.caravan.gatherPerHour) * 3_600_000));
  assert.deepEqual(loading.node, { remaining: full - 60, busyBy: 1, depletedAt: null });
  assert.equal(nodeAvailability(loading.node), 'busy');

  const leaving = finishGathering(loading.march, loading.node);
  assert.equal(leaving.march.state, 'returning');
  assert.equal(leaving.march.returnAt, loading.march.gatherUntil! + 300_000);
  assert.equal(leaving.march.nextEventAt, leaving.march.returnAt);
  assert.deepEqual(leaving.node, { remaining: full - 60, busyBy: null, depletedAt: null });
  assert.equal(nodeAvailability(leaving.node), 'free');
});

test('a busy or empty node sends the caravan home with nothing', () => {
  const march = plan();
  const busy: NodeState = { remaining: 2000, busyBy: 99, depletedAt: null };
  const turned = arrive(balance, march, busy);
  assert.equal(turned.march.state, 'returning');
  assert.equal(turned.march.amount, 0);
  assert.equal(turned.march.returnAt, march.arriveAt + 300_000);
  assert.deepEqual(turned.node, busy, 'the node is left as it was');

  const empty: NodeState = { remaining: 0, busyBy: null, depletedAt: 500 };
  assert.equal(arrive(balance, march, empty).march.amount, 0);
});

test('the last load empties the node, and it comes back after the respawn time', () => {
  const march = plan({ city: { ...createCity(balance, 0), buildings: { castle: 10 } } });
  const almost: NodeState = { remaining: 100, busyBy: null, depletedAt: null };
  const loading = arrive(balance, march, almost);
  assert.equal(loading.march.amount, 100, 'the caravan takes only what is left');
  const leaving = finishGathering(loading.march, loading.node);
  assert.equal(leaving.node.remaining, 0);
  assert.equal(leaving.node.depletedAt, loading.march.gatherUntil);
  assert.equal(nodeAvailability(leaving.node), 'depleted');

  const respawnAt = leaving.node.depletedAt! + balance.nodes.respawnSec * 1000;
  assert.equal(nodeAvailability(currentNode(balance, 1, leaving.node, respawnAt - 1)), 'depleted');
  assert.deepEqual(currentNode(balance, 1, leaving.node, respawnAt), { remaining: balance.nodes.capacityByLevel[0], busyBy: null, depletedAt: null });
});

test('the caravan is drawn between the castle and the node', () => {
  const march = plan();
  assert.deepEqual(marchPosition(march, march.departAt), { x: 0, y: 0 });
  assert.deepEqual(marchPosition(march, (march.departAt + march.arriveAt) / 2), { x: 15, y: 20 });
  assert.deepEqual(marchPosition(march, march.arriveAt + 5), { x: 30, y: 40 });
  const loading = arrive(balance, march, currentNode(balance, 1, null, 0));
  assert.deepEqual(marchPosition(loading.march, loading.march.gatherUntil! - 1), { x: 30, y: 40 });
  const leaving = finishGathering(loading.march, loading.node).march;
  assert.deepEqual(marchPosition(leaving, leaving.returnAt! - 150_000), { x: 15, y: 20 });
  assert.deepEqual(marchPosition(leaving, leaving.returnAt! + 10), { x: 0, y: 0 });
});

test('quests follow the chain: done, claim, next', () => {
  let city = createCity(balance, 0);
  const first = currentQuest(city, balance)!;
  assert.equal(first.id, 'farm1');
  assert.equal(isQuestDone(city, first, balance), false);
  assert.deepEqual(questProgress(city, first, balance), { have: 0, need: 1 });
  assert.deepEqual(claimQuest(city, balance), { ok: false, reason: 'not_done' });

  const started = startUpgrade(city, balance, 'farm', 0);
  assert.ok(started.ok);
  city = advance(started.city, balance, started.order.finishAt);
  assert.equal(isQuestDone(city, first, balance), true);
  const before = city.resources.food;
  const claimed = claimQuest(city, balance);
  assert.ok(claimed.ok);
  assert.equal(claimed.city.resources.food, before + (first.reward.food ?? 0));
  assert.deepEqual(claimed.city.questsDone, ['farm1']);
  assert.equal(currentQuest(claimed.city, balance)!.id, 'sawmill1');
  // The same quest cannot be claimed twice.
  assert.deepEqual(claimQuest(claimed.city, balance), { ok: false, reason: 'not_done' });
});

test('caravan quests count caravans, and the chain ends cleanly', () => {
  const quest = balance.quests.find((q) => 'caravansSent' in q.goal)!;
  const city = { ...createCity(balance, 0), caravansSent: 1 };
  assert.equal(isQuestDone(city, quest, balance), true);
  const finished = { ...createCity(balance, 0), questsDone: balance.quests.map((q) => q.id) };
  assert.equal(currentQuest(finished, balance), null);
  assert.deepEqual(claimQuest(finished, balance), { ok: false, reason: 'no_quest' });
  // A city saved before quests existed starts the chain from the beginning.
  const { questsDone: _q, caravansSent: _c, ...old } = createCity(balance, 0);
  assert.equal(currentQuest(old, balance)!.id, 'farm1');
});

test('a quest added to the middle of the chain becomes the current one and nothing is paid twice', () => {
  const city = { ...createCity(balance, 0), questsDone: ['farm1', 'sawmill1', 'castle2'] };
  const longer = structuredClone(balance);
  longer.quests.splice(1, 0, { id: 'new', title: 'Новое', goal: { caravansSent: 1 }, reward: { food: 1 } });
  assert.equal(currentQuest(city, longer)!.id, 'new');
  const claimed = claimQuest({ ...city, caravansSent: 1 }, longer);
  assert.ok(claimed.ok);
  assert.equal(currentQuest(claimed.city, longer)!.id, 'wall1', 'the chain goes on where the player was');

});

test('a save that counted quests by position keeps exactly the quests it had claimed', () => {
  const { questsDone: _q, ...bare } = createCity(balance, 0);
  const legacy = { ...bare, questIndex: 2 };
  assert.equal(currentQuest(legacy, balance)!.id, 'castle2');
  const upgraded = claimQuest({ ...legacy, buildings: { castle: 2 } }, balance);
  assert.ok(upgraded.ok);
  assert.deepEqual(upgraded.city.questsDone, ['farm1', 'sawmill1', 'castle2']);
  assert.ok(!('questIndex' in upgraded.city));

  // Positions are those of the chain of that time, not of today's table: quests added to the
  // middle since then are still to do, and nothing claimed then can be claimed again.
  const far = { ...bare, questIndex: 12 };
  assert.deepEqual(claimedQuests(far).slice(-2), ['wall3', 'warehouse3']);
  assert.ok(!claimedQuests(far).includes(currentQuest(far, balance)!.id));

  // A city that had finished the old chain of 15: whatever it is offered now is new to it.
  const everything = {
    ...bare,
    questIndex: 15,
    buildings: { castle: 15, academy: 10, barracks: 10, wall: 5, warehouse: 5, hospital: 10, heroHall: 1, range: 1, stable: 1, embassy: 1 },
    plots: [
      { building: 'farm' as const, level: 2 },
      { building: 'sawmill' as const, level: 2 },
      { building: 'quarry' as const, level: 1 },
      { building: 'goldMine' as const, level: 1 },
    ],
    research: { farming: 5, infAttack: 1, masonry: 1, medics: 1, columns: 1 },
    heroes: { warlord: { xp: 1_000_000 } },
    caravansSent: 9999,
    troopsTrained: 99999,
    monstersKilled: 999,
    scoutsSent: 99,
    foragesSent: 99,
    healsStarted: 9,
  };
  const old = new Set(claimedQuests(everything));
  assert.equal(old.size, 15);
  let city: typeof everything = everything;
  const paidNow: string[] = [];
  for (;;) {
    const step = claimQuest(city, balance);
    if (!step.ok) {
      assert.equal(step.reason, 'no_quest');
      break;
    }
    assert.ok(!old.has(step.quest.id), `${step.quest.id} was already paid`);
    paidNow.push(step.quest.id);
    city = step.city as typeof everything;
  }
  assert.equal(paidNow.length, balance.quests.length - 15);
  assert.ok(paidNow.includes('academy1') && paidNow.includes('research1'));
});

test('a research quest is done when the research reaches the level', () => {
  const quest = balance.quests.find((q) => 'research' in q.goal)!;
  assert.ok('research' in quest.goal);
  const city = createCity(balance, 0);
  assert.equal(isQuestDone(city, quest, balance), false);
  assert.deepEqual(questProgress(city, quest, balance), { have: 0, need: quest.goal.level });
  assert.equal(isQuestDone({ ...city, research: { [quest.goal.research]: quest.goal.level } }, quest, balance), true);
});

test('recalling a caravan on the road turns it around where it is', () => {
  const march = plan();
  const travel = march.arriveAt - march.departAt;
  const at = march.departAt + travel / 4;
  const step = recall(balance, march, null, at)!;
  assert.equal(step.node, null, 'the node was never touched');
  assert.equal(step.march.state, 'returning');
  assert.equal(step.march.amount, 0);
  assert.equal(step.march.returnAt, at + travel / 4, 'the way back is as long as the way out');
  // The caravan does not jump: it is where it was, and it ends at home.
  assert.deepEqual(marchPosition(step.march, at), marchPosition(march, at));
  assert.deepEqual(marchPosition(step.march, step.march.returnAt!), { x: march.fromX, y: march.fromY });
  assert.equal(recall(balance, step.march, null, at + 1), null, 'a caravan heading home cannot be recalled');
  // Called back the moment it left: turning around still takes the shortest travel time.
  const atOnce = recall(balance, march, null, march.departAt)!;
  assert.equal(atOnce.march.returnAt, march.departAt + balance.march.minTravelSec * 1000);
});

test('recalling a loading caravan takes what is loaded and gives the rest back to the node', () => {
  const march = plan();
  const fresh: NodeState = { remaining: 300, busyBy: null, depletedAt: null };
  const loading = arrive(balance, march, fresh);
  assert.equal(loading.march.amount, 60);
  const half = loading.march.arriveAt + gatherMs(balance, 60) / 2;
  const step = recall(balance, loading.march, loading.node, half)!;
  assert.equal(step.march.amount, 30);
  assert.deepEqual(step.node, { remaining: 270, busyBy: null, depletedAt: null });
  assert.equal(step.march.returnAt, half + (march.arriveAt - march.departAt));
  assert.equal(step.march.amount + step.node!.remaining, 300, 'nothing is lost and nothing is made');

  // Recalled at once: nothing loaded, the node is whole again.
  const atOnce = recall(balance, loading.march, loading.node, loading.march.arriveAt)!;
  assert.equal(atOnce.march.amount, 0);
  assert.equal(atOnce.node!.remaining, 300);

  // The last crumbs of a node: recalled half-way, the node keeps the rest and is not marked dry.
  const crumbs = arrive(balance, march, { remaining: 10, busyBy: null, depletedAt: null });
  const early = recall(balance, crumbs.march, crumbs.node, crumbs.march.arriveAt + gatherMs(balance, 10) / 2)!;
  assert.equal(early.march.amount + early.node!.remaining, 10);
  assert.equal(early.node!.depletedAt, null);
});

test('research makes caravans carry more and travel faster', () => {
  const plain = createCity(balance, 0);
  const wagons = balance.research.wagons.levels[1]!;
  const roads = balance.research.roads.levels[0]!;
  const learned = { ...plain, research: { wagons: 2, roads: 1 } };
  assert.equal(cityCaravanCapacity(balance, plain), 60);
  assert.equal(cityCaravanCapacity(balance, learned), Math.floor((60 * (100 + wagons.bonusPct)) / 100));
  // No unit is lost to rounding: 420 with +40 % is 588.
  assert.equal(caravanCapacity(balance, 10, 0.4), 588);
  assert.equal(caravanCapacity(balance, 5, 0.4), Math.floor((balance.caravan.capacityByCastleLevel[4]! * 140) / 100));
  assert.equal(cityTravelMs(balance, plain, 50), 300_000);
  assert.equal(cityTravelMs(balance, learned, 50), Math.ceil(300_000 / (1 + roads.bonusPct / 100)));
  const march = plan({ city: learned });
  assert.equal(march.capacity, cityCaravanCapacity(balance, learned));
  assert.equal(march.arriveAt - march.departAt, cityTravelMs(balance, learned, 50));
});

test('the quest chain never asks for something the castle of that moment cannot build', () => {
  // A player who follows the chain has the castle level of the last castle quest claimed.
  let castle = balance.start.buildings.castle ?? 1;
  let academy = 0;
  let canTrain = false;
  let hasArmy = false;
  let hasHospital = false;
  let hasHeroHall = false;
  for (const quest of balance.quests) {
    if ('troopsTrained' in quest.goal) {
      assert.ok(canTrain, `${quest.id}: no training building was asked for before it`);
      hasArmy = true;
      continue;
    }
    if ('monstersKilled' in quest.goal || 'foragesSent' in quest.goal) {
      assert.ok(hasArmy, `${quest.id}: no soldiers were asked for before it`);
      continue;
    }
    if ('healsStarted' in quest.goal) {
      assert.ok(hasArmy && hasHospital, `${quest.id}: no soldiers or hospital were asked for before it`);
      continue;
    }
    if ('heroLevel' in quest.goal) {
      assert.ok(hasArmy && hasHeroHall, `${quest.id}: no soldiers or hall of heroes were asked for before it`);
      continue;
    }
    if ('research' in quest.goal) {
      const needs = balance.research[quest.goal.research].levels[quest.goal.level - 1]!.academyLevel;
      assert.ok(needs <= academy, `${quest.id}: needs academy ${needs}, the chain has reached ${academy}`);
      continue;
    }
    if (!('building' in quest.goal)) continue;
    const { building, level } = quest.goal;
    if (building === 'castle') {
      assert.ok(level <= castle + 1, `${quest.id}: skips a castle level`);
      castle = Math.max(castle, level);
    } else {
      const needs = Math.max(level, balance.buildings[building].unlockCastleLevel);
      assert.ok(needs <= castle, `${quest.id}: needs castle ${needs}, the chain has reached ${castle}`);
      if (building === 'academy') academy = Math.max(academy, level);
      if (building === 'barracks' || building === 'range' || building === 'stable') canTrain = true;
      if (building === 'hospital') hasHospital = true;
      if (building === 'heroHall') hasHeroHall = true;
    }
  }
});

test('broken quest and caravan tables are refused', () => {
  const broken = structuredClone(balance) as any;
  broken.quests[0].goal = { dragons: 3 };
  assert.throws(() => validateBalance(broken), /quests\[0\]\.goal/);
  const duplicate = structuredClone(balance) as any;
  duplicate.quests[1].id = duplicate.quests[0].id;
  assert.throws(() => validateBalance(duplicate), /duplicate quest id/);
  const shortTable = structuredClone(balance) as any;
  shortTable.caravan.slotsByCastleLevel = [1, 2];
  assert.throws(() => validateBalance(shortTable), /caravan\.slotsByCastleLevel/);
});
