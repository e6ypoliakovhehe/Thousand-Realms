import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { AdminError, banPlayer, deleteChatMessage, mutePlayer, renameAlliance, renamePlayer, sanctionUntil } from './admin.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();
const HOUR = 3_600_000;

/** Players 1..4 with an embassy; 1 and 2 in one alliance, 3 and 4 in another. */
function world() {
  const store = openStore(':memory:');
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  for (let id = 1; id <= 4; id++) {
    game.ensurePlayer(id, `Игрок ${id}`);
    const city = store.getCity(id)!.city;
    store.saveCity(id, { ...city, buildings: { ...city.buildings, castle: 5, embassy: 1 } } as CityState, clock.now);
  }
  const first = game.alliance.create(1, 'Стража', 'СТ', true);
  const second = game.alliance.create(3, 'Вороны', 'ВОР', true);
  assert.ok(first.ok && second.ok);
  assert.ok(game.alliance.join(2, first.view.alliance!.id).ok);
  assert.ok(game.alliance.join(4, second.view.alliance!.id).ok);
  return { store, clock, game, first: first.view.alliance!.id, second: second.view.alliance!.id };
}

test('a sanction lasts some hours, for good, or is lifted', () => {
  assert.equal(sanctionUntil('off', 1000), null);
  assert.equal(sanctionUntil('2', 1000), 1000 + 2 * HOUR);
  assert.equal(sanctionUntil('0.5', 0), HOUR / 2);
  assert.ok(sanctionUntil('forever', 0)! > 50 * 365 * 24 * HOUR);
  for (const bad of [undefined, '', '0', '-1', 'abc', 'NaN', '1e9']) assert.throws(() => sanctionUntil(bad, 0), AdminError, String(bad));
});

test('a muted player cannot write to the chat until the time is up; a banned one cannot play', () => {
  const { store, clock, game } = world();
  mutePlayer(store, 2, '1', clock.now);
  assert.deepEqual(game.alliance.say(2, 'Привет'), { ok: false, reason: 'muted' });
  assert.ok(game.alliance.say(1, 'Привет').ok, 'the others talk on');
  clock.now += HOUR + 1;
  assert.ok(game.alliance.say(2, 'Я снова тут').ok);
  mutePlayer(store, 2, 'forever', clock.now);
  clock.now += 10_000;
  assert.deepEqual(game.alliance.say(2, 'Эй'), { ok: false, reason: 'muted' });
  mutePlayer(store, 2, 'off', clock.now);
  assert.ok(game.alliance.say(2, 'Эй').ok);

  assert.equal(game.bannedUntil(3), null);
  banPlayer(store, 3, '24', clock.now);
  assert.equal(game.bannedUntil(3), clock.now + 24 * HOUR);
  clock.now += 24 * HOUR;
  assert.equal(game.bannedUntil(3), null, 'a ban that ran out is no ban');
  assert.throws(() => banPlayer(store, 99, '1', clock.now), /нет/);
});

test('a message is reported once by each ally who saw it; the owner deletes it and the complaints close', () => {
  const { store, clock, game } = world();
  const said = game.alliance.say(2, 'грубость');
  assert.ok(said.ok);
  const theirs = game.alliance.say(4, 'чужое');
  assert.ok(theirs.ok);

  assert.deepEqual(game.alliance.report(1, said.id), { ok: true });
  assert.deepEqual(game.alliance.report(1, said.id), { ok: false, reason: 'already_reported' });
  assert.deepEqual(game.alliance.report(2, said.id), { ok: false, reason: 'own_message' });
  assert.deepEqual(game.alliance.report(1, theirs.id), { ok: false, reason: 'no_message' }, 'another alliance’s chat is not his');
  assert.deepEqual(game.alliance.report(1, 'x'), { ok: false, reason: 'no_message' });
  assert.deepEqual(game.alliance.report(1, 9999), { ok: false, reason: 'no_message' });
  game.ensurePlayer(5, 'Одиночка');
  assert.deepEqual(game.alliance.report(5, said.id), { ok: false, reason: 'not_in_alliance' });

  const open = store.listComplaints(10, false);
  assert.equal(open.length, 1);
  assert.deepEqual([open[0]!.authorId, open[0]!.authorName, open[0]!.text, open[0]!.reporterId], [2, 'Игрок 2', 'грубость', 1]);

  assert.deepEqual(deleteChatMessage(store, said.id, clock.now), { name: 'Игрок 2', text: 'грубость' });
  assert.deepEqual(store.listComplaints(10, false), []);
  assert.equal(store.listComplaints(10, true)[0]!.resolvedAt, clock.now);
  assert.deepEqual(
    game.alliance.messages(1, 0)!.map((m) => m.text),
    [],
  );
  assert.throws(() => deleteChatMessage(store, said.id, clock.now), /нет/);
});

test('the world chat: any player reports a message, a muted one is silent there too, the owner deletes it', () => {
  const { store, clock, game } = world();
  game.ensurePlayer(5, 'Одиночка');
  const said = game.alliance.sayWorld(4, 'грубость всем');
  assert.ok(said.ok);
  assert.deepEqual(game.alliance.report(5, said.id), { ok: true }, 'no alliance is needed for the world chat');
  assert.deepEqual(game.alliance.report(4, said.id), { ok: false, reason: 'own_message' });
  const open = store.listComplaints(10, false);
  assert.deepEqual([open[0]!.allianceId, open[0]!.authorId, open[0]!.text], [0, 4, 'грубость всем']);

  mutePlayer(store, 4, '1', clock.now);
  clock.now += 10_000;
  assert.deepEqual(game.alliance.sayWorld(4, 'ещё'), { ok: false, reason: 'muted' });
  deleteChatMessage(store, said.id, clock.now);
  assert.deepEqual(game.alliance.worldMessages(1, 0), []);
  assert.deepEqual(store.listComplaints(10, false), []);
});

test('a name the owner gave stays after the next login; an alliance is renamed within its rules', () => {
  const { store, game, first, second } = world();
  assert.equal(renamePlayer(store, 2, '  Новое   имя '), 'Новое имя');
  game.ensurePlayer(2, 'Грубое имя из Telegram');
  assert.equal(store.getPlayer(2)!.name, 'Новое имя');
  game.ensurePlayer(1, 'Анна');
  assert.equal(store.getPlayer(1)!.name, 'Анна', 'others still take their Telegram name');
  assert.throws(() => renamePlayer(store, 2, '   '), AdminError);

  assert.deepEqual(renameAlliance(store, first, 'Северная стража', 'СЕВ'), { name: 'Северная стража', tag: 'СЕВ' });
  assert.equal(store.alliances.byId(first)!.tag, 'СЕВ');
  assert.throws(() => renameAlliance(store, first, 'Вороны', 'НОВ'), /заняты/);
  assert.throws(() => renameAlliance(store, first, 'Другие', 'ВОР'), /заняты/);
  assert.deepEqual(renameAlliance(store, second, 'Вороны', 'ВОР'), { name: 'Вороны', tag: 'ВОР' }, 'its own name is not taken from itself');
  assert.throws(() => renameAlliance(store, first, 'А', 'СЕВ'), /Название/);
  assert.throws(() => renameAlliance(store, 999, 'Имя', 'ТЕГ'), /нет/);
});
