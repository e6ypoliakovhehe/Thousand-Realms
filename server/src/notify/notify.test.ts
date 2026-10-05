import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messageFor } from './messages.ts';
import type { NotifyEvent } from './messages.ts';
import { openStore } from '../store/store.ts';
import { createTelegramNotifier } from './telegram.ts';
import type { TelegramNotifierDeps } from './telegram.ts';

const TOKEN = '123456:TEST-TOKEN-not-a-real-one';

test('messages say who, what and how much, in Russian', () => {
  const incoming = messageFor({ kind: 'incoming', attackerName: 'Борис', arriveAt: 190_000, at: 100_000 });
  assert.match(incoming, /идёт войско игрока Борис/);
  assert.match(incoming, /1 мин 30 с/);
  assert.match(messageFor({ kind: 'incoming', attackerName: '', arriveAt: 5, at: 100 }), /Неизвестный.*0 с/);

  assert.match(messageFor({ kind: 'defense', attackerName: 'Борис', outcome: 'held', loot: {} }), /выстоял/);
  const broken = messageFor({ kind: 'defense', attackerName: 'Борис', outcome: 'broken', loot: { food: 1234.9, gold: 5 } });
  assert.match(broken, /разграблен игроком Борис/);
  assert.match(broken, /провиант 1.234, золото 5/);
  assert.match(messageFor({ kind: 'defense', attackerName: 'Борис', outcome: 'broken', loot: {} }), /уносить было нечего/);
  assert.match(messageFor({ kind: 'defense', attackerName: 'Борис', outcome: 'draw', loot: {} }), /не разграблен/);

  assert.match(messageFor({ kind: 'attack', defenderName: 'Вера', outcome: 'won', loot: { wood: 10 } }), /Победа.*Вера.*дерево 10/);
  assert.match(messageFor({ kind: 'attack', defenderName: 'Вера', outcome: 'won', loot: {} }), /Добычи нет/);
  assert.match(messageFor({ kind: 'attack', defenderName: 'Вера', outcome: 'lost', loot: {} }), /отбит/);
  assert.match(messageFor({ kind: 'attack', defenderName: 'Вера', outcome: 'draw', loot: {} }), /оба войска пали/);
  assert.match(messageFor({ kind: 'attack', defenderName: 'Вера', outcome: 'shielded', loot: {} }), /под щитом/);
  assert.match(messageFor({ kind: 'attack', defenderName: 'Вера', outcome: 'gone', loot: {} }), /не оказалось/);
});

interface Call {
  url: string;
  body: { chat_id: number; text: string; reply_markup?: unknown };
}

/** A notifier talking to a fake Telegram. `answers` are served in order; after them everything is 200. */
function harness(answers: ({ status: number; body?: unknown } | 'throw')[] = [], extra: Partial<TelegramNotifierDeps> = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const errors: string[] = [];
  const clock = { now: 1_000_000 };
  const notifier = createTelegramNotifier({
    botToken: TOKEN,
    appUrl: 'https://game.example/app',
    now: () => clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      const answer = answers.shift();
      if (answer === 'throw') throw new Error(`connect failed: ${url}`);
      return { status: answer?.status ?? 200, json: async () => answer?.body ?? { ok: true } };
    },
    onError: (playerId, reason) => errors.push(`${playerId}:${reason}`),
    ...extra,
  });
  return { notifier, calls, sleeps, errors, clock };
}

const incoming = (name = 'Борис', at = 1_000_000): NotifyEvent => ({ kind: 'incoming', attackerName: name, arriveAt: at + 60_000, at });
const held: NotifyEvent = { kind: 'defense', attackerName: 'Борис', outcome: 'held', loot: {} };

test('a notification goes to the chat of the player as plain text with a button to the game', async () => {
  const { notifier, calls } = harness();
  notifier.notify(777, incoming());
  await notifier.idle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.equal(calls[0]!.body.chat_id, 777);
  assert.equal(calls[0]!.body.text, messageFor(incoming()));
  assert.ok(!('parse_mode' in calls[0]!.body), 'a player name is never read as markup');
  assert.deepEqual((calls[0]!.body as { link_preview_options?: unknown }).link_preview_options, { is_disabled: true });
  assert.deepEqual(calls[0]!.body.reply_markup, {
    inline_keyboard: [[{ text: 'Открыть игру', web_app: { url: 'https://game.example/app' } }]],
  });

  const bare = harness([], { appUrl: '' });
  bare.notifier.notify(777, incoming());
  await bare.notifier.idle();
  assert.ok(!('reply_markup' in bare.calls[0]!.body));
});

