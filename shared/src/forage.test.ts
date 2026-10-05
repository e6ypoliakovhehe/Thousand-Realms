import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { TROOP_IDS } from './balance/types.ts';
import type { TroopBag } from './balance/types.ts';
import { validateBalance } from './balance/validate.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { caravanPerHour, forageCapacity, foragePerHour, planForage } from './forage.ts';
import { armyLoad, armyTravelMs } from './hunt.ts';
import { arrive, finishGathering, gatherMs, gatherRate, isArmyMarch, isGatherMarch, loadedAt, nodeCapacity, recall } from './march.ts';
import type { March } from './march.ts';
import { armyMarchSize } from './troops.ts';
import { applyWeek } from './weeks.ts';

const balance = loadBalance();

function cityAt(castle: number): CityState {
  const city = createCity(balance, 0);
  return { ...city, buildings: { ...city.buildings, castle } };
}

function plan(troops: TroopBag = { cav1: 20 }, overrides: Partial<Parameters<typeof planForage>[1]> = {}): March {
  return {
    id: 3,
    ...planForage(balance, {
      playerId: 7,
      from: { x: 0, y: 0 },
      to: { x: 30, y: 40 },
      resource: 'wood',
      nodeLevel: 2,
      troops,
      city: createCity(balance, 0),
      now: 1000,
      ...overrides,
    }),
  };
}

test('an army sent to gather is an army march that loads at a node', () => {
  const march = plan();
  assert.equal(march.kind, 'forage');
  assert.ok(isArmyMarch(march), 'it takes an army slot');
  assert.ok(isGatherMarch(march));
  assert.ok(isGatherMarch({ kind: 'gather' }));
  assert.ok(!isGatherMarch({ kind: 'hunt' }));
  assert.deepEqual(march.troops, { cav1: 20 });
  assert.equal(march.resource, 'wood');
  assert.equal(march.capacity, 20 * balance.troops.cav1.load);
  // It walks at the speed of its soldiers, not of a caravan.
  assert.equal(march.arriveAt, 1000 + armyTravelMs(balance, createCity(balance, 0), { cav1: 20 }, 50));
});

test('a hero with the load skill makes the army carry more; research and VIP for wagons do not', () => {
  const top = balance.heroes.xpByLevel.length;
  const troops: TroopBag = { arc1: 30 };
  const plain = forageCapacity(balance, troops);
  const led = forageCapacity(balance, troops, { id: 'huntress', level: top });
  assert.ok(led > plain, `${led} > ${plain}`);
  assert.equal(led, armyLoad(balance, troops, { id: 'huntress', level: top }));
  const wagons = { ...createCity(balance, 0), research: { wagons: 5 } } as CityState;
  assert.equal(plan(troops, { city: wagons }).capacity, plain);
});

test('an army loads slower than a caravan and keeps the caravan rules on the node', () => {
  for (let level = 1; level <= 10; level++) assert.ok(gatherRate(balance, 'forage', level) < gatherRate(balance, 'gather', level));
  // Richer nodes load faster.
  assert.ok(gatherRate(balance, 'gather', 10) > gatherRate(balance, 'gather', 1));
  const march = plan({ inf1: 100 });
  const node = { remaining: 3_000, busyBy: null, depletedAt: null };
  const step = arrive(balance, march, node);
  assert.equal(step.march.state, 'gathering');
  assert.equal(step.march.amount, 3_000, 'no more than the node holds');
  assert.equal(step.node.remaining, 0);
  assert.equal(step.node.busyBy, march.id);
  assert.equal(step.march.gatherUntil, march.arriveAt + gatherMs(balance, 3_000, 'forage', march.nodeLevel));
  assert.ok(gatherMs(balance, 3_000, 'forage', 2) > gatherMs(balance, 3_000, 'gather', 2));

  // Half way through the loading it has half the rate's worth on board.
  const halfHour = step.march.arriveAt + 1_800_000;
  const rate = gatherRate(balance, 'forage', march.nodeLevel);
  assert.equal(loadedAt(balance, step.march, halfHour), Math.floor(rate / 2));
  const back = recall(balance, step.march, step.node, halfHour)!;
  assert.equal(back.march.amount, Math.floor(rate / 2));
  assert.equal(back.node!.remaining, 3_000 - back.march.amount, 'the rest stays in the node');
  assert.deepEqual(back.march.troops, { inf1: 100 }, 'the soldiers walk home with it');

  const done = finishGathering(step.march, step.node);
  assert.equal(done.march.state, 'returning');
  assert.equal(done.node.busyBy, null);
});

test('a busy node sends the army home empty, as it does a caravan', () => {
  const march = plan();
  const step = arrive(balance, march, { remaining: 5_000, busyBy: 99, depletedAt: null });
  assert.equal(step.march.state, 'returning');
  assert.equal(step.march.amount, 0);
});

test('caravans stay the better way: more per hour of a trip at every castle level and node of its zone', () => {
  for (let castle = 1; castle <= balance.maxLevel; castle++) {
    const city = cityAt(castle);
    const size = armyMarchSize(balance, castle);
    // Nodes the castle can reach in its zone: the outskirts hold levels 1–3, the midlands up to 6, the heart up to 10.
    const top = castle >= 17 ? 10 : castle >= 10 ? 6 : 3;
    for (let level = 1; level <= top; level++) {
      const holds = nodeCapacity(balance, level);
      for (const distance of [3, 10, 25, 50]) {
        const caravan = caravanPerHour(balance, city, distance, level, holds);
        for (const id of TROOP_IDS) {
          const army = foragePerHour(balance, city, { [id]: size }, distance, null, level, holds);
          assert.ok(caravan > army, `castle ${castle}, node ${level}, ${distance} tiles, ${id}: caravan ${caravan} > army ${army}`);
        }
      }
    }
  }
});

test('the tables must keep troops slower than caravans', () => {
  const raw = JSON.parse(JSON.stringify(balance));
  raw.forage.gatherPct = 100;
  assert.throws(() => validateBalance(raw), /forage\.gatherPct/);
});

test('the week of generous land speeds up the troops too', () => {
  const week = Object.entries(balance.weeks.list).find(([, def]) => def.effects.some((e) => e.kind === 'gatherSpeed'));
  assert.ok(week, 'a week that speeds up gathering exists');
  const changed = applyWeek(balance, week[0]);
  assert.ok(gatherRate(changed, 'forage', 3) > gatherRate(balance, 'forage', 3));
  assert.ok(gatherRate(changed, 'forage', 3) < gatherRate(changed, 'gather', 3));
});
