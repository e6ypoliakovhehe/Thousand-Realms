import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { buildSpeedBonus, caravanCapacityBonus, marchSpeedBonus, productionBonus } from './bonus.ts';
import { createCity } from './city.ts';
import { orderSpeedupPrice, speedUp, speedupPrice } from './crystals.ts';
import { claimLogin } from './daily.ts';
import { addVipPoints, buyVipPoints, vipFreeSpeedupMs, vipLevel, vipOfferPrice, vipPoints, vipPointsForCrystals, vipPointsToNext } from './vip.ts';
import { armyMarchSlots } from './troops.ts';

const balance = loadBalance();
const MIN = 60_000;
const levels = balance.vip.levels;

test('ten VIP levels, each asking more points and never giving less than the one below', () => {
  assert.equal(levels.length, 10);
  for (let i = 1; i < levels.length; i++) {
    assert.ok(levels[i]!.points > levels[i - 1]!.points);
    for (const key of ['productionPct', 'buildSpeedPct', 'marchSpeedPct', 'caravanCapacityPct', 'freeSpeedupMin', 'power'] as const) {
      assert.ok(levels[i]![key] >= levels[i - 1]![key], `VIP ${i + 1} ${key}`);
    }
  }
});

test('the level follows the points; a city saved before VIP has none', () => {
  const city = createCity(balance, 0);
  assert.equal(vipPoints(city), 0);
  assert.equal(vipLevel(city, balance), 0);
  assert.equal(vipPointsToNext(city, balance), levels[0]!.points);
  assert.equal(vipLevel(addVipPoints(city, levels[0]!.points - 1), balance), 0);
  assert.equal(vipLevel(addVipPoints(city, levels[0]!.points), balance), 1);
  const fifth = addVipPoints(city, levels[4]!.points + 1);
  assert.equal(vipLevel(fifth, balance), 5);
  assert.equal(vipPointsToNext(fifth, balance), levels[5]!.points - levels[4]!.points - 1);
  const top = addVipPoints(city, levels[9]!.points * 3);
  assert.equal(vipLevel(top, balance), 10);
  assert.equal(vipPointsToNext(top, balance), null);
  // Nothing takes points away, and nonsense adds nothing.
  for (const bad of [-50, 0, NaN, Infinity, 0.5]) assert.equal(addVipPoints(fifth, bad), fifth);
  assert.equal(vipPoints({ ...city, vipPoints: -3 }), 0);
  assert.equal(vipPoints({ ...city, vipPoints: 'x' as unknown as number }), 0);
});

test('VIP bonuses are bonuses of the city: they add to research and replace each other by level', () => {
  const city = { ...createCity(balance, 0), research: { farming: 1 } };
  const vip3 = addVipPoints(city, levels[2]!.points);
  const row = levels[2]!;
  const farming = balance.research.farming.levels[0]!.bonusPct;
  assert.equal(productionBonus(city, balance, 'food'), farming / 100);
  assert.equal(productionBonus(vip3, balance, 'food'), (farming + row.productionPct) / 100);
  assert.equal(productionBonus(vip3, balance, 'gold'), row.productionPct / 100);
  assert.equal(buildSpeedBonus(vip3, balance), row.buildSpeedPct / 100);
  assert.equal(marchSpeedBonus(vip3, balance), row.marchSpeedPct / 100);
  assert.equal(caravanCapacityBonus(vip3, balance), row.caravanCapacityPct / 100);
});

