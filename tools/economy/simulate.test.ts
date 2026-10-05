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

test('more visits per day never make progress slower', () => {
  const rare = simulateEconomy(balance, { sessionHours: [9, 21] });
  const regular = simulateEconomy(balance);
  const active = simulateEconomy(balance, { sessionHours: [8, 10, 12, 14, 16, 18, 20, 22] });
  const at10 = (r: typeof rare): number => r.milestones.find((m) => m.castleLevel === 10)?.atMs ?? Infinity;
  assert.ok(at10(active) <= at10(regular));
  assert.ok(at10(regular) <= at10(rare));
  assert.ok(at10(rare) < 14 * DAY, 'even two visits a day reach castle 10 within two weeks');
});

test('caravans and research make the road shorter, and the player really uses them', () => {
  const full = simulateEconomy(balance);
  const bare = simulateEconomy(balance, { caravans: false, research: false });
  const at10 = (r: typeof full): number => r.milestones.find((m) => m.castleLevel === 10)?.atMs ?? Infinity;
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
  assert.deepEqual(levels, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const amount of Object.values(result.finalCity.resources)) assert.ok(amount >= 0);
});

test('the simulated player fills the yard: several buildings of a kind, every opened plot in use', () => {
  const result = simulateEconomy(balance);
  const yard = plotsOf(result.finalCity);
  const castle = castleLevel(result.finalCity);
  assert.equal(yard.filter(Boolean).length, plotCount(balance, castle - 1), 'every plot opened before the last castle level is built on');
  assert.ok(countPlots(result.finalCity, 'farm') >= 2 && countPlots(result.finalCity, 'sawmill') >= 2);
  assert.ok(countPlots(result.finalCity, 'quarry') >= 1, 'the castle asks for a quarry');
  // Orders for the yard always say which plot they are for.
  for (const order of result.orders) {
    assert.equal(order.plot !== undefined, isProductionBuilding(order.building), `${order.building} to ${order.toLevel}`);
  }
});

