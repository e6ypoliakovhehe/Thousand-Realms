import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { deleteChatMessage, mutePlayer } from './admin.ts';
import { clearSky } from './clearSky.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();
const MINUTE = 60_000;

/** Players 1..4; 1 and 2 in one alliance. The sky is clear: every castle can be seen. */
function world() {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const told: string[] = [];
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now, notify: (to, e) => told.push(`${to}:${e.kind}`) });
  for (let id = 1; id <= 4; id++) {
    game.ensurePlayer(id, `Игрок ${id}`);
    const city = store.getCity(id)!.city;
    store.saveCity(id, { ...city, buildings: { ...city.buildings, castle: 5, embassy: 1 } } as CityState, clock.now);
  }
  const made = game.alliance.create(1, 'Стража', 'СТ', true);
  assert.ok(made.ok);
  assert.ok(game.alliance.join(2, made.view.alliance!.id).ok);
  const at = (id: number) => store.getCity(id)!;
  return { store, clock, game, told, at };
}

test('a conversation opens from a castle on the map and from a word in a chat; both sides see one conversation', () => {
  const { store, clock, game, at } = world();
  const castle2 = at(2);
  const opened = game.dm.openAt(1, castle2.x, castle2.y);
  assert.ok(opened.ok);
  assert.equal(opened.chat.name, 'Игрок 2');
  assert.deepEqual(game.dm.openAt(1, at(1).x, at(1).y), { ok: false, reason: 'self' });
  assert.deepEqual(game.dm.openAt(1, 'x', 5), { ok: false, reason: 'bad_target' });

  // A word in the world chat and one in the alliance chat lead to their writers.
  clock.now += MINUTE;
  const world3 = game.alliance.sayWorld(3, 'Привет всем');
  assert.ok(world3.ok);
  const byWorld = game.dm.openByMessage(1, world3.id);
  assert.ok(byWorld.ok);
  assert.equal(byWorld.chat.name, 'Игрок 3');
  const ally = game.alliance.say(2, 'Только своим');
  assert.ok(ally.ok);
  const byAlly = game.dm.openByMessage(1, ally.id);
  assert.ok(byAlly.ok && byAlly.chat.id === opened.chat.id, 'the same conversation, not a new one');
  assert.deepEqual(game.dm.openByMessage(3, ally.id), { ok: false, reason: 'no_player' }, 'another alliance’s chat is not his to read');
  assert.deepEqual(game.dm.openByMessage(3, world3.id), { ok: false, reason: 'self' });

  // An empty conversation is in the list of the one who opened it only.
  assert.deepEqual(game.dm.list(2), []);
  assert.deepEqual(game.dm.list(1).map((c) => c.name).sort(), ['Игрок 2', 'Игрок 3']);
  // The other player's id never reaches the page.
  assert.ok(!JSON.stringify(game.dm.list(1)).includes('playerId'));
  assert.equal(store.dms.between(1, 2)?.id, opened.chat.id);
});

test('words reach the other side, who reads them on any device; the bot tells only one who is away, without the words', () => {
  const { clock, game, told, at } = world();
  const chat = game.dm.openAt(1, at(2).x, at(2).y);
  assert.ok(chat.ok);
  clock.now += 5 * MINUTE;
  const said = game.dm.say(1, chat.chat.id, 'Здравствуй, сосед');
  assert.ok(said.ok);
  assert.deepEqual(told, ['2:letter']);
  assert.deepEqual(game.dm.news(2), { unread: 1, lastId: said.id });
  assert.deepEqual(game.dm.news(1), { unread: 0, lastId: said.id }, 'his own word is read by him');
  assert.equal(game.getCity(2).dm.unread, 1, 'every screen’s answer carries the mark');
  const [row] = game.dm.list(2);
  assert.deepEqual([row!.name, row!.text, row!.mine, row!.unread], ['Игрок 1', 'Здравствуй, сосед', false, true]);

  const read = game.dm.messages(2, chat.chat.id, 0);
  assert.deepEqual(read?.map((m) => [m.name, m.text, m.mine]), [['Игрок 1', 'Здравствуй, сосед', false]]);
  assert.deepEqual(game.dm.news(2), { unread: 0, lastId: said.id });
  assert.equal(game.dm.messages(3, chat.chat.id, 0), null, 'a third player cannot read it');
  assert.deepEqual(game.dm.say(3, chat.chat.id, 'Я тут'), { ok: false, reason: 'no_chat' });

  // The answer of one who is in the game right now is not sent by the bot.
  game.here(1);
  const answer = game.dm.say(2, chat.chat.id, 'И тебе');
  assert.ok(answer.ok);
  assert.deepEqual(told, ['2:letter']);
  assert.deepEqual(game.dm.messages(1, chat.chat.id, said.id)?.map((m) => m.text), ['И тебе']);
});

