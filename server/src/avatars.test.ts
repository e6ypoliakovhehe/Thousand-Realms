import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AVATAR_UPLOADS_PER_DAY, uploadKey } from '../../shared/src/avatars.ts';
import type { CityState } from '../../shared/src/city.ts';
import { CHUNK_SIZE } from '../../shared/src/map/constants.ts';
import { banAvatarUploads, resetAvatar } from './admin.ts';
import { clearSky } from './clearSky.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();
const HOUR = 3_600_000;
// A 128×128 WebP with EXIF in it (the words "SpyCam" and "GPS-HERE").
const WEBP =
  'data:image/webp;base64,UklGRrwAAABXRUJQVlA4WAoAAAAIAAAAfwAAfwAAVlA4IF4AAACwBgCdASqAAIAAPm02mUmkIyKhIIgAgA2JaW7hdJlwAAE9tiLxBUc9sReIKjntiLxBUc9sReIKjntiLxBNgAD+/mx9//WpkY+sh//+wd/+g7/9B3+ypjDoOECAAAAARVhJRjgAAABNTQAqAAAACAACAQ8AAgAAAAcAAAAmARAAAgAAAAkAAAAuAAAAAFNweUNhbQAAR1BTLUhFUkUAAA==';

/** Players 1..3 with an embassy; 1 and 2 in one alliance. */
function world(fog = false) {
  const raw = openStore(':memory:');
  const store = fog ? raw : clearSky(raw);
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  for (let id = 1; id <= 3; id++) {
    game.ensurePlayer(id, `Игрок ${id}`);
    const city = store.getCity(id)!.city;
    store.saveCity(id, { ...city, buildings: { ...city.buildings, castle: 5, embassy: 1 } } as CityState, clock.now);
  }
  const made = game.alliance.create(1, 'Стража', 'СТ', true);
  assert.ok(made.ok);
  assert.ok(game.alliance.join(2, made.view.alliance!.id).ok);
  const at = (id: number) => store.getCity(id)!;
  return { store, clock, game, at };
}

test('a stock avatar is chosen and shown to the player; the letter comes back with null; nonsense is refused', () => {
  const { game } = world();
  assert.equal(game.getCity(1).player.avatar, undefined, 'an old player keeps his letter');
  assert.deepEqual(game.avatar.choose(1, 'crown'), { ok: true });
  assert.equal(game.getCity(1).player.avatar, 'crown');
  for (const bad of ['dragon', 'u:0123456789abcdef', '', 5, undefined, {}]) assert.deepEqual(game.avatar.choose(1, bad), { ok: false, reason: 'bad_avatar' });
  assert.equal(game.getCity(1).player.avatar, 'crown');
  assert.deepEqual(game.avatar.choose(1, null), { ok: true });
  assert.equal(game.getCity(1).player.avatar, undefined);
});

test('an uploaded picture is kept without its EXIF under a key that says nothing of the player', () => {
  const { store, game } = world();
  assert.deepEqual(game.avatar.upload(1, WEBP), { ok: true });
  const avatar = game.getCity(1).player.avatar;
  const key = uploadKey(avatar);
  assert.ok(key, `an uploaded avatar: ${avatar}`);
  const image = game.avatar.image(key);
  assert.equal(image?.type, 'image/webp');
  assert.ok(!Buffer.from(image!.bytes).includes('SpyCam'));
  assert.equal(game.avatar.image('../../etc/passwd'), null);
  // Another choice drops the picture's bytes: its address no longer answers.
  assert.ok(game.avatar.choose(1, 'helm').ok);
  assert.equal(game.avatar.image(key), null);
  assert.equal(store.avatars.uploadsSince(1, 0), 1, 'the upload still counts');
  assert.deepEqual(game.avatar.upload(1, 'data:image/png;base64,AAAA'), { ok: false, reason: 'bad_image' });
});

test('uploads are counted per day; the owner may close them for a while', () => {
  const { store, clock, game } = world();
  for (let i = 0; i < AVATAR_UPLOADS_PER_DAY; i++) assert.ok(game.avatar.upload(2, WEBP).ok);
  assert.deepEqual(game.avatar.upload(2, WEBP), { ok: false, reason: 'too_many' });
  assert.ok(game.avatar.choose(2, 'sun').ok, 'stock ones are free');
  clock.now += 24 * HOUR + 1;
  assert.ok(game.avatar.upload(2, WEBP).ok, 'a new day');
  assert.ok(store.avatars.uploadsSince(2, 0) <= AVATAR_UPLOADS_PER_DAY + 1, 'old rows without pictures are cleared');

  banAvatarUploads(store, 3, '2', clock.now);
  assert.deepEqual(game.avatar.upload(3, WEBP), { ok: false, reason: 'upload_closed' });
  assert.ok(game.avatar.choose(3, 'moon').ok);
  clock.now += 2 * HOUR;
  assert.ok(game.avatar.upload(3, WEBP).ok);
});

