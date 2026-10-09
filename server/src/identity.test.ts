import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { zoneAt } from '../../shared/src/map/zones.ts';
import { clearSky } from './clearSky.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();
const DAY = 86_400_000;
const ITEM = 'identity_change';

/** Players 1..4; 1 leads an alliance with 2 in it. Player 2 has a secret shop and crystals. */
function world() {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000 * DAY };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  for (let id = 1; id <= 4; id++) {
    game.ensurePlayer(id, `Игрок ${id}`);
    const city = store.getCity(id)!.city;
    store.saveCity(id, { ...city, buildings: { ...city.buildings, castle: 7, embassy: 1, secretShop: 1 }, troops: { inf1: 50 } } as CityState, clock.now);
  }
  const made = game.alliance.create(1, 'Стража', 'СТ', true);
  assert.ok(made.ok);
  assert.ok(game.alliance.join(2, made.view.alliance!.id).ok);
  store.changeCrystals({ playerId: 2, delta: 5000, reason: 'grant', at: clock.now });
  return { store, clock, game, allianceId: made.view.alliance!.id };
}

test('the item is bought in the secret shop for 2 000 crystals and lands in the inventory', () => {
  const { store, game } = world();
  const bought = game.buySecretFixed(2, ITEM, 2000);
  assert.ok(bought.ok);
  assert.equal(store.crystals(2), 3000);
  assert.equal(bought.view.city.items?.[ITEM], 1);
  assert.deepEqual(game.buySecretFixed(2, ITEM, 1500), { ok: false, reason: 'price_changed' });
  assert.ok(game.buySecretFixed(2, ITEM, 2000).ok);
  assert.deepEqual(game.buySecretFixed(2, ITEM, 2000), { ok: false, reason: 'not_enough_crystals' });
  assert.equal(store.crystals(2), 1000);
});

test('a new identity leaves no trail to the old one for other players; the owner keeps it', () => {
  const { store, clock, game, allianceId } = world();
  const old = store.getCity(2)!;
  // Player 2 talks everywhere, has a conversation with 3, is blocked by 4 and was invited by 1.
  assert.ok(game.alliance.sayWorld(2, 'Всем привет').ok);
  assert.ok(game.alliance.sayWorld(3, 'И тебе').ok);
  clock.now += 10_000;
  assert.ok(game.alliance.say(2, 'Своим привет').ok);
  const talk = game.dm.openAt(3, old.x, old.y);
  assert.ok(talk.ok);
  assert.ok(game.dm.say(3, talk.chat.id, 'Привет, 2').ok);
  const fromFour = game.dm.openAt(4, old.x, old.y);
  assert.ok(fromFour.ok);
  assert.ok(game.dm.block(4, fromFour.chat.id, true).ok);
  store.addReferral(2, 1, clock.now);
  store.avatars.set(2, 'u:picture');
  assert.equal(game.invites(1).friends.length, 1);
  assert.ok(game.buySecretFixed(2, ITEM, 2000).ok);

  assert.deepEqual(game.changeIdentity(2, 'speed_any_1m'), { ok: false, reason: 'no_item' });
  const changed = game.changeIdentity(2, ITEM);
  assert.ok(changed.ok, JSON.stringify(changed));

  const now = store.getCity(2)!;
  const name = store.getPlayer(2)!.name;
  assert.notEqual(name, 'Игрок 2');
  assert.match(name, /^[А-ЯЁ][а-яё]+ \d+$/);
  assert.equal(zoneAt(now.x, now.y), zoneAt(old.x, old.y), 'the castle stays on land like its old one');
  assert.ok(Math.max(Math.abs(now.x - old.x), Math.abs(now.y - old.y)) >= balance.identity.moveTiles, 'and goes far away');
  assert.equal(store.cityAt(old.x, old.y), null, 'the old tile is empty');
  assert.equal(store.alliances.membership(2), null);
  assert.equal(store.alliances.countMembers(allianceId), 1);
  // The chats keep the others' words only.
  assert.deepEqual(game.alliance.worldMessages(3, 0).map((m) => m.text), ['И тебе']);
  assert.deepEqual(game.alliance.messages(1, 0)!.map((m) => m.text), []);
  assert.deepEqual(game.dm.list(3), []);
  assert.equal(store.dms.blocks(4, 2), false);
  assert.equal(game.invites(1).friends.length, 0);
  assert.equal(game.invites(2).invitedBy, null);
  assert.equal(store.avatars.of(2), null, 'the avatar is the first letter of the new name');
  // The city is the same city: army, items bought, but the item is spent and the cooldown runs.
  assert.equal(changed.view.city.troops?.inf1, 50);
  assert.equal(changed.view.city.items?.[ITEM] ?? 0, 0);
  assert.equal(changed.view.city.identityChangedAt, clock.now);
  // The owner sees who it was.
  const record = store.identityChanges(2);
  assert.equal(record.length, 1);
  assert.deepEqual([record[0]!.oldName, record[0]!.newName, record[0]!.oldX, record[0]!.newX], ['Игрок 2', name, old.x, now.x]);
  // A later login does not bring the Telegram name back.
  game.ensurePlayer(2, 'Игрок 2');
  assert.equal(store.getPlayer(2)!.name, name);

  // Once in 30 days.
  assert.ok(game.buySecretFixed(2, ITEM, 2000).ok);
  assert.deepEqual(game.changeIdentity(2, ITEM), { ok: false, reason: 'cooldown' });
  clock.now += 30 * DAY;
  assert.ok(game.changeIdentity(2, ITEM).ok);
  assert.equal(store.identityChanges(2).length, 2);
});

