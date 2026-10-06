import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { validateBalance } from './balance/validate.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { healCost, healTimeSec } from './hospital.ts';
import { hashCoords } from './rng.ts';
import { checkTrain } from './troops.ts';
import {
  applyWeek,
  drawWeek,
  plagueCity,
  plagueLossPct,
  thinOut,
  weekAnnounceAt,
  weekDef,
  weekIndex,
  weekStart,
} from './weeks.ts';
import type { PastWeek } from './weeks.ts';

const balance = loadBalance();
const HOUR = 3600_000;

test('a week begins on Monday at 00:00 UTC and is proclaimed a day before', () => {
  const monday = Date.UTC(2026, 9, 5);
  const week = weekIndex(monday);
  assert.equal(weekStart(week), monday);
  assert.equal(weekIndex(monday - 1), week - 1);
  assert.equal(weekIndex(monday + 7 * 24 * HOUR - 1), week);
  assert.equal(new Date(weekStart(week + 1)).getUTCDay(), 1);
  assert.equal(weekAnnounceAt(balance, week + 1), weekStart(week + 1) - balance.weeks.announceHours * HOUR);
  assert.equal(balance.weeks.announceHours, 24);
});

test('a week changes the tables for its time and leaves the base ones alone', () => {
  const builders = applyWeek(balance, 'builders');
  assert.equal(builders.buildings.castle.levels[3]!.timeSec, Math.ceil(balance.buildings.castle.levels[3]!.timeSec * 0.8));
  assert.equal(builders.research.farming.levels[0]!.timeSec, balance.research.farming.levels[0]!.timeSec);
  assert.equal(applyWeek(balance, 'builders'), builders, 'the same week gives the same tables');
  assert.equal(applyWeek(balance, 'calm'), balance, 'the calm week changes nothing');
  assert.equal(applyWeek(balance, 'no-such-week'), balance, 'a week gone from the tables reads as calm');

  const sages = applyWeek(balance, 'sages');
  assert.equal(sages.research.farming.levels[2]!.timeSec, Math.ceil(balance.research.farming.levels[2]!.timeSec * 0.8));

  const healers = applyWeek(balance, 'healers');
  const wounded = { inf1: 100, arc1: 40 };
  assert.ok((healCost(healers, wounded).food ?? 0) <= Math.ceil((healCost(balance, wounded).food ?? 0) / 2));
  assert.ok(healTimeSec(healers, wounded) <= Math.ceil(healTimeSec(balance, wounded) / 2));

  // The week of training makes recruits faster, and the wounded with them.
  const militia = applyWeek(balance, 'militia');
  assert.ok(healTimeSec(militia, wounded) < healTimeSec(balance, wounded));
  const city: CityState = { ...createCity(balance, 0), buildings: { castle: 5, barracks: 5 }, resources: { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 } };
  const plain = checkTrain(city, balance, 'inf1', 10);
  const fast = checkTrain(city, militia, 'inf1', 10);
  assert.ok(plain.ok && fast.ok);
  assert.equal(fast.timeSec, Math.ceil(balance.troops.inf1.trainSec * 0.75) * 10);

  assert.equal(applyWeek(balance, 'bounty').caravan.gatherPerHour, balance.caravan.gatherPerHour * 1.5);
  assert.equal(applyWeek(balance, 'monsters').monsters.levels[0]!.reward.food, (balance.monsters.levels[0]!.reward.food ?? 0) * 2);
  assert.equal(applyWeek(balance, 'hunter').stamina.huntCost, Math.ceil(balance.stamina.huntCost / 2));
  const roads = applyWeek(balance, 'roads');
  assert.equal(roads.troops.cav1.speed, balance.troops.cav1.speed * 1.25);
  assert.equal(roads.march.speedTilesPerMin, balance.march.speedTilesPerMin * 1.25);
  const marauders = applyWeek(balance, 'marauders');
  assert.equal(marauders.pvp.protectedWithoutWarehouse, Math.floor(balance.pvp.protectedWithoutWarehouse / 2));
  assert.equal(marauders.buildings.warehouse.levels[4]!.protectedAmount, Math.floor(balance.buildings.warehouse.levels[4]!.protectedAmount! / 2));

  // The tables of a week are still good tables.
  for (const id of Object.keys(balance.weeks.list)) validateBalance(applyWeek(balance, id));
  // And the base ones were not touched.
  assert.deepEqual(balance, loadBalance());
});

test('only the plague kills, and it kills a fifth', () => {
  assert.equal(plagueLossPct(balance, 'plague'), 20);
  for (const id of Object.keys(balance.weeks.list)) if (id !== 'plague') assert.equal(plagueLossPct(balance, id), 0, id);
  assert.equal(weekDef(balance, 'plague').name, 'Неделя чумы');
});

