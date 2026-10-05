import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Balance } from '../../shared/src/balance/types.ts';
import type { CityState } from '../../shared/src/city.ts';
import { productionReward } from '../../shared/src/daily.ts';
import { inviteCodeOf } from '../../shared/src/invites.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { PENDING_INVITE_MS, openStore } from './store/store.ts';

const base = loadBalance();
const START = Date.UTC(2026, 9, 7, 12);
const NEED = base.invites.needCastle;

function world(balance: Balance = base) {
  const store = openStore(':memory:');
  const clock = { now: START };
  const told: { playerId: number; event: NotifyEvent }[] = [];
  const game = createGame({
    store,
    balance,
    worldSeed: 777,
    now: () => clock.now,
    gameLink: (param) => `https://t.me/TestBot?startapp=${param}`,
    notify: (playerId, event) => told.push({ playerId, event }),
  });
  return { store, clock, game, told };
}

function setCity(store: ReturnType<typeof openStore>, playerId: number, change: (city: CityState) => CityState, at: number): void {
  store.saveCity(playerId, change(store.getCity(playerId)!.city), at);
}

/** The start parameter of the player's link. */
function paramOf(link: string | null): string {
  return new URL(link!).searchParams.get('startapp')!;
}

test('a newcomer by a link finds a gift, and the inviter sees him among his friends', () => {
  const { store, game } = world();
  game.ensurePlayer(1, 'Хозяин');
  const mine = game.invites(1);
  assert.match(mine.link!, /^https:\/\/t\.me\/TestBot\?startapp=inv_[A-Za-z0-9_-]{8}$/);
  assert.equal(game.invites(1).link, mine.link, 'the code stays the same');
  assert.deepEqual({ ...mine, link: null }, { link: null, friends: [], ready: 0, rewarded: 0, invitedBy: null });

  game.ensurePlayer(2, 'Друг', 'ru', paramOf(mine.link));
  game.ensurePlayer(3, 'Сам по себе', 'ru');
  const gift = store.getCity(2)!.city.resources;
  const plain = store.getCity(3)!.city.resources;
  assert.deepEqual(
    { food: gift.food - plain.food, wood: gift.wood - plain.wood },
    productionReward(store.getCity(3)!.city, base, base.invites.inviteeHours),
  );
  assert.deepEqual(game.invites(1).friends, [{ name: 'Друг', castle: 1, rewarded: false }]);
  assert.equal(game.invites(2).invitedBy, 'Хозяин');
  assert.equal(game.invites(3).invitedBy, null);
  store.close();
});

test('friends by the link settle beside the inviter, and on the outskirts when there is no room by him', () => {
  const { store, game } = world();
  game.ensurePlayer(1, 'Хозяин');
  const home = store.getCity(1)!;
  const param = paramOf(game.invites(1).link);
  const near = base.invites.nearTiles;
  for (let id = 2; id <= 6; id++) {
    game.ensurePlayer(id, `Друг ${id}`, 'ru', param);
    const friend = store.getCity(id)!;
    const distance = Math.max(Math.abs(friend.x - home.x), Math.abs(friend.y - home.y));
    assert.ok(distance >= 2 && distance <= near, `friend ${id} is ${distance} tiles away`);
  }
  game.ensurePlayer(7, 'Сам по себе', 'ru');
  const stranger = store.getCity(7)!;
  assert.ok(Math.max(Math.abs(stranger.x - home.x), Math.abs(stranger.y - home.y)) > near, 'a player without a link goes anywhere');

  // Every tile around the inviter taken: the friend still gets a castle, farther away.
  const crowded = world();
  crowded.game.ensurePlayer(1, 'Хозяин');
  const at = crowded.store.getCity(1)!;
  const realOccupied = crowded.store.isOccupied.bind(crowded.store);
  crowded.store.isOccupied = (x, y) => (Math.abs(x - at.x) <= near && Math.abs(y - at.y) <= near) || realOccupied(x, y);
  crowded.game.ensurePlayer(2, 'Друг', 'ru', paramOf(crowded.game.invites(1).link));
  const far = crowded.store.getCity(2)!;
  assert.ok(Math.max(Math.abs(far.x - at.x), Math.abs(far.y - at.y)) > near);
  assert.equal(crowded.game.invites(2).invitedBy, 'Хозяин', 'the invitation counts all the same');
  crowded.store.close();
  store.close();
});

