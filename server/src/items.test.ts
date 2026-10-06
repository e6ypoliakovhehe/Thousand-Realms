import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';

const balance = loadBalance();
const MIN = 60_000;

/** Players 1 and 2, allies, with grown castles and some items. */
function world() {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 5_000_000 };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  for (let id = 1; id <= 2; id++) {
    store.createPlayerWithCity(id, `Игрок ${id}`, createCity(balance, clock.now), 300 + id * 12, 300, clock.now);
    const city = store.getCity(id)!.city;
    const patch: Partial<CityState> = {
      buildings: { castle: 6, embassy: 3, barracks: 3, academy: 2 },
      resources: { food: 1e5, wood: 1e5, stone: 1e5, gold: 1e5 },
      items: { speed_build_1h: 1, speed_any_5m: 2, speed_research_1h: 1, pack_food_1000: 3 },
    };
    store.saveCity(id, { ...city, ...patch }, clock.now);
  }
  assert.ok(game.alliance.create(1, 'Стража', 'СТ', true).ok);
  assert.ok(game.alliance.join(2, game.alliance.view(1).alliance!.id).ok);
  return { store, clock, game };
}

test('speedups shorten the build; the one that finishes it takes it off the alliance help list', () => {
  const { store, clock, game } = world();
  assert.ok(game.upgrade(1, 'barracks').ok);
  const city = store.getCity(1)!.city;
  store.saveCity(1, { ...city, buildQueue: { ...city.buildQueue!, finishAt: clock.now + 64 * MIN } }, clock.now);
  assert.ok(game.alliance.askHelp(1, 'build').ok);

  const first = game.useSpeedups(1, 'build', [{ item: 'speed_build_1h', count: 1 }]);
  assert.ok(first.ok, JSON.stringify(first));
  assert.equal(first.view.city.buildQueue?.finishAt, clock.now + 4 * MIN);
  assert.equal(first.view.city.items?.speed_build_1h, undefined);
  assert.equal(game.alliance.view(2).alliance!.helps.length, 1, 'the order still runs: allies may still help');

  const second = game.useSpeedups(1, 'build', [{ item: 'speed_any_5m', count: 1 }]);
  assert.ok(second.ok);
  assert.equal(second.view.city.buildQueue, null);
  assert.equal(second.view.city.buildings.barracks, 4);
  assert.equal(second.view.city.items?.speed_any_5m, 1);
  assert.equal(game.alliance.view(2).alliance!.helps.length, 0);
  assert.equal(store.getCity(1)!.city.items?.speed_any_5m, 1, 'saved');
  store.close();
});

test('speedups are refused for a wrong or missing order, an unknown target and items the player lacks', () => {
  const { game } = world();
  assert.deepEqual(game.useSpeedups(1, 'build', [{ item: 'speed_any_5m', count: 1 }]), { ok: false, reason: 'no_order' });
  assert.deepEqual(game.useSpeedups(1, 'castle', [{ item: 'speed_any_5m', count: 1 }]), { ok: false, reason: 'unknown_order' });
  assert.ok(game.upgrade(1, 'barracks').ok);
  assert.deepEqual(game.useSpeedups(1, 'build', [{ item: 'speed_research_1h', count: 1 }]), { ok: false, reason: 'wrong_order' });
  assert.deepEqual(game.useSpeedups(1, 'build', [{ item: 'speed_any_5m', count: 3 }]), { ok: false, reason: 'no_item' });
  assert.deepEqual(game.useSpeedups(1, 'build', 'speed_any_5m'), { ok: false, reason: 'bad_item' });
});

test('packs pour into the stores', () => {
  const { store, game } = world();
  const before = store.getCity(1)!.city.resources.food;
  const opened = game.openPacks(1, 'pack_food_1000', 3);
  assert.ok(opened.ok);
  assert.ok(opened.view.city.resources.food >= before + 3000);
  assert.equal(opened.view.city.items?.pack_food_1000, undefined);
  assert.deepEqual(game.openPacks(1, 'pack_food_1000', 1), { ok: false, reason: 'no_item' });
  assert.deepEqual(game.openPacks(1, 'pack_food_1000', -1), { ok: false, reason: 'bad_item' });
});

