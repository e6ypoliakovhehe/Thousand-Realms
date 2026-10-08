import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { bossPoints, boughtToday, buyShopLot, fortPoints, giftBlock, goalPoints, helpPointsToday, helpReward } from './allianceShop.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { DAY_MS } from './daily.ts';

const balance = loadBalance();
const NOW = 100 * DAY_MS + 5000;
const city = (patch: Partial<CityState> = {}): CityState => ({ ...createCity(balance, NOW), ...patch });

test('what brings points to the treasury', () => {
  assert.equal(bossPoints(balance, 3), 3 * balance.alliance.points.perTrophy);
  assert.equal(bossPoints(balance, -1), 0);
  assert.equal(fortPoints(balance, 'fortress'), balance.alliance.points.forts.fortress);
  assert.equal(goalPoints(balance, 0), balance.alliance.points.eventGoals[0]);
  const last = balance.alliance.points.eventGoals.at(-1);
  assert.equal(goalPoints(balance, 99), last, 'a goal beyond the list earns as much as the last one');
});

test('only the leader gives, whole points, no more than the treasury', () => {
  assert.equal(giftBlock(5, 100, 50, 2), null);
  assert.equal(giftBlock(5, 100, 51, 2), 'not_enough_points');
  assert.equal(giftBlock(4, 100, 10, 1), 'no_rights');
  for (const bad of [0, -1, 1.5, '5', null, Number.NaN, 2_000_000]) assert.equal(giftBlock(5, 1e9, bad, 1), 'bad_amount', String(bad));
});

test('help earns the helper his own points, up to the cap a day', () => {
  const { perHelp, helpDailyCap } = balance.alliance.points;
  let c = city();
  for (let i = 0; i < helpDailyCap; i++) c = helpReward(c, balance, NOW);
  assert.equal(c.allyPoints, helpDailyCap, 'capped');
  assert.equal(helpPointsToday(c, NOW), helpDailyCap);
  assert.equal(helpReward(c, balance, NOW), c, 'nothing more today');
  const tomorrow = helpReward(c, balance, NOW + DAY_MS);
  assert.equal(tomorrow.allyPoints, helpDailyCap + perHelp);
  assert.equal(helpPointsToday(tomorrow, NOW + DAY_MS), perHelp);
});

test('the shop: a known lot, own points, a daily limit, the items in the inventory; never crystals', () => {
  const lot = balance.alliance.shop[0]!;
  const rich = city({ allyPoints: lot.price * (lot.daily + 1) });
  const one = buyShopLot(rich, balance, lot.item, undefined, NOW);
  assert.ok(one.ok);
  assert.equal(one.city.allyPoints, lot.price * lot.daily);
  assert.equal(one.city.items?.[lot.item], (rich.items?.[lot.item] ?? 0) + 1);
  assert.equal(boughtToday(one.city, lot.item, NOW), 1);
  assert.equal(rich.allyPoints, lot.price * (lot.daily + 1), 'the input is not changed');
  assert.deepEqual(buyShopLot(one.city, balance, lot.item, lot.daily, NOW), { ok: false, reason: 'limit' });
  const rest = buyShopLot(one.city, balance, lot.item, lot.daily - 1, NOW);
  assert.ok(rest.ok);
  assert.equal(boughtToday(rest.city, lot.item, NOW + DAY_MS), 0, 'a new day');
  assert.deepEqual(buyShopLot(city(), balance, lot.item, 1, NOW), { ok: false, reason: 'not_enough_points' });
  for (const bad of [0, -1, 1.5, '1']) assert.deepEqual(buyShopLot(rich, balance, lot.item, bad, NOW), { ok: false, reason: 'bad_count' });
  for (const bad of ['crystals_100', 'nothing', 5, null]) assert.deepEqual(buyShopLot(rich, balance, bad, 1, NOW), { ok: false, reason: 'no_lot' });
  for (const sold of balance.alliance.shop) assert.ok(!('crystals' in balance.items[sold.item]!), sold.item);
});
