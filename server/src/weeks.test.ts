import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { NEVER } from '../../shared/src/march.ts';
import type { March } from '../../shared/src/march.ts';
import { weekAnnounceAt, weekIndex, weekStart } from '../../shared/src/weeks.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();
const HOUR = 3600_000;
/** Wednesday in the middle of a week. */
const WEDNESDAY = Date.UTC(2026, 9, 7, 12);
const WEEK = weekIndex(WEDNESDAY);
const NEXT = weekStart(WEEK + 1);

function world(at = WEDNESDAY) {
  const store = openStore(':memory:');
  const clock = { now: at };
  const told: { playerId: number; event: NotifyEvent }[] = [];
  const game = createGame({
    store,
    balance,
    worldSeed: 777,
    now: () => clock.now,
    notify: (playerId, event) => told.push({ playerId, event }),
  });
  return { store, clock, game, told };
}

function setCity(store: ReturnType<typeof openStore>, playerId: number, change: (city: CityState) => CityState, at: number): void {
  const record = store.getCity(playerId)!;
  store.saveCity(playerId, change(record.city), at);
}

/** An army of the player on its way home, back at `returnAt`. */
function armyHome(store: ReturnType<typeof openStore>, playerId: number, troops: March['troops'], returnAt: number, change: Partial<March> = {}): March {
  const { x, y } = store.getCity(playerId)!;
  return store.insertMarch({
    playerId,
    kind: 'hunt',
    state: 'returning',
    fromX: x,
    fromY: y,
    toX: x + 3,
    toY: y,
    resource: 'food',
    nodeLevel: 1,
    capacity: 0,
    amount: 0,
    troops,
    loot: null,
    departAt: returnAt - 2 * HOUR,
    arriveAt: returnAt - HOUR,
    gatherUntil: null,
    returnAt,
    nextEventAt: returnAt,
    ...change,
  });
}

test('the current week is drawn at once, the next one a day before it begins', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'Астролог');
  game.processDue();
  const first = store.getWeek(WEEK)!;
  assert.ok(first, 'the week the server finds itself in is drawn');
  assert.equal(first.late, true, 'nobody was told of it beforehand');
  assert.notEqual(first.kind, 'plague');
  assert.equal(game.getCity(1).week.kind, first.kind);
  assert.equal(game.getCity(1).week.endsAt, NEXT);
  assert.equal(game.getCity(1).week.next, null);
  assert.equal(store.getWeek(WEEK + 1), null);

  clock.now = weekAnnounceAt(balance, WEEK + 1) - 1;
  assert.equal(game.getCity(1).week.next, null);
  clock.now = weekAnnounceAt(balance, WEEK + 1);
  const next = game.getCity(1).week.next;
  assert.ok(next);
  assert.equal(next.startsAt, NEXT);
  const row = store.getWeek(WEEK + 1)!;
  assert.equal(row.late, false);
  assert.equal(row.kind, next.kind);
  assert.notEqual(row.kind, 'plague', 'the plague does not come in the first weeks of the world');
  // Drawn once: asking again does not draw again.
  game.processDue();
  assert.deepEqual(store.getWeek(WEEK + 1), row);

  clock.now = NEXT;
  const view = game.getCity(1);
  assert.equal(view.week.kind, row.kind);
  assert.equal(view.week.next, null);
  assert.notEqual(store.getWeek(WEEK + 1)!.startedAt, null);
  store.close();
});

test('the draw is keyed by the server: another seed, another weeks', () => {
  const kinds = (seed: (week: number) => number): string[] => {
    const store = openStore(':memory:');
    const clock = { now: WEDNESDAY };
    const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now, weekSeed: seed });
    const out: string[] = [];
    for (let i = 0; i < 30; i++) {
      clock.now = WEDNESDAY + i * 7 * 24 * HOUR;
      game.processDue();
      out.push(store.getWeek(weekIndex(clock.now))!.kind);
    }
    store.close();
    return out;
  };
  assert.deepEqual(kinds((w) => w * 31), kinds((w) => w * 31));
  assert.notDeepEqual(kinds((w) => w * 31), kinds((w) => w * 17 + 5));
});