test('the reward for coming gives the day of the calendar its items', () => {
  const { store, game } = world();
  const before = store.getCity(1)!.city.items ?? {};
  const claimed = game.claimLogin(1);
  assert.ok(claimed.ok);
  for (const [item, count] of Object.entries(balance.login.itemsByDay[0]!)) {
    assert.equal(claimed.view.city.items?.[item], (before[item] ?? 0) + count);
  }
});

/** Player 3, a stranger to 1 and 2, with no shield and a few boosts. */
function stranger(store: ReturnType<typeof world>['store'], now: number): { x: number; y: number } {
  store.createPlayerWithCity(3, 'Чужак', createCity(balance, now), 330, 320, now);
  const city = store.getCity(3)!.city;
  const { shieldUntil: _until, shieldNewbie: _newbie, ...open } = city;
  store.saveCity(3, { ...open, buildings: { castle: 6 }, items: { shield_scout_24h: 1, shield_attack_24h: 1, queue_build_24h: 2 } }, now);
  return { x: 330, y: 320 };
}

test('a scout shield turns scouts away and leaves the castle open to attack', () => {
  const { store, clock, game } = world();
  const at = stranger(store, clock.now);
  const used = game.useBoost(3, 'shield_scout_24h');
  assert.ok(used.ok, JSON.stringify(used));
  assert.equal(used.view.city.scoutShieldUntil, clock.now + 24 * 60 * MIN);
  assert.equal(used.view.city.items?.shield_scout_24h, undefined);
  assert.deepEqual(game.sendScout(1, at.x, at.y), { ok: false, reason: 'shielded' });
  store.saveCity(1, { ...store.getCity(1)!.city, troops: { inf1: 50 } }, clock.now);
  const attack = game.sendAttack(1, at.x, at.y, { inf1: 10 });
  assert.ok(attack.ok, JSON.stringify(attack));
  // An army on its way: no shield against attacks from the inventory either.
  assert.deepEqual(game.useBoost(3, 'shield_attack_24h'), { ok: false, reason: 'under_attack' });
  assert.equal(store.getCity(3)!.city.items?.shield_attack_24h, 1, 'the item is kept');
  store.close();
});

test('an attack shield from the inventory closes the castle; queue items open more builders', () => {
  const { store, clock, game } = world();
  const at = stranger(store, clock.now);
  const shield = game.useBoost(3, 'shield_attack_24h');
  assert.ok(shield.ok);
  store.saveCity(1, { ...store.getCity(1)!.city, troops: { inf1: 50 } }, clock.now);
  assert.deepEqual(game.sendAttack(1, at.x, at.y, { inf1: 10 }), { ok: false, reason: 'shielded' });

  assert.ok(game.upgrade(1, 'barracks').ok);
  assert.equal(game.upgrade(1, 'embassy').ok, false, 'one queue without the item');
  store.saveCity(1, { ...store.getCity(1)!.city, items: { queue_build_24h: 2 } }, clock.now);
  assert.ok(game.useBoost(1, 'queue_build_24h').ok);
  assert.ok(game.useBoost(1, 'queue_build_24h').ok);
  assert.ok(game.upgrade(1, 'embassy').ok);
  assert.ok(game.upgrade(1, 'academy').ok);
  const city = store.getCity(1)!.city;
  assert.deepEqual([city.buildQueue?.building, city.buildQueue2?.building, city.buildQueue3?.building], ['barracks', 'embassy', 'academy']);
  assert.deepEqual(game.useBoost(1, 'queue_build_24h'), { ok: false, reason: 'no_item' });
  assert.deepEqual(game.useBoost(1, 'speed_any_5m'), { ok: false, reason: 'bad_item' });
  store.close();
});

test('packs of crystals add to the crystals, written in the ledger', () => {
  const { store, game } = world();
  store.saveCity(1, { ...store.getCity(1)!.city, items: { crystals_100: 2, crystals_10: 1 } }, 5_000_000);
  const opened = game.openPacks(1, 'crystals_100', 2);
  assert.ok(opened.ok, JSON.stringify(opened));
  assert.equal(opened.view.crystals, 200);
  assert.equal(opened.view.city.items?.crystals_100, undefined);
  assert.equal(store.crystals(1), 200);
  assert.deepEqual(store.crystalLedger(1, 5).map((e) => [e.delta, e.reason]), [[200, 'item']]);
  assert.deepEqual(game.openPacks(1, 'crystals_10', 2), { ok: false, reason: 'no_item' });
  assert.equal(store.crystals(1), 200, 'nothing credited for a refused opening');
  store.close();
});
