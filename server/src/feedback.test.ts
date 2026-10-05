import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerFeedback } from './admin.ts';
import { contextLine, ownerText, readContext, readFeedback, readImage } from './feedback.ts';
import { createCity } from '../../shared/src/city.ts';
import { formatCoords } from '../../shared/src/format.ts';
import { loadBalance } from './loadBalance.ts';
import { ACCOUNT_ID_FROM } from './store/accountStore.ts';
import { FEEDBACK_IMAGES_KEPT, FEEDBACK_PER_HOUR } from './store/feedbackStore.ts';
import { openStore } from './store/store.ts';

const NOW = 1_800_000_000_000;
const balance = loadBalance();
const jpeg = (extra = 0): string => `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...new Array<number>(extra).fill(7)]).toString('base64')}`;

test('the context a page sends is cut to what is known: odd fields are dropped, never refused', () => {
  assert.deepEqual(readContext(null), {});
  assert.deepEqual(readContext([1, 2]), {});
  assert.deepEqual(
    readContext({
      release: 'NOT-HEX',
      platform: 'windows',
      client: 'iOS 17',
      screen: { w: 390.5, h: 844 },
      view: 'shop',
      x: 1000,
      y: 5,
      lang: 'russian',
      agent: 'a\u0000b'.repeat(200),
      errors: ['one', 2, '', 'three', 'four'],
    }),
    { agent: 'a b'.repeat(100), errors: ['one', 'three', 'four'] },
  );
  assert.deepEqual(readContext({ screen: { w: 390, h: 844, dpr: 2.625 }, x: 0, y: 999, view: 'army' }), {
    screen: { w: 390, h: 844, dpr: 2.63 },
    x: 0,
    y: 999,
    view: 'army',
  });
});

test('a picture is a JPEG or a PNG by its own bytes, and not too large', () => {
  assert.equal(readImage(undefined), null);
  assert.equal(readImage(''), null);
  assert.equal((readImage(jpeg()) as { type: string }).type, 'image/jpeg');
  const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]).toString('base64')}`;
  assert.equal((readImage(png) as { type: string }).type, 'image/png');
  // A PNG called a JPEG, an SVG, a GIF and a picture over the limit are all refused.
  assert.equal(readImage(png.replace('image/png', 'image/jpeg')), 'bad');
  assert.equal(readImage(`data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`), 'bad');
  assert.equal(readImage('data:image/gif;base64,R0lGODlh'), 'bad');
  assert.equal(readImage(jpeg(400 * 1024)), 'bad');
  assert.equal(readImage(42), 'bad');
});

test('the words keep their lines and lose control characters', () => {
  const read = readFeedback({ kind: 'bug', text: '\r\n Шаг 1\r\nШаг\u00072 \t ' });
  assert.ok(read.ok);
  assert.equal(read.input.text, 'Шаг 1\nШаг 2');
  assert.deepEqual(readFeedback({ kind: 'bug', text: 42 }), { ok: false, reason: 'bad_text' });
  assert.deepEqual(readFeedback({ text: 'Без вида' }), { ok: false, reason: 'bad_kind' });
});

test('the store limits reports per hour, keeps only the newest pictures and forgets a deleted player', () => {
  const store = openStore(':memory:');
  store.createPlayerWithCity(2, 'Боря', createCity(balance, NOW), 20, 20, NOW);
  const add = (playerId: number, at: number, image = false): number | null =>
    store.feedback.add({ playerId, kind: 'bug', text: 'Не работает', context: { view: 'city' }, image: image ? { type: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8, 0xff]) } : null, at });
  for (let i = 0; i < FEEDBACK_PER_HOUR; i++) assert.notEqual(add(1, NOW + i), null);
  assert.equal(add(1, NOW + 10), null);
  assert.notEqual(add(2, NOW + 10), null, 'the limit is each player’s own');
  assert.notEqual(add(1, NOW + 3_600_001), null);

  // Pictures beyond the newest FEEDBACK_IMAGES_KEPT lose their bytes but remember they had one.
  const first = add(2, NOW + 4 * 3_600_000, true)!;
  for (let i = 1; i <= FEEDBACK_IMAGES_KEPT; i++) add(1000 + i, NOW + 4 * 3_600_000, true);
  assert.equal(store.feedback.image(first), null);
  assert.equal(store.feedback.get(first)!.hasImage, true);
  assert.notEqual(store.feedback.image(first + 1), null);

  assert.equal(store.feedback.of(2, 10).length, 2);
  assert.deepEqual(store.feedback.list(500, false).length, 7 + 1 + FEEDBACK_IMAGES_KEPT);
  store.deletePlayer(2);
  assert.deepEqual(store.feedback.of(2, 10), []);
});

test('the owner reads a report in one message and answers it: in the game, and by the bot when the player has Telegram', async () => {
  const store = openStore(':memory:');
  // An account made outside Telegram (Р-092): Telegram only through a linked login.
  const vika = ACCOUNT_ID_FROM + 5;
  const gosha = ACCOUNT_ID_FROM + 6;
  store.createPlayerWithCity(vika, 'Вика', createCity(balance, NOW), 20, 20, NOW);
  store.accounts.addLogin('telegram', '555', vika, NOW);
  store.setPlayerLang(vika, 'en');
  const context = { view: 'map', x: 512, y: 204, platform: 'telegram' as const, client: 'android', screen: { w: 390, h: 844, dpr: 3 }, release: 'abc', errors: ['TypeError: boom'] };
  const id = store.feedback.add({ playerId: vika, kind: 'bug', text: 'Пропал обоз', context, image: null, at: NOW })!;
  const text = ownerText(store.feedback.get(id)!, 'Вика');
  assert.match(text, new RegExp(`^Ошибка №\\d+ от «Вика» \\(игрок ${vika}\\):\nПропал обоз`));
  assert.ok(text.includes(`экран map · ${formatCoords(512, 204)} · telegram (android) · 390×844@3 · выпуск abc`), text);
  assert.match(text, /TypeError: boom/);
  assert.match(text, new RegExp(`bug-answer ${id} `));
  assert.equal(contextLine({}), '');

  const sent: [number, string][] = [];
  const send = async (chat: number, words: string): Promise<boolean> => {
    sent.push([chat, words]);
    return true;
  };
  const answered = await answerFeedback(store, id, '  Нашли, чиним  ', send, NOW + 5);
  assert.equal(answered.delivered, true);
  assert.deepEqual(sent, [[555, 'Answer to your message “Пропал обоз”:\n\nНашли, чиним']]);
  assert.deepEqual([store.feedback.get(id)!.answer, store.feedback.get(id)!.answeredAt], ['Нашли, чиним', NOW + 5]);
  assert.deepEqual(store.feedback.list(10, false), []);

  // Without Telegram or without a bot the answer is still kept for the game to show.
  const other = store.feedback.add({ playerId: gosha, kind: 'idea', text: 'Добавьте драконов', context: {}, image: null, at: NOW })!;
  assert.equal((await answerFeedback(store, other, 'Подумаем', send, NOW)).delivered, false);
  assert.equal((await answerFeedback(store, other, 'Подумаем', null, NOW)).delivered, false);
  assert.equal(store.feedback.get(other)!.answer, 'Подумаем');
  await assert.rejects(answerFeedback(store, 999, 'x', send, NOW), /Сообщения 999 нет/);
  await assert.rejects(answerFeedback(store, other, '   ', send, NOW), /пустой/);
});