test('messages leave one at a time and in order; a player is not flooded', async () => {
  const { notifier, calls, clock } = harness();
  notifier.notify(1, incoming('А'));
  notifier.notify(1, incoming('Б'));
  notifier.notify(1, held);
  notifier.notify(2, incoming('В'));
  await notifier.idle();
  const what = (c: Call): string => `${c.body.chat_id}:${/идёт войско/.test(c.body.text) ? 'incoming' : 'defense'}`;
  assert.deepEqual(calls.map(what), ['1:incoming', '1:defense', '2:incoming']);
  assert.match(calls[0]!.body.text, /игрока А/);

  // After the pause the same kind goes out again.
  clock.now += 2 * 60_000;
  notifier.notify(1, incoming('Г', clock.now));
  await notifier.idle();
  assert.equal(calls.length, 4);
  assert.match(calls[3]!.body.text, /игрока Г/);
});

test('a player who blocked the bot or never opened it is left alone', async () => {
  const { notifier, calls, errors, clock } = harness([
    { status: 403, body: { ok: false, description: 'Forbidden: bot was blocked by the user' } },
    { status: 400, body: { ok: false, description: 'Bad Request: chat not found' } },
  ]);
  notifier.notify(1, incoming());
  notifier.notify(2, incoming());
  notifier.notify(1, held);
  notifier.notify(3, held);
  await notifier.idle();
  assert.deepEqual(calls.map((c) => c.body.chat_id), [1, 2, 3], 'the second message to the muted player was dropped');
  clock.now += 10 * 60_000;
  notifier.notify(1, held);
  notifier.notify(2, held);
  await notifier.idle();
  assert.equal(calls.length, 3);
  assert.deepEqual(errors, []);
  // A day later the bot tries again.
  clock.now += 24 * 3600_000;
  notifier.notify(1, held);
  await notifier.idle();
  assert.equal(calls.length, 4);
});

test('Telegram asks to slow down: the notifier waits and sends the message once more', async () => {
  const { notifier, calls, sleeps, errors } = harness([
    { status: 429, body: { ok: false, parameters: { retry_after: 3 } } },
    { status: 200 },
    { status: 429, body: { ok: false, parameters: { retry_after: 100000 } } },
    { status: 429, body: {} },
  ]);
  notifier.notify(1, incoming());
  await notifier.idle();
  assert.equal(calls.length, 2);
  assert.ok(sleeps.includes(3000));

  notifier.notify(2, incoming());
  await notifier.idle();
  assert.equal(calls.length, 4, 'one retry, not a loop');
  assert.ok(sleeps.includes(60_000), 'the wait is capped');
  assert.deepEqual(errors, ['2:rate_limited']);
});