test('VIP finishes a build or research near its end for free, never training or healing', () => {
  const NOW = 10_000_000;
  const free = levels[0]!.freeSpeedupMin * MIN;
  const base = {
    ...createCity(balance, 0),
    buildings: { castle: 3, barracks: 1, hospital: 1 },
    buildQueue: { building: 'castle' as const, toLevel: 4, startedAt: NOW - MIN, finishAt: NOW + free },
    training: { barracks: { troop: 'inf1' as const, count: 10, startedAt: NOW - MIN, finishAt: NOW + free } },
  };
  assert.equal(vipFreeSpeedupMs(base, balance), 0);
  assert.equal(orderSpeedupPrice(base, balance, 'build', free), speedupPrice(balance, free));
  const vip = addVipPoints(base, levels[0]!.points);
  assert.equal(vipFreeSpeedupMs(vip, balance), free);
  assert.equal(orderSpeedupPrice(vip, balance, 'build', free), 0);
  assert.equal(orderSpeedupPrice(vip, balance, 'research', free), 0);
  assert.equal(orderSpeedupPrice(vip, balance, 'build', free + 1), speedupPrice(balance, free + 1));
  assert.equal(orderSpeedupPrice(vip, balance, 'barracks', free), speedupPrice(balance, free), 'crystals never buy soldiers');
  assert.equal(orderSpeedupPrice(vip, balance, 'heal', free), speedupPrice(balance, free));
  const built = speedUp(vip, balance, 'build', NOW);
  assert.ok(built.ok);
  assert.equal(built.price, 0);
  assert.equal(built.city.buildings.castle, 4);
});

test('the shop sells VIP points by its offers, for crystals (Р-118)', () => {
  const city = createCity(balance, 0);
  const result = buyVipPoints(city, balance, 0);
  assert.ok(result.ok);
  assert.equal(result.points, balance.vip.offers[0]);
  assert.equal(result.price, vipOfferPrice(balance, result.points));
  assert.equal(vipPoints(result.city), result.points);
  assert.equal(vipPoints(city), 0, 'the input is not changed');
  assert.equal(balance.vip.levels[0]!.points, 500, 'VIP 1 costs 500 crystals (the owner, 6 October 2026)');
  assert.equal(vipOfferPrice(balance, balance.vip.levels.at(-1)!.points), 100_000, 'the whole road to VIP 10 costs 100 000 crystals');
  const top = addVipPoints(city, balance.vip.levels.at(-1)!.points);
  assert.deepEqual(buyVipPoints(top, balance, 0), { ok: false, reason: 'top_level' }, 'at the top level points buy nothing');
  for (const bad of [-1, balance.vip.offers.length, 0.5, NaN]) assert.deepEqual(buyVipPoints(city, balance, bad), { ok: false, reason: 'bad_offer' });
});

test('VIP points come only from crystals: the login reward brings none (Р-120)', () => {
  assert.equal(vipPointsForCrystals(balance, 250), 250 * balance.vip.pointsPerCrystal);
  assert.equal(vipPointsForCrystals(balance, 0), 0);
  let city = createCity(balance, 0);
  for (let day = 0; day < balance.login.hoursByDay.length; day++) {
    const result = claimLogin(city, balance, 100 + day);
    assert.ok(result.ok);
    city = result.city;
  }
  assert.equal(vipPoints(city), 0);
  assert.equal(claimLogin(city, balance, 100 + balance.login.hoursByDay.length - 1).ok, false);
});

test('VIP 1 lets one more army out at once, on top of what the castle allows (Р-123)', () => {
  const city = createCity(balance, 0);
  const castle10 = { ...city, buildings: { ...city.buildings, castle: 10 } };
  const base = balance.army.marchSlotsByCastleLevel;
  assert.equal(armyMarchSlots(balance, city), base[0]);
  assert.equal(armyMarchSlots(balance, castle10), base[9]);
  assert.ok(base[9]! > base[8]!, 'castle 10 adds a march');
  const vip1 = addVipPoints(castle10, balance.vip.levels[0]!.points);
  assert.equal(armyMarchSlots(balance, vip1), base[9]! + 1);
  assert.equal(armyMarchSlots(balance, addVipPoints(city, balance.vip.levels[2]!.points)), base[0]! + 1, 'VIP 3: still one');
  assert.equal(armyMarchSlots(balance, addVipPoints(city, balance.vip.levels[3]!.points)), base[0]! + 2, 'VIP 4: a second one (Р-124)');
  assert.equal(armyMarchSlots(balance, addVipPoints(city, balance.vip.levels.at(-1)!.points)), base[0]! + 2, 'and no more above');
});
