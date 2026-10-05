import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { test } from 'node:test';
import { issueSession, verifySession } from './session.ts';
import { signInitData, verifyInitData } from './telegram.ts';

const BOT_TOKEN = '123456:TEST-TOKEN-not-a-real-one';
const NOW = 1_800_000_000;
const DAY = 86_400;

function validInitData(overrides: Record<string, string> = {}): string {
  return signInitData(
    {
      auth_date: String(NOW - 60),
      query_id: 'AAE-test',
      user: JSON.stringify({ id: 42, first_name: 'Лев', username: 'leo', language_code: 'ru' }),
      ...overrides,
    },
    BOT_TOKEN,
  );
}

test('the signature algorithm matches a vector computed independently', () => {
  // HMAC-SHA256(key = HMAC-SHA256("WebAppData", "token"), "auth_date=1\nuser=x"),
  // computed outside this code with OpenSSL and with Python's hmac module.
  const initData = signInitData({ user: 'x', auth_date: '1' }, 'token');
  assert.equal(
    new URLSearchParams(initData).get('hash'),
    '814fea7e70141f26b5f838478551adaf55db600e7d500cc6c2e95638384c9fe1',
  );
});

test('valid init data is accepted and the user is extracted', () => {
  const result = verifyInitData(validInitData({ start_param: 'ref_7' }), BOT_TOKEN, NOW, DAY);
  assert.ok(result.ok);
  assert.deepEqual(result.user, { id: 42, firstName: 'Лев', username: 'leo', languageCode: 'ru' });
  assert.equal(result.authDate, NOW - 60);
  assert.equal(result.startParam, 'ref_7');
});

test('tampered data, a wrong token and a missing hash are rejected', () => {
  const good = validInitData();
  const tampered = good.replace('%22id%22%3A42', '%22id%22%3A43');
  assert.notEqual(tampered, good);
  assert.deepEqual(verifyInitData(tampered, BOT_TOKEN, NOW, DAY), { ok: false, reason: 'bad_hash' });
  assert.deepEqual(verifyInitData(good, 'another:token', NOW, DAY), { ok: false, reason: 'bad_hash' });

  const params = new URLSearchParams(good);
  params.delete('hash');
  assert.deepEqual(verifyInitData(params.toString(), BOT_TOKEN, NOW, DAY), { ok: false, reason: 'no_hash' });
  params.set('hash', 'zz');
  assert.deepEqual(verifyInitData(params.toString(), BOT_TOKEN, NOW, DAY), { ok: false, reason: 'bad_hash' });
  assert.deepEqual(verifyInitData('', BOT_TOKEN, NOW, DAY), { ok: false, reason: 'malformed' });
  assert.deepEqual(verifyInitData(good, '', NOW, DAY), { ok: false, reason: 'malformed' });
});

test('old init data and data from the future are rejected', () => {
  const old = validInitData({ auth_date: String(NOW - 2 * DAY) });
  assert.deepEqual(verifyInitData(old, BOT_TOKEN, NOW, DAY), { ok: false, reason: 'expired' });
  const future = validInitData({ auth_date: String(NOW + 3600) });
  assert.deepEqual(verifyInitData(future, BOT_TOKEN, NOW, DAY), { ok: false, reason: 'expired' });
});

test('init data without a usable user is rejected', () => {
  const noUser = signInitData({ auth_date: String(NOW) }, BOT_TOKEN);
  assert.deepEqual(verifyInitData(noUser, BOT_TOKEN, NOW, DAY), { ok: false, reason: 'no_user' });
  const badJson = signInitData({ auth_date: String(NOW), user: '{oops' }, BOT_TOKEN);
  assert.deepEqual(verifyInitData(badJson, BOT_TOKEN, NOW, DAY), { ok: false, reason: 'malformed' });
  const badId = signInitData({ auth_date: String(NOW), user: JSON.stringify({ id: 'x' }) }, BOT_TOKEN);
  assert.deepEqual(verifyInitData(badId, BOT_TOKEN, NOW, DAY), { ok: false, reason: 'no_user' });
});

test('sessions verify until they expire and reject any change', () => {
  const secret = 'test-secret';
  const token = issueSession(42, secret, NOW, 3600);
  assert.deepEqual(verifySession(token, secret, NOW + 10), { playerId: 42, exp: NOW + 3600, iat: NOW });
  assert.equal(verifySession(token, secret, NOW + 3600), null);
  assert.equal(verifySession(token, 'other-secret', NOW), null);
  assert.equal(verifySession(`${token}x`, secret, NOW), null);
  assert.equal(verifySession('garbage', secret, NOW), null);
  assert.equal(verifySession('', secret, NOW), null);

  // A forged payload with the old signature must not pass.
  const forged = Buffer.from(JSON.stringify({ playerId: 1, exp: NOW + 9999 })).toString('base64url');
  assert.equal(verifySession(`${forged}.${token.split('.')[1]}`, secret, NOW), null);
});

test('a session tells when it began and how the player came in; an old token began at 0', () => {
  const secret = 'test-secret';
  assert.deepEqual(verifySession(issueSession(7, secret, NOW, 60, 'email'), secret, NOW), { playerId: 7, exp: NOW + 60, iat: NOW, via: 'email' });
  // A token made before sessions carried these fields is still good, and counts as begun long ago.
  const body = Buffer.from(JSON.stringify({ playerId: 7, exp: NOW + 60 })).toString('base64url');
  const { createHmac } = crypto;
  const old = `${body}.${createHmac('sha256', secret).update(body).digest().toString('base64url')}`;
  assert.deepEqual(verifySession(old, secret, NOW), { playerId: 7, exp: NOW + 60, iat: 0 });
  // An unknown way in is not trusted as one.
  const odd = Buffer.from(JSON.stringify({ playerId: 7, exp: NOW + 60, iat: NOW, via: 'magic' })).toString('base64url');
  const signed = `${odd}.${createHmac('sha256', secret).update(odd).digest().toString('base64url')}`;
  assert.deepEqual(verifySession(signed, secret, NOW), { playerId: 7, exp: NOW + 60, iat: NOW });
});