test('the plague takes half of every kind of soldier; of an odd number the larger half lives', () => {
  assert.deepEqual(thinOut({ inf1: 10, arc2: 7, cav1: 1 }, 50), { left: { inf1: 5, arc2: 4, cav1: 1 }, lost: { inf1: 5, arc2: 3 } });
  assert.deepEqual(thinOut(undefined, 50), { left: {}, lost: {} });
  assert.deepEqual(thinOut({ inf1: 9 }, 100), { left: {}, lost: { inf1: 9 } });
});

test('the plague in a city: the castle, the hospital and the healing, not the recruits', () => {
  const city: CityState = {
    ...createCity(balance, 0),
    troops: { inf1: 100, cav2: 3 },
    wounded: { arc1: 20 },
    healing: { troops: { inf1: 11 }, startedAt: 0, finishAt: 1000 },
    training: { barracks: { troop: 'inf1', count: 50, startedAt: 0, finishAt: 1000 } },
  };
  const { city: after, lost } = plagueCity(city, 50);
  assert.deepEqual(after.troops, { inf1: 50, cav2: 2 });
  assert.deepEqual(after.wounded, { arc1: 10 });
  assert.deepEqual(after.healing?.troops, { inf1: 6 });
  assert.deepEqual(after.training, city.training);
  assert.deepEqual(lost, { inf1: 55, arc1: 10, cav2: 1 });
  assert.deepEqual(city.troops, { inf1: 100, cav2: 3 }, 'the input is not changed');

  const empty = createCity(balance, 0);
  assert.equal(plagueCity(empty, 50).city, empty, 'a city without soldiers is left as it is');
});

/** Ten years of weeks drawn one after another, as the server draws them. */
function drawYears(years: number, seed: number): PastWeek[] {
  const history: PastWeek[] = [];
  const first = weekIndex(Date.UTC(2026, 9, 5));
  for (let week = first; week < first + years * 52; week++) {
    history.push({ week, kind: drawWeek(balance, week, history, hashCoords(seed, week, 0, 1), false) });
  }
  return history;
}

test('the draw is the same for the same seed and keeps the gaps of the table', () => {
  const history = drawYears(10, 7);
  assert.deepEqual(drawYears(10, 7), history);
  assert.notDeepEqual(drawYears(10, 8), history);
  const lastOf = new Map<string, number>();
  for (const { week, kind } of history) {
    const def = weekDef(balance, kind);
    const last = lastOf.get(kind);
    if (last !== undefined) assert.ok(week - last >= def.minGapWeeks, `${kind} came again after ${week - last} weeks`);
    lastOf.set(kind, week);
  }
  // The plague does not open the world: the first weeks are for settling in.
  const first = history[0]!.week;
  const firstPlague = history.find((past) => past.kind === 'plague');
  assert.ok(firstPlague && firstPlague.week - first >= weekDef(balance, 'plague').notBeforeWeeks!);
  // Every week of the table comes sooner or later.
  for (const [id, def] of Object.entries(balance.weeks.list)) {
    if (def.weight > 0) assert.ok(history.some((past) => past.kind === id), `${id} never came`);
  }
});

test('the plague comes a few times a year, never two months running', () => {
  let plagues = 0;
  let gaps = 0;
  let shortest = Infinity;
  for (let seed = 1; seed <= 20; seed++) {
    const weeks = drawYears(10, seed).filter((past) => past.kind === 'plague').map((past) => past.week);
    plagues += weeks.length;
    for (let i = 1; i < weeks.length; i++) {
      gaps += weeks[i]! - weeks[i - 1]!;
      shortest = Math.min(shortest, weeks[i]! - weeks[i - 1]!);
    }
  }
  const perYear = plagues / 200;
  // With the table as it is: about 3 a year (see docs/design.md). The bounds catch a broken draw.
  assert.ok(perYear > 1.5 && perYear < 5, `plagues a year: ${perYear}`);
  assert.ok(shortest >= 8);
  assert.ok(gaps > 0);
});

test('a week drawn late never strikes, and when nothing may come it is calm', () => {
  // Plague's turn by every other rule: long history, no plague for years.
  const history: PastWeek[] = Array.from({ length: 30 }, (_, i) => ({ week: 1000 + i, kind: 'calm' }));
  for (let seed = 0; seed < 200; seed++) assert.notEqual(drawWeek(balance, 1030, history, seed, true), 'plague');
  assert.ok(Array.from({ length: 200 }, (_, seed) => drawWeek(balance, 1030, history, seed, false)).includes('plague'));

  const only: typeof balance = { ...balance, weeks: { ...balance.weeks, list: { calm: { ...balance.weeks.list.calm!, weight: 0 }, plague: balance.weeks.list.plague! } } };
  assert.equal(drawWeek(only, 1030, [], 5, false), 'calm', 'the plague may not open the world, and nothing else may come');
});
