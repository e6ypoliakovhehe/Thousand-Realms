import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { validateBalance } from './balance/validate.ts';
import { advance, createCity } from './city.ts';
import type { CityState } from './city.ts';
import {
  admitWounded,
  checkHeal,
  healCost,
  healTimeSec,
  hospitalCapacity,
  hospitalFree,
  hospitalOccupied,
  splitLosses,
  startHealing,
} from './hospital.ts';
import { arriveAtMonster, planHunt } from './hunt.ts';
import { spendStamina, staminaAt, staminaWaitMs } from './stamina.ts';
import { armySize, parseArmy } from './troops.ts';

const balance = loadBalance();

function town(extra: Partial<CityState> = {}): CityState {
  return {
    ...createCity(balance, 0),
    resources: { food: 100_000, wood: 100_000, stone: 100_000, gold: 100_000 },
    buildings: { castle: 10, hospital: 1 },
    ...extra,
  };
}

test('without a hospital every lost soldier is dead; with one the table share is wounded', () => {
  assert.equal(hospitalCapacity(createCity(balance, 0), balance), 0);
  assert.deepEqual(splitLosses(balance, { inf1: 10 }, 0), { wounded: {}, dead: { inf1: 10 } });

  assert.equal(hospitalCapacity(town(), balance), balance.hospital.capacityByLevel[0]!);
  // Room for everybody: the share alone decides.
  const beds = 100;
  const pct = balance.hospital.woundedPct;
  const split = splitLosses(balance, { inf1: 10, arc1: 5 }, beds);
  assert.equal(armySize(split.wounded), Math.round((15 * pct) / 100), 'the share is taken of all the lost together');
  assert.deepEqual(split.wounded, { inf1: 6, arc1: 3 }, 'and handed out in proportion to the losses');
  assert.equal(armySize(split.wounded) + armySize(split.dead), 15, 'every lost soldier is either wounded or dead');
  // One man lost from each of many troops is not twelve lucky men: the share holds for the whole army.
  const thin = splitLosses(balance, { inf1: 1, inf2: 1, inf3: 1, arc1: 1, arc2: 1, cav1: 1, cav2: 1 }, beds);
  assert.equal(armySize(thin.wounded), Math.round((7 * pct) / 100));
  assert.equal(armySize(thin.dead), 7 - Math.round((7 * pct) / 100));
  assert.deepEqual(splitLosses(balance, {}, beds), { wounded: {}, dead: {} });
  // The share is rounded to the nearest soldier: a single lost man is carried to the hospital.
  assert.ok(balance.hospital.woundedPct >= 50);
  assert.deepEqual(splitLosses(balance, { inf1: 1 }, beds), { wounded: { inf1: 1 }, dead: {} });
});

test('when the beds run out they are shared in proportion, and nobody is counted twice', () => {
  const lost = { inf1: 100, inf3: 10, cav2: 10 };
  const split = splitLosses(balance, lost, 12);
  assert.equal(armySize(split.wounded), 12);
  assert.deepEqual(split.wounded, { inf1: 10, inf3: 1, cav2: 1 });
  for (const id of ['inf1', 'inf3', 'cav2'] as const) {
    assert.equal((split.wounded[id] ?? 0) + (split.dead[id] ?? 0), lost[id]);
  }
  // A single spare bed goes to the better troop when the claims are equal.
  assert.deepEqual(splitLosses(balance, { inf1: 5, inf3: 5 }, 1).wounded, { inf3: 1 });
  // For any losses, share and beds: never more wounded than lost, than the share, or than the beds.
  for (const pct of [0, 1, 33, 50, 60, 99, 100]) {
    const table = { ...balance, hospital: { ...balance.hospital, woundedPct: pct } };
    for (const bag of [{ inf1: 1 }, { inf1: 7, arc2: 3 }, { inf1: 1, arc1: 1, cav1: 1 }, { inf4: 250, cav3: 1 }]) {
      for (const free of [0, 1, 2, 5, 1000]) {
        const result = splitLosses(table, bag, free);
        const all = armySize(bag);
        assert.ok(armySize(result.wounded) <= Math.min(free, all, Math.round((all * pct) / 100)));
        assert.equal(armySize(result.wounded) + armySize(result.dead), all);
        for (const [id, count] of Object.entries(bag)) {
          assert.ok(((result.wounded as Record<string, number>)[id] ?? 0) <= count);
        }
      }
    }
  }
  assert.equal(armySize(splitLosses(balance, lost, -5).wounded), 0);
  assert.equal(armySize(splitLosses(balance, lost, 2.9).wounded), 2);
});

