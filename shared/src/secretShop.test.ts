import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { validateBalance } from './balance/validate.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { itemCount, packsWorth } from './items.ts';
import { buyLot, currentShop, nextRefreshAt, openShop, refreshPrice, refreshShop, rollLots, shopSlots, shopWindow } from './secretShop.ts';
import type { ShopLot, ShopSeed } from './secretShop.ts';

const balance = loadBalance();
const HOUR = 3_600_000;
const NOW = 1000 * 24 * HOUR + 3 * HOUR;
const seed: ShopSeed = (window, refreshes) => window * 31 + refreshes * 7 + 1;

function cityWith(shop: number, castle = 12, resources = { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 }): CityState {
  const city = createCity(balance, 0);
  return { ...city, buildings: { ...city.buildings, castle, secretShop: shop }, resources, resourcesAt: NOW };
}

test('the table passes its own checks, and no crystal lot sells resources or crystals', () => {
  validateBalance(structuredClone(balance));
  const broken = structuredClone(balance) as any;
  broken.secretShop.offers.speed_any_1h.items = { pack_food_100: 1 };
  assert.throws(() => validateBalance(broken), /crystals buy neither/);
  const own = structuredClone(balance) as any;
  own.secretShop.offers.food.pay = ['food'];
  assert.throws(() => validateBalance(own), /own resource/);
});

test('no shop, no assortment; a higher shop holds more lots', () => {
  assert.equal(shopSlots(cityWith(0), balance), 0);
  assert.equal(currentShop(cityWith(0), balance, NOW, seed), null);
  assert.equal(openShop(cityWith(0), balance, NOW, seed).ok, false);
  assert.ok(shopSlots(cityWith(1), balance) < shopSlots(cityWith(30), balance));
  assert.equal(rollLots(cityWith(30, 30), balance, 5).length, shopSlots(cityWith(30), balance));
});

test('half the shelf is bundles paid in resources, the rest items for crystals, all below their worth', () => {
  for (let s = 1; s <= 50; s++) {
    const city = cityWith(10, 7 + (s % 24));
    const lots = rollLots(city, balance, s);
    const slots = shopSlots(city, balance);
    assert.equal(lots.length, slots);
    const bundles = lots.filter((l) => l.pay !== 'crystals');
    assert.equal(bundles.length, Math.ceil(slots / 2));
    assert.equal(new Set(lots.map((l) => l.offer)).size, lots.length, 'no offer twice');
    for (const lot of lots) {
      assert.ok(lot.price < lot.fullPrice && lot.price >= 1);
      assert.ok(Object.keys(lot.items).length > 0);
      if (lot.pay === 'crystals') {
        for (const id of Object.keys(lot.items)) assert.ok(!('resource' in balance.items[id]!) && !('crystals' in balance.items[id]!));
      } else {
        // A bundle is never paid in a resource it holds, nor in one the castle has not opened.
        assert.equal(packsWorth(balance, lot.items)[lot.pay], undefined);
        assert.ok(balance.resources[lot.pay].unlockCastleLevel <= 7 + (s % 24));
      }
    }
  }
});

test('the same seed rolls the same shelf; another window another', () => {
  const city = cityWith(10);
  assert.deepEqual(rollLots(city, balance, 9), rollLots(city, balance, 9));
  const a = currentShop(city, balance, NOW, seed)!.shop;
  const b = currentShop(city, balance, NOW + 8 * HOUR, seed)!.shop;
  assert.notEqual(a.window, b.window);
  assert.notDeepEqual(a.lots, b.lots);
});

test('the assortment lasts its window, then comes anew on its own; windows start at midnight UTC', () => {
  assert.equal(nextRefreshAt(balance, NOW), 1000 * 24 * HOUR + 8 * HOUR);
  const opened = openShop(cityWith(10), balance, NOW, seed);
  assert.ok(opened.ok);
  const kept = currentShop(opened.city, balance, NOW + HOUR, seed)!;
  assert.equal(kept.rolled, false);
  assert.deepEqual(kept.shop, opened.shop);
  // A castle that grew does not change the prices already on the shelf.
  const grown = { ...opened.city, buildings: { ...opened.city.buildings, castle: 25 } };
  assert.deepEqual(currentShop(grown, balance, NOW + HOUR, seed)!.shop, opened.shop);
  const next = currentShop(opened.city, balance, nextRefreshAt(balance, NOW), seed)!;
  assert.equal(next.rolled, true);
  assert.equal(next.shop.window, shopWindow(balance, NOW) + 1);
});