test('failures are reported without the bot token and do not stop the queue', async () => {
  const { notifier, calls, errors } = harness(['throw', { status: 500 }, { status: 400, body: { description: 'Bad Request: BUTTON_URL_INVALID' } }], {
    onError: undefined,
  });
  const seen: string[] = [];
  const loud = harness(['throw', { status: 500 }, { status: 400, body: { description: 'Bad Request: BUTTON_URL_INVALID' } }], {
    onError: (playerId, reason) => {
      seen.push(`${playerId}:${reason}`);
      throw new Error('logger is broken');
    },
  });
  for (const h of [{ notifier, calls }, loud]) {
    h.notifier.notify(1, incoming());
    h.notifier.notify(2, incoming());
    h.notifier.notify(3, incoming());
    h.notifier.notify(4, incoming());
    await h.notifier.idle();
    assert.deepEqual(h.calls.map((c) => c.body.chat_id), [1, 2, 3, 4]);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(seen, ['1:network', '2:http_500', '3:http_400']);
  assert.ok(!seen.join().includes(TOKEN));
  // A bad request of our own making mutes nobody.
  loud.clock.now += 10 * 60_000;
  loud.notifier.notify(3, incoming('Борис', loud.clock.now));
  await loud.notifier.idle();
  assert.equal(loud.calls.length, 5);
});

test('a full queue drops new messages instead of growing', async () => {
  const { notifier, calls } = harness([], { maxQueue: 2 });
  for (let player = 1; player <= 10; player++) notifier.notify(player, incoming());
  await notifier.idle();
  // The first message is taken off the queue at once, so three fit before the queue is full.
  assert.ok(calls.length >= 2 && calls.length <= 3, String(calls.length));
});

test('a name cannot smuggle a link, a mention or a command into the bot message', () => {
  const text = messageFor({ kind: 'incoming', attackerName: 'Приз: t.me/gift_bot @spam #tag /start', arriveAt: 2000, at: 1000 });
  for (const live of ['t.me', '.me/', '/gift', 'gift_bot', '@spam', '#tag', '/start', 'Приз: ']) {
    assert.ok(!text.includes(live), `${live} survived in: ${text}`);
  }
  // The name still reads the same to a person.
  assert.ok(text.replace(/\u200b/g, '').includes('Приз: t.me/gift_bot @spam #tag /start'));
  assert.match(messageFor({ kind: 'defense', attackerName: 'a.b', outcome: 'broken', loot: {} }), /a\.\u200bb/);
  assert.match(messageFor({ kind: 'attack', defenderName: 'a.b', outcome: 'won', loot: {} }), /a\.\u200bb/);
});

test('a looted castle is told even right after an attack that was beaten off', async () => {
  const { notifier, calls } = harness();
  notifier.notify(1, held);
  notifier.notify(1, { kind: 'defense', attackerName: 'Борис', outcome: 'broken', loot: { food: 500 } });
  notifier.notify(1, held);
  await notifier.idle();
  assert.equal(calls.length, 2);
  assert.match(calls[0]!.body.text, /выстоял/);
  assert.match(calls[1]!.body.text, /разграблен/);
});

test('old news is not sent: an alarm after the army has arrived, an outcome half an hour late', async () => {
  // Telegram keeps the bot waiting: by the time it lets messages through, some are stale.
  const waits: number[] = [];
  const clock = { now: 1_000_000 };
  const calls: Call[] = [];
  let busy = true;
  const notifier = createTelegramNotifier({
    botToken: TOKEN,
    appUrl: '',
    now: () => clock.now,
    sleep: async (ms) => {
      waits.push(ms);
      clock.now += ms;
    },
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (busy) {
        busy = false;
        return { status: 429, json: async () => ({ parameters: { retry_after: 45 } }) };
      }
      return { status: 200, json: async () => ({ ok: true }) };
    },
  });
  notifier.notify(1, incoming('А', clock.now));
  notifier.notify(2, { kind: 'incoming', attackerName: 'Б', arriveAt: clock.now + 30_000, at: clock.now });
  notifier.notify(3, held);
  await notifier.idle();
  assert.deepEqual(calls.map((c) => c.body.chat_id), [1, 1, 3], 'the army of Б arrived while the bot was waiting');

  clock.now += 60 * 60_000;
  const late = harness([{ status: 429, body: { parameters: { retry_after: 60 } } }]);
  late.notifier.notify(1, held);
  late.clock.now += 31 * 60_000;
  await late.notifier.idle();
  assert.equal(late.calls.length, 1, 'the retry found the news too old');
});

test('the queue survives whatever Telegram or the wiring throws at it', async () => {
  let explode = true;
  const { notifier, calls } = harness([{ status: 400, body: { description: { toString: 1 } } }], {
    sleep: async () => {
      if (explode) {
        explode = false;
        throw new Error('timer broke');
      }
    },
  });
  notifier.notify(1, incoming());
  notifier.notify(2, incoming());
  await notifier.idle();
  // The run died on the broken timer; the next message starts a new one and the rest follows.
  notifier.notify(3, incoming());
  await notifier.idle();
  assert.deepEqual(calls.map((c) => c.body.chat_id).sort(), [1, 2, 3]);
});

