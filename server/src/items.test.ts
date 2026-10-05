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