test('only a new player is invited: not one already in the game, not by a strange code, not by his own', () => {
  const { store, game } = world();
  game.ensurePlayer(1, 'Хозяин');
  game.ensurePlayer(2, 'Старожил');
  const param = paramOf(game.invites(1).link);
  game.ensurePlayer(2, 'Старожил', 'ru', param);
  game.ensurePlayer(3, 'Чужой код', 'ru', 'inv_Nobody0000');
  game.ensurePlayer(4, 'Не код', 'ru', 'ref_whatever');
  game.heardStart(1, param);
  assert.deepEqual(game.invites(1).friends, []);
  assert.equal(game.invites(2).invitedBy, null);
  assert.equal(game.invites(3).invitedBy, null);
  store.close();
});

test('a code the bot heard counts when its sender opens the game within a week', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'Хозяин');
  const param = paramOf(game.invites(1).link);
  assert.ok(inviteCodeOf(param));
  game.heardStart(5, param);
  game.heardStart(6, param);
  clock.now += 3600_000;
  game.ensurePlayer(5, 'Пришёл через бота');
  clock.now += PENDING_INVITE_MS;
  game.ensurePlayer(6, 'Опоздал');
  assert.deepEqual(game.invites(1).friends.map((friend) => friend.name), ['Пришёл через бота']);
  store.close();
});

test('a friend whose castle has grown brings his inviter hours of production, once', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(1, 'Хозяин');
  const param = paramOf(game.invites(1).link);
  game.ensurePlayer(2, 'Друг', 'ru', param);
  game.ensurePlayer(3, 'Второй', 'ru', param);
  assert.deepEqual(game.claimInvites(1), { ok: false, reason: 'nothing_ready' });
  setCity(store, 2, (city) => ({ ...city, buildings: { ...city.buildings, castle: NEED } }), clock.now);
  assert.equal(game.invites(1).ready, 1);
  const before = game.getCity(1).city;
  const taken = game.claimInvites(1);
  assert.ok(taken.ok);
  assert.equal(taken.friends, 1);
  assert.deepEqual(taken.reward, productionReward(before, base, base.invites.inviterHours));
  assert.equal(taken.view.city.resources.food, before.resources.food + taken.reward.food!);
  assert.deepEqual(game.claimInvites(1), { ok: false, reason: 'nothing_ready' });
  assert.deepEqual(game.invites(1).friends, [
    { name: 'Друг', castle: NEED, rewarded: true },
    { name: 'Второй', castle: 1, rewarded: false },
  ]);
  assert.equal(game.invites(1).rewarded, 1);
  store.close();
});

test('no more friends are rewarded than the tables allow', () => {
  const { store, clock, game } = world({ ...base, invites: { ...base.invites, maxRewarded: 2 } });
  game.ensurePlayer(1, 'Хозяин');
  const param = paramOf(game.invites(1).link);
  for (const id of [2, 3, 4]) {
    game.ensurePlayer(id, `Друг ${id}`, 'ru', param);
    setCity(store, id, (city) => ({ ...city, buildings: { ...city.buildings, castle: NEED } }), clock.now);
  }
  assert.equal(game.invites(1).ready, 2);
  const taken = game.claimInvites(1);
  assert.ok(taken.ok);
  assert.equal(taken.friends, 2);
  assert.equal(game.invites(1).ready, 0);
  assert.deepEqual(game.claimInvites(1), { ok: false, reason: 'nothing_ready' });
  store.close();
});

test('the inviter hears from the bot when his friend\'s castle grows tall enough', () => {
  const { store, clock, game, told } = world();
  game.ensurePlayer(1, 'Хозяин');
  game.ensurePlayer(2, 'Друг', 'ru', paramOf(game.invites(1).link));
  const rich = { food: 1e7, wood: 1e7, stone: 1e7, gold: 1e7 };
  setCity(store, 2, (city) => ({ ...city, resources: rich, buildings: { ...city.buildings, castle: NEED - 1, wall: NEED - 1, warehouse: NEED - 1 } }), clock.now);
  const started = game.upgrade(2, 'castle');
  assert.ok(started.ok, JSON.stringify(started));
  // The inviter is away; the server notices the castle done as the time comes.
  assert.ok(started.view.city.buildQueue);
  clock.now = started.view.city.buildQueue.finishAt + 1000;
  game.processDue();
  const grew = told.filter((note) => note.event.kind === 'friend_grew');
  assert.deepEqual(grew, [{ playerId: 1, event: { kind: 'friend_grew', friendName: 'Друг', castle: NEED } }]);
  store.close();
});

test('a deleted account leaves no invitation behind', () => {
  const { store, game } = world();
  game.ensurePlayer(1, 'Хозяин');
  game.ensurePlayer(2, 'Друг', 'ru', paramOf(game.invites(1).link));
  assert.ok(game.deleteAccount(2).ok);
  assert.deepEqual(game.invites(1).friends, []);
  assert.ok(game.deleteAccount(1).ok);
  game.ensurePlayer(2, 'Друг снова');
  assert.equal(game.invites(2).invitedBy, null);
  store.close();
});
