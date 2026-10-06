import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { TELEGRAM_COPIES_FILE, TELEGRAM_COPY_KEEP_MS, sendBackupToOwner } from './backup.ts';
import { createOwnerAlerts, paymentProblemText } from './ownerAlerts.ts';
import type { OwnerAlertsDeps } from './ownerAlerts.ts';

const TOKEN = '123456:TEST-TOKEN-not-a-real-one';

interface Sent {
  method: string;
  json: Record<string, unknown> | null;
  form: FormData | null;
  /** The file, read while the request is on its way, as a real request reads it. */
  document: Buffer | null;
}

function fakeTelegram(answer: (sent: Sent) => number | 'throw' = () => 200) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const clock = { now: 1_000_000 };
  const fetch: OwnerAlertsDeps['fetch'] = async (url, init) => {
    assert.ok(url.startsWith(`https://api.telegram.org/bot${TOKEN}/`));
    const item: Sent = {
      method: url.split('/').pop()!,
      json: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
      form: typeof init.body === 'string' ? null : init.body,
      document: null,
    };
    const file = item.form?.get('document');
    if (file instanceof Blob) item.document = Buffer.from(await file.arrayBuffer());
    sent.push(item);
    const status = answer(item);
    if (status === 'throw') throw new Error(`connect ECONNREFUSED ${url}`);
    const result = item.method === 'sendDocument' ? { message_id: sent.length } : true;
    return { status, json: async () => (status === 200 ? { ok: true, result } : { ok: false, description: 'Bad Request: chat not found' }) };
  };
  const alerts = createOwnerAlerts({ botToken: TOKEN, ownerId: 42, fetch, now: () => clock.now, log: (m) => logs.push(m) });
  return { alerts, sent, logs, clock };
}

test('the owner hears of each kind of trouble once an hour, in his own chat', async () => {
  const { alerts, sent, clock } = fakeTelegram();
  alerts.alert('backup_failed', 'нет места');
  alerts.alert('backup_failed', 'нет места снова');
  alerts.alert('march_event', 'марш 7');
  clock.now += 3600_000 - 1;
  alerts.alert('backup_failed', 'ещё раз');
  clock.now += 1;
  alerts.alert('backup_failed', 'через час');
  alerts.alert('long', 'я'.repeat(10_000));
  await alerts.idle();
  assert.deepEqual(
    sent.map((s) => [s.method, s.json?.chat_id, String(s.json?.text).slice(0, 20)]),
    [
      ['sendMessage', 42, 'нет места'],
      ['sendMessage', 42, 'марш 7'],
      ['sendMessage', 42, 'через час'],
      ['sendMessage', 42, 'я'.repeat(20)],
    ],
  );
  assert.equal(String(sent[3]!.json?.text).length, 3500, 'a Telegram message holds no more');
});

test('a failure is logged without the token and stops nothing', async () => {
  const answers: Record<string, number | 'throw'> = { первое: 'throw', второе: 400, третье: 200 };
  const { alerts, sent, logs } = fakeTelegram((s) => answers[String(s.json?.text)]!);
  alerts.alert('a', 'первое');
  alerts.alert('b', 'второе');
  alerts.alert('c', 'третье');
  await alerts.idle();
  assert.equal(sent.length, 3);
  assert.deepEqual(logs, ['владельцу не отправлено (a): network', 'владельцу не отправлено (b): http_400: Bad Request: chat not found']);
  assert.ok(logs.every((line) => !line.includes(TOKEN)));
});

test('a player report reaches the owner every time, its picture after the words', async () => {
  const { alerts, sent } = fakeTelegram();
  alerts.say('Ошибка №1');
  alerts.say('Ошибка №1');
  alerts.sendPhoto(new Uint8Array([0xff, 0xd8, 0xff, 1]), 'image/jpeg', 'report-1.jpg', 'К сообщению №1');
  await alerts.idle();
  assert.deepEqual(sent.map((s) => s.method), ['sendMessage', 'sendMessage', 'sendPhoto']);
  const photo = sent[2]!.form!;
  assert.deepEqual([photo.get('chat_id'), photo.get('caption')], ['42', 'К сообщению №1']);
  const file = photo.get('photo') as File;
  assert.deepEqual([file.name, file.type, [...new Uint8Array(await file.arrayBuffer())]], ['report-1.jpg', 'image/jpeg', [0xff, 0xd8, 0xff, 1]]);
});

