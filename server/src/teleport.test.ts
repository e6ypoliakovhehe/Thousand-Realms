import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { isBuildable } from '../../shared/src/map/tiles.ts';
import { zoneAt } from '../../shared/src/map/zones.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';

const balance = loadBalance();
const SEED = 777;

/** Players 1 and 2, allies, with grown castles, an army and teleports; player 3 a stranger. */
function world() {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 5_000_000 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now });
  const spots = [
    [312, 300],
    [324, 300],
    [340, 320],
  ];
  spots.forEach(([x, y], i) => {
    const id = i + 1;
    store.createPlayerWithCity(id, `Игрок ${id}`, createCity(balance, clock.now), x!, y!, clock.now);
    const { shieldUntil: _until, shieldNewbie: _newbie, ...city } = store.getCity(id)!.city;
    const patch: Partial<CityState> = {
      buildings: { castle: 6, embassy: 3, barracks: 3 },
      troops: { inf1: 50 },
      items: { teleport_random: 2, teleport_target: 1 },
    };
    store.saveCity(id, { ...city, ...patch }, clock.now);
  });
  assert.ok(game.alliance.create(1, 'Стража', 'СТ', true).ok);
  assert.ok(game.alliance.join(2, game.alliance.view(1).alliance!.id).ok);
  return { store, clock, game };
}

/** The nearest free flat tile to (x, y) in its zone, not (x, y) itself. */
function freeNear(store: ReturnType<typeof world>['store'], x: number, y: number): { x: number; y: number } {
  for (let r = 2; r < 30; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const tx = x + dx;
        const ty = y + dy;
        if (zoneAt(tx, ty) === zoneAt(x, y) && isBuildable(tileAt(SEED, tx, ty)) && !store.isOccupied(tx, ty)) return { x: tx, y: ty };
      }
    }
  }
  throw new Error('no free tile');
}

test('a random teleport moves the castle to a free tile of its own zone and takes one item', () => {
  const { store, game } = world();
  const used = game.teleport(1, 'teleport_random');
  assert.ok(used.ok, JSON.stringify(used));
  assert.notDeepEqual([used.x, used.y], [312, 300]);
  assert.equal(zoneAt(used.x, used.y), zoneAt(312, 300));
  assert.ok(isBuildable(tileAt(SEED, used.x, used.y)));
  assert.deepEqual(used.view.position, { x: used.x, y: used.y });
  assert.equal(used.view.city.items?.teleport_random, 1);
  const record = store.getCity(1)!;
  assert.deepEqual([record.x, record.y], [used.x, used.y], 'saved');
  assert.equal(store.isOccupied(312, 300), false, 'the old tile is free');
  store.close();
});

test('a teleport to a tile moves the castle there; a taken or rough tile is refused and the item kept', () => {
  const { store, game } = world();
  assert.deepEqual(game.teleport(1, 'teleport_target', 324, 300), { ok: false, reason: 'occupied' });
  assert.deepEqual(game.teleport(1, 'teleport_target', 312, 300), { ok: false, reason: 'bad_tile' });
  assert.deepEqual(game.teleport(1, 'teleport_target'), { ok: false, reason: 'bad_tile' });
  assert.deepEqual(game.teleport(1, 'teleport_target', 5000, 1), { ok: false, reason: 'bad_tile' });
  let rough: { x: number; y: number } | null = null;
  for (let x = 300; x < 400 && !rough; x++) if (!isBuildable(tileAt(SEED, x, 310))) rough = { x, y: 310 };
  assert.ok(rough);
  assert.deepEqual(game.teleport(1, 'teleport_target', rough.x, rough.y), { ok: false, reason: 'not_ground' });
  assert.equal(store.getCity(1)!.city.items?.teleport_target, 1, 'the item is kept');

  const to = freeNear(store, 312, 306);
  const used = game.teleport(1, 'teleport_target', to.x, to.y);
  assert.ok(used.ok, JSON.stringify(used));
  assert.deepEqual(used.view.position, to);
  assert.equal(used.view.city.items?.teleport_target, undefined);
  assert.deepEqual(game.teleport(1, 'teleport_target', 330, 331), { ok: false, reason: 'no_item' });
  assert.deepEqual(game.teleport(1, 'speed_any_5m'), { ok: false, reason: 'bad_item' });
  store.close();
});

test('the castle stays while its army is out or an attack it sees comes; an ally’s guard is sent home', () => {
  const { store, clock, game } = world();
  const attack = game.sendAttack(1, 340, 320, { inf1: 10 });
  assert.ok(attack.ok, JSON.stringify(attack));
  assert.deepEqual(game.teleport(1, 'teleport_random'), { ok: false, reason: 'army_out' });
  assert.deepEqual(game.teleport(3, 'teleport_random'), { ok: false, reason: 'under_attack' });
  assert.equal(store.getCity(1)!.city.items?.teleport_random, 2, 'the item is kept');

  // Player 2 guards player 1's castle; when it moves, the guard goes home.
  clock.now += 24 * 3_600_000;
  game.getCity(1);
  const guard = game.sendReinforce(2, 312, 300, { inf1: 10 });
  assert.ok(guard.ok, JSON.stringify(guard));
  clock.now += 3_600_000;
  game.getCity(2);
  assert.equal(store.marchesOf(2)[0]!.state, 'stationed');
  const moved = game.teleport(1, 'teleport_random');
  assert.ok(moved.ok, JSON.stringify(moved));
  assert.equal(store.marchesOf(2)[0]!.state, 'returning');
  store.close();
});

test('the shop sells a teleport into the inventory for crystals', () => {
  const { store, clock, game } = world();
  const lot = balance.crystals.items.findIndex((entry) => entry.item === 'teleport_random');
  const price = balance.crystals.items[lot]!.price;
  assert.deepEqual(game.buyItem(1, lot, price), { ok: false, reason: 'not_enough_crystals' });
  store.changeCrystals({ playerId: 1, delta: price, reason: 'admin', at: clock.now });
  assert.deepEqual(game.buyItem(1, lot, price - 1), { ok: false, reason: 'price_changed' });
  assert.deepEqual(game.buyItem(1, 99, price), { ok: false, reason: 'bad_offer' });
  const bought = game.buyItem(1, lot, price);
  assert.ok(bought.ok, JSON.stringify(bought));
  assert.equal(bought.view.city.items?.teleport_random, 3);
  assert.equal(bought.view.crystals, 0);
  store.close();
});

test('a rally still gathering against the castle is off when the castle moves', () => {
  const { store, clock, game } = world();
  // Player 3 (a stranger) is the target; players 1 and 2 gather against him.
  const called = game.callRally(1, 340, 320, { inf1: 20 }, undefined, 10);
  assert.ok(called.ok, JSON.stringify(called));
  const rally = store.marchesOf(1)[0]!;
  assert.equal(rally.state, 'waiting');
  assert.ok(game.joinRally(2, rally.id, { inf1: 10 }).ok);
  clock.now += 60_000;
  game.getCity(2);
  // Nothing is marching yet, so the target may move; the rally is off and everybody goes home.
  const moved = game.teleport(3, 'teleport_random');
  assert.ok(moved.ok, JSON.stringify(moved));
  assert.equal(store.waitingRalliesAt(340, 320).length, 0, 'nobody gathers against the empty tile');
  assert.equal(store.marchesOf(1).length, 0, 'the caller’s army is back home');
  assert.equal(store.getCity(1)!.city.troops?.inf1 ?? 0, 50);
  assert.deepEqual(store.marchesOf(2).map((m) => m.state), ['returning']);
  store.close();
});
