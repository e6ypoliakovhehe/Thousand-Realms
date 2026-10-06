import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBot } from './bot.ts';
import type { BotDeps } from './bot.ts';

const TOKEN = '123456:TEST-TOKEN-not-a-real-one';
const APP = 'https://play.example.com';

interface Call {
  method: string;
  body: Record<string, unknown>;
}

/** A bot talking to a fake Telegram. `answer` decides the reply to each call. */
function harness(answer: (call: Call, n: number) => { status: number; body?: unknown } | 'throw' = () => ({ status: 200, body: { ok: true, result: true } }), extra: Partial<BotDeps> = {}) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const sleeps: number[] = [];
  const bot = createBot({
    botToken: TOKEN,
    appUrl: APP,
    fetch: async (url, init) => {
      assert.ok(url.startsWith(`https://api.telegram.org/bot${TOKEN}/`));
      const call = { method: url.slice(url.lastIndexOf('/') + 1), body: JSON.parse(init.body) as Record<string, unknown> };
      calls.push(call);
      const reply = answer(call, calls.length);
      if (reply === 'throw') throw new Error(`connect failed ${url}`);
      return { status: reply.status, json: async () => reply.body ?? { ok: reply.status === 200, result: true } };
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: (message) => logs.push(message),
    ...extra,
  });
  return { bot, calls, logs, sleeps };
}

function message(text: string, langCode?: string, from = 42, type = 'private', updateId = 1) {
  return { update_id: updateId, message: { chat: { id: from, type }, from: { id: from, language_code: langCode }, text } };
}

test('/start is answered with a greeting in the language of Telegram and a Play button', async () => {
  const { bot, calls } = harness();
  await bot.handle(message('/start', 'ru'));
  const sent = calls.find((c) => c.method === 'sendMessage');
  assert.ok(sent);
  assert.equal(sent.body.chat_id, 42);
  assert.match(String(sent.body.text), /Добро пожаловать в Thousand Realms/);
  assert.deepEqual(sent.body.reply_markup, { inline_keyboard: [[{ text: 'Играть', web_app: { url: APP } }]] });
  const menu = calls.find((c) => c.method === 'setChatMenuButton');
  assert.deepEqual(menu?.body, { chat_id: 42, menu_button: { type: 'web_app', text: 'Играть', web_app: { url: APP } } });

  const english = harness();
  await english.bot.handle(message('/start invite123', 'de'));
  const hello = english.calls.find((c) => c.method === 'sendMessage');
  assert.match(String(hello?.body.text), /Welcome to Thousand Realms/);
  assert.deepEqual(hello?.body.reply_markup, { inline_keyboard: [[{ text: 'Play', web_app: { url: APP } }]] });
});

test('a known player is answered in the language he plays in, whatever Telegram says', async () => {
  const { bot, calls } = harness(undefined, { playerLang: (id) => (id === 42 ? 'en' : null) });
  await bot.handle(message('/start', 'ru'));
  assert.match(String(calls[0]?.body.text), /Welcome/);
});

test('any other message gets the help with the button; groups and broken updates get nothing', async () => {
  const { bot, calls } = harness();
  await bot.handle(message('привет', 'ru'));
  await bot.handle(message('/help@ThousandRealmsBot', 'en'));
  assert.equal(calls.length, 2);
  assert.match(String(calls[0]?.body.text), /кнопкой «Играть»/);
  assert.match(String(calls[1]?.body.text), /“Play” button/);
  assert.equal(calls.filter((c) => c.method === 'setChatMenuButton').length, 0);

  await bot.handle(message('/start', 'ru', -100, 'group'));
  await bot.handle(null);
  await bot.handle({ update_id: 3 });
  await bot.handle({ message: { chat: { id: '42', type: 'private' }, text: '/start' } });
  assert.equal(calls.length, 2);
});

