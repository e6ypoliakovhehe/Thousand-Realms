import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { DAY_MS, dailyPoints, dailyTasks, utcDay } from '../../shared/src/daily.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();
const MIDNIGHT = Date.UTC(2026, 9, 7);
const RICH = { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 };

function world(at: number) {
  const store = openStore(':memory:');
  const clock = { now: at };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  return { store, clock, game };
}

function setCity(store: ReturnType<typeof openStore>, playerId: number, change: (city: CityState) => CityState, at: number): void {
  const record = store.getCity(playerId)!;
  store.saveCity(playerId, change(record.city), at);
}

function task(city: CityState, id: string, at: number) {
  return dailyTasks(city, balance, utcDay(at)).find((p) => p.task.id === id)!;
}

test('what is done before midnight counts for that day, what is done after it for the next', () => {
  const { store, clock, game } = world(MIDNIGHT - 60_000);
  game.ensurePlayer(1, 'Зодчий');
  setCity(store, 1, (city) => ({ ...city, resources: RICH, buildings: { ...city.buildings, castle: 4 } }), clock.now);
  const late = game.upgrade(1, 'farm');
  assert.ok(late.ok);
  assert.equal(task(late.view.city, 'build', clock.now).have, 1);

  // A new day: yesterday's build is not today's, whoever reads the city first.
  clock.now = MIDNIGHT + 60_000;
  const morning = game.getCity(1).city;
  assert.equal(task(morning, 'build', clock.now).have, 0);
  assert.equal(store.getCity(1)!.city.buildsStarted, 1);

  clock.now = MIDNIGHT + 2 * 3600_000;
  setCity(store, 1, (city) => ({ ...city, buildQueue: null }), clock.now);
  const again = game.upgrade(1, 'farm');
  assert.ok(again.ok);
  assert.equal(task(again.view.city, 'build', clock.now).have, 1);
  assert.equal(again.view.city.daily?.day, utcDay(clock.now));
  store.close();
});

test('chests open with the points of the day, once each, and give hours of production', () => {
  const { store, clock, game } = world(MIDNIGHT + 3600_000);
  game.ensurePlayer(1, 'Трудяга');
  // Anything the player does writes down where the day began.
  assert.ok(game.claimLogin(1).ok);
  assert.deepEqual(game.openChest(1, 0), { ok: false, reason: 'not_enough_points' });
  assert.deepEqual(game.openChest(1, 99), { ok: false, reason: 'bad_chest' });
  assert.deepEqual(game.openChest(1, '0'), { ok: false, reason: 'bad_chest' });

  // The day's work is done: every counter went past its task since the day began.
  setCity(store, 1, (city) => {
    const done: CityState = { ...city };
    for (const t of balance.daily.tasks) done[t.counter] = (city[t.counter] ?? 0) + t.need;
    return done;
  }, clock.now);
  const city = game.getCity(1).city;
  assert.equal(dailyPoints(city, balance, utcDay(clock.now)), balance.daily.tasks.reduce((sum, t) => sum + t.points, 0));

  const before = city.resources.food;
  const opened = game.openChest(1, 0);
  assert.ok(opened.ok);
  const hours = balance.daily.chests[0]!.hours;
  assert.ok((opened.reward.food ?? 0) >= Math.floor(balance.daily.minPerHour * hours));
  assert.equal(opened.view.city.resources.food, before + opened.reward.food!);
  assert.deepEqual(game.openChest(1, 0), { ok: false, reason: 'opened' });

  // Tomorrow the chests are closed again and the points start from nothing.
  clock.now += DAY_MS;
  assert.deepEqual(game.openChest(1, 0), { ok: false, reason: 'not_enough_points' });
  store.close();
});

test('the reward for coming: one a day, growing along the calendar', () => {
  const { store, clock, game } = world(MIDNIGHT + 3600_000);
  game.ensurePlayer(1, 'Гость');
  const first = game.claimLogin(1);
  assert.ok(first.ok);
  assert.deepEqual(game.claimLogin(1), { ok: false, reason: 'claimed' });
  clock.now += 3 * DAY_MS;
  const second = game.claimLogin(1);
  assert.ok(second.ok, 'days need not follow each other');
  assert.equal(second.view.city.login?.count, 2);
  const ratio = balance.login.hoursByDay[1]! / balance.login.hoursByDay[0]!;
  assert.ok(Math.abs(second.reward.food! - first.reward.food! * ratio) <= 1);
  store.close();
});

test('help given to an ally counts for the helper', () => {
  const { store, clock, game } = world(MIDNIGHT + 3600_000);
  game.ensurePlayer(1, 'Вождь');
  game.ensurePlayer(2, 'Друг');
  for (const id of [1, 2]) setCity(store, id, (city) => ({ ...city, resources: RICH, buildings: { ...city.buildings, castle: 4, embassy: 1 } }), clock.now);
  const made = game.alliance.create(1, 'Северный союз', 'СЕВ', true);
  assert.ok(made.ok);
  assert.ok(game.alliance.join(2, made.view.alliance!.id).ok);
  assert.ok(game.upgrade(1, 'farm').ok);
  assert.ok(game.alliance.askHelp(1, 'build').ok);
  const helped = game.alliance.helpAll(2);
  assert.ok(helped.ok && helped.helped === 1);
  assert.equal(task(game.getCity(2).city, 'help', clock.now).have, 1);
  assert.equal(task(game.getCity(1).city, 'help', clock.now).have, 0, 'being helped is not helping');
  store.close();
});