test('a player writes no faster than the gap, opens few new conversations a day, and a muted one is silent', () => {
  const { store, clock, game, at } = world();
  const chat = game.dm.openAt(1, at(2).x, at(2).y);
  assert.ok(chat.ok);
  assert.ok(game.dm.say(1, chat.chat.id, 'раз').ok);
  assert.deepEqual(game.dm.say(1, chat.chat.id, 'два'), { ok: false, reason: 'too_fast' });
  clock.now += 2000;
  assert.ok(game.dm.say(1, chat.chat.id, 'два').ok);
  assert.deepEqual(game.dm.say(1, chat.chat.id, '   '), { ok: false, reason: 'bad_text' });

  mutePlayer(store, 1, '1', clock.now);
  clock.now += 2000;
  assert.deepEqual(game.dm.say(1, chat.chat.id, 'три'), { ok: false, reason: 'muted' });

  for (let id = 10; id < 40; id++) game.ensurePlayer(id, `Новичок ${id}`);
  let opened = 0;
  let refused = '';
  for (let id = 10; id < 40; id++) {
    const castle = at(id);
    const outcome = game.dm.openAt(3, castle.x, castle.y);
    if (outcome.ok) opened++;
    else refused = outcome.reason;
  }
  assert.equal(opened, 20);
  assert.equal(refused, 'too_many_new');
  assert.ok(game.dm.openAt(3, at(10).x, at(10).y).ok, 'an open conversation opens again');
  clock.now += 24 * 3_600_000;
  assert.ok(game.dm.openAt(3, at(35).x, at(35).y).ok, 'a new day, new conversations');
});

test('a blocked player cannot write; the one who blocked opens the way again', () => {
  const { clock, game, at } = world();
  const chat = game.dm.openAt(3, at(4).x, at(4).y);
  assert.ok(chat.ok);
  assert.ok(game.dm.say(3, chat.chat.id, 'Купи золото дёшево').ok);
  const blocked = game.dm.block(4, chat.chat.id, true);
  assert.ok(blocked.ok && blocked.chat.blocked);
  clock.now += 2000;
  assert.deepEqual(game.dm.say(3, chat.chat.id, 'Ну купи'), { ok: false, reason: 'blocked' });
  assert.deepEqual(game.dm.say(4, chat.chat.id, 'Отстань'), { ok: false, reason: 'you_blocked' });
  assert.deepEqual(game.dm.block(4, chat.chat.id, 'yes'), { ok: false, reason: 'bad_target' });
  const opened = game.dm.block(4, chat.chat.id, false);
  assert.ok(opened.ok && !opened.chat.blocked);
  assert.ok(game.dm.say(3, chat.chat.id, 'Ладно').ok);
});

test('a private message is reported only by its other side; the owner sees and removes it', () => {
  const { store, clock, game, at } = world();
  const chat = game.dm.openAt(3, at(4).x, at(4).y);
  assert.ok(chat.ok);
  const said = game.dm.say(3, chat.chat.id, 'грубость');
  assert.ok(said.ok);
  assert.deepEqual(game.alliance.report(1, said.id), { ok: false, reason: 'no_message' }, 'he never saw it');
  assert.deepEqual(game.alliance.report(3, said.id), { ok: false, reason: 'own_message' });
  assert.deepEqual(game.alliance.report(4, said.id), { ok: true });
  const [complaint] = store.listComplaints(10, false);
  assert.deepEqual([complaint!.allianceId, complaint!.authorId, complaint!.text], [-chat.chat.id, 3, 'грубость']);
  deleteChatMessage(store, said.id, clock.now);
  assert.deepEqual(game.dm.messages(4, chat.chat.id, 0), []);
  assert.equal(game.dm.list(4)[0]?.text, '', 'the conversation stays, without the word');
});

test('erasing a player takes his conversations, the other side’s words in them, and his blocks', () => {
  const { store, clock, game, at } = world();
  const chat = game.dm.openAt(3, at(4).x, at(4).y);
  assert.ok(chat.ok);
  assert.ok(game.dm.say(3, chat.chat.id, 'привет').ok);
  clock.now += 2000;
  assert.ok(game.dm.say(4, chat.chat.id, 'и тебе').ok);
  assert.ok(game.dm.block(4, chat.chat.id, true).ok);
  assert.deepEqual(game.deleteAccount(3), { ok: true });
  assert.deepEqual(game.dm.list(4), []);
  assert.equal(store.dms.get(chat.chat.id), null);
  assert.deepEqual(store.alliances.messagesOf(-chat.chat.id, 0, 100), []);
  assert.equal(store.dms.blocks(4, 3), false);
});
