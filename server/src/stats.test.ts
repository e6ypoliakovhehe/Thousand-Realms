import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY_MS } from './analytics.ts';
import type { AnalyticsRows } from './analytics.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { SITTING_GAP_MS, buildDashboard, panelLink } from './stats.ts';
import { openStore } from './store/store.ts';
import type { StatsRows } from './store/statsStore.ts';

const balance = loadBalance();
const DAY0 = 20_000;
const at = (day: number, hours = 0): number => (DAY0 + day) * DAY_MS + hours * 3_600_000;

function sample(): { rows: AnalyticsRows; stats: StatsRows } {
  const rows: AnalyticsRows = {
    players: [
      { id: 1, createdAt: at(0, 1) },
      { id: 2, createdAt: at(0, 2) },
      { id: 3, createdAt: at(0, 3) },
      { id: 4, createdAt: at(1, 3) },
    ],
    activity: [
      { playerId: 1, day: DAY0 },
      { playerId: 2, day: DAY0 },
      { playerId: 3, day: DAY0 },
      { playerId: 4, day: DAY0 + 1 },
      { playerId: 1, day: DAY0 + 1 },
      { playerId: 3, day: DAY0 + 1 },
      { playerId: 1, day: DAY0 + 7 },
      { playerId: 1, day: DAY0 + 9 },
    ],
    milestones: [{ playerId: 1, key: 'shop', at: at(0, 2) }],
    sources: [{ playerId: 1, source: 'ads' }],
    invited: [3],
  };
  const stats: StatsRows = {
    playtime: [
      { playerId: 1, day: DAY0, sessions: 2, seconds: 1200 },
      { playerId: 2, day: DAY0, sessions: 1, seconds: 600 },
      { playerId: 3, day: DAY0, sessions: 1, seconds: 0 },
    ],
    payments: [
      { playerId: 1, stars: 250, paidAt: at(0, 5), refunded: false },
      { playerId: 1, stars: 50, paidAt: at(7, 5), refunded: false },
      { playerId: 3, stars: 500, paidAt: at(9, 1), refunded: true },
    ],
    orders: [
      { playerId: 1, stars: 250, createdAt: at(0, 4), paid: true },
      { playerId: 1, stars: 50, createdAt: at(7, 4), paid: true },
      { playerId: 2, stars: 50, createdAt: at(8, 4), paid: false },
    ],
    crystals: [{ reason: 'speedup', gained: 0, spent: 300, players: 1 }],
    castles: [
      { playerId: 1, name: 'Анна', level: 5, lastSeenAt: at(9, 2), createdAt: at(0, 1) },
      { playerId: 2, name: 'Борис', level: 2, lastSeenAt: at(0, 3), createdAt: at(0, 2) },
      { playerId: 3, name: 'Вера', level: 2, lastSeenAt: at(9, 1), createdAt: at(0, 3) },
      { playerId: 4, name: 'Глеб', level: 1, lastSeenAt: at(1, 4), createdAt: at(1, 3) },
    ],
    actions: [
      { action: 'city/upgrade', count: 9, players: 3 },
      { action: 'march/hunt', count: 12, players: 1 },
    ],
  };
  return { rows, stats };
}

test('the panel counts players, time and money of the period', () => {
  const { rows, stats } = sample();
  const data = buildDashboard(rows, stats, at(9, 12), 30);
  const s = data.summary;
  assert.equal(s.players, 4);
  assert.equal(s.newcomers, 4);
  assert.equal(s.dauToday, 1);
  assert.equal(s.mau, 4);
  // Day 0: three players spent 1800 s in four sittings; other days were not timed.
  assert.equal(s.minutesPerActive, 1800 / 60 / 3);
  assert.equal(s.sittingsPerActive, 4 / 3);
  // The refunded payment is no money, but is shown as given back.
  assert.equal(s.revenue, 300);
  assert.equal(s.refunded, 500);
  assert.equal(s.payers, 1);
  assert.equal(s.newPayers, 1);
  assert.equal(s.payerShare, 1 / 4);
  assert.equal(s.arppu, 300);
  assert.equal(s.lifetimeConversion, 1 / 4);
  assert.equal(data.daily.find((d) => d.day === DAY0)!.minutes, 10);
  assert.equal(data.daily.find((d) => d.day === DAY0 + 1)!.minutes, null);
  assert.equal(data.daily.find((d) => d.day === DAY0 + 7)!.stars, 50);

  // Player 1 paid and came back on days 1 and 7; of the others, player 3 came back on day 1, player 2 did not.
  assert.equal(data.payerRetention.payers[1], 1);
  assert.equal(data.payerRetention.payers[7], 1);
  assert.equal(data.payerRetention.others[1], 1 / 3);

  assert.deepEqual(
    data.funnel.filter((step) => step.key === 'shop' || step.key === 'pay').map((step) => [step.key, step.players, step.medianMs]),
    [
      ['shop', 1, 3_600_000],
      ['pay', 1, 4 * 3_600_000],
    ],
  );
  assert.deepEqual(data.money.packs, [
    { stars: 50, count: 1 },
    { stars: 250, count: 1 },
  ]);
  assert.deepEqual(data.money.orders, { asked: 3, paid: 2 });
  assert.deepEqual(data.money.repeat, { payers: 1, repeaters: 1, perPayer: 2 });
  assert.equal(data.money.firstPay.buckets[0]!.players, 1);
  // Within a day of arrival: 250 stars among the 4 players; the 50 came later than a week after arrival.
  assert.deepEqual(data.money.ltv.slice(0, 3), [
    { days: 1, stars: 250 / 4, players: 4 },
    { days: 7, stars: 250 / 4, players: 4 },
    { days: 30, stars: null, players: 0 },
  ]);
  assert.deepEqual(data.money.top, [{ playerId: 1, name: 'Анна', stars: 300, purchases: 2, level: 5, lastSeenAt: at(9, 2) }]);
  assert.deepEqual(data.churn, [
    { level: 1, players: 1, gone: 1 },
    { level: 2, players: 2, gone: 1 },
    { level: 5, players: 1, gone: 0 },
  ]);
  assert.deepEqual(
    data.sources.map((r) => [r.source, r.players, r.payers, r.stars]),
    [
      ['без метки', 2, 0, 0],
      ['ads', 1, 1, 300],
      ['приглашение', 1, 0, 0],
    ],
  );
  assert.deepEqual(
    data.actions.map((a) => a.action),
    ['march/hunt', 'city/upgrade'],
  );
});