test('messages about the player own city name what is done', () => {
  assert.match(messageFor({ kind: 'built', building: 'Ферма', level: 3 }), /Строительство завершено: Ферма, уровень 3/);
  assert.match(messageFor({ kind: 'researched', research: 'Земледелие', level: 2 }), /Исследование завершено: Земледелие, уровень 2/);
  assert.match(messageFor({ kind: 'trained', troop: 'Ополченец', count: 10 }), /Ополченец — 10/);
  assert.match(messageFor({ kind: 'healed', count: 1 }), /1 воин снова в строю/);
  assert.match(messageFor({ kind: 'healed', count: 5 }), /5 воинов снова в строю/);
  assert.match(messageFor({ kind: 'army_home', soldiers: 19, loot: { food: 475, wood: 475 } }), /19 воинов\. Добыча: провиант 475, дерево 475\./);
  assert.ok(!messageFor({ kind: 'army_home', soldiers: 2, loot: {} }).includes('Добыча'));
  assert.match(messageFor({ kind: 'caravans_home' }), /обозы дома/);
  assert.equal(messageFor({ kind: 'alliance_accepted', alliance: 'Северный союз', tag: 'СЕВ' }), '🤝 Вас приняли в альянс [СЕВ] Северный союз.');
  assert.equal(messageFor({ kind: 'alliance_kicked', alliance: 'Северный союз', tag: 'СЕВ' }), '🚪 Вас исключили из альянса [СЕВ] Северный союз.');
  assert.equal(messageFor({ kind: 'reinforced', allyName: 'Анна', soldiers: 30 }), '🛡 Подкрепление в замке: игрок Анна прислал 30 воинов.');
  assert.match(messageFor({ kind: 'guard_fought', hostName: 'Борис', outcome: 'held', lost: 3, left: 27 }), /отстояло замок игрока Борис\. Потеряно: 3 воина, в строю 27\./);
  assert.match(messageFor({ kind: 'guard_fought', hostName: 'Борис', outcome: 'held', lost: 30, left: 0 }), /устоял, но из вашего подкрепления не уцелел никто/);
  assert.match(messageFor({ kind: 'guard_fought', hostName: 'Борис', outcome: 'draw', lost: 30, left: 0 }), /пали все/);
  assert.match(messageFor({ kind: 'guard_fought', hostName: 'Борис', outcome: 'broken', lost: 30, left: 0 }), /пал, ваше подкрепление погибло/);
  assert.match(messageFor({ kind: 'guard_sent_home', hostName: 'Борис' }), /возвращается домой из замка игрока Борис/);
});

test('the end of one order is not hidden behind the end of another; the very same news twice is one message', async () => {
  const { notifier, calls } = harness();
  notifier.notify(1, { kind: 'built', building: 'Ферма', level: 2 });
  notifier.notify(1, { kind: 'trained', troop: 'Ополченец', count: 5 });
  notifier.notify(1, { kind: 'trained', troop: 'Лучник', count: 5 });
  notifier.notify(1, { kind: 'trained', troop: 'Лучник', count: 3 });
  notifier.notify(1, { kind: 'researched', research: 'Земледелие', level: 1 });
  notifier.notify(1, { kind: 'army_home', soldiers: 5, loot: {} });
  notifier.notify(1, { kind: 'caravans_home' });
  notifier.notify(1, { kind: 'caravans_home' });
  await notifier.idle();
  assert.deepEqual(
    calls.map((c) => c.body.text.split(/[:.]/)[0]),
    ['🏗 Строительство завершено', '🎯 Обучение завершено', '🎯 Обучение завершено', '📜 Исследование завершено', '🏰 Войско вернулось домой', '🐎 Все обозы дома'],
  );
  assert.match(calls[1]!.body.text, /Ополченец/);
  assert.match(calls[2]!.body.text, /Лучник — 5/);
});

test('messages left waiting by the last run of the server are sent after a restart; old news is dropped', async () => {
  const store = openStore(':memory:');
  try {
    // The last run queued three and stopped before sending them.
    const before = harness([], { outbox: store.outbox });
    before.notifier.notify(1, held);
    before.notifier.notify(2, incoming('Борис', 1_000_000));
    store.outbox.add({ playerId: 3, text: 'старое', openText: 'Открыть игру', retried: false, expiresAt: 1_000_000 });
    await before.notifier.idle();
    assert.equal(store.outbox.size(), 0, 'sent and gone');

    store.outbox.add({ playerId: 4, text: 'дождался', openText: 'Открыть игру', retried: false, expiresAt: 2_000_000 });
    store.outbox.add({ playerId: 5, text: 'устарело', openText: 'Открыть игру', retried: false, expiresAt: 1_000_000 });
    // Telegram asks to wait once: the message stays first in line and goes after the wait.
    const after = harness([{ status: 429, body: { parameters: { retry_after: 2 } } }], { outbox: store.outbox });
    after.notifier.resume();
    await after.notifier.idle();
    assert.deepEqual(after.calls.map((c) => [c.body.chat_id, c.body.text]), [
      [4, 'дождался'],
      [4, 'дождался'],
    ]);
    assert.deepEqual(after.sleeps.slice(0, 1), [2000]);
    assert.equal(store.outbox.size(), 0);
  } finally {
    store.close();
  }
});
