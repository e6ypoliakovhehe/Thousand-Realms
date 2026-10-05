import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from 'node:crypto';
import { test } from 'node:test';
import { checkSubscription, createPushNotifier, encryptPayload, generateVapidKeys, isVapidKeys, vapidAuthorization } from './webpush.ts';
import type { PushSubRow } from '../store/accountStore.ts';

const b64 = (text: string): Buffer => Buffer.from(text, 'base64url');

test('a message is encrypted exactly as in the example of RFC 8291 (appendix A)', () => {
  const body = encryptPayload(
    Buffer.from('When I grow up, I want to be a watermelon'),
    b64('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'),
    b64('BTBZMqHH6r4Tts7J_aSIgg'),
    { senderPrivate: b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: b64('DGv6ra1nlYgDCS1FRnbzlw') },
  );
  assert.equal(
    body.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});

/** What a browser does with a message: the other half of RFC 8291, written apart from the sender. */
function decrypt(body: Buffer, ua: ReturnType<typeof createECDH>, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest();
  const secret = ua.computeSecret(asPublic);
  const ikm = hmac(hmac(auth, secret), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const sealed = body.subarray(21 + idlen);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  assert.equal(plain[plain.length - 1], 2, 'the single record ends with the last-record delimiter');
  return plain.subarray(0, plain.length - 1).toString('utf8');
}

test('a browser reads the message with its own key, and every message has a fresh sender key and salt', () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = Buffer.alloc(16, 7);
  const one = encryptPayload(Buffer.from('Войско идёт к вашему замку'), ua.getPublicKey(), auth);
  const two = encryptPayload(Buffer.from('Войско идёт к вашему замку'), ua.getPublicKey(), auth);
  assert.equal(decrypt(one, ua, auth), 'Войско идёт к вашему замку');
  assert.notDeepEqual(one.subarray(0, 86), two.subarray(0, 86));
});

test('the VAPID token is signed by the server key for the push service of the endpoint', () => {
  const keys = generateVapidKeys();
  assert.ok(isVapidKeys(keys));
  assert.equal(isVapidKeys({ publicKey: 'x', privateKey: keys.privateKey }), false);
  const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, 'https://game.example', 1_800_000_000);
  const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  assert.ok(match, header);
  const [, head, claims, signature, k] = match;
  assert.equal(k, keys.publicKey);
  assert.deepEqual(JSON.parse(b64(head!).toString()), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(b64(claims!).toString()), { aud: 'https://fcm.googleapis.com', exp: 1_800_000_000 + 12 * 3600, sub: 'https://game.example' });
  const pub = b64(keys.publicKey);
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, b64(signature!)));
});

test('only a subscription of a known push service is taken', () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const keys = { p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') };
  assert.ok(checkSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }));
  assert.ok(checkSubscription({ endpoint: 'https://web.push.apple.com/QGx', keys }));
  assert.ok(checkSubscription({ endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/x', keys }));
  // The server never calls an address of the player's choosing.
  assert.equal(checkSubscription({ endpoint: 'https://evil.example/fcm.googleapis.com', keys }), null);
  assert.equal(checkSubscription({ endpoint: 'https://googleapis.com.evil.example/x', keys }), null);
  assert.equal(checkSubscription({ endpoint: 'http://fcm.googleapis.com/x', keys }), null);
  assert.equal(checkSubscription({ endpoint: 'https://fcm.googleapis.com:8443/x', keys }), null);
  assert.equal(checkSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { ...keys, auth: 'AAAA' } }), null);
  assert.equal(checkSubscription({ endpoint: 'https://storage.googleapis.com/bucket/x', keys }), null);
  assert.equal(checkSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { ...keys, p256dh: Buffer.alloc(65, 5).toString('base64url') } }), null);
  assert.equal(checkSubscription(null), null);
  assert.equal(checkSubscription('https://fcm.googleapis.com/x'), null);
});

test('notifications go to every browser of the player, with pauses, and a browser that left is forgotten', async () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = Buffer.alloc(16, 3);
  const sub = (endpoint: string): PushSubRow => ({ endpoint, playerId: 1, p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url'), createdAt: 0 });
  let subs = [sub('https://fcm.googleapis.com/a'), sub('https://fcm.googleapis.com/gone')];
  const sent: { url: string; headers: Record<string, string>; text: string }[] = [];
  let clock = 1_000_000;
  const push = createPushNotifier({
    keys: generateVapidKeys(),
    subject: 'https://game.example',
    subsOf: (playerId) => (playerId === 1 ? subs : []),
    removeSub: (endpoint) => {
      subs = subs.filter((one) => one.endpoint !== endpoint);
    },
    fetch: async (url, init) => {
      sent.push({ url, headers: init.headers, text: decrypt(Buffer.from(init.body), ua, auth) });
      return { status: url.endsWith('/gone') ? 410 : 201 };
    },
    now: () => clock,
    sleep: async () => {},
  });
  push.notify(1, { kind: 'incoming', attackerName: 'Враг', arriveAt: clock + 90_000, at: clock }, 'en');
  await push.idle();
  assert.equal(sent.length, 2);
  const message = JSON.parse(sent[0]!.text) as { title: string; body: string; tag: string };
  assert.equal(message.title, 'Thousand Realms');
  assert.equal(message.tag, 'incoming');
  assert.match(message.body, /Враг/);
  assert.equal(sent[0]!.headers.ttl, '90');
  assert.equal(sent[0]!.headers.urgency, 'high');
  assert.equal(sent[0]!.headers['content-encoding'], 'aes128gcm');
  assert.deepEqual(subs.map((one) => one.endpoint), ['https://fcm.googleapis.com/a']);

  // The same kind of news a minute later is not sent again; after the pause it is.
  push.notify(1, { kind: 'incoming', attackerName: 'Враг', arriveAt: clock + 90_000, at: clock }, 'en');
  await push.idle();
  assert.equal(sent.length, 2);
  clock += 3 * 60_000;
  push.notify(1, { kind: 'caravans_home' }, 'ru');
  push.notify(2, { kind: 'caravans_home' }, 'ru');
  await push.idle();
  assert.equal(sent.length, 3);
  assert.equal(sent[2]!.headers.ttl, String(30 * 60));
});
