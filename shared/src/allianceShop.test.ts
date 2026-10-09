import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { bossPoints, boughtOf, buyShopLot, fortPoints, giftBlock, goalPoints, helpPointsToday, helpReward, lotId, lotLimit } from './allianceShop.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { DAY_MS, productionReward, utcWeek } from './daily.ts';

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
  const lot = balance.alliance.shop.find((l) => l.item === 'speed_any_5m')!;
  const item = lot.item!;
  const daily = lot.daily!;
  const rich = city({ allyPoints: lot.price * (daily + 1) });
  const one = buyShopLot(rich, balance, item, undefined, NOW);
  assert.ok(one.ok);
  assert.equal(one.city.allyPoints, lot.price * daily);
  assert.equal(one.city.items?.[item], (rich.items?.[item] ?? 0) + 1);
  assert.deepEqual([one.items, one.reward], [{ [item]: 1 }, {}]);
  assert.equal(boughtOf(one.city, lot, NOW), 1);
  assert.equal(rich.allyPoints, lot.price * (daily + 1), 'the input is not changed');
  assert.deepEqual(buyShopLot(one.city, balance, item, daily, NOW), { ok: false, reason: 'limit' });
  const rest = buyShopLot(one.city, balance, item, daily - 1, NOW);
  assert.ok(rest.ok);
  assert.equal(boughtOf(rest.city, lot, NOW + DAY_MS), 0, 'a new day');
  assert.deepEqual(buyShopLot(city(), balance, item, 1, NOW), { ok: false, reason: 'not_enough_points' });
  for (const bad of [0, -1, 1.5, '1']) assert.deepEqual(buyShopLot(rich, balance, item, bad, NOW), { ok: false, reason: 'bad_count' });
  for (const bad of ['crystals_100', 'pack_food_1000', 'nothing', 5, null]) assert.deepEqual(buyShopLot(rich, balance, bad, 1, NOW), { ok: false, reason: 'no_lot' });
  for (const sold of balance.alliance.shop) {
    if (sold.item === undefined) continue;
    assert.ok(!('crystals' in balance.items[sold.item]!), sold.item);
    assert.ok(!('resource' in balance.items[sold.item]!), `${sold.item}: resources are sold by hours of production`);
  }
});

test('a resource lot gives hours of the buyer’s own production straight to the city (Р-153)', () => {
  const lot = balance.alliance.shop.find((l) => l.resource === 'food')!;
  assert.equal(lotId(lot), `food_${lot.hours}h`);
  const small = city({ allyPoints: lot.price * 2 });
  const bought = buyShopLot(small, balance, lotId(lot), 2, NOW);
  assert.ok(bought.ok);
  const expected = productionReward(small, balance, lot.hours! * 2).food!;
  assert.ok(expected > 0);
  assert.deepEqual(bought.reward, { food: expected });
  assert.deepEqual(bought.items, {}, 'nothing goes to the inventory');
  assert.equal(bought.city.resources.food, small.resources.food + expected);
  assert.equal(bought.city.allyPoints, 0);
  assert.equal(boughtOf(bought.city, lot, NOW), 2);
  // A great castle gets more for the same points: the lot follows its production.
  const great = city({ allyPoints: lot.price, buildings: { ...small.buildings, castle: 20 }, plots: Array.from({ length: 8 }, () => ({ building: 'farm' as const, level: 20 })) });
  const rich = buyShopLot(great, balance, lotId(lot), 1, NOW);
  assert.ok(rich.ok);
  assert.ok((rich.reward.food ?? 0) > expected, `${rich.reward.food} > ${expected}`);
});

test('shields, extra queues and teleports are sold so many a week, from Monday (Р-153)', () => {
  const lot = balance.alliance.shop.find((l) => l.item === 'shield_attack_24h')!;
  assert.equal(lot.daily, undefined);
  assert.equal(lotLimit(lot), lot.weekly);
  for (const id of ['shield_scout_24h', 'queue_build_24h', 'queue_research_24h', 'teleport_random', 'teleport_target']) {
    assert.ok(balance.alliance.shop.find((l) => l.item === id)!.weekly !== undefined, id);
  }
  // 1970-01-05 was a Monday: the UTC week turns there, not at the UTC day 0 (a Thursday).
  const monday = 4 * DAY_MS;
  assert.equal(utcWeek(monday - 1), utcWeek(monday) - 1);
  assert.equal(utcWeek(monday + 6 * DAY_MS + DAY_MS - 1), utcWeek(monday));
  assert.equal(utcWeek(monday + 7 * DAY_MS), utcWeek(monday) + 1);
  const rich = city({ allyPoints: lot.price * 3 });
  const one = buyShopLot(rich, balance, lot.item, 1, monday);
  assert.ok(one.ok);
  assert.equal(boughtOf(one.city, lot, monday + 6 * DAY_MS), 1, 'the same week on Sunday');
  assert.deepEqual(buyShopLot(one.city, balance, lot.item, 1, monday + 6 * DAY_MS), { ok: false, reason: 'limit' });
  assert.equal(boughtOf(one.city, lot, monday + 7 * DAY_MS), 0, 'a new week');
  assert.ok(buyShopLot(one.city, balance, lot.item, 1, monday + 7 * DAY_MS).ok);
  assert.equal(one.city.allyShop, undefined, 'the day’s count is not touched');
});
