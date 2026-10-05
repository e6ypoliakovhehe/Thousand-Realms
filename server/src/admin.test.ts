import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AdminError, grant, parseGrant, playerCard, setShield } from './admin.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { buildingLevel } from '../../shared/src/city.ts';
import { isShielded } from '../../shared/src/siege.ts';

const balance = loadBalance();

function world() {
  const store = openStore(':memory:');
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  game.ensurePlayer(1, 'Первый');
  game.ensurePlayer(2, 'Второй');
  return { store, clock, game };
}

test('the admin sees a player as the game does: the city brought to now, marches, shield', () => {
  const { store, clock, game } = world();
  assert.ok(game.upgrade(1, 'farm').ok);
  clock.now += 3_600_000;
  const card = playerCard(store, balance, 1, clock.now);
  assert.equal(card.name, 'Первый');
  assert.equal(card.castleLevel, 1);
  assert.equal(card.city.buildQueue, null, 'the farm is finished by now');
  assert.deepEqual(card.city, game.getCity(1).city);
  assert.ok(card.shieldLeftMs > 0);
  assert.deepEqual(card.marches, []);
  assert.equal(card.reports, 0);
  assert.throws(() => playerCard(store, balance, 99, clock.now), AdminError);
  assert.throws(() => playerCard(store, balance, Number.NaN, clock.now), AdminError);

  const list = store.listPlayers(10);
  assert.deepEqual(list.map((p) => p.id).sort(), [1, 2]);
  assert.equal(list[0]!.castleLevel, 1);
  assert.equal(store.listPlayers(1).length, 1);
  assert.deepEqual(store.counts(), { players: 2, marches: {}, reports: 0, nodes: 0, alliances: 0, allianceMembers: 0, chatMessages: 0 });
  store.close();
});

test('a grant adds and takes away, never below zero, and the game sees it at once', () => {
  const { store, clock, game } = world();
  const before = game.getCity(1).city;
  grant(store, balance, 1, parseGrant(['food=1000', 'food=500', 'gold=7', 'inf1=20', 'cav2=3']), clock.now);
  const after = game.getCity(1).city;
  assert.equal(after.resources.food, before.resources.food + 1500);
  assert.equal(after.resources.gold, 7);
  assert.deepEqual(after.troops, { inf1: 20, cav2: 3 });

  grant(store, balance, 1, parseGrant(['inf1=-5', 'cav2=-100', 'wood=-999999999']), clock.now);
  const taken = game.getCity(1).city;
  assert.deepEqual(taken.troops, { inf1: 15 });
  assert.equal(taken.resources.wood, 0);
  assert.equal(game.getCity(2).city.resources.food, before.resources.food, 'nobody else is touched');

  for (const bad of [[], ['food'], ['food=abc'], ['dragon=5'], ['food=1.5'], ['food=1e9'], ['__proto__=1'], ['food=9999999999999']]) {
    assert.throws(() => parseGrant(bad), AdminError, JSON.stringify(bad));
  }
  assert.throws(() => grant(store, balance, 99, parseGrant(['food=1']), clock.now), AdminError);
  store.close();
});

test('a grant does not swallow an order that ended meanwhile, and keeps the notice clock right', () => {
  const { store, clock, game } = world();
  assert.ok(game.upgrade(1, 'farm').ok);
  const { finishAt, toLevel } = game.getCity(1).city.buildQueue!;
  grant(store, balance, 1, parseGrant(['food=1']), clock.now);
  assert.equal(store.nextCityNotice(finishAt), 1, 'the running build is still waited for');
  clock.now = finishAt + 1000;
  grant(store, balance, 1, parseGrant(['food=1']), clock.now);
  assert.equal(buildingLevel(store.getCity(1)!.city, 'farm'), toLevel);
  assert.equal(store.nextCityNotice(clock.now), null);
  store.close();
});

test('the admin puts a shield up and takes it down', () => {
  const { store, clock, game } = world();
  setShield(store, balance, 1, 0, clock.now);
  assert.equal(isShielded(game.getCity(1).city, balance, clock.now), false);
  setShield(store, balance, 1, 2, clock.now);
  const city = game.getCity(1).city;
  assert.equal(city.shieldUntil, clock.now + 2 * 3_600_000);
  assert.equal(city.shieldNewbie, false, 'a plain shield does not end at a castle level');
  assert.equal(game.mapState(Math.floor(game.getCity(1).position.x / 25), Math.floor(game.getCity(1).position.y / 25), 2).castles.find((c) => c.name === 'Первый')!.shielded, true);
  for (const bad of [-1, Number.NaN, 1e9]) assert.throws(() => setShield(store, balance, 1, bad, clock.now), AdminError);
  store.close();
});