test('others see the avatar in the chats, the roster, the rankings and on the castle', () => {
  const { game, at } = world();
  assert.ok(game.avatar.choose(1, 'tower').ok);
  assert.ok(game.alliance.say(1, 'Привет').ok);
  assert.ok(game.alliance.sayWorld(1, 'Всем привет').ok);
  assert.ok(game.alliance.sayWorld(3, 'И вам').ok);
  const ally = game.alliance.messages(2, 0)!;
  assert.equal(ally[0]?.avatar, 'tower');
  const worldChat = game.alliance.worldMessages(2, 0);
  assert.deepEqual(worldChat.map((m) => m.avatar), ['tower', undefined]);
  const roster = game.alliance.view(2).alliance!.roster;
  assert.equal(roster.find((m) => m.name === 'Игрок 1')?.avatar, 'tower');
  assert.equal(roster.find((m) => m.name === 'Игрок 2')?.avatar, undefined);
  assert.equal(game.rankings(2).players.find((p) => p.name === 'Игрок 1')?.avatar, 'tower');
  const castle = at(1);
  const chunk = game.mapState(Math.floor(castle.x / CHUNK_SIZE), Math.floor(castle.y / CHUNK_SIZE), 3);
  assert.equal(chunk.castles.find((c) => c.x === castle.x && c.y === castle.y)?.avatar, 'tower');
  const opened = game.dm.openAt(3, castle.x, castle.y);
  assert.ok(opened.ok);
  assert.equal(opened.chat.avatar, 'tower');
});

test('a picture is reported from the castle or a message; the owner puts the letter back and the complaints close', () => {
  const { store, clock, game, at } = world();
  const castle = at(1);
  assert.deepEqual(game.avatar.report(3, { x: castle.x, y: castle.y }), { ok: false, reason: 'not_uploaded' }, 'the letter is the game\'s own');
  assert.ok(game.avatar.choose(1, 'axe').ok);
  assert.deepEqual(game.avatar.report(3, { x: castle.x, y: castle.y }), { ok: false, reason: 'not_uploaded' }, 'so are stock ones');
  assert.ok(game.avatar.upload(1, WEBP).ok);
  assert.deepEqual(game.avatar.report(1, { x: castle.x, y: castle.y }), { ok: false, reason: 'self' });
  assert.deepEqual(game.avatar.report(3, { x: castle.x, y: castle.y }), { ok: true });
  assert.deepEqual(game.avatar.report(3, { x: castle.x, y: castle.y }), { ok: true }, 'twice is still one complaint');
  assert.ok(game.alliance.say(1, 'Привет').ok);
  const message = game.alliance.messages(2, 0)![0]!;
  assert.deepEqual(game.avatar.report(3, { message: message.id }), { ok: false, reason: 'no_player' }, 'the alliance chat is not his to read');
  assert.deepEqual(game.avatar.report(2, { message: message.id }), { ok: true });
  assert.deepEqual(game.avatar.report(2, { x: 'a', y: 1 }), { ok: false, reason: 'no_player' });

  const open = store.avatars.complaints(10, false);
  assert.equal(open.length, 1);
  assert.equal(open[0]!.authorId, 1);
  assert.equal(open[0]!.reports, 2);
  resetAvatar(store, 1, clock.now);
  assert.equal(game.getCity(1).player.avatar, undefined);
  assert.deepEqual(store.avatars.complaints(10, false), []);
  assert.equal(store.avatars.complaints(10, true).length, 1);
});

test('under the fog of war a castle cannot be reported, and the answer does not tell whether one is there', () => {
  const { game, at } = world(true);
  assert.ok(game.avatar.upload(1, WEBP).ok);
  // The castles of the seed stand hundreds of tiles apart: player 3 sees nothing around player 1's.
  const castle = at(1);
  assert.deepEqual(game.avatar.report(3, { x: castle.x, y: castle.y }), { ok: false, reason: 'no_player' });
});

test('a deleted account leaves no picture and no complaints behind', () => {
  const { store, game, at } = world();
  assert.ok(game.avatar.upload(3, WEBP).ok);
  const key = uploadKey(game.getCity(3).player.avatar)!;
  const castle = at(3);
  assert.ok(game.avatar.report(1, { x: castle.x, y: castle.y }).ok);
  assert.ok(game.deleteAccount(3).ok);
  assert.equal(store.avatars.image(key), null);
  assert.deepEqual(store.avatars.complaints(10, true), []);
});