test('without the game address the bot still answers, only without a button', async () => {
  const { bot, calls } = harness(undefined, { appUrl: '' });
  await bot.handle(message('/start', 'ru'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.body.reply_markup, undefined);
  await bot.setup();
  assert.ok(!calls.some((c) => c.method === 'setChatMenuButton'));
});

test('setup puts commands and descriptions in both languages and the menu button', async () => {
  const { bot, calls, logs } = harness();
  await bot.setup();
  assert.equal(calls[0]?.method, 'deleteWebhook');
  const commands = calls.filter((c) => c.method === 'setMyCommands');
  assert.equal(commands.length, 2);
  assert.equal(commands[0]?.body.language_code, undefined);
  assert.equal((commands[0]?.body.commands as { description: string }[])[0]?.description, 'Открыть игру');
  assert.equal(commands[1]?.body.language_code, 'en');
  assert.equal((commands[1]?.body.commands as { description: string }[])[0]?.description, 'Open the game');
  assert.equal(calls.filter((c) => c.method === 'setMyDescription').length, 2);
  assert.equal(calls.filter((c) => c.method === 'setMyShortDescription').length, 2);
  for (const c of calls.filter((x) => x.method === 'setMyShortDescription')) {
    assert.ok(String(c.body.short_description).length <= 120, 'Telegram allows 120 characters');
  }
  for (const c of calls.filter((x) => x.method === 'setMyDescription')) {
    assert.ok(String(c.body.description).length <= 512, 'Telegram allows 512 characters');
  }
  assert.deepEqual(calls.at(-1), { method: 'setChatMenuButton', body: { menu_button: { type: 'web_app', text: 'Играть', web_app: { url: APP } } } });
  assert.deepEqual(logs, []);
});

test('setup survives a Telegram that fails, and never logs the token', async () => {
  const { bot, logs } = harness(() => 'throw');
  await bot.setup();
  assert.ok(logs.length > 0);
  for (const line of logs) assert.ok(!line.includes(TOKEN) && !line.includes('123456'));
});

test('polling moves past answered updates, waits out failures and stops when told', async () => {
  let polls = 0;
  const { bot, calls, sleeps, logs } = harness((call) => {
    if (call.method !== 'getUpdates') return { status: 200 };
    polls++;
    if (polls === 1) return { status: 200, body: { ok: true, result: [message('/start', 'ru', 42, 'private', 10), message('hi', 'en', 42, 'private', 11)] } };
    if (polls === 2) return 'throw';
    if (polls === 3) return { status: 409, body: { ok: false, description: 'Conflict' } };
    if (polls === 4) return { status: 200, body: { ok: true, result: [{ update_id: 12, message: { chat: { id: 7, type: 'private' }, text: 'x' } }] } };
    bot.stop();
    return { status: 200, body: { ok: true, result: [] } };
  });
  await bot.run();
  const offsets = calls.filter((c) => c.method === 'getUpdates').map((c) => c.body.offset);
  assert.deepEqual(offsets, [0, 12, 12, 12, 13]);
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 3);
  assert.deepEqual(sleeps, [5_000, 30_000]);
  for (const line of logs) assert.ok(!line.includes(TOKEN));
});

test('an update that throws does not stop the bot', async () => {
  let polls = 0;
  const { bot, logs } = harness(
    (call) => {
      if (call.method !== 'getUpdates') return { status: 200 };
      polls++;
      if (polls === 1) return { status: 200, body: { ok: true, result: [message('/start', 'ru')] } };
      bot.stop();
      return { status: 200, body: { ok: true, result: [] } };
    },
    {
      playerLang: () => {
        throw new Error('database is closed');
      },
    },
  );
  await bot.run();
  assert.equal(polls, 2);
  assert.deepEqual(logs, ['bot: an update could not be answered']);
});

