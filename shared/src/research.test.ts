import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { RESEARCH_IDS } from './balance/types.ts';
import { validateBalance } from './balance/validate.ts';
import { buildSpeedBonus, productionBonus, researchLevel } from './bonus.ts';
import { advance, buildTimeSec, checkUpgrade, createCity, productionPerHour, startUpgrade } from './city.ts';
import type { CityState } from './city.ts';
import { checkResearch, startResearch } from './research.ts';

const balance = loadBalance();

/** A city rich enough for anything, with the academy at the given level. */
function scholar(academy: number, extra: Partial<CityState> = {}): CityState {
  return {
    ...createCity(balance, 0),
    resources: { food: 1_000_000, wood: 1_000_000, stone: 1_000_000, gold: 0 },
    buildings: { castle: 10, farm: 3, sawmill: 3, academy },
    ...extra,
  };
}

test('research needs an academy, the academy level of the table, resources and a free queue', () => {
  assert.deepEqual(checkResearch(createCity(balance, 0), balance, 'farming'), { ok: false, reason: 'no_academy' });
  const first = balance.research.farming.levels[0]!;
  assert.deepEqual(checkResearch(scholar(1), balance, 'farming'), {
    ok: true,
    toLevel: 1,
    cost: first.cost,
    timeSec: first.timeSec,
    slot: 'researchQueue',
  });
  const roads = balance.research.roads.levels[0]!;
  assert.ok(roads.academyLevel > 1);
  assert.deepEqual(checkResearch(scholar(1), balance, 'roads'), {
    ok: false,
    reason: 'academy_level',
    needAcademy: roads.academyLevel,
  });
  const poor = scholar(1, { resources: { food: 0, wood: 0, stone: 0, gold: 0 } });
  assert.deepEqual(checkResearch(poor, balance, 'farming'), { ok: false, reason: 'resources' });
  const top = scholar(10, { research: { farming: balance.research.farming.levels.length } });
  assert.deepEqual(checkResearch(top, balance, 'farming'), { ok: false, reason: 'max_level' });
});

test('a research is paid for at once and counts only when its time is up', () => {
  const city = scholar(1);
  const level = balance.research.farming.levels[0]!;
  const started = startResearch(city, balance, 'farming', 1000);
  assert.ok(started.ok);
  assert.equal(started.city.resources.food, city.resources.food - (level.cost.food ?? 0));
  assert.equal(started.order.finishAt, 1000 + level.timeSec * 1000);
  assert.equal(researchLevel(started.city, 'farming'), 0);

  // One research at a time, but the build queue is a separate one.
  assert.deepEqual(startResearch(started.city, balance, 'forestry', 1000), {
    ok: false,
    reason: 'queue_busy',
    city: started.city,
  });
  assert.ok(checkUpgrade(started.city, balance, 'farm').ok, 'building goes on while the academy works');

  const before = advance(started.city, balance, started.order.finishAt - 1);
  assert.equal(researchLevel(before, 'farming'), 0);
  assert.ok(before.researchQueue);
  const after = advance(started.city, balance, started.order.finishAt);
  assert.equal(researchLevel(after, 'farming'), 1);
  assert.equal(after.researchQueue, null);
  assert.ok(startResearch(after, balance, 'forestry', started.order.finishAt).ok);
});

test('production research raises the rate from the moment it is finished, not before', () => {
  // Storage is far from full, so nothing is cut by the cap.
  const city: CityState = {
    ...scholar(1),
    resources: { food: 1000, wood: 1000, stone: 0, gold: 0 },
    buildings: { castle: 10, farm: 3, sawmill: 3, academy: 1, warehouse: 10 },
  };
  const base = balance.buildings.farm.levels[2]!.productionPerHour!;
  const bonus = balance.research.farming.levels[0]!.bonusPct / 100;
  assert.equal(productionPerHour(city, balance).food, base);

  const started = startResearch(city, balance, 'farming', 0);
  assert.ok(started.ok);
  const paid = started.city.resources.food;
  const finishAt = started.order.finishAt;
  const hour = 3_600_000;
  const later = advance(started.city, balance, finishAt + hour);
  const expected = paid + (base * finishAt) / hour + base * (1 + bonus);
  assert.ok(Math.abs(later.resources.food - expected) < 1e-6, `${later.resources.food} vs ${expected}`);
  assert.equal(productionPerHour(later, balance).food, base * (1 + bonus));
  assert.equal(productionPerHour(later, balance).wood, balance.buildings.sawmill.levels[2]!.productionPerHour);
  assert.equal(productionBonus(later, balance, 'wood'), 0);

  // Reading the city in two steps gives the same result as reading it once.
  const twoSteps = advance(advance(started.city, balance, finishAt - 500), balance, finishAt + hour);
  assert.ok(Math.abs(twoSteps.resources.food - later.resources.food) < 1e-6);
});

