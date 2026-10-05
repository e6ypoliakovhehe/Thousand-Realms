import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { advance, createCity } from './city.ts';
import type { CityState } from './city.ts';
import { buyShield, fundShare, isSpeedupTarget, speedUp, speedupPrice } from './crystals.ts';
import { isShielded } from './siege.ts';

const balance = loadBalance();
const MIN = 60_000;
const NOW = 10_000_000;

function busyCity(): CityState {
  const city = createCity(balance, 0);
  return {
    ...city,
    buildings: { ...city.buildings, castle: 3, barracks: 1, hospital: 1 },
    buildQueue: { building: 'castle', toLevel: 4, startedAt: NOW - MIN, finishAt: NOW + 90 * MIN },
    researchQueue: { research: 'farming', toLevel: 1, startedAt: NOW - MIN, finishAt: NOW + 30 * 1000 },
    training: { barracks: { troop: 'inf1', count: 10, startedAt: NOW - MIN, finishAt: NOW + 5 * MIN } },
    healing: { troops: { inf1: 4 }, startedAt: NOW - MIN, finishAt: NOW + 2 * MIN },
    troops: { inf1: 1 },
  };
}

test('a speed-up costs the started minutes left, and never less than the minimum', () => {
  const { speedupPerMinute, speedupMin } = balance.crystals;
  assert.equal(speedupPrice(balance, 0), 0);
  assert.equal(speedupPrice(balance, -5), 0);
  assert.equal(speedupPrice(balance, 1), Math.max(speedupMin, Math.ceil(speedupPerMinute)));
  assert.equal(speedupPrice(balance, 90 * MIN), Math.max(speedupMin, Math.ceil(90 * speedupPerMinute)));
  assert.equal(speedupPrice(balance, 90 * MIN + 1), Math.max(speedupMin, Math.ceil(91 * speedupPerMinute)));
});

test('a speed-up finishes exactly the order asked for, and the city goes on from now', () => {
  const city = advance(busyCity(), balance, NOW);
  const built = speedUp(city, balance, 'build', NOW);
  assert.ok(built.ok);
  assert.equal(built.price, speedupPrice(balance, 90 * MIN));
  assert.equal(built.startedAt, NOW - MIN);
  assert.equal(built.city.buildQueue, null);
  assert.equal(built.city.buildings.castle, 4);
  // The other orders run on as they were.
  assert.deepEqual(built.city.researchQueue, city.researchQueue);
  assert.deepEqual(built.city.training, city.training);

  const trained = speedUp(city, balance, 'barracks', NOW);
  assert.ok(trained.ok);
  assert.equal(trained.city.troops?.inf1, 11);
  assert.equal(trained.city.training?.barracks, undefined);

  const healed = speedUp(city, balance, 'heal', NOW);
  assert.ok(healed.ok);
  assert.equal(healed.city.troops?.inf1, 5);
  assert.equal(healed.city.healing, null);

  const researched = speedUp(city, balance, 'research', NOW);
  assert.ok(researched.ok);
  assert.equal(researched.city.research?.farming, 1);
  assert.equal(researched.price, balance.crystals.speedupMin);

  // Nothing runs in the range, and nothing runs after the research is done.
  assert.deepEqual(speedUp(city, balance, 'range', NOW), { ok: false, reason: 'no_order' });
  assert.deepEqual(speedUp(researched.city, balance, 'research', NOW), { ok: false, reason: 'no_order' });
  // The input is never changed.
  assert.deepEqual(city, advance(busyCity(), balance, NOW));
});

test('only the known orders can be sped up', () => {
  for (const target of ['build', 'research', 'heal', 'barracks', 'range', 'stable']) assert.ok(isSpeedupTarget(target));
  for (const target of ['castle', 'siegeWorkshop', '', 1, null, undefined, 'toString']) assert.ok(!isSpeedupTarget(target));
});

test('a bought shield replaces a shorter one, outlives the newcomer rules, and is never sold shorter than what stands', () => {
  const offers = balance.crystals.shields;
  const fresh = createCity(balance, NOW);
  assert.ok(fresh.shieldNewbie, 'a new castle has the newcomer shield');
  // The newcomer's shield lasts longer than the shortest offer.
  assert.deepEqual(buyShield(fresh, balance, 0, NOW), { ok: false, reason: 'shield_longer' });

  // A grown castle has lost the newcomer's shield: any offer is welcome.
  const grown: CityState = { ...fresh, buildings: { ...fresh.buildings, castle: balance.pvp.newbieShieldMaxCastle } };
  assert.ok(!isShielded(grown, balance, NOW));
  const bought = buyShield(grown, balance, 0, NOW);
  assert.ok(bought.ok);
  assert.equal(bought.price, offers[0]!.price);
  assert.equal(bought.until, NOW + offers[0]!.hours * 3_600_000);
  assert.equal(bought.city.shieldNewbie, undefined);
  assert.ok(isShielded(bought.city, balance, NOW + offers[0]!.hours * 3_600_000 - 1));
  assert.ok(!isShielded(bought.city, balance, NOW + offers[0]!.hours * 3_600_000));

  // A longer one replaces it; the same one again is refused.
  assert.deepEqual(buyShield(bought.city, balance, 0, NOW), { ok: false, reason: 'shield_longer' });
  const longer = buyShield(bought.city, balance, offers.length - 1, NOW + 1);
  assert.ok(longer.ok);
  assert.equal(longer.until, NOW + 1 + offers.at(-1)!.hours * 3_600_000);

  for (const offer of [-1, offers.length, 0.5, NaN]) assert.deepEqual(buyShield(grown, balance, offer, NOW), { ok: false, reason: 'bad_offer' });
});

test('a share of what is spent goes to the fund, rounded down', () => {
  const pct = balance.crystals.fundSharePct;
  assert.equal(fundShare(balance, 100), Math.floor(pct));
  assert.equal(fundShare(balance, 1), Math.floor(pct / 100));
  assert.equal(fundShare(balance, 0), 0);
});