test('/support and /paysupport pass the message on; an empty one gets told how; a flood is turned away', async () => {
  const kept: { telegramId: number; name: string; kind: string; text: string }[] = [];
  let room = 2;
  const { bot, calls } = harness(undefined, {
    now: () => 77,
    support: (m) => {
      if (room-- <= 0) return false;
      kept.push({ telegramId: m.telegramId, name: m.name, kind: m.kind, text: m.text });
      assert.equal(m.at, 77);
      return true;
    },
  });
  const from = (text: string) => ({ update_id: 1, message: { chat: { id: 42, type: 'private' }, from: { id: 42, language_code: 'ru', first_name: 'Вера', username: 'vera' }, text } });
  await bot.handle(from('/support'));
  await bot.handle(from('/support@ThousandRealmsBot   Не приходит обоз\nс утра'));
  await bot.handle(from('/paysupport Не пришли кристаллы'));
  await bot.handle(from('/support ещё'));
  assert.deepEqual(kept, [
    { telegramId: 42, name: 'Вера @vera', kind: 'support', text: 'Не приходит обоз\nс утра' },
    { telegramId: 42, name: 'Вера @vera', kind: 'pay', text: 'Не пришли кристаллы' },
  ]);
  const answers = calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.body.text));
  assert.match(answers[0]!, /Напишите вопрос/);
  assert.match(answers[1]!, /Сообщение передано/);
  assert.match(answers[2]!, /Сообщение передано/);
  assert.match(answers[3]!, /Дождитесь ответа/);

  // The commands are listed only when support is on.
  await bot.setup();
  const commands = calls.find((c) => c.method === 'setMyCommands')!.body.commands as { command: string }[];
  assert.deepEqual(commands.map((c) => c.command), ['start', 'help', 'support', 'paysupport']);
  const plain = harness();
  await plain.bot.setup();
  assert.deepEqual((plain.calls.find((c) => c.method === 'setMyCommands')!.body.commands as { command: string }[]).map((c) => c.command), ['start', 'help']);
  await plain.bot.handle(from('/support помогите'));
  assert.match(String(plain.calls.at(-1)!.body.text), /кнопкой «Играть»/);
});

test('payments: the bot answers Telegram before the Stars are taken and tells the payer after', async () => {
  const problems: unknown[] = [];
  const asked: unknown[] = [];
  let flaky = 0;
  const { bot, calls, sleeps } = harness(undefined, {
    payments: {
      preCheckout: (query) => {
        asked.push(query);
        const id = (query as { id: string }).id;
        return id === 'good' ? { queryId: id, ok: true } : { queryId: id, ok: false, error: 'Счёт не действует' };
      },
      paid: (msg) => {
        const charge = (msg as { successful_payment: { telegram_payment_charge_id: string } }).successful_payment.telegram_payment_charge_id;
        if (charge === 'boom') throw new Error('database is locked');
        if (charge === 'flaky' && ++flaky < 3) throw new Error('database is locked');
        if (charge === 'twice') return { chatId: 42, text: '' };
        if (charge === 'lost') return { chatId: 42, text: 'Не зачислено', problem: { kind: 'unrecognized', payerId: 42, payment: {} } };
        return { chatId: 42, text: 'Зачислено' };
      },
    },
    alert: (problem) => problems.push(problem),
  });
  await bot.handle({ update_id: 1, pre_checkout_query: { id: 'good' } });
  await bot.handle({ update_id: 2, pre_checkout_query: { id: 'bad' } });
  assert.deepEqual(calls.map((c) => [c.method, c.body]), [
    ['answerPreCheckoutQuery', { pre_checkout_query_id: 'good', ok: true }],
    ['answerPreCheckoutQuery', { pre_checkout_query_id: 'bad', ok: false, error_message: 'Счёт не действует' }],
  ]);
  calls.length = 0;
  const pay = (charge: string) => ({ update_id: 3, message: { chat: { id: 42, type: 'private' }, from: { id: 42 }, successful_payment: { telegram_payment_charge_id: charge } } });
  await bot.handle(pay('ok'));
  await bot.handle(pay('twice'));
  await bot.handle(pay('lost'));
  assert.deepEqual(calls.map((c) => [c.method, c.body.text]), [
    ['sendMessage', 'Зачислено'],
    ['sendMessage', 'Не зачислено'],
  ]);
  assert.deepEqual(problems, [{ kind: 'unrecognized', payerId: 42, payment: {} }]);
  // A payment the server broke on is never quiet: the owner hears of it with the payment itself.
  await assert.rejects(bot.handle(pay('boom')), /database is locked/);
  assert.deepEqual(problems.at(-1), { kind: 'crashed', payerId: 42, payment: { telegram_payment_charge_id: 'boom' }, error: 'database is locked' });
  assert.equal(sleeps.length, 2, 'tried three times before giving up');
  // A passing failure is tried again: the third try credits, and the owner is not bothered.
  calls.length = 0;
  const told = problems.length;
  await bot.handle(pay('flaky'));
  assert.equal(flaky, 3);
  assert.deepEqual(calls.map((c) => c.body.text), ['Зачислено']);
  assert.equal(problems.length, told);
  // Telegram's note about a refund the owner made is not a payment.
  calls.length = 0;
  await bot.handle({ update_id: 4, message: { chat: { id: 42, type: 'private' }, from: { id: 42 }, refunded_payment: { telegram_payment_charge_id: 'ok' } } });
  assert.deepEqual(calls, []);
});