test('healing is paid at once, takes its time, and returns the soldiers to the army once', () => {
  const city = admitWounded(town({ troops: { inf1: 3 }, buildings: { castle: 10, hospital: 10 } }), { inf1: 6, arc1: 2 });
  assert.equal(hospitalOccupied(city), 8);
  assert.equal(hospitalFree(city, balance), balance.hospital.capacityByLevel[9]! - 8);
  const cost = healCost(balance, { inf1: 6, arc1: 2 });
  const full = (res: 'food' | 'wood'): number => 6 * (balance.troops.inf1.cost[res] ?? 0) + 2 * (balance.troops.arc1.cost[res] ?? 0);
  assert.equal(cost.food, Math.ceil((full('food') * balance.hospital.healCostPct) / 100));
  assert.ok((cost.food ?? 0) < full('food'), 'healing is cheaper than training anew');
  const time = healTimeSec(balance, { inf1: 6, arc1: 2 });
  assert.ok(time < 6 * balance.troops.inf1.trainSec + 2 * balance.troops.arc1.trainSec);

  const started = startHealing(city, balance, 1000);
  assert.ok(started.ok);
  assert.equal(started.city.resources.food, city.resources.food - (cost.food ?? 0));
  assert.deepEqual(started.city.wounded, {});
  assert.deepEqual(started.city.healing?.troops, { inf1: 6, arc1: 2 });
  assert.equal(started.city.healsStarted, (city.healsStarted ?? 0) + 1, 'the healing counts for the quests');
  assert.equal(started.order.finishAt, 1000 + time * 1000);
  assert.equal(hospitalOccupied(started.city), 8, 'soldiers being healed still take their beds');
  assert.deepEqual(startHealing(started.city, balance, 1000), { ok: false, reason: 'queue_busy', city: started.city });

  const before = advance(started.city, balance, started.order.finishAt - 1);
  assert.deepEqual(before.troops, { inf1: 3 });
  const after = advance(started.city, balance, started.order.finishAt);
  assert.deepEqual(after.troops, { inf1: 9, arc1: 2 });
  assert.equal(after.healing, null);
  assert.equal(hospitalOccupied(after), 0);
  assert.deepEqual(advance(after, balance, started.order.finishAt + 1e9).troops, { inf1: 9, arc1: 2 });
  assert.equal(after.troopsTrained ?? 0, 0, 'healed soldiers are not newly trained ones');
});

test('healing is refused with nobody to heal or nothing to pay with; new wounded wait for the next round', () => {
  assert.deepEqual(checkHeal(town(), balance), { ok: false, reason: 'no_wounded' });
  const poor = admitWounded(town({ resources: { food: 0, wood: 0, stone: 0, gold: 0 } }), { inf1: 5 });
  assert.deepEqual(checkHeal(poor, balance), { ok: false, reason: 'resources' });

  const started = startHealing(admitWounded(town(), { inf1: 5 }), balance, 0);
  assert.ok(started.ok);
  const more = admitWounded(started.city, { inf1: 2 });
  assert.deepEqual(more.wounded, { inf1: 2 });
  assert.equal(hospitalOccupied(more), 7);
  const done = advance(more, balance, started.order.finishAt);
  assert.deepEqual(done.troops, { inf1: 5 });
  assert.deepEqual(done.wounded, { inf1: 2 }, 'they were not part of the order');
  assert.ok(startHealing(done, balance, started.order.finishAt).ok);
});

test('the hunt report says who was wounded, within the free beds', () => {
  const march = {
    id: 3,
    ...planHunt(balance, {
      playerId: 1,
      from: { x: 10, y: 10 },
      to: { x: 12, y: 10 },
      monsterLevel: 7,
      troops: { inf1: 6 },
      city: createCity(balance, 0),
      now: 0,
    }),
  };
  const none = arriveAtMonster(balance, march, true, 5, 0);
  const roomy = arriveAtMonster(balance, march, true, 5, 100);
  const tight = arriveAtMonster(balance, march, true, 5, 1);
  const lost = armySize(none.report.lost);
  assert.ok(lost >= 2, 'the fixture needs a battle with losses');
  assert.deepEqual(none.report.wounded, {});
  assert.equal(armySize(roomy.report.wounded!), Math.round((lost * balance.hospital.woundedPct) / 100));
  assert.equal(armySize(tight.report.wounded!), 1);
  // The hospital changes who lives, never the battle itself.
  assert.deepEqual(roomy.report.battle, none.report.battle);
  assert.deepEqual(roomy.report.lost, none.report.lost);
  assert.deepEqual(roomy.march, none.march);
});