test('a bundle costs its resource, gives its packs, and sells once', () => {
  const opened = openShop(cityWith(10), balance, NOW, seed);
  assert.ok(opened.ok);
  const i = opened.shop.lots.findIndex((l) => l.pay !== 'crystals');
  const lot = opened.shop.lots[i]!;
  const pay = lot.pay as 'food';
  const bought = buyLot(opened.city, balance, opened.city.secretShop!, i, lot.offer, lot.price, NOW, seed);
  assert.ok(bought.ok);
  assert.equal(bought.crystals, 0);
  assert.equal(bought.city.resources[pay], opened.city.resources[pay] - lot.price);
  for (const [id, count] of Object.entries(lot.items)) assert.equal(itemCount(bought.city, id), count);
  assert.equal(bought.city.secretShop!.lots[i]!.bought, true);
  const again = buyLot(bought.city, balance, bought.city.secretShop!, i, lot.offer, lot.price, NOW, seed);
  assert.deepEqual(again, { ok: false, reason: 'sold' });
});

test('a crystal lot leaves the crystals to the caller; odd requests are refused', () => {
  const opened = openShop(cityWith(10), balance, NOW, seed);
  assert.ok(opened.ok);
  const i = opened.shop.lots.findIndex((l) => l.pay === 'crystals');
  const lot = opened.shop.lots[i]!;
  const bought = buyLot(opened.city, balance, opened.city.secretShop!, i, lot.offer, lot.price, NOW, seed);
  assert.ok(bought.ok);
  assert.equal(bought.crystals, lot.price);
  assert.deepEqual(bought.city.resources, opened.city.resources);
  const refuse = (index: unknown, offer: unknown, price: unknown): string => {
    const r = buyLot(opened.city, balance, opened.city.secretShop!, index, offer, price, NOW, seed);
    return r.ok ? 'ok' : r.reason;
  };
  assert.equal(refuse(99, lot.offer, lot.price), 'bad_lot');
  assert.equal(refuse('0', lot.offer, lot.price), 'bad_lot');
  assert.equal(refuse(i, 'other', lot.price), 'bad_lot');
  assert.equal(refuse(i, lot.offer, lot.price - 1), 'price_changed');
  assert.equal(refuse(i, lot.offer, '9999'), 'price_changed');
  // A shelf that changed since the player saw it: a new window came at the boundary.
  const stale = buyLot(opened.city, balance, { window: opened.shop.window - 1, refreshes: 0 }, i, lot.offer, lot.price, NOW, seed);
  assert.deepEqual(stale, { ok: false, reason: 'refreshed' });
  assert.equal(buyLot(opened.city, balance, { window: String(opened.shop.window), refreshes: 0 }, i, lot.offer, lot.price, NOW, seed).ok, false);
  const poor = cityWith(10, 12, { food: 0, wood: 0, stone: 0, gold: 0 });
  const shelf = openShop(poor, balance, NOW, seed);
  assert.ok(shelf.ok);
  const j = shelf.shop.lots.findIndex((l) => l.pay !== 'crystals');
  const r = buyLot(shelf.city, balance, shelf.city.secretShop!, j, shelf.shop.lots[j]!.offer, 1e9, NOW, seed);
  assert.equal(r.ok ? 'ok' : r.reason, 'resources');
});

test('an early refresh costs more each time, rolls a new shelf, and runs out', () => {
  let city = openShop(cityWith(10), balance, NOW, seed);
  assert.ok(city.ok);
  let current = city.city;
  const prices = balance.secretShop.refreshCrystals;
  for (let n = 0; n < prices.length; n++) {
    assert.equal(refreshPrice(balance, n), prices[n]);
    assert.equal(refreshShop(current, balance, current.secretShop!, prices[n]! - 1, NOW, seed).ok, false);
    const r = refreshShop(current, balance, current.secretShop!, prices[n]!, NOW, seed);
    assert.ok(r.ok);
    assert.equal(r.price, prices[n]);
    const bundles = (lots: ShopLot[]): unknown => lots.filter((l) => l.pay !== 'crystals');
    assert.deepEqual(bundles(r.city.secretShop!.lots), bundles(current.secretShop!.lots), 'crystals buy no new bundles');
    assert.notDeepEqual(r.city.secretShop!.lots, current.secretShop!.lots);
    assert.equal(r.city.secretShop!.lots.length, current.secretShop!.lots.length);
    // A purchase or a refresh from the shelf before this one is refused.
    assert.deepEqual(refreshShop(r.city, balance, current.secretShop!, 1e9, NOW, seed), { ok: false, reason: 'refreshed' });
    assert.equal(r.city.secretShop!.refreshes, n + 1);
    current = r.city;
  }
  const done = refreshShop(current, balance, current.secretShop!, 1e9, NOW, seed);
  assert.deepEqual(done, { ok: false, reason: 'no_refresh' });
  // The next window starts with no refreshes bought.
  const later = openShop(current, balance, nextRefreshAt(balance, NOW), seed);
  assert.ok(later.ok);
  assert.equal(later.shop.refreshes, 0);
});

test('a city saved before the shop opens', () => {
  const old = cityWith(3);
  delete old.secretShop;
  assert.ok(openShop(old, balance, NOW, seed).ok);
});
