import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { TROOP_IDS } from './balance/types.ts';
import { validateBalance } from './balance/validate.ts';
import { advance, createCity } from './city.ts';
import type { CityState } from './city.ts';
import {
  addTroops,
  affordableBatch,
  armyMarchSize,
  armyPower,
  armySize,
  checkTrain,
  clampArmy,
  maxBatch,
  pickArmy,
  startTraining,
  takeTroops,
  trainCost,
} from './troops.ts';

const balance = loadBalance();

function garrison(extra: Partial<CityState> = {}): CityState {
  return {
    ...createCity(balance, 0),
    resources: { food: 100_000, wood: 100_000, stone: 100_000, gold: 100_000 },
    buildings: { castle: 10, barracks: 1 },
    ...extra,
  };
}

test('training needs the building, its level for the tier, a free queue, a sane batch and resources', () => {
  assert.deepEqual(checkTrain(createCity(balance, 0), balance, 'inf1', 5), { ok: false, reason: 'no_building' });
  const city = garrison();
  assert.deepEqual(checkTrain(city, balance, 'arc1', 5), { ok: false, reason: 'no_building' }, 'archers need the range');
  assert.deepEqual(checkTrain(city, balance, 'inf2', 5), {
    ok: false,
    reason: 'building_level',
    needLevel: balance.troops.inf2.buildingLevel,
  });
  for (const bad of [0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(checkTrain(city, balance, 'inf1', bad), { ok: false, reason: 'bad_count' }, String(bad));
  }
  const max = maxBatch(city, balance, 'barracks');
  assert.equal(max, balance.army.batchByBuildingLevel[0]);
  assert.deepEqual(checkTrain(city, balance, 'inf1', max + 1), { ok: false, reason: 'batch_size', maxCount: max });
  const poor = garrison({ resources: { food: balance.troops.inf1.cost.food!, wood: 1000, stone: 0, gold: 0 } });
  assert.deepEqual(checkTrain(poor, balance, 'inf1', 2), { ok: false, reason: 'resources' });
  assert.equal(affordableBatch(poor, balance, 'inf1'), 1);
  assert.equal(affordableBatch(city, balance, 'inf1'), max);
  assert.equal(affordableBatch(createCity(balance, 0), balance, 'inf1'), 0);

  assert.deepEqual(checkTrain(city, balance, 'inf1', max), {
    ok: true,
    cost: trainCost(balance, 'inf1', max),
    timeSec: balance.troops.inf1.trainSec * max,
  });
});

test('a batch is paid for at once and joins the army only when its time is up', () => {
  const city = garrison();
  const def = balance.troops.inf1;
  const started = startTraining(city, balance, 'inf1', 10, 5000);
  assert.ok(started.ok);
  assert.equal(started.city.resources.food, city.resources.food - (def.cost.food ?? 0) * 10);
  assert.equal(started.city.resources.wood, city.resources.wood - (def.cost.wood ?? 0) * 10);
  assert.equal(started.order.finishAt, 5000 + def.trainSec * 10 * 1000);
  assert.equal(armySize(started.city.troops), 0);
  assert.equal(startTraining(started.city, balance, 'inf1', 1, 5000).ok, false, 'one order per building');

  const before = advance(started.city, balance, started.order.finishAt - 1);
  assert.equal(armySize(before.troops), 0);
  const after = advance(started.city, balance, started.order.finishAt);
  assert.deepEqual(after.troops, { inf1: 10 });
  assert.deepEqual(after.training, {});
  assert.equal(after.troopsTrained, 10);
  // Reading the city again does not add the batch a second time.
  assert.deepEqual(advance(after, balance, started.order.finishAt + 10_000_000).troops, { inf1: 10 });
  const again = startTraining(after, balance, 'inf1', 5, started.order.finishAt);
  assert.ok(again.ok);
  assert.deepEqual(advance(again.city, balance, again.order.finishAt).troops, { inf1: 15 });
});

test('every training building has its own queue, and all of them finish while the player is away', () => {
  const city = garrison({ buildings: { castle: 10, barracks: 4, range: 1, stable: 1 } });
  let current = city;
  const ends: number[] = [];
  for (const [troop, count] of [['inf2', 7], ['arc1', 4], ['cav1', 3]] as const) {
    const started = startTraining(current, balance, troop, count, 0);
    assert.ok(started.ok, troop);
    current = started.city;
    ends.push(started.order.finishAt);
  }
  assert.equal(Object.keys(current.training ?? {}).length, 3);
  const mid = advance(current, balance, Math.min(...ends));
  assert.equal(armySize(mid.troops), [4, 3, 7][ends.indexOf(Math.min(...ends)) === 0 ? 2 : ends.indexOf(Math.min(...ends)) - 1]);
  const done = advance(current, balance, Math.max(...ends));
  assert.deepEqual(done.troops, { inf2: 7, arc1: 4, cav1: 3 });
  assert.deepEqual(done.training, {});
  assert.equal(done.troopsTrained, 14);
});

test('the default army is the strongest soldiers first, up to the march size', () => {
  const size = armyMarchSize(balance, 3);
  const city = garrison({ buildings: { castle: 3 }, troops: { inf1: 50, inf2: 30, arc1: 40 } });
  const army = pickArmy(city, balance);
  assert.equal(armySize(army), size);
  assert.equal(army.inf2, 30, 'the better soldiers all go');
  assert.equal(armySize(army) - 30, (army.inf1 ?? 0) + (army.arc1 ?? 0));
  assert.deepEqual(pickArmy(garrison({ troops: {} }), balance), {});
  const few = garrison({ buildings: { castle: 10 }, troops: { cav1: 3 } });
  assert.deepEqual(pickArmy(few, balance), { cav1: 3 });
  assert.ok(armyPower(balance, { inf2: 10 }) > armyPower(balance, { inf1: 10 }));
});

test('soldiers are taken and returned without loss, and never taken when they are not there', () => {
  const home = { inf1: 50, arc1: 5 };
  const left = takeTroops(home, { inf1: 20, arc1: 5 });
  assert.deepEqual(left, { inf1: 30 });
  assert.deepEqual(addTroops(left!, { inf1: 20, arc1: 5 }), home);
  assert.equal(takeTroops(home, { inf1: 51 }), null);
  assert.equal(takeTroops(home, { cav1: 1 }), null);
  assert.equal(takeTroops(home, { inf1: -5 }), null);
  assert.equal(takeTroops(home, { inf1: 1.5 }), null);
  assert.equal(takeTroops(undefined, { inf1: 1 }), null);
  assert.deepEqual(takeTroops(home, {}), home);
});

test('the troop table is whole: every troop has a place to be trained and tiers get stronger', () => {
  for (const id of TROOP_IDS) {
    const def = balance.troops[id];
    assert.ok(def.buildingLevel <= balance.maxLevel, id);
    assert.ok(balance.buildings[def.building], id);
  }
  for (const prefix of ['inf', 'arc', 'cav'] as const) {
    for (let tier = 2; tier <= 4; tier++) {
      const lower = balance.troops[`${prefix}${tier - 1}` as (typeof TROOP_IDS)[number]];
      const upper = balance.troops[`${prefix}${tier}` as (typeof TROOP_IDS)[number]];
      assert.ok(upper.attack > lower.attack && upper.health > lower.health, `${prefix}${tier}`);
      assert.ok(upper.buildingLevel > lower.buildingLevel, `${prefix}${tier}`);
    }
  }
  const broken = structuredClone(balance) as any;
  broken.troops.inf1.building = 'farm';
  assert.throws(() => validateBalance(broken), /troops\.inf1\.building/);
  const noMonsters = structuredClone(balance) as any;
  noMonsters.monsters.levels.length = 5;
  assert.throws(() => validateBalance(noMonsters), /monsters\.levels/);
  const selfBeat = structuredClone(balance) as any;
  selfBeat.battle.strongAgainst.infantry = 'infantry';
  assert.throws(() => validateBalance(selfBeat), /strongAgainst\.infantry/);
});

test('a picked army is fitted to what the castle has and the march holds', () => {
  const home = { inf1: 50, inf2: 10, arc1: 5 };
  assert.deepEqual(clampArmy(balance, { inf1: 20, arc1: 5 }, home, 100), { inf1: 20, arc1: 5 });
  assert.deepEqual(clampArmy(balance, { inf1: 80, cav1: 9 }, home, 100), { inf1: 50 }, 'no more than there are');
  const tight = clampArmy(balance, { inf1: 50, inf2: 10, arc1: 5 }, home, 30);
  assert.equal(armySize(tight), 30);
  assert.equal(tight.inf2, 10, 'the strongest stay when the march is too small');
  assert.deepEqual(clampArmy(balance, { inf1: 5 }, undefined, 100), {});
  assert.deepEqual(clampArmy(balance, { inf1: 5 }, home, 0), {});
  assert.deepEqual(clampArmy(balance, {}, home, 100), {});
});