test('a build and a research that end while the player is away are applied in time order', () => {
  const city: CityState = {
    ...scholar(1),
    resources: { food: 2000, wood: 2000, stone: 0, gold: 0 },
    buildings: { castle: 10, farm: 3, sawmill: 3, academy: 1, warehouse: 10 },
  };
  const research = startResearch(city, balance, 'farming', 0);
  assert.ok(research.ok);
  const build = startUpgrade(research.city, balance, 'farm', 0);
  assert.ok(build.ok);
  const paid = build.city.resources.food;
  const [first, second] = [research.order.finishAt, build.order.finishAt].sort((a, b) => a - b) as [number, number];
  assert.notEqual(first, second);
  const researchFirst = research.order.finishAt < build.order.finishAt;

  const hour = 3_600_000;
  const end = second + hour;
  const done = advance(build.city, balance, end);
  assert.equal(done.buildQueue, null);
  assert.equal(done.researchQueue, null);
  const farm3 = balance.buildings.farm.levels[2]!.productionPerHour!;
  const farm4 = balance.buildings.farm.levels[3]!.productionPerHour!;
  const k = 1 + balance.research.farming.levels[0]!.bonusPct / 100;
  const middleRate = researchFirst ? farm3 * k : farm4;
  const expected = paid + (farm3 * first + middleRate * (second - first) + farm4 * k * (end - second)) / hour;
  assert.ok(Math.abs(done.resources.food - expected) < 1e-6, `${done.resources.food} vs ${expected}`);
});

test('architecture shortens new builds and leaves running ones alone', () => {
  const plain = scholar(5);
  const tableSec = balance.buildings.farm.levels[3]!.timeSec;
  const check = checkUpgrade(plain, balance, 'farm');
  assert.ok(check.ok);
  assert.equal(check.timeSec, tableSec);

  const bonusPct = balance.research.architecture.levels[2]!.bonusPct;
  const learned = { ...plain, research: { architecture: 3 } };
  assert.equal(buildSpeedBonus(learned, balance), bonusPct / 100);
  assert.equal(buildTimeSec(learned, balance, 1000), Math.ceil(1000 / (1 + bonusPct / 100)));
  const faster = startUpgrade(learned, balance, 'farm', 0);
  assert.ok(faster.ok);
  assert.equal(faster.order.finishAt, buildTimeSec(learned, balance, tableSec) * 1000);
  assert.ok(faster.order.finishAt <= tableSec * 1000);

  // A build already in the queue keeps its finish time when the research lands.
  const running = startUpgrade(plain, balance, 'farm', 0);
  assert.ok(running.ok);
  const boosted = { ...running.city, research: { architecture: 5 } };
  assert.equal(advance(boosted, balance, 1).buildQueue?.finishAt, running.order.finishAt);
});

test('every research of the tables can be taken to its last level by a rich city', () => {
  const top = balance.maxLevel;
  let city = scholar(top, {
    resources: { food: 1e9, wood: 1e9, stone: 1e9, gold: 1e9 },
    buildings: { castle: top, farm: 3, sawmill: 3, academy: top },
  });
  let now = 0;
  for (const id of RESEARCH_IDS) {
    for (let level = 1; level <= balance.research[id].levels.length; level++) {
      const started = startResearch(city, balance, id, now);
      assert.ok(started.ok, `${id} ${level}`);
      now = started.order.finishAt;
      city = advance(started.city, balance, now);
      assert.equal(researchLevel(city, id), level);
    }
  }
});

test('broken research tables are refused', () => {
  const unknown = structuredClone(balance) as any;
  unknown.research.alchemy = unknown.research.farming;
  assert.throws(() => validateBalance(unknown), /research\.alchemy/);
  const effect = structuredClone(balance) as any;
  effect.research.roads.effect = { kind: 'teleport' };
  assert.throws(() => validateBalance(effect), /research\.roads\.effect\.kind/);
  const shrinking = structuredClone(balance) as any;
  shrinking.research.farming.levels[1].bonusPct = 1;
  assert.throws(() => validateBalance(shrinking), /bonusPct/);
  const quest = structuredClone(balance) as any;
  quest.quests.find((q: any) => q.goal.research).goal.level = 99;
  assert.throws(() => validateBalance(quest), /no such research level/);
});