test('not while an army is out or one comes to the castle, nor for a leader with allies', () => {
  const { store, clock, game } = world();
  for (const id of [1, 2, 3]) {
    const city = store.getCity(id)!.city;
    store.saveCity(id, { ...city, items: { [ITEM]: 1 } }, clock.now);
  }
  assert.deepEqual(game.changeIdentity(1, ITEM), { ok: false, reason: 'leader_must_transfer' });
  const four = store.getCity(4)!;
  assert.ok(game.sendAttack(2, four.x, four.y, { inf1: 10 }).ok);
  assert.deepEqual(game.changeIdentity(2, ITEM), { ok: false, reason: 'army_out' });
  const three = store.getCity(3)!;
  assert.ok(game.sendAttack(4, three.x, three.y, { inf1: 10 }).ok);
  assert.deepEqual(game.changeIdentity(3, ITEM), { ok: false, reason: 'under_attack' });
  for (const id of [1, 2, 3]) assert.equal(store.getPlayer(id)!.name, `Игрок ${id}`);
  assert.equal(store.alliances.membership(2)?.allianceId !== undefined, true, 'a refusal leaves the alliance as it was');
});

test('a scout the watchtower does not notice is no reason to refuse; a rally gathering against the castle is off', () => {
  const { store, clock, game } = world();
  for (const id of [1, 2, 3, 4]) {
    const city = store.getCity(id)!.city;
    store.saveCity(id, { ...city, items: { [ITEM]: 1 } }, clock.now);
  }
  const four = store.getCity(4)!;
  assert.ok(game.sendScout(3, four.x, four.y).ok);
  assert.equal(game.getCity(4).incoming.length, 0, 'no watchtower: the scout is not seen');
  const rally = game.callRally(1, four.x, four.y, { inf1: 5 }, undefined, 10);
  assert.ok(rally.ok, JSON.stringify(rally));
  const changed = game.changeIdentity(4, ITEM);
  assert.ok(changed.ok, JSON.stringify(changed));
  assert.equal(store.marchesOf(1).length, 0, 'the rally is off, the caller’s army is home');
  assert.equal(store.getCity(1)!.city.troops?.inf1 ?? 0, 50);
  store.close();
});
