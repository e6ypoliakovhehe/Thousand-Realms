import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TelegramCall } from './payments.ts';
import { createInviteShare } from './share.ts';

const T0 = 1_800_000_000_000;
const LINK = 'https://t.me/ThousandRealmsBot?startapp=inv_abcdefgh';

test('the bot prepares an invitation with the picture and a button to the link, in the player language, and hands it out again while it lives', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let reply: Awaited<ReturnType<TelegramCall>> = { ok: true, result: { id: 'msg-1', expiration_date: T0 / 1000 + 3600 }, description: '' };
  const clock = { now: T0 };
  const share = createInviteShare({
    call: async (method, params) => {
      calls.push({ method, params });
      return reply;
    },
    appUrl: 'https://game.example/',
    now: () => clock.now,
  });

  assert.equal(await share.prepare(77, LINK, 'en'), 'msg-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, 'savePreparedInlineMessage');
  const params = calls[0]!.params as { user_id: number; result: Record<string, unknown> };
  assert.equal(params.user_id, 77);
  assert.equal(params.result.type, 'photo');
  assert.equal(params.result.photo_url, 'https://game.example/client/share/invite-en.jpg');
  assert.match(String(params.result.caption), /^Let's play Thousand Realms together/);
  assert.deepEqual(params.result.reply_markup, { inline_keyboard: [[{ text: 'Play', url: LINK }]] });

  // The same message while it lives; another language is another message.
  assert.equal(await share.prepare(77, LINK, 'en'), 'msg-1');
  assert.equal(calls.length, 1);
  reply = { ok: true, result: { id: 'msg-2', expiration_date: T0 / 1000 + 3600 }, description: '' };
  assert.equal(await share.prepare(77, LINK, 'ru'), 'msg-2');
  assert.match(String((calls[1]!.params as { result: { caption: string } }).result.caption), /^Играем вместе/);

  // Close to its end it is prepared anew.
  clock.now = T0 + 55 * 60_000;
  reply = { ok: true, result: { id: 'msg-3', expiration_date: T0 / 1000 + 7200 }, description: '' };
  assert.equal(await share.prepare(77, LINK, 'en'), 'msg-3');

  reply = { ok: false, result: null, description: 'Bad Request' };
  assert.equal(await share.prepare(78, LINK, 'en'), null);
});
