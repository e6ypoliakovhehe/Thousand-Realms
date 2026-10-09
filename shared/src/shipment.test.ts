import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { DAY_MS } from './daily.ts';
import { givenToday, trade } from './market.ts';
import { arriveWithShipment, bagValue, loadShipment, parseCargo, planShipment, sentToday, shipLeftToday, shipNet } from './shipment.ts';

const balance = loadBalance();
const NOW = 100 * DAY_MS + 3_600_000;

function cityWith(market: number, resources = { food: 10_000, wood: 10_000, stone: 10_000, gold: 10_000 }): CityState {
  const city = createCity(balance, 0);
  return { ...city, buildings: { ...city.buildings, castle: 10, market }, resources, resourcesAt: NOW };
}

test('a cargo is a bag of whole amounts of the four resources; anything else is refused', () => {
  assert.deepEqual(parseCargo({ food: 10, wood: 0, gold: 3 }), { food: 10, gold: 3 });
  for (const odd of [null, undefined, 5, 'food', [1], {}, { food: 0 }, { food: -1 }, { food: 0.5 }, { food: Number.NaN }, { gem: 1 }, { food: '1' }]) {
    assert.equal(parseCargo(odd), null, JSON.stringify(odd));
  }
});

test('the fee is taken from every resource, rounded down; a gift is valued at the market prices', () => {
  assert.deepEqual(shipNet({ food: 100, gold: 7, wood: 1 }, 30), { food: 70, gold: 4 });
  assert.deepEqual(shipNet({ stone: 1000 }, 10), { stone: 900 });
  const v = balance.market.value;
  assert.equal(bagValue(balance, { food: 100, stone: 100, gold: 100 }), Math.round(100 * v.food + 100 * v.stone + 100 * v.gold));
});

test('loading a shipment takes the cargo from the city and counts it against the day apart from trades', () => {
  const limit = balance.buildings.market.levels[0]!.dailyLimit!;
  const fee = balance.buildings.market.levels[0]!.feePct!;
  assert.deepEqual(loadShipment(cityWith(0), balance, { food: 10 }, NOW).ok, false);
  assert.equal(shipLeftToday(cityWith(0), balance, NOW), 0);

  const result = loadShipment(cityWith(1), balance, { food: 100, wood: 50 }, NOW);
  assert.ok(result.ok);
  assert.deepEqual(result.net, shipNet({ food: 100, wood: 50 }, fee));
  assert.equal(result.sent, 150);
  assert.equal(result.city.resources.food, 9900);
  assert.equal(result.city.resources.wood, 9950);
  assert.equal(sentToday(result.city, NOW), 150);
  assert.equal(shipLeftToday(result.city, balance, NOW), limit - 150);

  // A trade keeps what was sent, a shipment keeps what was traded.
  const traded = trade(result.city, balance, 'food', 'wood', 100, NOW);
  assert.ok(traded.ok);
  assert.equal(sentToday(traded.city, NOW), 150);
  assert.equal(givenToday(traded.city, NOW), 100);
  const again = loadShipment(traded.city, balance, { gold: 10 }, NOW);
  assert.ok(again.ok);
  assert.equal(givenToday(again.city, NOW), 100);
  assert.equal(sentToday(again.city, NOW), 160);

  const over = loadShipment(again.city, balance, { food: limit - 159 }, NOW);
  assert.deepEqual([over.ok, !over.ok && over.reason], [false, 'limit']);
  // The next UTC day starts from nothing, and a trade of a new day forgets yesterday's shipments.
  assert.equal(sentToday(again.city, NOW + DAY_MS), 0);
  const tomorrow = trade(again.city, balance, 'food', 'wood', 100, NOW + DAY_MS);
  assert.ok(tomorrow.ok);
  assert.equal(sentToday(tomorrow.city, NOW + DAY_MS), 0);
  assert.equal(tomorrow.city.market?.sent, undefined);
});

test('a city saved before shipments opens: no `sent` means nothing sent', () => {
  const old: CityState = { ...cityWith(5), market: { day: Math.floor(NOW / DAY_MS), given: 40 } };
  assert.equal(sentToday(old, NOW), 0);
  const result = loadShipment(old, balance, { food: 100 }, NOW);
  assert.ok(result.ok);
  assert.deepEqual(result.city.market, { day: Math.floor(NOW / DAY_MS), given: 40, sent: 100 });
});

test('the caravan carries what is left after the fee; at the castle it unloads or turns back with it', () => {
  const city = cityWith(10);
  const plan = planShipment(balance, { playerId: 1, from: { x: 10, y: 10 }, to: { x: 20, y: 10 }, targetLevel: 7, net: { food: 90 }, sent: 100, city, now: NOW });
  assert.deepEqual([plan.kind, plan.state, plan.loot, plan.capacity, plan.amount, plan.troops], ['ship', 'going', { food: 90 }, 100, 0, null]);
  assert.ok(plan.arriveAt > NOW);
  const march = { ...plan, id: 5 };
  const travel = plan.arriveAt - NOW;
  const delivered = arriveWithShipment(march, true);
  assert.deepEqual([delivered.state, delivered.loot, delivered.returnAt], ['returning', null, plan.arriveAt + travel]);
  const refused = arriveWithShipment(march, false);
  assert.deepEqual([refused.state, refused.loot], ['returning', { food: 90 }]);
});
