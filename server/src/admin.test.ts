import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AdminError, announce, answerSupport, broadcast, grant, parseGrant, playerCard, setNextWeek, setShield, telegramSender, weekLines } from './admin.ts';
import { weekIndex, weekStart } from '../../shared/src/weeks.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore, SUPPORT_PER_HOUR } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import { buildingLevel } from '../../shared/src/city.ts';
import { isShielded } from '../../shared/src/siege.ts';

const balance = loadBalance();

function world() {
  const store = clearSky(openStore(':memory:'));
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

  // Items by their ids in the table.
  const items = Object.keys(balance.items);
  grant(store, balance, 1, parseGrant(['speed_any_1h=3', 'pack_food_1000=2'], items), clock.now);
  assert.deepEqual(game.getCity(1).city.items, { speed_any_1h: 3, pack_food_1000: 2 });
  grant(store, balance, 1, parseGrant(['speed_any_1h=-1', 'pack_food_1000=-5'], items), clock.now);
  assert.deepEqual(game.getCity(1).city.items, { speed_any_1h: 2 });
  assert.throws(() => parseGrant(['speed_any_1h=1']), AdminError, 'items are known only by the table');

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

test('a message to support is kept, answered through the bot once Telegram takes it, and a flood is cut off', async () => {
  const store = clearSky(openStore(':memory:'));
  const base = { telegramId: 555, name: 'Вера @vera', kind: 'support' as const, text: 'Не приходит обоз', at: 1_000_000 };
  for (let i = 0; i < SUPPORT_PER_HOUR; i++) assert.equal(store.addSupport({ ...base, at: base.at + i }), true);
  assert.equal(store.addSupport({ ...base, at: base.at + 10 }), false, 'too many in an hour');
  assert.equal(store.addSupport({ ...base, at: base.at + 3_600_001 }), true, 'an hour later he may write again');
  assert.equal(store.addSupport({ ...base, telegramId: 556, kind: 'pay' }), true);
  const open = store.listSupport(10, false);
  assert.equal(open.length, 7);
  assert.equal(open[0]!.kind, 'pay');

  const sent: [number, string][] = [];
  await assert.rejects(
    answerSupport(store, open[1]!.id, 'Ответ', async () => false, 2_000_000),
    /не принял/,
  );
  assert.equal(store.getSupport(open[1]!.id)!.answer, null, 'an answer that did not leave is not kept');
  await assert.rejects(answerSupport(store, 999, 'Ответ', async () => true, 2_000_000), /нет/);
  await assert.rejects(answerSupport(store, open[1]!.id, '   ', async () => true, 2_000_000), /пустой/);
  const answered = await answerSupport(
    store,
    open[1]!.id,
    ' Обоз уже дома ',
    async (chat, text) => {
      sent.push([chat, text]);
      return true;
    },
    2_000_000,
  );
  assert.deepEqual(sent, [[555, 'Обоз уже дома']]);
  assert.equal(answered.answer, 'Обоз уже дома');
  assert.equal(store.listSupport(10, false).length, 6);
  assert.equal(store.listSupport(10, true).length, 7);
  assert.equal(store.getSupport(open[1]!.id)!.answeredAt, 2_000_000);
  store.close();
});

test('the sender never shows the bot token, even when the request fails', async () => {
  const token = '123456:SECRET-TOKEN-for-the-test';
  const send = telegramSender(token, (async () => {
    throw new Error(`request to https://api.telegram.org/bot${token}/sendMessage failed`);
  }) as typeof fetch);
  assert.equal(await send(1, 'x'), false);
  await assert.rejects(telegramSender('')(1, 'x'), /BOT_TOKEN/);
});

test('the owner names the next week: the plague, or calm instead of it', () => {
  const store = clearSky(openStore(':memory:'));
  const now = Date.UTC(2026, 9, 7);
  assert.throws(() => setNextWeek(store, balance, 'чума', now), AdminError);
  assert.throws(() => setNextWeek(store, balance, undefined, now), AdminError);
  const set = setNextWeek(store, balance, 'plague', now);
  assert.equal(set.week, weekIndex(now) + 1);
  assert.equal(set.startsAt, weekStart(set.week));
  assert.equal(store.getWeek(set.week)!.kind, 'plague');
  assert.equal(store.getWeek(set.week)!.byOwner, true);
  assert.match(weekLines(store, balance, now).join('\n'), /Неделя чумы \(plague\), назначена владельцем/);
  setNextWeek(store, balance, 'calm', now);
  assert.equal(store.getWeek(set.week)!.kind, 'calm');
  store.close();
});

test('an announcement shows in every city in the player\'s language until it ends or is taken off', () => {
  const { store, clock, game } = world();
  game.setLang(2, 'en');
  assert.equal(game.getCity(1).announcement, null);
  const made = announce(store, '  Обновление в 22:00 UTC  ', 'Update at 22:00 UTC', '2', clock.now);
  assert.deepEqual(game.getCity(1).announcement, { id: made.id, text: 'Обновление в 22:00 UTC' });
  assert.deepEqual(game.getCity(2).announcement, { id: made.id, text: 'Update at 22:00 UTC' });
  // Without English the English players read the Russian text.
  const second = announce(store, 'Только по-русски', '', undefined, clock.now);
  assert.equal(game.getCity(2).announcement?.text, 'Только по-русски');
  assert.equal(store.announcement(second.id)!.endsAt, clock.now + 72 * 3600_000);
  assert.ok(store.endAnnouncement(second.id, clock.now));
  assert.equal(game.getCity(2).announcement?.id, made.id, 'the earlier one shows again');
  clock.now += 2 * 3600_000;
  assert.equal(game.getCity(1).announcement, null);
  assert.throws(() => announce(store, '   ', '', undefined, clock.now), AdminError);
  assert.throws(() => announce(store, 'текст', '', '0', clock.now), AdminError);
  store.close();
});

test('a broadcast queues the announcement for the bot once, to players seen in the last 30 days, in their language', () => {
  const { store, clock, game } = world();
  game.setLang(2, 'en');
  clock.now += 31 * 24 * 3600_000;
  game.ensurePlayer(3, 'Третий', 'en');
  game.ensurePlayer(2, 'Второй');
  const { id } = announce(store, 'Привет всем', 'Hello all', undefined, clock.now);
  assert.equal(broadcast(store, id, clock.now), 2, 'the first player has not come for a month');
  const queued: { playerId: number; text: string; openText: string }[] = [];
  for (let item = store.outbox.first(); item; item = store.outbox.first()) {
    queued.push({ playerId: item.playerId, text: item.text, openText: item.openText });
    store.outbox.remove(item.id);
  }
  assert.deepEqual(queued, [
    { playerId: 2, text: '📣 Hello all', openText: 'Open the game' },
    { playerId: 3, text: '📣 Hello all', openText: 'Open the game' },
  ]);
  assert.throws(() => broadcast(store, id, clock.now), /уже разослано/);
  assert.throws(() => broadcast(store, 99, clock.now), /нет/);
  store.close();
});
