import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { createCity, productionPerHour } from './city.ts';
import type { CityState } from './city.ts';
import {
  canClaimLogin,
  claimLogin,
  dailyPoints,
  dailyTasks,
  loginStep,
  openChest,
  openableChests,
  productionReward,
  rollDaily,
  utcDay,
} from './daily.ts';

const balance = loadBalance();
const DAY = utcDay(Date.UTC(2026, 9, 7, 12));

function town(extra: Partial<CityState> = {}): CityState {
  return { ...createCity(balance, 0), buildings: { castle: 5 }, ...extra };
}

test('a task counts what was done since the day began', () => {
  const morning = rollDaily(null, town({ buildsStarted: 7, troopsTrained: 100 }), balance, DAY);
  assert.deepEqual(dailyTasks(morning, balance, DAY).map((p) => p.have), balance.daily.tasks.map(() => 0));
  const later = { ...morning, buildsStarted: 9, troopsTrained: 115 };
  const tasks = dailyTasks(later, balance, DAY);
  assert.equal(tasks.find((p) => p.task.id === 'build')!.done, true);
  assert.equal(tasks.find((p) => p.task.id === 'train')!.have, 15);
  assert.equal(dailyPoints(later, balance, DAY), 20);
  // A city not saved today yet shows a fresh day: nothing done.
  assert.equal(dailyPoints(later, balance, DAY + 1), 0);
});

test('the first save of a day writes down the counters as they stood before the change', () => {
  const yesterday = rollDaily(null, town({ buildsStarted: 3 }), balance, DAY - 1);
  const changed = { ...yesterday, buildsStarted: 4 };
  const saved = rollDaily(yesterday, changed, balance, DAY);
  assert.equal(saved.daily!.day, DAY);
  assert.equal(saved.daily!.base.buildsStarted, 3, 'the order started after midnight counts for today');
  assert.equal(dailyTasks(saved, balance, DAY)[0]!.have, 1);
  // An earlier day settled late does not take today back.
  assert.equal(rollDaily(saved, { ...saved, monstersKilled: 1 }, balance, DAY - 1).daily, saved.daily);
});

test('chests open by points, once each, and pay hours of production', () => {
  const city = rollDaily(null, town(), balance, DAY);
  assert.deepEqual(openChest(city, balance, 0, DAY), { ok: false, reason: 'not_enough_points' });
  assert.deepEqual(openChest(city, balance, 9, DAY), { ok: false, reason: 'bad_chest' });
  assert.deepEqual(openChest(city, balance, '0', DAY), { ok: false, reason: 'bad_chest' });
  const busy = { ...city, buildsStarted: 2, caravansSent: 3, troopsTrained: 30 };
  assert.equal(dailyPoints(busy, balance, DAY), 60);
  assert.deepEqual(openableChests(busy, balance, DAY), [0, 1, 2]);
  const opened = openChest(busy, balance, 2, DAY);
  assert.ok(opened.ok);
  assert.deepEqual(opened.reward, productionReward(busy, balance, balance.daily.chests[2]!.hours));
  assert.equal(opened.city.resources.food, busy.resources.food + (opened.reward.food ?? 0));
  assert.deepEqual(openChest(opened.city, balance, 2, DAY), { ok: false, reason: 'opened' });
  assert.deepEqual(openableChests(opened.city, balance, DAY), [0, 1]);
  // A new day: new tasks, closed chests.
  assert.deepEqual(openableChests(opened.city, balance, DAY + 1), []);
});

test('a reward is hours of the city\'s production, with a floor, of the open resources only', () => {
  const small = town({ buildings: { castle: 1 } });
  const reward = productionReward(small, balance, 2);
  assert.deepEqual(reward, { food: balance.daily.minPerHour * 2, wood: balance.daily.minPerHour * 2 });
  const rich: CityState = { ...town({ buildings: { castle: 10 } }), plots: [{ building: 'farm', level: 10 }, null] };
  const rate = productionPerHour(rich, balance).food;
  assert.ok(rate > balance.daily.minPerHour);
  assert.equal(productionReward(rich, balance, 1.5).food, Math.floor(rate * 1.5));
  assert.equal(productionReward(rich, balance, 1).gold, balance.daily.minPerHour);
});

test('the reward for coming: once a day, the calendar goes round', () => {
  let city = town();
  const days = balance.login.hoursByDay.length;
  for (let i = 0; i < days + 2; i++) {
    assert.equal(loginStep(city, balance), i % days);
    const taken = claimLogin(city, balance, DAY + i * 3);
    assert.ok(taken.ok);
    assert.deepEqual(taken.reward, productionReward(city, balance, balance.login.hoursByDay[i % days]!));
    assert.equal(canClaimLogin(taken.city, DAY + i * 3), false);
    assert.deepEqual(claimLogin(taken.city, balance, DAY + i * 3), { ok: false, reason: 'claimed' });
    city = taken.city;
  }
});
