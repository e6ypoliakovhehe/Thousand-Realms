import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { fundShare, speedupPrice } from '../../shared/src/crystals.ts';
import { vipOfferPrice, vipPoints } from '../../shared/src/vip.ts';
import { AdminError, grantCrystals } from './admin.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';

const balance = loadBalance();
const MIN = 60_000;

/** Players 1..3 with grown, unshielded castles, plenty of resources and an army; 1 and 2 are allies. */
function world() {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 5_000_000 };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  for (let id = 1; id <= 3; id++) {
    store.createPlayerWithCity(id, `Игрок ${id}`, createCity(balance, clock.now), 300 + id * 12, 300 + (id % 2) * 10, clock.now);
    const { shieldUntil: _u, shieldNewbie: _n, ...open } = store.getCity(id)!.city;
    const patch: Partial<CityState> = {
      buildings: { castle: 6, embassy: 3, barracks: 3, hospital: 3, academy: 2, watchtower: 1 },
      resources: { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 },
      troops: { inf1: 200 },
    };
    store.saveCity(id, { ...open, ...patch }, clock.now);
  }
  assert.ok(game.alliance.create(1, 'Стража', 'СТ', true).ok);
  assert.ok(game.alliance.join(2, game.alliance.view(1).alliance!.id).ok);
  return { store, clock, game };
}

test('the ledger keeps every change; the balance never goes below zero and a payment is never credited twice', () => {
  const { store } = world();
  assert.equal(store.crystals(1), 0);
  assert.deepEqual(store.changeCrystals({ playerId: 1, delta: 500, reason: 'stars', ref: 'charge-1', at: 10 }), { ok: true, balance: 500 });
  assert.deepEqual(store.changeCrystals({ playerId: 1, delta: 500, reason: 'stars', ref: 'charge-1', at: 11 }), { ok: false, reason: 'duplicate' }, 'the same payment again');
  // The same reference for another reason, or for another player's spending, is another thing.
  assert.deepEqual(store.changeCrystals({ playerId: 1, delta: 5, reason: 'admin', ref: 'charge-1', at: 12 }), { ok: true, balance: 505 });
  assert.deepEqual(store.changeCrystals({ playerId: 1, delta: -600, reason: 'speedup', at: 13, toFund: 120 }), { ok: false, reason: 'not_enough' });
  assert.deepEqual(store.changeCrystals({ playerId: 1, delta: -100, reason: 'speedup', at: 14, toFund: 20 }), { ok: true, balance: 405 });
  assert.deepEqual(store.changeCrystals({ playerId: 99, delta: 100, reason: 'admin', at: 15 }), { ok: false, reason: 'no_player' });
  assert.throws(() => store.changeCrystals({ playerId: 1, delta: 0, reason: 'admin', at: 16 }));
  assert.throws(() => store.changeCrystals({ playerId: 1, delta: 1.5, reason: 'admin', at: 16 }));
  assert.throws(() => store.changeCrystals({ playerId: 1, delta: -10, reason: 'speedup', at: 16, toFund: 11 }), 'the fund gets no more than was spent');
  assert.equal(store.crystals(1), 405);
  assert.equal(store.crystalFund(), 20);
  assert.deepEqual(
    store.crystalLedger(1, 10).map((e) => [e.delta, e.balance, e.reason, e.ref, e.at]),
    [
      [-100, 405, 'speedup', null, 14],
      [5, 505, 'admin', 'charge-1', 12],
      [500, 500, 'stars', 'charge-1', 10],
    ],
  );
});