test('action points: full at the start, spent at once, back at the table rate, never above the cap', () => {
  const { max, regenPerHour, huntCost } = balance.stamina;
  const hour = 3_600_000;
  const fresh = createCity(balance, 0);
  assert.equal(staminaAt(fresh, balance, 0), max);
  assert.equal(staminaAt(fresh, balance, 100 * hour), max);

  const spent = spendStamina(fresh, balance, huntCost, 1000)!;
  assert.equal(staminaAt(spent, balance, 1000), max - huntCost);
  assert.equal(staminaAt(spent, balance, 1000 + hour / 2), max - huntCost + regenPerHour / 2);
  assert.equal(staminaAt(spent, balance, 1000 + 1000 * hour), max);
  assert.equal(staminaAt(spent, balance, 0), max - huntCost, 'a clock that goes back does not take points away');
  // ...and does not give any: spending while the clock is behind must not count the same hours twice.
  const low = { ...fresh, stamina: { value: 20, at: 10 * hour } };
  const behind = spendStamina(low, balance, huntCost, 9 * hour)!;
  assert.equal(staminaAt(behind, balance, 10 * hour), 20 - huntCost);

  let city = fresh;
  let hunts = 0;
  while (true) {
    const next = spendStamina(city, balance, huntCost, 5000);
    if (!next) break;
    city = next;
    hunts++;
    assert.ok(hunts <= 1000);
  }
  assert.equal(hunts, Math.floor(max / huntCost));
  assert.ok(staminaAt(city, balance, 5000) < huntCost);
  const wait = staminaWaitMs(city, balance, huntCost, 5000);
  assert.ok(wait > 0);
  assert.equal(spendStamina(city, balance, huntCost, 5000 + wait - 1000), null);
  assert.ok(spendStamina(city, balance, huntCost, 5000 + wait));
  assert.equal(staminaWaitMs(fresh, balance, huntCost, 0), 0);
});

test('an army sent by the client is read strictly', () => {
  assert.deepEqual(parseArmy({ inf1: 5, arc2: 0 }), { inf1: 5 });
  assert.deepEqual(parseArmy({}), {});
  for (const bad of [null, undefined, 5, 'inf1', [1, 2], { dragon: 1 }, { inf1: -1 }, { inf1: 1.5 }, { inf1: '5' }, { inf1: true }, { inf1: Number.NaN }, { inf1: null }]) {
    assert.equal(parseArmy(bad), null, JSON.stringify(bad));
  }
  // Names that every object has are not troops.
  for (const text of ['{"__proto__":{"inf1":5}}', '{"constructor":1}', '{"toString":1}', '{"hasOwnProperty":1}']) {
    assert.equal(parseArmy(JSON.parse(text)), null, text);
  }
  assert.deepEqual(parseArmy({ inf1: 1e21 }), { inf1: 1e21 }, 'a huge whole number is a number; the march size refuses it later');
  assert.equal(parseArmy({ inf1: Number.POSITIVE_INFINITY }), null);
});

test('broken hospital and action point tables are refused', () => {
  const beds = structuredClone(balance) as any;
  beds.hospital.capacityByLevel = [10];
  assert.throws(() => validateBalance(beds), /hospital\.capacityByLevel/);
  const shrinking = structuredClone(balance) as any;
  shrinking.hospital.capacityByLevel[3] = 1;
  assert.throws(() => validateBalance(shrinking), /hospital\.capacityByLevel\[3\]/);
  const share = structuredClone(balance) as any;
  share.hospital.woundedPct = 140;
  assert.throws(() => validateBalance(share), /hospital\.woundedPct/);
  const cost = structuredClone(balance) as any;
  cost.stamina.huntCost = cost.stamina.max + 1;
  assert.throws(() => validateBalance(cost), /stamina\.huntCost/);
});