test('a short period leaves earlier players and payments out', () => {
  const { rows, stats } = sample();
  const data = buildDashboard(rows, stats, at(9, 12), 7);
  assert.equal(data.daily.length, 7);
  assert.equal(data.summary.newcomers, 0);
  assert.equal(data.summary.revenue, 50);
  assert.equal(data.summary.newPayers, 0);
  assert.deepEqual(data.money.orders, { asked: 2, paid: 1 });
  assert.deepEqual(data.retention.cohorts, []);
});

test('the game counts sittings and the time between close requests', () => {
  const store = openStore(':memory:');
  const clock = { now: at(0, 10) };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  game.ensurePlayer(1, 'Анна', 'ru');
  game.flushPlaytime();
  clock.now += 60_000;
  // A sitting begins with its first request: 90 s, then a pause, then 30 s more.
  game.getCity(1);
  clock.now += 90_000;
  game.here(1);
  clock.now += SITTING_GAP_MS + 1;
  game.getCity(1);
  clock.now += 30_000;
  game.getCity(1);
  game.flushPlaytime();
  game.flushPlaytime();
  // The next day is a day of its own.
  clock.now = at(1, 0) + 1000;
  game.getCity(1);
  game.flushPlaytime();
  assert.deepEqual(
    store.stats.rows(DAY0).playtime.map((r) => [r.day - DAY0, r.sessions, r.seconds]),
    [
      [0, 2, 120],
      [1, 1, 0],
    ],
  );
  // A player gone from the game takes his time with him.
  game.getCity(1);
  store.deletePlayer(1);
  game.flushPlaytime();
  assert.deepEqual(store.stats.rows(DAY0).playtime, []);
  store.close();
});

test('the store hands the panel money, crystals, castles and actions', () => {
  const store = openStore(':memory:');
  const clock = { now: at(0, 10) };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  game.ensurePlayer(1, 'Анна', 'ru');
  const order = store.createStarOrder({ playerId: 1, stars: 50, crystals: 100, at: clock.now });
  assert.ok(store.recordStarPayment({ orderId: order, payerId: 1, chargeId: 'c1', stars: 50, at: clock.now + 1000 }).ok);
  store.anticheat.logAction({ playerId: 1, at: clock.now, action: 'city/upgrade', status: 200, reason: null, net: null });
  store.anticheat.logAction({ playerId: 1, at: clock.now, action: 'city/upgrade', status: 409, reason: 'busy', net: null });
  const rows = store.stats.rows(DAY0);
  assert.deepEqual(rows.payments, [{ playerId: 1, stars: 50, paidAt: clock.now + 1000, refunded: false }]);
  assert.deepEqual(rows.orders, [{ playerId: 1, stars: 50, createdAt: clock.now, paid: true }]);
  assert.deepEqual(rows.crystals, [{ reason: 'stars', gained: 100, spent: 0, players: 1 }]);
  assert.deepEqual(rows.castles, [{ playerId: 1, name: 'Анна', level: 1, lastSeenAt: clock.now, createdAt: clock.now }]);
  assert.deepEqual(rows.actions, [{ action: 'city/upgrade', count: 1, players: 1 }]);
  store.close();
});

test('the link to the panel keeps its key after #', () => {
  assert.equal(panelLink('https://play.example.com/', 'a+b/c'), 'https://play.example.com/admin#key=a%2Bb%2Fc');
});
