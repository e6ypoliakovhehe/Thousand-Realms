import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { validateBalance } from './balance/validate.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { withLang } from './i18n.ts';
import { identityBlock, identityName, nextIdentityAt, takeIdentity } from './identity.ts';
import { itemCount } from './items.ts';
import { createRng } from './rng.ts';
import { buyFixed, fixedLots } from './secretShop.ts';

const balance = loadBalance();
const DAY = 86_400_000;
const NOW = 1000 * DAY;
const ITEM = 'identity_change';

function city(items: Record<string, number> = { [ITEM]: 1 }, shop = 1): CityState {
  const base = createCity(balance, 0);
  return { ...base, buildings: { ...base.buildings, castle: 7, secretShop: shop }, items, resourcesAt: NOW };
}

test('the change of identity is sold in the secret shop only, always, for 2 000 crystals', () => {
  assert.deepEqual(fixedLots(city(), balance), [{ offer: ITEM, items: { [ITEM]: 1 }, price: 2000 }]);
  assert.deepEqual(fixedLots(city({}, 0), balance), []);
  for (const offer of Object.values(balance.secretShop.offers)) assert.ok(!('items' in offer) || !(ITEM in offer.items));
  for (const lot of Object.values(balance.alliance.shop)) assert.notEqual(lot.item, ITEM);
  const reward = structuredClone(balance) as any;
  reward.daily.chests[0].items = { [ITEM]: 1 };
  assert.throws(() => validateBalance(reward), /not a reward/);
  const discounted = structuredClone(balance) as any;
  discounted.secretShop.offers.speed_any_1h.items = { [ITEM]: 1 };
  assert.throws(() => validateBalance(discounted), /fixed lot/);
});

test('buying it puts one in the inventory every time, at the price agreed', () => {
  const first = buyFixed(city({}), balance, ITEM, 2000, NOW);
  assert.ok(first.ok);
  assert.equal(first.crystals, 2000);
  assert.equal(itemCount(first.city, ITEM), 1);
  const second = buyFixed(first.city, balance, ITEM, 2000, NOW);
  assert.ok(second.ok);
  assert.equal(itemCount(second.city, ITEM), 2);
  assert.deepEqual(buyFixed(city({}), balance, ITEM, 1999, NOW), { ok: false, reason: 'price_changed' });
  assert.deepEqual(buyFixed(city({}), balance, 'speed_any_1h', 9999, NOW), { ok: false, reason: 'bad_lot' });
  assert.deepEqual(buyFixed(city({}, 0), balance, ITEM, 2000, NOW), { ok: false, reason: 'no_shop' });
});

test('using it takes the item and starts the cooldown of 30 days', () => {
  assert.equal(identityBlock(city({}), balance, ITEM, NOW), 'no_item');
  assert.equal(identityBlock(city({ speed_any_1m: 1 }), balance, 'speed_any_1m', NOW), 'no_item');
  const used = takeIdentity(city({ [ITEM]: 2 }), balance, ITEM, NOW);
  assert.ok(used.ok);
  assert.equal(itemCount(used.city, ITEM), 1);
  assert.equal(used.city.identityChangedAt, NOW);
  assert.equal(nextIdentityAt(used.city, balance), NOW + 30 * DAY);
  assert.equal(identityBlock(used.city, balance, ITEM, NOW + 30 * DAY - 1), 'cooldown');
  assert.equal(identityBlock(used.city, balance, ITEM, NOW + 30 * DAY), null);
  const last = takeIdentity(city(), balance, ITEM, NOW);
  assert.ok(last.ok);
  assert.equal(ITEM in (last.city.items ?? {}), false);
});

test('the new name is a wanderer with a number, in the player\'s language', () => {
  const ru = withLang('ru', () => identityName(createRng(1)));
  const en = withLang('en', () => identityName(createRng(1)));
  assert.match(ru, /^[А-ЯЁ][а-яё]+ \d{4,5}$/);
  assert.match(en, /^[A-Z][a-z-]+ \d{4,5}$/);
  assert.equal(ru.split(' ')[1], en.split(' ')[1]);
});