test('a week changes the rules of what is done in it', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'Зодчий');
  game.ensurePlayer(2, 'Простак');
  assert.ok(store.setWeek(WEEK + 1, 'builders', clock.now, true, false));
  // Last day of the plain week: the table's time.
  store.setWeek(WEEK, 'calm', clock.now, true, false);
  setCity(store, 1, (city) => ({ ...city, resources: { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 } }), clock.now);
  setCity(store, 2, (city) => ({ ...city, resources: { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 } }), clock.now);
  const plain = game.upgrade(2, 'farm');
  assert.ok(plain.ok);
  const plainOrder = plain.view.city.buildQueue!;
  assert.equal(plainOrder.finishAt - plainOrder.startedAt, balance.buildings.farm.levels[1]!.timeSec * 1000);

  clock.now = NEXT + HOUR;
  const fast = game.upgrade(1, 'farm');
  assert.ok(fast.ok);
  const order = fast.view.city.buildQueue!;
  assert.equal(order.finishAt - order.startedAt, Math.ceil(balance.buildings.farm.levels[1]!.timeSec * 0.8) * 1000);
  assert.equal(fast.view.week.kind, 'builders');
  store.close();
});

test('the plague: a fifth of every army dies at the moment the week begins, in order with the marches', () => {
  const { store, clock, game, told } = world();
  game.ensurePlayer(1, 'Жертва');
  game.ensurePlayer(2, 'Сосед');
  // The owner names the plague for the next week before it is proclaimed.
  assert.ok(store.setWeek(WEEK + 1, 'plague', clock.now, true, false));
  setCity(store, 1, (city) => ({ ...city, troops: { inf1: 100, arc1: 7 }, wounded: { inf1: 20 } }), clock.now);
  // One army is home before the plague and falls ill with the castle; the other is still on the road.
  armyHome(store, 1, { inf1: 40 }, NEXT - HOUR);
  const late = armyHome(store, 1, { cav1: 30 }, NEXT + HOUR);
  const stationed = armyHome(store, 2, { inf1: 9 }, NEXT, { kind: 'reinforce', state: 'stationed', nextEventAt: NEVER, returnAt: null });

  // The plague comes unannounced: the astrologers name another week, the same to everybody, and the bot is silent.
  clock.now = weekAnnounceAt(balance, WEEK + 1);
  game.processDue();
  const named = game.getCity(1).week.next!;
  assert.notEqual(named.kind, 'plague');
  assert.equal(game.getCity(2).week.next!.kind, named.kind);
  assert.equal(told.length, 0);
  assert.equal(game.getCity(1).city.troops?.inf1, 100, 'nobody has died yet');

  // The server was asleep through the night: everything is settled in its order when it wakes.
  clock.now = NEXT + 2 * HOUR;
  const view = game.getCity(1);
  assert.deepEqual(view.city.troops, { inf1: 112, arc1: 6, cav1: 24 });
  assert.deepEqual(view.city.wounded, { inf1: 16 });
  const [report] = game.reports(1);
  assert.equal(report!.at, NEXT);
  assert.deepEqual(report!.report, { kind: 'plague', lost: { inf1: 32, arc1: 1, cav1: 6 } });
  assert.equal(store.getMarch(late.id), null, 'the late army came home with the survivors');
  // The army standing with an ally lost a fifth too, and its owner was told by a report.
  assert.deepEqual(store.getMarch(stationed.id)!.troops, { inf1: 8 });
  assert.deepEqual(game.reports(2)[0]!.report, { kind: 'plague', lost: { inf1: 1 } });
  // The bot keeps quiet about news this old: the reports tell it.
  assert.equal(told.length, 0);

  // The plague strikes once.
  clock.now += 24 * HOUR;
  assert.deepEqual(game.getCity(1).city.troops, { inf1: 112, arc1: 6, cav1: 24 });
  assert.equal(game.reports(1).length, 1);
  store.close();
});

test('when the plague strikes, the bot tells each player what he lost', () => {
  const { store, clock, game, told } = world();
  game.ensurePlayer(1, 'Жертва');
  game.ensurePlayer(2, 'Пахарь');
  store.setWeek(WEEK + 1, 'plague', clock.now, true, false);
  setCity(store, 1, (city) => ({ ...city, troops: { inf1: 10, arc1: 3 } }), clock.now);
  clock.now = NEXT + 60_000;
  game.processDue();
  assert.deepEqual(told.map((m) => [m.playerId, m.event]), [[1, { kind: 'plague_struck', lost: 2 }]]);
  store.close();
});

test('a player who never had a soldier gets no report of the plague', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'Пахарь');
  store.setWeek(WEEK + 1, 'plague', clock.now, true, false);
  clock.now = NEXT + HOUR;
  assert.deepEqual(game.reports(1), []);
  store.close();
});

