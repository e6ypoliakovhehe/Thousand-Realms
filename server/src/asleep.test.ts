import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const SEED = 777;
const DAY = 24 * 3600_000;

function world(store: Store = openStore(':memory:'), clock = { now: 1_000_000 }) {
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now });
  return { store, clock, game };
}

function setLevel(store: Store, playerId: number, level: number, at: number): void {
  const city = store.getCity(playerId)!.city;
  store.saveCity(playerId, { ...city, buildings: { ...city.buildings, castle: level } }, at);
}

test('a castle leaves the map after 3 days away on levels 1–5, 14 on 6–14 and 30 from 15, and keeps its city', () => {
  const { store, clock, game } = world();
  for (const [id, level] of [[1, 1], [2, 6], [3, 15]] as const) {
    game.ensurePlayer(id, `Игрок ${id}`);
    setLevel(store, id, level, clock.now);
  }
  const home = store.getCity(1)!;
  clock.now += 3 * DAY - 1000;
  assert.equal(game.sleepAbandoned(), 0, 'not yet three days');
  clock.now += 2000;
  assert.equal(game.sleepAbandoned(), 1);
  assert.deepEqual(store.asleepAt(1), { x: home.x, y: home.y, since: clock.now });
  assert.equal(store.isOccupied(home.x, home.y), false, 'the tile is free for others');
  assert.equal(store.cityAt(home.x, home.y), null);
  assert.deepEqual(store.getCity(1)!.city, home.city, 'the city is kept whole');
  assert.equal(game.sleepAbandoned(), 0, 'a sleeping castle is not put to sleep twice');

  clock.now = 1_000_000 + 14 * DAY + 1000;
  assert.equal(game.sleepAbandoned(), 1);
  assert.ok(store.asleepAt(2));
  assert.equal(store.asleepAt(3), null);
  clock.now = 1_000_000 + 30 * DAY + 1000;
  assert.equal(game.sleepAbandoned(), 1);
  assert.equal(store.countAsleep(), 3);
  store.close();
});

test('the owner comes back: his castle returns to its old tile, or beside it when the tile is taken', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'Ушедший');
  game.ensurePlayer(2, 'Тоже ушёл');
  const first = store.getCity(1)!;
  const second = store.getCity(2)!;
  clock.now += 4 * DAY;
  assert.equal(game.sleepAbandoned(), 2);

  game.ensurePlayer(1, 'Ушедший');
  assert.equal(store.asleepAt(1), null);
  assert.deepEqual({ x: store.getCity(1)!.x, y: store.getCity(1)!.y }, { x: first.x, y: first.y });

  // Somebody settled on the second one's tile meanwhile.
  store.putToSleep(1, clock.now);
  store.wake(1, second.x, second.y);
  // A session that is still open brings the castle back as surely as a login.
  const view = game.getCity(2);
  assert.notDeepEqual(view.position, { x: second.x, y: second.y });
  assert.ok(Math.max(Math.abs(view.position.x - second.x), Math.abs(view.position.y - second.y)) <= 25);
  assert.equal(store.cityAt(view.position.x, view.position.y)!.playerId, 2);
  store.close();
});

test('an army out, an alliance or a recent visit keep the castle on the map', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'В походе');
  game.ensurePlayer(2, 'В альянсе');
  game.ensurePlayer(3, 'Играет без входа');
  // A march that is still out, whatever keeps it there.
  const home = store.getCity(1)!;
  const far = clock.now + 30 * DAY;
  store.insertMarch({
    playerId: 1, kind: 'gather', state: 'going', fromX: home.x, fromY: home.y, toX: home.x + 1, toY: home.y,
    resource: 'food', nodeLevel: 1, capacity: 10, amount: 0, troops: null, loot: null,
    departAt: clock.now, arriveAt: far, gatherUntil: null, returnAt: null, nextEventAt: far,
  });
  const alliance = store.alliances.create({ name: 'Волки', nameKey: 'волки', tag: 'ВЛК', tagKey: 'влк', open: true, now: clock.now });
  store.alliances.addMember(alliance, 2, 'leader', clock.now);
  clock.now += 2 * DAY;
  game.getCity(3);
  clock.now += 2 * DAY;
  game.sleepAbandoned();
  assert.equal(store.asleepAt(1), null, 'an army out stays');
  assert.equal(store.asleepAt(2), null, 'an alliance member stays');
  assert.equal(store.asleepAt(3), null, 'the day he played counts, not only the login');

  // After a restart the game forgets who it saw, the database does not.
  const again = world(store, clock);
  assert.equal(again.store.asleepAt(3), null);
  clock.now += 2 * DAY;
  again.game.sleepAbandoned();
  assert.ok(store.asleepAt(3), 'three days after he was last seen');
  store.close();
});

test('a sleeping castle\'s account can be deleted', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'Ушёл навсегда');
  clock.now += 4 * DAY;
  game.sleepAbandoned();
  assert.deepEqual(game.deleteAccount(1), { ok: true });
  assert.equal(store.getPlayer(1), null);
  assert.equal(store.asleepAt(1), null);
  assert.equal(store.countAsleep(), 0);
  store.close();
});