test('a speed-up takes the crystals, finishes the order and takes it off the alliance help list', () => {
  const { store, clock, game } = world();
  const started = game.upgrade(1, 'barracks');
  assert.ok(started.ok, JSON.stringify(started));
  // Early levels take seconds: this one is made to take two hours.
  const city = store.getCity(1)!.city;
  store.saveCity(1, { ...city, buildQueue: { ...city.buildQueue!, finishAt: clock.now + 120 * MIN } }, clock.now);
  assert.ok(game.alliance.askHelp(1, 'build').ok);
  assert.equal(game.alliance.view(2).alliance!.helps.length, 1);
  clock.now += 30_000;
  const order = store.getCity(1)!.city.buildQueue!;
  const price = speedupPrice(balance, order.finishAt - clock.now);

  assert.deepEqual(game.speedup(1, 'build', price), { ok: false, reason: 'not_enough_crystals' });
  assert.equal(store.getCity(1)!.city.buildQueue?.startedAt, order.startedAt, 'nothing changed');
  store.changeCrystals({ playerId: 1, delta: price - 1, reason: 'admin', at: clock.now });
  assert.deepEqual(game.speedup(1, 'build', price), { ok: false, reason: 'not_enough_crystals' });
  store.changeCrystals({ playerId: 1, delta: 1 + 50, reason: 'admin', at: clock.now });
  // The price the player agreed to is a ceiling: a request without one, or with a lower one, buys nothing.
  for (const bad of [undefined, -1, 1.5, '10', null]) assert.deepEqual(game.speedup(1, 'build', bad), { ok: false, reason: 'bad_price' });
  assert.deepEqual(game.speedup(1, 'build', price - 1), { ok: false, reason: 'price_changed' });
  assert.equal(store.crystals(1), price + 50);

  const fast = game.speedup(1, 'build', price + 1000);
  assert.ok(fast.ok, JSON.stringify(fast));
  assert.equal(fast.price, price);
  assert.equal(fast.view.crystals, 50);
  assert.equal(fast.view.city.buildings.barracks, 4);
  assert.equal(fast.view.city.buildQueue, null);
  assert.equal(store.getCity(1)!.city.buildings.barracks, 4);
  assert.equal(store.crystalFund(), fundShare(balance, price));
  assert.deepEqual(game.alliance.view(2).alliance!.helps, []);
  assert.equal(store.crystalLedger(1, 1)[0]?.reason, 'speedup');

  assert.deepEqual(game.speedup(1, 'build', 1000), { ok: false, reason: 'no_order' });
  assert.deepEqual(game.speedup(1, 'castle', 1000), { ok: false, reason: 'unknown_order' });
  assert.deepEqual(game.speedup(1, { toString: () => 'build' }, 1000), { ok: false, reason: 'unknown_order' });
  assert.equal(store.crystals(1), 50);
});

test('training and healing are sped up the same way', () => {
  const { store, clock, game } = world();
  store.changeCrystals({ playerId: 3, delta: 10_000, reason: 'admin', at: clock.now });
  assert.ok(game.train(3, 'inf1', 20).ok);
  const fast = game.speedup(3, 'barracks', 10_000);
  assert.ok(fast.ok);
  assert.equal(fast.view.city.troops?.inf1, 220);
  assert.equal(fast.view.city.training?.barracks, undefined);
  assert.equal(fast.view.crystals, 10_000 - fast.price);
});

test('a shield is sold only to a castle no army marches on and whose own army is not out to attack', () => {
  const { store, clock, game } = world();
  const offer = balance.crystals.shields[0]!;
  assert.deepEqual(game.buyShield(3, 0, offer.price), { ok: false, reason: 'not_enough_crystals' });
  store.changeCrystals({ playerId: 3, delta: offer.price * 3, reason: 'admin', at: clock.now });

  // Player 3 sends an army against player 1: he may not hide behind a shield while it marches...
  const at1 = game.getCity(1).position;
  assert.ok(game.sendAttack(3, at1.x, at1.y, { inf1: 10 }).ok);
  assert.deepEqual(game.buyShield(3, 0, offer.price), { ok: false, reason: 'army_out' });
  // ...and player 1 may not put one up in front of it.
  store.changeCrystals({ playerId: 1, delta: offer.price, reason: 'admin', at: clock.now });
  assert.deepEqual(game.buyShield(1, 0, offer.price), { ok: false, reason: 'under_attack' });
  assert.equal(store.crystals(1), offer.price, 'nothing was taken');

  // Once the battle is over, both may: what is left of the army only comes home.
  const march = store.marchesOf(3)[0]!;
  clock.now = march.arriveAt + 1;
  game.processDue();
  assert.ok(store.marchesOf(3).every((m) => m.state === 'returning'));
  assert.deepEqual(game.buyShield(3, 0, undefined), { ok: false, reason: 'bad_price' });
  assert.deepEqual(game.buyShield(3, 0, offer.price - 1), { ok: false, reason: 'price_changed' });
  const bought = game.buyShield(3, 0, offer.price);
  assert.ok(bought.ok, JSON.stringify(bought));
  assert.equal(bought.view.crystals, offer.price * 2);
  assert.equal(bought.view.city.shieldUntil, clock.now + offer.hours * 3_600_000);
  assert.deepEqual(game.buyShield(3, 0, offer.price), { ok: false, reason: 'shield_longer' });
  assert.deepEqual(game.buyShield(3, 'x', offer.price), { ok: false, reason: 'bad_offer' });
  assert.deepEqual(game.buyShield(3, '0', offer.price), { ok: false, reason: 'bad_offer' });
  // The map knows: nobody may attack him now.
  const at3 = game.getCity(3).position;
  assert.deepEqual(game.sendAttack(2, at3.x, at3.y, { inf1: 10 }), { ok: false, reason: 'shielded' });
  assert.ok(game.buyShield(1, 0, offer.price).ok);
  assert.equal(store.crystals(1), 0);
});

test('a shield is not sold while the castle soldiers stand guard for an ally', () => {
  const { store, game } = world();
  const offer = balance.crystals.shields[0]!;
  store.changeCrystals({ playerId: 2, delta: offer.price, reason: 'admin', at: 1 });
  const at1 = game.getCity(1).position;
  const sent = game.sendReinforce(2, at1.x, at1.y, { inf1: 10 });
  assert.ok(sent.ok, JSON.stringify(sent));
  assert.deepEqual(game.buyShield(2, 0, offer.price), { ok: false, reason: 'army_out' });
  assert.equal(store.crystals(2), offer.price);
});

