import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { isProductionBuilding } from '../../shared/src/balance/types.ts';
import { castleLevel } from '../../shared/src/city.ts';
import { countPlots, plotCount, plotsOf } from '../../shared/src/plots.ts';
import { simulateEconomy } from './simulate.ts';

const balance = loadBalance();
const MIN = 60_000;
const DAY = 86_400_000;

test('a regular player reaches castle 4 in the first 15 minutes', () => {
  const result = simulateEconomy(balance);
  const level4 = result.milestones.find((m) => m.castleLevel === 4);
  assert.ok(level4, 'castle 4 is reached');
  assert.ok(level4.atMs <= 15 * MIN, `castle 4 at ${level4.atMs / MIN} min`);
});

test('a regular player reaches castle 10 in 5–8 days', () => {
  const result = simulateEconomy(balance);
  assert.equal(result.reachedTarget, true);
  const level10 = result.milestones.find((m) => m.castleLevel === 10);
  assert.ok(level10);
  const days = level10.atMs / DAY;
  assert.ok(days >= 5 && days <= 8, `castle 10 after ${days.toFixed(1)} days`);
});

const at = (r: ReturnType<typeof simulateEconomy>, level: number): number =>
  r.milestones.find((m) => m.castleLevel === level)?.atMs ?? Infinity;

test('the road goes on past castle 10: 15 in 2–4 weeks, 20 in 1–2 months, 30 in 4–7 months', () => {
  const result = simulateEconomy(balance);
  assert.equal(balance.maxLevel, 30);
  assert.equal(result.reachedTarget, true);
  const days = (level: number): number => at(result, level) / DAY;
  assert.ok(days(15) >= 14 && days(15) <= 28, `castle 15 after ${days(15).toFixed(1)} days`);
  assert.ok(days(20) >= 30 && days(20) <= 60, `castle 20 after ${days(20).toFixed(1)} days`);
  assert.ok(days(30) >= 120 && days(30) <= 210, `castle 30 after ${days(30).toFixed(1)} days`);
});

test('no castle level is a wall: each takes at most three weeks, and every five levels take longer than the five before', () => {
  const result = simulateEconomy(balance);
  for (let level = 2; level <= balance.maxLevel; level++) {
    const wait = (at(result, level) - at(result, level - 1)) / DAY;
    assert.ok(wait <= 21, `castle ${level} after ${wait.toFixed(1)} more days`);
  }
  let before = 0;
  for (let level = 15; level <= balance.maxLevel; level += 5) {
    const block = at(result, level) - at(result, level - 5);
    assert.ok(block > before, `castle ${level - 5} to ${level}`);
    before = block;
  }
});

test('more visits per day never make progress slower', () => {
  const rare = simulateEconomy(balance, { sessionHours: [9, 21] });
  const regular = simulateEconomy(balance);
  const active = simulateEconomy(balance, { sessionHours: [8, 10, 12, 14, 16, 18, 20, 22] });
  for (const level of [10, 15, 20, 25, 30]) {
    assert.ok(at(active, level) <= at(regular, level), `castle ${level}`);
    assert.ok(at(regular, level) <= at(rare, level), `castle ${level}`);
  }
  assert.ok(at(rare, 10) < 14 * DAY, 'even two visits a day reach castle 10 within two weeks');
  assert.ok(at(rare, 30) < 300 * DAY, 'and castle 30 within the simulated time');
});

test('caravans and research make the road shorter, and the player really uses them', () => {
  const full = simulateEconomy(balance);
  const bare = simulateEconomy(balance, { caravans: false, research: false });
  const at10 = (r: typeof full): number => at(r, 10);
  assert.ok(at10(full) < at10(bare), 'gathering and research pay off');
  assert.ok(full.caravansSent > 20);
  assert.ok(full.gathered.food > 0 && full.gathered.wood > 0);
  assert.ok(full.researchOrders.length >= 10, `${full.researchOrders.length} researches`);
  assert.equal(bare.caravansSent, 0);
  assert.equal(bare.researchOrders.length, 0);
  // Even without them the road is not hopeless: no more than two extra days.
  assert.ok(at10(bare) - at10(full) < 2 * DAY);
});

test('the simulation is deterministic', () => {
  assert.deepEqual(simulateEconomy(balance).orders, simulateEconomy(balance).orders);
});

test('castle levels come in order and resources never go negative', () => {
  const result = simulateEconomy(balance);
  const levels = result.milestones.map((m) => m.castleLevel);
  assert.deepEqual(levels, Array.from({ length: balance.maxLevel }, (_, i) => i + 1));
  for (const amount of Object.values(result.finalCity.resources)) assert.ok(amount >= 0);
});

test('the simulated player fills the yard: several buildings of a kind, every opened plot in use', () => {
  const result = simulateEconomy(balance);
  const yard = plotsOf(result.finalCity);
  const castle = castleLevel(result.finalCity);
  assert.equal(yard.filter(Boolean).length, plotCount(balance, castle - 1), 'every plot opened before the last castle level is built on');
  assert.ok(countPlots(result.finalCity, 'farm') >= 2 && countPlots(result.finalCity, 'sawmill') >= 2);
  assert.ok(countPlots(result.finalCity, 'quarry') >= 1, 'the castle asks for a quarry');
  // Prices past castle 10 ask for gold, and the yard follows them: a gold mine, but fewer than farms.
  assert.ok(countPlots(result.finalCity, 'goldMine') >= 1);
  assert.ok(countPlots(result.finalCity, 'goldMine') < countPlots(result.finalCity, 'farm'));
  // Orders for the yard always say which plot they are for.
  for (const order of result.orders) {
    assert.equal(order.plot !== undefined, isProductionBuilding(order.building), `${order.building} to ${order.toLevel}`);
  }
});

