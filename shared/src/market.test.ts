import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { validateBalance } from './balance/validate.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { DAY_MS } from './daily.ts';
import { givenToday, leftToday, marketTerms, quote, trade } from './market.ts';
import type { TradeResult } from './market.ts';

const balance = loadBalance();
const NOW = 100 * DAY_MS + 3_600_000;

function refused(result: TradeResult): string {
  return result.ok ? 'ok' : result.reason;
}

function cityWith(market: number, resources = { food: 10_000, wood: 10_000, stone: 10_000, gold: 10_000 }): CityState {
  const city = createCity(balance, 0);
  return { ...city, buildings: { ...city.buildings, castle: 10, market }, resources, resourcesAt: NOW };
}

test('a higher market keeps less and takes more in a day', () => {
  const rows = balance.buildings.market.levels;
  assert.ok(rows[0]!.feePct! > rows[rows.length - 1]!.feePct!);
  assert.ok(rows[0]!.dailyLimit! < rows[rows.length - 1]!.dailyLimit!);
  assert.equal(marketTerms(cityWith(0), balance), null);
  assert.deepEqual(marketTerms(cityWith(3), balance), { level: 3, feePct: rows[2]!.feePct, dailyLimit: rows[2]!.dailyLimit });
});

test('the market pays by the worth of the resources, less its fee, rounded down', () => {
  const v = balance.market.value;
  assert.equal(quote(balance, 0, 'food', 'wood', 100), Math.floor((100 * v.food) / v.wood));
  assert.equal(quote(balance, 30, 'food', 'gold', 100), Math.floor((100 * v.food * 0.7) / v.gold));
  assert.equal(quote(balance, 30, 'gold', 'food', 100), Math.floor((100 * v.gold * 0.7) / v.food));
  // Trading back and forth always loses: nothing is printed out of the market.
  const there = quote(balance, 10, 'food', 'gold', 1000);
  assert.ok(quote(balance, 10, 'gold', 'food', there) < 1000);
});

test('a trade moves the resources and counts against the day', () => {
  const city = cityWith(10);
  const terms = marketTerms(city, balance)!;
  const result = trade(city, balance, 'food', 'stone', 1000, NOW);
  assert.ok(result.ok);
  assert.equal(result.got, quote(balance, terms.feePct, 'food', 'stone', 1000));
  assert.equal(result.city.resources.food, 9000);
  assert.equal(result.city.resources.stone, 10_000 + result.got);
  assert.equal(givenToday(result.city, NOW), 1000);
  assert.equal(leftToday(result.city, balance, NOW), terms.dailyLimit - 1000);
  assert.equal(city.resources.food, 10_000, 'the input city is untouched');
  // The next UTC day starts afresh.
  assert.equal(leftToday(result.city, balance, NOW + DAY_MS), terms.dailyLimit);
});

test('the market refuses what it cannot do', () => {
  const city = cityWith(10);
  const limit = marketTerms(city, balance)!.dailyLimit;
  assert.equal(refused(trade(cityWith(0), balance, 'food', 'wood', 10, NOW)), 'no_market');
  for (const [give, get, amount] of [
    ['food', 'food', 10],
    ['food', 'crystals', 10],
    [1, 'wood', 10],
    ['food', 'wood', 0],
    ['food', 'wood', -5],
    ['food', 'wood', 1.5],
    ['food', 'wood', '10'],
    ['food', 'wood', Number.NaN],
  ] as const) {
    assert.equal(refused(trade(city, balance, give, get, amount, NOW)), 'bad_trade', `${give} ${get} ${String(amount)}`);
  }
  assert.equal(refused(trade(cityWith(30, { food: 100, wood: 0, stone: 0, gold: 0 }), balance, 'food', 'wood', 101, NOW)), 'resources');
  assert.equal(refused(trade(city, balance, 'food', 'wood', limit + 1, NOW)), 'limit');
  const first = trade(city, balance, 'food', 'wood', limit, NOW);
  assert.ok(first.ok);
  assert.equal(refused(trade(first.city, balance, 'wood', 'food', 1, NOW)), 'limit');
  assert.equal(refused(trade(city, balance, 'food', 'gold', 1, NOW)), 'too_little');
});

test('the tables are checked: a market level that trades worse than the one below is refused', () => {
  const raw = JSON.parse(JSON.stringify(balance));
  raw.buildings.market.levels[5].feePct = 99;
  assert.throws(() => validateBalance(raw), /market\.levels\[5\]/);
  const zero = JSON.parse(JSON.stringify(balance));
  zero.market.value.gold = 0;
  assert.throws(() => validateBalance(zero), /market\.value\.gold/);
});