test('a week the owner changes after it was proclaimed is proclaimed again; a week that has begun stays', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'Вестник');
  clock.now = weekAnnounceAt(balance, WEEK + 1) + HOUR;
  game.processDue();
  assert.notEqual(store.getWeek(WEEK + 1)!.announcedAt, null);
  assert.ok(store.setWeek(WEEK + 1, 'plague', clock.now, true, false));
  assert.equal(store.getWeek(WEEK + 1)!.announcedAt, null);
  game.processDue();
  assert.notEqual(store.getWeek(WEEK + 1)!.announcedAt, null);
  assert.notEqual(game.getCity(1).week.next!.kind, 'plague', 'the plague is never proclaimed');
  assert.equal(store.getWeek(WEEK + 1)!.byOwner, true);

  clock.now = NEXT;
  game.processDue();
  assert.equal(store.setWeek(WEEK + 1, 'calm', clock.now, true, false), false, 'what has begun is not undone');
  assert.equal(store.getWeek(WEEK + 1)!.kind, 'plague');
  store.close();
});

test('a week the server missed is drawn without the plague', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'Соня');
  // Years of history, plague long overdue; the server was down from before the proclamation.
  for (let w = WEEK - 30; w < WEEK; w++) store.setWeek(w, 'calm', 0, false, false);
  for (let i = 1; i <= 40; i++) {
    clock.now = weekStart(WEEK + i * 3) + HOUR;
    game.processDue();
    const row = store.getWeek(WEEK + i * 3)!;
    assert.equal(row.late, true);
    assert.notEqual(row.kind, 'plague');
  }
  store.close();
});

test('a city the plague cannot touch is skipped with its own writes undone; the rest of the world goes on', () => {
  const real = openStore(':memory:');
  const clock = { now: WEDNESDAY };
  const told: { playerId: number; event: NotifyEvent }[] = [];
  const skipped: [number, string][] = [];
  // The report of player 2 cannot be written: his part of the plague fails after his city was saved.
  const store = { ...real, addReport: (...args: Parameters<typeof real.addReport>) => {
    if (args[0] === 2) throw new Error('broken city');
    return real.addReport(...args);
  } };
  const game = createGame({
    store,
    balance,
    worldSeed: 777,
    now: () => clock.now,
    notify: (playerId, event) => told.push({ playerId, event }),
    onCityError: (playerId, what) => skipped.push([playerId, what]),
  });
  game.ensurePlayer(1, 'Жертва');
  game.ensurePlayer(2, 'Сломанный');
  real.setWeek(WEEK + 1, 'plague', clock.now, true, false);
  for (const id of [1, 2]) setCity(real, id, (city) => ({ ...city, troops: { inf1: 10 } }), clock.now);
  const back = armyHome(real, 1, { inf1: 10 }, NEXT + 30_000);
  clock.now = NEXT + 60_000;
  game.processDue();
  assert.ok(real.getWeek(WEEK + 1)!.startedAt !== null, 'the week has begun');
  assert.deepEqual(skipped, [[2, 'plague']]);
  assert.deepEqual(real.getCity(2)!.city.troops, { inf1: 10 }, 'nothing of his part stayed');
  assert.ok((real.getCity(1)!.city.troops?.inf1 ?? 0) < 20, 'the others fell ill');
  assert.equal(real.getMarch(back.id), null, 'the marches after the week\'s beginning went on');
  assert.deepEqual(told.filter((m) => m.event.kind === 'plague_struck').map((m) => m.playerId), [1]);
  real.close();
});

test('a week that cannot begin is tried again a minute later, not on every pass', () => {
  const real = openStore(':memory:');
  const clock = { now: WEDNESDAY };
  let fail = true;
  const errors: number[] = [];
  const store = { ...real, markWeekStarted: (...args: Parameters<typeof real.markWeekStarted>) => {
    if (fail) throw new Error('disk');
    return real.markWeekStarted(...args);
  } };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now, onWeekError: (week) => errors.push(week) });
  game.ensurePlayer(1, 'Игрок');
  clock.now = NEXT + 1000;
  for (let i = 0; i < 30; i++) {
    clock.now += 1000;
    game.processDue();
  }
  assert.deepEqual(errors, [WEEK + 1], 'one try in half a minute');
  fail = false;
  clock.now += 60_000;
  game.processDue();
  assert.ok(real.getWeek(WEEK + 1)!.startedAt !== null);
  real.close();
});
