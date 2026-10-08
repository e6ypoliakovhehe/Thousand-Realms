import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from './city.ts';
import { GIFT_LIMITS, cleanGift, takeGift } from './gifts.ts';
import { loadBalance } from '../../server/src/loadBalance.ts';

const balance = loadBalance();

test('a gift keeps only what the game knows, in sane positive amounts, in a fixed order', () => {
  assert.deepEqual(cleanGift(balance, { crystals: 50, items: { speed_any_1h: 2 }, resources: { wood: 5, food: 10 }, troops: { inf1: 3 } }), {
    resources: { food: 10, wood: 5 },
    items: { speed_any_1h: 2 },
    troops: { inf1: 3 },
    crystals: 50,
  });
  assert.equal(JSON.stringify(cleanGift(balance, { resources: { wood: 5, food: 10 } })), '{"resources":{"food":10,"wood":5}}');
  for (const bad of [
    null,
    [],
    {},
    { resources: {} },
    { resources: { food: 0 } },
    { resources: { food: -5 } },
    { resources: { food: 1.5 } },
    { resources: { food: '10' } },
    { resources: { mana: 10 } },
    { items: { no_such_item: 1 } },
    { troops: { dragon: 1 } },
    { crystals: GIFT_LIMITS.crystals + 1 },
    { resources: { food: GIFT_LIMITS.resource + 1 } },
    { heroes: { knight: 1 } },
    { resources: [10] },
  ]) {
    assert.equal(cleanGift(balance, bad), null, JSON.stringify(bad));
  }
});

test('taking a gift adds resources above the storage cap, soldiers at home and items; the city given stays as it was', () => {
  const city = createCity(balance, 0);
  const before = JSON.stringify(city);
  const taken = takeGift(city, { resources: { gold: 1e7 }, troops: { inf1: 4 }, items: { speed_any_1h: 2 }, crystals: 100 });
  assert.equal(taken.resources.gold, city.resources.gold + 1e7);
  assert.equal(taken.resources.food, city.resources.food);
  assert.equal(taken.troops?.inf1, (city.troops?.inf1 ?? 0) + 4);
  assert.equal(taken.items?.speed_any_1h, (city.items?.speed_any_1h ?? 0) + 2);
  assert.equal(JSON.stringify(city), before);
});
