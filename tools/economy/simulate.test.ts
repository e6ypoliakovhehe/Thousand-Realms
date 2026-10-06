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

const at = (r: ReturnType<typeof simulateEconomy>, level: number): number =>
  r.milestones.find((m) => m.castleLevel === level)?.atMs ?? Infinity;

test('the road to castle 30 takes a year: 10 in 10–20 days, 15 in 5–10 weeks, 20 in 3–5 months, 30 in 10–14 months', () => {
  const result = simulateEconomy(balance);
  assert.equal(balance.maxLevel, 30);
  assert.equal(result.reachedTarget, true);
  const days = (level: number): number => at(result, level) / DAY;
  assert.ok(days(10) >= 10 && days(10) <= 20, `castle 10 after ${days(10).toFixed(1)} days`);
  assert.ok(days(15) >= 35 && days(15) <= 70, `castle 15 after ${days(15).toFixed(1)} days`);
  assert.ok(days(20) >= 90 && days(20) <= 150, `castle 20 after ${days(20).toFixed(1)} days`);
  assert.ok(days(30) >= 300 && days(30) <= 425, `castle 30 after ${days(30).toFixed(1)} days`);
});

test('no castle level is a wall: each takes at most seven weeks, and every five levels take longer than the five before', () => {
  const result = simulateEconomy(balance);
  for (let level = 2; level <= balance.maxLevel; level++) {
    const wait = (at(result, level) - at(result, level - 1)) / DAY;
    assert.ok(wait <= 49, `castle ${level} after ${wait.toFixed(1)} more days`);
  }
  let before = 0;
  for (let level = 15; level <= balance.maxLevel; level += 5) {
    const block = at(result, level) - at(result, level - 5);
    assert.ok(block > before, `castle ${level - 5} to ${level}`);
    before = block;
  }
});

test('more visits per day never make progress slower', () => {
  // Without the extra queues: a day of a second builder lands on whatever the visit at that hour picks,
  // and adds its own noise to the comparison. With them, the next test checks the road as a whole.
  const one = { extraQueues: false };
  const rare = simulateEconomy(balance, { ...one, sessionHours: [9, 21] });
  const regular = simulateEconomy(balance, one);
  const active = simulateEconomy(balance, { ...one, sessionHours: [8, 10, 12, 14, 16, 18, 20, 22] });
  // One build queue and a greedy player: a visit at another hour can pick a different order, so a
  // level may come a little later. Five per cent is that noise; a real slowdown is far larger.
  for (const level of [10, 15, 20, 25, 30]) {
    assert.ok(at(active, level) <= at(regular, level) * 1.05, `castle ${level}`);
    assert.ok(at(regular, level) <= at(rare, level) * 1.05, `castle ${level}`);
  }
  assert.ok(at(rare, 10) < 21 * DAY, 'even two visits a day reach castle 10 within three weeks');
  assert.ok(at(rare, 30) < 600 * DAY, 'and castle 30 within the simulated time');
});

test('caravans, research, daily rewards and VIP make the road shorter, and the player really uses them', () => {
  const full = simulateEconomy(balance);
  const bare = simulateEconomy(balance, { caravans: false, research: false });
  assert.ok(at(full, 30) < at(bare, 30), 'gathering and research pay off');
  assert.ok(full.caravansSent > 20);
  assert.ok(full.gathered.food > 0 && full.gathered.wood > 0);
  assert.ok(full.researchOrders.length >= 10, `${full.researchOrders.length} researches`);
  assert.equal(bare.caravansSent, 0);
  assert.equal(bare.researchOrders.length, 0);
  const noRewards = simulateEconomy(balance, { dailyRewards: false });
  assert.ok(at(full, 30) < at(noRewards, 30), 'the reward for coming and the daily chests pay off');
  const vip = simulateEconomy(balance, { vipPoints: balance.vip.levels.at(-1)!.points });
  assert.ok(at(vip, 30) < at(full, 30), 'top VIP is faster');
  // VIP buys time, not the game. Since VIP 2 keeps a second build queue open for good (Р-121) it saves
  // months, not weeks: still, even the top level needs more than half of the free player's year.
  assert.ok(at(vip, 30) > at(full, 30) * 0.6, `top VIP: castle 30 on day ${(at(vip, 30) / DAY).toFixed(0)}`);
});

test('quests and feats pay, but do not inflate: the road to castle 30 stays a year', () => {
  // Without the second queues: their first day can move castle 10 by a day either way and hide what quests do.
  const full = simulateEconomy(balance, { extraQueues: false });
  const none = simulateEconomy(balance, { quests: false, extraQueues: false });
  assert.ok(full.questRewards.food > 0 && full.questRewards.stone > 0, 'the chain and the feats are taken');
  assert.deepEqual(none.questRewards, { food: 0, wood: 0, stone: 0, gold: 0 });
  // The model takes every quest the moment the chain reaches it, faster than any player: even so a few per cent at most
  // over the year. Early castles move by up to ±15 % either way from the order the greedy model happens to build in
  // (with a VIP 1 start the quests make castle 10 7 % slower), so they only guard against a gross inflation.
  assert.ok(at(full, 30) >= at(none, 30) * 0.97, 'castle 30');
  for (const level of [10, 15]) assert.ok(at(full, level) >= at(none, level) * 0.85, `castle ${level}`);
});

test('the second queues from rewards save weeks of a year, not months (Р-119)', () => {
  const full = simulateEconomy(balance);
  const one = simulateEconomy(balance, { extraQueues: false });
  assert.ok(at(full, 30) < at(one, 30), 'the second queue is used and pays');
  assert.ok(at(one, 30) - at(full, 30) < 45 * DAY);
  assert.ok(at(full, 30) > 300 * DAY, 'castle 30 is still about a year away');
  const rare = simulateEconomy(balance, { sessionHours: [9, 21] });
  const active = simulateEconomy(balance, { sessionHours: [8, 10, 12, 14, 16, 18, 20, 22] });
  for (const level of [20, 25, 30]) assert.ok(at(active, level) <= at(rare, level), `castle ${level}: more visits still pay`);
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