test('the owner gives and takes crystals with a reason; a deleted account keeps only its payments', () => {
  const { store, clock, game } = world();
  assert.equal(grantCrystals(store, 2, '+500', 'компенсация за сбой', clock.now), 500);
  assert.equal(grantCrystals(store, 2, '-100', 'ошибка', clock.now), 400);
  assert.equal(grantCrystals(store, 2, '50', 'тест', clock.now), 450);
  assert.equal(store.crystalLedger(2, 1)[0]?.note, 'тест');
  for (const bad of [undefined, '', '0', '+', '1e3', '1.5', '100001', '-100001', 'много']) {
    assert.throws(() => grantCrystals(store, 2, bad, 'x', clock.now), AdminError, String(bad));
  }
  assert.throws(() => grantCrystals(store, 2, '+5', '  ', clock.now), AdminError);
  assert.throws(() => grantCrystals(store, 2, '-451', 'x', clock.now), /только 450/);
  assert.throws(() => grantCrystals(store, 77, '+5', 'x', clock.now), /нет/);
  assert.equal(store.crystals(2), 450);
  assert.ok(store.changeCrystals({ playerId: 2, delta: 100, reason: 'stars', ref: 'charge-9', at: clock.now }).ok);

  assert.ok(game.alliance.leave(2).ok);
  assert.deepEqual(game.deleteAccount(2), { ok: true });
  // What was paid is kept for refunds and the books; everything else about the player goes.
  assert.deepEqual(store.crystalLedger(2, 10).map((e) => [e.reason, e.ref]), [['stars', 'charge-9']]);
  game.ensurePlayer(2, 'Игрок 2');
  assert.equal(game.getCity(2).crystals, 0);
});

test('VIP points are bought for crystals, other spending brings none; with VIP a build near its end is finished for free (Р-118)', () => {
  const { store, clock, game } = world();
  store.changeCrystals({ playerId: 3, delta: 10_000, reason: 'admin', at: clock.now });
  assert.ok(game.train(3, 'inf1', 20).ok);
  assert.ok(game.speedup(3, 'barracks', 10_000).ok);
  assert.ok(game.buyShield(3, 0, balance.crystals.shields[0]!.price).ok);
  assert.equal(vipPoints(store.getCity(3)!.city), 0, 'speedups and shields bring no VIP points');

  const points = balance.vip.offers[1]!;
  const price = vipOfferPrice(balance, points);
  assert.deepEqual(game.buyVip(3, 1, price - 1), { ok: false, reason: 'price_changed' });
  assert.deepEqual(game.buyVip(3, 99, price), { ok: false, reason: 'bad_offer' });
  assert.deepEqual(game.buyVip(3, 1, 'много'), { ok: false, reason: 'bad_price' });
  const crystals = store.crystals(3);
  const fund = store.crystalFund();
  const bought = game.buyVip(3, 1, price);
  assert.ok(bought.ok);
  assert.equal(bought.price, price);
  assert.equal(vipPoints(store.getCity(3)!.city), points);
  assert.equal(store.crystals(3), crystals - price);
  assert.equal(store.crystalFund(), fund + fundShare(balance, price), 'VIP feeds the reward fund like any purchase');
  assert.equal(store.crystalLedger(3, 1)[0]!.reason, 'vip');
  store.changeCrystals({ playerId: 3, delta: -store.crystals(3), reason: 'admin', at: clock.now });
  assert.deepEqual(game.buyVip(3, 0, vipOfferPrice(balance, balance.vip.offers[0]!)), { ok: false, reason: 'not_enough_crystals' });
  assert.equal(vipPoints(store.getCity(3)!.city), points);
  store.changeCrystals({ playerId: 3, delta: 10_000, reason: 'admin', at: clock.now });

  // VIP 1: a build with a few minutes left costs nothing and brings no points.
  const city = store.getCity(3)!.city;
  store.saveCity(3, { ...city, vipPoints: balance.vip.levels[0]!.points }, clock.now);
  assert.ok(game.upgrade(3, 'barracks').ok);
  const order = store.getCity(3)!.city;
  const free = balance.vip.levels[0]!.freeSpeedupMin * MIN;
  store.saveCity(3, { ...order, buildQueue: { ...order.buildQueue!, finishAt: clock.now + free } }, clock.now);
  const left = store.crystals(3);
  const done = game.speedup(3, 'build', 0);
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal(done.price, 0);
  assert.equal(store.crystals(3), left);
  assert.equal(done.view.city.buildings.barracks, 4);
  assert.equal(vipPoints(done.view.city), balance.vip.levels[0]!.points);
});