test('a backup copy goes to the owner packed, and the packed file does not stay behind', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-owner-'));
  try {
    const path = join(dir, 'thegame-20261005-030000.db');
    const data = Buffer.from('SQLite format 3\0'.repeat(1000));
    writeFileSync(path, data);
    const { alerts, sent } = fakeTelegram();
    assert.equal(await sendBackupToOwner(alerts, path, 1000), true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.method, 'sendDocument');
    const form = sent[0]!.form!;
    assert.equal(form.get('chat_id'), '42');
    assert.match(String(form.get('caption')), /thegame-20261005-030000\.db/);
    const file = form.get('document') as File;
    assert.equal(file.name, 'thegame-20261005-030000.db.gz');
    assert.deepEqual(gunzipSync(sent[0]!.document!), data);
    assert.deepEqual(readdirSync(dir).sort(), [TELEGRAM_COPIES_FILE, 'thegame-20261005-030000.db']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a copy too big for Telegram, or one that did not arrive, is told about in words', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-owner-'));
  try {
    const path = join(dir, 'thegame-20261005-030000.db');
    writeFileSync(path, Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7919) % 251)));
    const big = fakeTelegram();
    assert.equal(await sendBackupToOwner(big.alerts, path, 1000, 100), false);
    await big.alerts.idle();
    assert.deepEqual(big.sent.map((s) => s.method), ['sendMessage']);
    assert.match(String(big.sent[0]!.json?.text), /осталась только на сервере/);

    const lost = fakeTelegram((s) => (s.method === 'sendDocument' ? 'throw' : 200));
    assert.equal(await sendBackupToOwner(lost.alerts, path, 1000), false);
    await lost.alerts.idle();
    assert.deepEqual(lost.sent.map((s) => s.method), ['sendDocument', 'sendMessage']);
    assert.match(String(lost.sent[1]!.json?.text), /не дошла/);

    const missing = fakeTelegram();
    assert.equal(await sendBackupToOwner(missing.alerts, join(dir, 'nope.db'), 1000), false);
    await missing.alerts.idle();
    assert.match(String(missing.sent[0]!.json?.text), /не удалось отправить/);
    assert.deepEqual(readdirSync(dir), ['thegame-20261005-030000.db']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('copies leave the owner chat after a day and a half; one Telegram no longer lets go of is left to the owner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-owner-'));
  try {
    const path = join(dir, 'thegame-20261005-030000.db');
    writeFileSync(path, 'copy');
    const H = 3600_000;
    // Copies sent at 0, 10 and 41 hours (messages 1, 2, 3); Telegram refuses to delete message 1.
    const tg = fakeTelegram((s) => (s.method === 'deleteMessage' && s.json?.message_id === 1 ? 400 : 200));
    for (const at of [0, 10 * H, 41 * H]) assert.ok(await sendBackupToOwner(tg.alerts, path, at));
    assert.ok(await sendBackupToOwner(tg.alerts, path, 47 * H));
    await tg.alerts.idle();
    // At 41 h copy 1 was due: refused, kept to try again. At 47 h it is refused again and kept
    // for its last hour; copy 2, now 37 h old, goes.
    assert.equal(TELEGRAM_COPY_KEEP_MS, 36 * H);
    const deletes = tg.sent.filter((s) => s.method === 'deleteMessage').map((s) => s.json?.message_id);
    assert.deepEqual(deletes, [1, 1, 2]);
    const list = JSON.parse(readFileSync(join(dir, TELEGRAM_COPIES_FILE), 'utf8')) as { messageId: number; at: number }[];
    assert.deepEqual(list.map((c) => c.at), [0, 41 * H, 47 * H]);
    // Past 48 hours it is dropped from the list and the owner is asked to remove it himself.
    assert.ok(await sendBackupToOwner(tg.alerts, path, 48 * H));
    await tg.alerts.idle();
    assert.match(String(tg.sent.at(-1)?.json?.text), /Удалите их сами/);
    const after = JSON.parse(readFileSync(join(dir, TELEGRAM_COPIES_FILE), 'utf8')) as { messageId: number; at: number }[];
    assert.deepEqual(after.map((c) => c.at), [41 * H, 47 * H, 48 * H]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a payment problem reads with the command that gives the Stars back', () => {
  const lost = paymentProblemText({ kind: 'not_credited', payerId: 42, stars: 250, orderId: 7, chargeId: 'ch-1', reason: 'no_order' });
  assert.match(lost, /250 Stars от 42 не зачислена: заказ не найден \(заказ 7\)/);
  assert.match(lost, /npm run admin -- refund ch-1$/);
  assert.match(paymentProblemText({ kind: 'crashed', payerId: 42, payment: { telegram_payment_charge_id: 'c' }, error: 'locked' }), /от 42 .*ошибки сервера: .*"c".* — locked\. Вернуть Stars: npm run admin -- refund c 42$/);
  assert.match(paymentProblemText({ kind: 'unrecognized', payerId: 9, payment: { x: 1 } }), /от 9: \{"x":1\}/);
});

test('a flood of reports while Telegram is slow is cut: pictures first, then words, never the copies', async () => {
  const { alerts, sent, logs } = fakeTelegram();
  for (let i = 0; i < 300; i++) {
    alerts.say(`сообщение ${i}`);
    alerts.sendPhoto(new Uint8Array([0xff, 0xd8, 0xff, 1]), 'image/jpeg', `r${i}.jpg`, '');
  }
  await alerts.idle();
  assert.equal(sent.length, 200, 'no more than 200 wait at once');
  assert.ok(sent.filter((s) => s.method === 'sendPhoto').length <= 10, 'pictures stop first');
  assert.ok(logs.some((line) => line.endsWith('очередь полна')));
  // Once the queue has drained, everything is sent again.
  alerts.sendPhoto(new Uint8Array([0xff, 0xd8, 0xff, 1]), 'image/jpeg', 'after.jpg', '');
  await alerts.idle();
  assert.equal(sent.at(-1)!.method, 'sendPhoto');
});