test('without payments the bot asks Telegram for messages only and ignores payment updates', async () => {
  const { bot, calls } = harness((call) => (call.method === 'getUpdates' ? { status: 200, body: { ok: true, result: [] } } : { status: 200 }));
  await bot.handle({ update_id: 1, pre_checkout_query: { id: 'x' } });
  assert.deepEqual(calls, []);
  const withPay = harness((call, n) => {
    if (call.method === 'getUpdates' && n > 1) withPay.bot.stop();
    return { status: 200, body: { ok: true, result: [] } };
  }, { payments: { preCheckout: () => null, paid: () => null } });
  await withPay.bot.run();
  assert.deepEqual(withPay.calls[0]!.body.allowed_updates, ['message', 'pre_checkout_query']);
});

test('/start with a parameter hands it on (an invitation), and a broken hand-off does not stop the greeting', async () => {
  const heard: [number, string][] = [];
  const { bot, calls } = harness(undefined, { heardStart: (id, param) => heard.push([id, param]) });
  await bot.handle(message('/start inv_Abc12345', 'ru', 77));
  await bot.handle(message('/start', 'ru', 78));
  assert.deepEqual(heard, [[77, 'inv_Abc12345']]);
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 2);

  const broken = harness(undefined, {
    heardStart: () => {
      throw new Error('database is locked');
    },
  });
  await broken.bot.handle(message('/start inv_Abc12345', 'ru', 77));
  assert.ok(broken.calls.some((c) => c.method === 'sendMessage'));
  assert.deepEqual(broken.logs, ['bot: a start parameter was not kept (database is locked)']);
});

test('the greeting and the help carry a News button to the channel; other answers do not', async () => {
  const CHANNEL = 'https://t.me/ThousandRealms';
  const { bot, calls } = harness(undefined, { channelUrl: CHANNEL, support: () => true });
  await bot.handle(message('/start', 'ru'));
  const hello = calls.find((c) => c.method === 'sendMessage');
  assert.deepEqual(hello?.body.reply_markup, {
    inline_keyboard: [[{ text: 'Играть', web_app: { url: APP } }, { text: 'Новости', url: CHANNEL }]],
  });
  await bot.handle(message('/help', 'en'));
  assert.deepEqual(calls.at(-1)?.body.reply_markup, {
    inline_keyboard: [[{ text: 'Play', web_app: { url: APP } }, { text: 'News', url: CHANNEL }]],
  });
  await bot.handle(message('/support Не приходит обоз', 'ru'));
  assert.deepEqual(calls.at(-1)?.body.reply_markup, { inline_keyboard: [[{ text: 'Играть', web_app: { url: APP } }]] });

  // Without the game's address the channel is still there; without both, no buttons at all.
  const newsOnly = harness(undefined, { appUrl: '', channelUrl: CHANNEL });
  await newsOnly.bot.handle(message('/start', 'ru'));
  assert.deepEqual(newsOnly.calls[0]?.body.reply_markup, { inline_keyboard: [[{ text: 'Новости', url: CHANNEL }]] });
  const none = harness(undefined, { appUrl: '', channelUrl: '' });
  await none.bot.handle(message('/start', 'ru'));
  assert.equal(none.calls[0]?.body.reply_markup, undefined);
});

test('/admin gives the owner the link to his panel; anybody else gets the help', async () => {
  const owner = harness(undefined, { ownerPanel: (telegramId) => (telegramId === 7 ? 'panel https://play.example.com/admin#key=k' : null) });
  await owner.bot.handle(message('/admin', 'ru', 7));
  const sent = owner.calls.filter((c) => c.method === 'sendMessage');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.body.text, 'panel https://play.example.com/admin#key=k');
  assert.equal(sent[0]!.body.reply_markup, undefined);

  await owner.bot.handle(message('/admin', 'ru', 8));
  const stranger = owner.calls.filter((c) => c.method === 'sendMessage');
  assert.equal(stranger.length, 2);
  assert.doesNotMatch(String(stranger[1]!.body.text), /admin#key/);
});
