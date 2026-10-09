import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import type { AccountResponse, LoginResponse } from '../../shared/src/protocol.ts';
import { EMAIL_CODES_PER_DAY, EMAIL_CODE_TRIES, EMAIL_FAILS_PER_DAY, EMAIL_RESEND_MS, TELEGRAM_LINK_TTL_MS, normalEmail } from './accounts.ts';
import type { Entered, LinkOffer } from './accounts.ts';
import { createApp } from './app.ts';
import { signInitData } from './auth/telegram.ts';
import type { Config } from './config.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { Mailer } from './notify/mail.ts';
import { ACCOUNT_ID_FROM, ACCOUNT_SCHEMA } from './store/accountStore.ts';
import { openStore } from './store/store.ts';
import { MIGRATIONS } from './store/migrations.ts';

const balance = loadBalance();
const T0 = 1_800_000_000_000;

function world(options: { mailer?: Mailer | null } = {}) {
  const store = openStore(':memory:');
  const clock = { now: T0 };
  const game = createGame({
    store,
    balance,
    worldSeed: 777,
    now: () => clock.now,
    devCodes: options.mailer === undefined,
    mailer: options.mailer ?? null,
    gameLink: (param) => `https://t.me/ThousandRealmsBot?startapp=${param}`,
  });
  return { store, clock, game, accounts: game.accounts };
}

/** Asks for a code and logs in with it. */
async function byEmail(w: ReturnType<typeof world>, email: string): Promise<Entered> {
  const sent = await w.accounts.sendEmailCode(email, 'ru', null);
  assert.ok(sent.ok && sent.devCode, JSON.stringify(sent));
  const entered = w.accounts.loginByEmail(email, sent.devCode, 'ru', undefined);
  assert.ok(!('error' in entered), JSON.stringify(entered));
  return entered;
}

const tg = (id: number, firstName = `Tg ${id}`) => ({ id, firstName, languageCode: 'ru' });

/** A login that let the player in, not one that asks him about a link first. */
function inside(result: Entered | LinkOffer): Entered {
  assert.ok(!('offer' in result), JSON.stringify(result));
  return result;
}

test('the upgrade writes a Telegram login for every player made before accounts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-'));
  try {
    const path = join(dir, 'old.db');
    const fresh = openStore(path);
    fresh.createPlayerWithCity(42, 'Старый', createCity(balance, T0), 10, 10, T0);
    fresh.createPlayerWithCity(43, 'Другой', createCity(balance, T0), 12, 10, T0);
    fresh.close();
    // The world as the release before accounts left it, before the bosses too.
    const db = new DatabaseSync(path);
    db.exec(`
      DROP TABLE player_nets; DROP TABLE identity_changes; ALTER TABLE referrals DROP COLUMN severed_at; DROP TABLE gift_letters; DROP TABLE gifts;
      DROP TRIGGER march_boxes_insert; DROP TRIGGER march_boxes_update; ALTER TABLE marches DROP COLUMN via;
      DROP TABLE suspects; DROP TABLE transfers; DROP TABLE action_log;
      DROP TABLE player_sources; DROP TABLE source_pending;
      DROP TABLE email_limits; DROP TABLE server_keys; DROP TABLE push_subs; DROP TABLE link_codes; DROP TABLE email_codes; DROP TABLE logins;
      ALTER TABLE players DROP COLUMN sessions_from;
      ALTER TABLE activity DROP COLUMN sessions; ALTER TABLE activity DROP COLUMN seconds; ALTER TABLE crystal_ledger DROP COLUMN refund_claimed;
      DROP TABLE feedback; DROP TABLE fog; DROP TABLE forts; DROP TABLE bosses; DROP TABLE alliance_points_log; ALTER TABLE alliances DROP COLUMN points; ALTER TABLE alliances DROP COLUMN center_level; ALTER TABLE alliances DROP COLUMN trophies;
      PRAGMA user_version = ${MIGRATIONS.indexOf(ACCOUNT_SCHEMA)};
    `);
    db.close();
    const store = openStore(path);
    assert.deepEqual(store.accounts.loginsOf(42), [{ kind: 'telegram', key: '42', createdAt: T0 }]);
    assert.equal(store.accounts.ownerOf('telegram', '43'), 43);
    assert.equal(store.accounts.telegramOf(42), 42);
    assert.equal(store.accounts.sessionsFrom(42), 0);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a Telegram player keeps his number; a guest and an e-mail player get numbers Telegram never gives', async () => {
  const w = world();
  const old = inside(w.accounts.telegram(tg(77, 'Лев')));
  assert.equal(old.player.id, 77);
  assert.equal(old.via, 'telegram');
  assert.equal(inside(w.accounts.telegram(tg(77))).player.id, 77);

  const guest = w.accounts.guest(undefined, 'en')!;
  assert.equal(guest.player.id, ACCOUNT_ID_FROM + 1);
  // Nameless accounts are numbered from one, in their own language.
  assert.equal(guest.player.name, 'Player 1');
  assert.equal(w.game.lang(guest.player.id), 'en');
  assert.match(guest.guestSecret!, /^[A-Za-z0-9_-]{43}$/);

  const mail = await byEmail(w, '  Leo@Example.COM ');
  assert.equal(mail.player.id, ACCOUNT_ID_FROM + 2);
  assert.equal(mail.player.name, 'Игрок 2');
  assert.ok(w.store.getCity(mail.player.id), 'a castle stands on the map');
});

test('a guest comes back with the secret of his device, and only with it', () => {
  const w = world();
  const made = w.accounts.guest(null, 'ru')!;
  const again = w.accounts.guest(made.guestSecret, 'ru')!;
  assert.equal(again.player.id, made.player.id);
  assert.equal(again.guestSecret, undefined);
  assert.equal(w.accounts.guest('x'.repeat(43), 'ru'), null);
  assert.equal(w.accounts.guest('short', 'ru'), null);
  assert.equal(w.accounts.guest(42, 'ru'), null);
});

test('an e-mail code works once, for ten minutes, for five guesses, and comes no more than once a minute', async () => {
  const w = world();
  assert.deepEqual(await w.accounts.sendEmailCode('not an address', 'ru', null), { ok: false, reason: 'bad_email' });
  const sent = await w.accounts.sendEmailCode('a@b.co', 'ru', null);
  assert.ok(sent.ok && sent.devCode);
  assert.deepEqual(await w.accounts.sendEmailCode('A@B.co', 'ru', null), { ok: false, reason: 'too_soon' });
  const wrong = sent.devCode === '000000' ? '000001' : '000000';
  assert.deepEqual(w.accounts.loginByEmail('a@b.co', wrong, 'ru', undefined), { error: 'bad_code' });
  assert.deepEqual(w.accounts.loginByEmail('a@b.co', 'abc', 'ru', undefined), { error: 'bad_code' });
  const first = w.accounts.loginByEmail('a@b.co', sent.devCode, 'ru', undefined);
  assert.ok(!('error' in first));
  // Used up.
  assert.deepEqual(w.accounts.loginByEmail('a@b.co', sent.devCode, 'ru', undefined), { error: 'code_expired' });

  w.clock.now += EMAIL_RESEND_MS;
  const second = await w.accounts.sendEmailCode('a@b.co', 'ru', null);
  assert.ok(second.ok && second.devCode);
  for (let i = 1; i < EMAIL_CODE_TRIES; i++) assert.deepEqual(w.accounts.loginByEmail('a@b.co', wrong === second.devCode ? '111111' : wrong, 'ru', undefined), { error: 'bad_code' });
  assert.deepEqual(w.accounts.loginByEmail('a@b.co', wrong === second.devCode ? '111111' : wrong, 'ru', undefined), { error: 'too_many_tries' });
  // After five wrong guesses even the right code is gone.
  assert.deepEqual(w.accounts.loginByEmail('a@b.co', second.devCode, 'ru', undefined), { error: 'code_expired' });

  w.clock.now += EMAIL_RESEND_MS;
  const third = await w.accounts.sendEmailCode('a@b.co', 'ru', null);
  assert.ok(third.ok);
  w.clock.now += 10 * 60_000;
  assert.deepEqual(w.accounts.loginByEmail('a@b.co', third.devCode, 'ru', undefined), { error: 'code_expired' });
});

test('the same address leads to the same castle; the letter is in the player language and holds the code', async () => {
  const letters: { to: string; subject: string; text: string }[] = [];
  let working = true;
  const w = world({ mailer: { send: async (to, subject, text) => (letters.push({ to, subject, text }), working) } });
  const sent = await w.accounts.sendEmailCode('Hero@Mail.example', 'en', null);
  assert.deepEqual(sent, { ok: true });
  assert.equal(letters[0]!.to, 'hero@mail.example');
  const code = /(\d{6})/.exec(letters[0]!.subject)![1]!;
  assert.match(letters[0]!.text, new RegExp(`code.*${code}`, 'i'));
  const one = w.accounts.loginByEmail('hero@mail.example', code, 'en', undefined);
  assert.ok(!('error' in one));
  w.clock.now += EMAIL_RESEND_MS;
  await w.accounts.sendEmailCode('hero@mail.example', 'en', null);
  const two = w.accounts.loginByEmail('hero@mail.example', /(\d{6})/.exec(letters[1]!.subject)![1]!, 'en', undefined);
  assert.ok(!('error' in two));
  assert.equal(two.player.id, one.player.id);

  // A letter that did not leave lets the player ask again at once.
  working = false;
  assert.deepEqual(await w.accounts.sendEmailCode('other@mail.example', 'ru', null), { ok: false, reason: 'mail_failed' });
  working = true;
  assert.deepEqual(await w.accounts.sendEmailCode('other@mail.example', 'ru', null), { ok: true });
  // Without a mailer and outside development there is no e-mail login at all.
  const closed = world({ mailer: null });
  assert.equal(closed.accounts.emailLogin(), false);
  assert.deepEqual(await closed.accounts.sendEmailCode('a@b.co', 'ru', null), { ok: false, reason: 'email_off' });
});

test('a Telegram player links an address and comes into the same castle by it, crystals and all', async () => {
  const w = world();
  const player = inside(w.accounts.telegram(tg(500))).player;
  w.store.changeCrystals({ playerId: 500, delta: 120, reason: 'grant', ref: null, note: null, at: T0 });
  const sent = await w.accounts.sendEmailCode('me@home.example', 'ru', 500);
  assert.ok(sent.ok && sent.devCode);
  // A code sent to link is not a code to log in with, and nobody else can use it to link.
  assert.deepEqual(w.accounts.loginByEmail('me@home.example', sent.devCode, 'ru', undefined), { error: 'code_expired' });
  assert.deepEqual(w.accounts.linkEmail(501, 'me@home.example', sent.devCode), { ok: false, reason: 'code_expired' });
  assert.deepEqual(w.accounts.linkEmail(500, 'me@home.example', sent.devCode), { ok: true });
  assert.deepEqual(await w.accounts.sendEmailCode('second@home.example', 'ru', 500), { ok: false, reason: 'has_email' });

  const browser = await byEmail(w, 'ME@home.example');
  assert.equal(browser.player.id, player.id);
  assert.equal(w.store.crystals(browser.player.id), 120);
  assert.deepEqual(
    w.accounts.view(500, 'email').logins.map(({ kind, label, current }) => [kind, label, current]),
    [
      ['telegram', '', false],
      ['email', 'me@home.example', true],
    ],
  );

  // An address with a castle of its own cannot be linked to another.
  inside(w.accounts.telegram(tg(600)));
  assert.deepEqual(await w.accounts.sendEmailCode('me@home.example', 'ru', 600), { ok: false, reason: 'email_taken' });
});

test('a link into the bot ties Telegram to an account made in the browser, once and only for a Telegram with no castle', () => {
  const w = world();
  const guest = w.accounts.guest(undefined, 'ru')!;
  const made = w.accounts.telegramLink(guest.player.id);
  assert.ok(made.ok);
  const param = new URL(made.link).searchParams.get('startapp')!;
  assert.match(param, /^link_[A-Za-z0-9_-]{22}$/);

  // A Telegram with a castle of its own stays in it, and the link is used up.
  inside(w.accounts.telegram(tg(900)));
  const taken = inside(w.accounts.telegram(tg(900), param));
  assert.equal(taken.player.id, 900);
  assert.equal(taken.notice, 'telegram_taken');
  assert.equal(w.accounts.hasTelegram(guest.player.id), false);

  const fresh = w.accounts.telegramLink(guest.player.id);
  assert.ok(fresh.ok);
  const freshParam = new URL(fresh.link).searchParams.get('startapp')!;
  // The player is asked first: somebody else's link must not take his Telegram, and its Stars, away.
  assert.deepEqual(w.accounts.telegram(tg(901, 'Вера'), freshParam), { offer: { name: guest.player.name } });
  assert.equal(w.store.getPlayer(901), null, 'nothing is made before he answers');
  const linked = inside(w.accounts.telegram(tg(901, 'Вера'), freshParam, 'yes'));
  assert.equal(linked.player.id, guest.player.id);
  assert.equal(linked.notice, 'telegram_linked');
  // The account takes the Telegram name; the bot and the shop now reach it.
  assert.equal(linked.player.name, 'Вера');
  assert.equal(w.store.accounts.telegramOf(guest.player.id), 901);
  assert.equal(w.store.accounts.playerOfTelegram(901), guest.player.id);
  assert.equal(w.store.getPlayer(901), null, 'no castle was made for that Telegram');
  assert.deepEqual(w.accounts.telegramLink(guest.player.id), { ok: false, reason: 'has_telegram' });
  // Used again, the link makes no difference: the Telegram is already in.
  assert.equal(inside(w.accounts.telegram(tg(901), freshParam)).notice, 'link_expired');

  // An old link: the newcomer gets a castle of his own and hears why.
  const other = w.accounts.guest(undefined, 'ru')!;
  const late = w.accounts.telegramLink(other.player.id);
  assert.ok(late.ok);
  w.clock.now += TELEGRAM_LINK_TTL_MS;
  const expired = inside(w.accounts.telegram(tg(902), new URL(late.link).searchParams.get('startapp')!));
  assert.equal(expired.player.id, 902);
  assert.equal(expired.notice, 'link_expired');

  // A player who says no gets a castle of his own, and the link is used up.
  const third = w.accounts.guest(undefined, 'ru')!;
  const refused = w.accounts.telegramLink(third.player.id);
  assert.ok(refused.ok);
  const refusedParam = new URL(refused.link).searchParams.get('startapp')!;
  const own = inside(w.accounts.telegram(tg(903), refusedParam, 'no'));
  assert.equal(own.player.id, 903);
  assert.equal(own.notice, undefined);
  assert.equal(w.accounts.hasTelegram(third.player.id), false);
  assert.equal(inside(w.accounts.telegram(tg(904), refusedParam)).notice, 'link_expired');
});

test('a way in is unlinked only if it is not the one in use and not the last; the account sessions end', async () => {
  const w = world();
  inside(w.accounts.telegram(tg(300)));
  assert.deepEqual(w.accounts.unlink(300, 'telegram', 'telegram'), { ok: false, reason: 'current_login' });
  assert.deepEqual(w.accounts.unlink(300, 'dev', 'telegram'), { ok: false, reason: 'last_login' });
  assert.deepEqual(w.accounts.unlink(300, 'telegram', 'email'), { ok: false, reason: 'no_login' });
  assert.deepEqual(w.accounts.unlink(300, 'telegram', 'magic'), { ok: false, reason: 'no_login' });
  const sent = await w.accounts.sendEmailCode('t@t.example', 'ru', 300);
  assert.ok(sent.ok);
  assert.ok(w.accounts.linkEmail(300, 't@t.example', sent.devCode).ok);
  assert.ok(w.accounts.sessionValid(300, T0 / 1000));
  assert.equal(w.accounts.sessionValid(300, T0 / 1000 - 3600), false, 'older than the account: a deleted one had this number');
  assert.ok(w.accounts.sessionValid(300, 0), 'a token from before sessions knew when they began');

  w.clock.now += 5000;
  assert.deepEqual(w.accounts.unlink(300, 'email', 'telegram'), { ok: true });
  assert.equal(w.accounts.sessionValid(300, T0 / 1000), false, 'a session from before the unlinking is over');
  assert.equal(w.accounts.sessionValid(300, Math.floor(w.clock.now / 1000)), false, 'nor one made in the same second');
  assert.equal(w.accounts.sessionValid(300, w.accounts.sessionStart(300)), true);
  assert.equal(w.store.accounts.telegramOf(300), null, 'the bot no longer writes to that Telegram');

  // That Telegram comes back: a new castle, under a new number, for the old one is taken.
  const back = inside(w.accounts.telegram(tg(300)));
  assert.equal(back.player.id, ACCOUNT_ID_FROM + 1);
  assert.equal(w.store.accounts.playerOfTelegram(300), back.player.id);
  const byMail = await byEmail(w, 't@t.example');
  assert.equal(byMail.player.id, 300);
});

test('deleting an account erases its ways in, its codes and its browsers', async () => {
  const w = world();
  const guest = w.accounts.guest(undefined, 'ru')!;
  const id = guest.player.id;
  const sent = await w.accounts.sendEmailCode('gone@x.example', 'ru', id);
  assert.ok(sent.ok);
  assert.ok(w.accounts.telegramLink(id).ok);
  w.accounts.subscribePush(id, { endpoint: 'https://fcm.googleapis.com/x', p256dh: 'p', auth: 'a' });
  assert.ok(w.game.deleteAccount(id).ok);
  assert.equal(w.accounts.guest(guest.guestSecret, 'ru'), null);
  assert.deepEqual(w.store.accounts.loginsOf(id), []);
  assert.deepEqual(w.store.accounts.pushSubsOf(id), []);
  assert.equal(w.store.accounts.emailCode('gone@x.example'), null);
});

test('a deleted account number is never given again, so its old sessions open nobody', () => {
  const w = world();
  const first = w.accounts.guest(undefined, 'ru')!;
  assert.ok(w.game.deleteAccount(first.player.id).ok);
  const next = w.accounts.guest(undefined, 'ru')!;
  assert.equal(next.player.id, first.player.id + 1);
});

test('one address gets ten codes and twenty wrong guesses a day, then waits for tomorrow', async () => {
  const w = world();
  const wrongOf = (code: string): string => (code === '000000' ? '000001' : '000000');
  let fails = 0;
  for (let i = 0; i < EMAIL_CODES_PER_DAY; i++) {
    const sent = await w.accounts.sendEmailCode('target@x.example', 'ru', null);
    assert.ok(sent.ok && sent.devCode, `code ${i}: ${JSON.stringify(sent)}`);
    for (let k = 0; k < 2 && fails < EMAIL_FAILS_PER_DAY; k++, fails++) w.accounts.loginByEmail('target@x.example', wrongOf(sent.devCode), 'ru', undefined);
    w.clock.now += EMAIL_RESEND_MS;
  }
  assert.equal(fails, EMAIL_FAILS_PER_DAY);
  assert.deepEqual(await w.accounts.sendEmailCode('target@x.example', 'ru', null), { ok: false, reason: 'email_locked' });
  // The other addresses do not pay for it.
  assert.ok((await w.accounts.sendEmailCode('other@x.example', 'ru', null)).ok);
  w.clock.now += 86_400_000;
  const sent = await w.accounts.sendEmailCode('target@x.example', 'ru', null);
  assert.ok(sent.ok && sent.devCode);
  assert.ok(!('error' in w.accounts.loginByEmail('target@x.example', sent.devCode, 'ru', undefined)));
});

test('a code that ran out of guesses for the day is refused even when right', async () => {
  const w = world();
  for (let i = 0; i < EMAIL_FAILS_PER_DAY / EMAIL_CODE_TRIES; i++) {
    const sent = await w.accounts.sendEmailCode('t@x.example', 'ru', null);
    assert.ok(sent.ok && sent.devCode);
    const wrong = sent.devCode === '000000' ? '000001' : '000000';
    for (let k = 0; k < EMAIL_CODE_TRIES; k++) w.accounts.loginByEmail('t@x.example', wrong, 'ru', undefined);
    w.clock.now += EMAIL_RESEND_MS;
  }
  assert.deepEqual(await w.accounts.sendEmailCode('t@x.example', 'ru', null), { ok: false, reason: 'email_locked' });
});

test('a session from before sessions named their way came by Telegram, and cannot unlink it', async () => {
  const w = world();
  inside(w.accounts.telegram(tg(310)));
  const sent = await w.accounts.sendEmailCode('old@t.example', 'ru', 310);
  assert.ok(sent.ok && w.accounts.linkEmail(310, 'old@t.example', sent.devCode).ok);
  assert.deepEqual(w.accounts.unlink(310, undefined, 'telegram'), { ok: false, reason: 'current_login' });
  assert.deepEqual(w.accounts.unlink(310, undefined, 'email'), { ok: true });
});

test('crystals bought with Stars go to the account the paying Telegram is linked to', () => {
  const w = world();
  const guest = w.accounts.guest(undefined, 'ru')!;
  const link = w.accounts.telegramLink(guest.player.id);
  assert.ok(link.ok);
  inside(w.accounts.telegram(tg(4242), new URL(link.link).searchParams.get('startapp')!, 'yes'));
  const order = w.store.createStarOrder({ playerId: guest.player.id, stars: 50, crystals: 500, at: T0 });
  const paid = w.store.recordStarPayment({ orderId: order, payerId: 4242, chargeId: 'ch1', stars: 50, at: T0 });
  assert.deepEqual(paid, { ok: true, balance: 500, crystals: 500 });
  assert.equal(w.store.crystals(guest.player.id), 500);
  // Somebody else's Telegram cannot pay the order into his own account.
  inside(w.accounts.telegram(tg(5151)));
  const other = w.store.createStarOrder({ playerId: guest.player.id, stars: 50, crystals: 500, at: T0 });
  assert.deepEqual(w.store.recordStarPayment({ orderId: other, payerId: 5151, chargeId: 'ch2', stars: 50, at: T0 }), { ok: false, reason: 'not_his' });
  // A refund takes the crystals back from the account, and the Stars go to the Telegram that paid.
  assert.equal(w.store.starPayment('ch1')!.payerId, 4242);
  assert.equal(w.store.refundStarPayment('ch1', T0 + 1, 1)!.taken, 500);
  assert.equal(w.store.crystals(guest.player.id), 0);
});

test('an address is kept trimmed and in lower case; anything else is no address', () => {
  assert.equal(normalEmail(' A.B+c@Example.ORG '), 'a.b+c@example.org');
  for (const bad of ['', 'a', 'a@b', '@b.co', 'a@b.co\r\nBcc: x@y.z', 'a b@c.de', `${'x'.repeat(250)}@b.co`, 5, null]) {
    assert.equal(normalEmail(bad), null, String(bad));
  }
});

// ---- Through HTTP: what a page in the browser does.

const BOT_TOKEN = '123456:TEST-TOKEN-not-a-real-one';
const config: Config = {
  host: '127.0.0.1',
  port: 0,
  worldSeed: 777,
  botToken: BOT_TOKEN,
  ownerTelegramId: 0,
  payments: false,
  appUrl: '',
  channelUrl: '',
  sessionSecret: 'test-secret',
  adminKey: 'test-admin-key-0123456789abcdef',
  adminWriteKey: 'test-admin-write-key-0123456789',
  devAuth: false,
  dbPath: ':memory:',
  balancePath: '',
  trustProxy: false,
  limits: { ip: { burst: 0, perSec: 0 }, player: { burst: 0, perSec: 0 } },
  backupEveryHours: 0,
  backupKeep: 3,
  backupDir: 'data/backups',
  initDataMaxAgeSec: 86_400,
  sessionTtlSec: 3600,
  smtp: null,
};
const http = world();
const app = createApp({ config, game: http.game, balance, now: () => http.clock.now, rootDir: fileURLToPath(new URL('../../', import.meta.url)), pushKey: 'BPUSHKEY' });
await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
after(() => app.close());

async function call(path: string, body?: unknown, token?: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

test('HTTP: a guest plays, links an address, logs out everywhere, and the old session is over', async () => {
  assert.deepEqual((await call('/api/auth/methods')).json, { guest: true, email: true });
  const made = await call('/api/auth/guest', { lang: 'ru' });
  assert.equal(made.status, 200);
  const login = made.json as unknown as LoginResponse;
  assert.ok(login.guestSecret && login.token);
  assert.equal((await call('/api/city', undefined, login.token)).status, 200);

  const account = (await call('/api/account', undefined, login.token)).json as unknown as AccountResponse;
  assert.deepEqual(account.account, { logins: [{ kind: 'guest', label: '', current: true }], emailLogin: true, telegramLink: true, push: 'BPUSHKEY' });

  const sent = await call('/api/account/email/send', { email: 'web@player.example' }, login.token);
  assert.equal(sent.status, 200);
  const linked = await call('/api/account/email/link', { email: 'web@player.example', code: sent.json.devCode }, login.token);
  assert.equal(linked.status, 200);
  assert.equal((linked.json as unknown as AccountResponse).account.logins.length, 2);

  // Through the address, on another device: the same castle.
  http.clock.now += EMAIL_RESEND_MS;
  const code = await call('/api/auth/email/send', { email: 'WEB@player.example', lang: 'ru' });
  const second = (await call('/api/auth/email/login', { email: 'web@player.example', code: code.json.devCode })).json as unknown as LoginResponse;
  assert.equal(second.player.id, login.player.id);
  assert.equal(second.guestSecret, undefined);

  // The second device unlinks the guest (a lost phone): the phone's session and secret stop working.
  http.clock.now += 2000;
  const unlinked = await call('/api/account/unlink', { kind: 'guest' }, second.token);
  assert.equal(unlinked.status, 200);
  const renewed = (unlinked.json as unknown as AccountResponse).token!;
  assert.equal((await call('/api/city', undefined, login.token)).status, 401);
  assert.equal((await call('/api/city', undefined, second.token)).status, 401);
  assert.equal((await call('/api/city', undefined, renewed)).status, 200);
  assert.deepEqual(await call('/api/auth/guest', { secret: login.guestSecret }), { status: 401, json: { error: 'unknown_guest' } });
  assert.deepEqual((await call('/api/account/unlink', { kind: 'email' }, renewed)).json, { error: 'current_login' });

  http.clock.now += 2000;
  const out = await call('/api/account/logout-all', {}, renewed);
  assert.equal((await call('/api/city', undefined, renewed)).status, 401);
  assert.equal((await call('/api/city', undefined, (out.json as unknown as AccountResponse).token)).status, 200);
});

test('HTTP: Telegram comes in through a link made in the browser; the shop asks for Telegram first', async () => {
  const guest = (await call('/api/auth/guest', {})).json as unknown as LoginResponse;
  const status = await call('/api/shop/status', undefined, guest.token);
  assert.deepEqual(status.json, { payments: false, telegram: false });
  const link = await call('/api/account/telegram/link', {}, guest.token);
  assert.equal(link.status, 200);
  const param = new URL(String(link.json.link)).searchParams.get('startapp')!;
  const initData = signInitData(
    { auth_date: String(Math.floor(http.clock.now / 1000) - 5), user: JSON.stringify({ id: 8080, first_name: 'Ира' }), start_param: param },
    BOT_TOKEN,
  );
  assert.deepEqual((await call('/api/auth/telegram', { initData })).json, { linkOffer: { name: guest.player.name } });
  const inTelegram = (await call('/api/auth/telegram', { initData, link: 'yes' })).json as unknown as LoginResponse;
  assert.equal(inTelegram.player.id, guest.player.id);
  assert.equal(inTelegram.notice, 'telegram_linked');
  assert.deepEqual((await call('/api/shop/status', undefined, guest.token)).json, { payments: false, telegram: true });
  // Inside Telegram the player cannot unlink the Telegram he came with.
  assert.deepEqual((await call('/api/account/unlink', { kind: 'telegram' }, inTelegram.token)).json, { error: 'current_login' });
});

test('HTTP: a browser subscribes to notifications of a known push service only, and unsubscribes', async () => {
  const guest = (await call('/api/auth/guest', {})).json as unknown as LoginResponse;
  const { createECDH } = await import('node:crypto');
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const keys = { p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 9).toString('base64url') };
  const endpoint = 'https://fcm.googleapis.com/fcm/send/xyz';
  assert.equal((await call('/api/push/subscribe', { subscription: { endpoint, keys } }, guest.token)).status, 200);
  assert.deepEqual(http.store.accounts.pushSubsOf(guest.player.id).map((sub) => sub.endpoint), [endpoint]);
  assert.deepEqual(await call('/api/push/subscribe', { subscription: { endpoint: 'https://127.0.0.1/x', keys } }, guest.token), { status: 400, json: { error: 'bad_subscription' } });
  // Nobody can take another player's browser off.
  const other = (await call('/api/auth/guest', {})).json as unknown as LoginResponse;
  await call('/api/push/unsubscribe', { endpoint }, other.token);
  assert.equal(http.store.accounts.pushSubsOf(guest.player.id).length, 1);
  await call('/api/push/unsubscribe', { endpoint }, guest.token);
  assert.equal(http.store.accounts.pushSubsOf(guest.player.id).length, 0);
});

test('HTTP: the service worker is served from the root, for the whole game', async () => {
  const res = await fetch(`${base}/sw.js`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('service-worker-allowed'), '/');
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.match(res.headers.get('content-type') ?? '', /javascript/);
  assert.match(await res.text(), /addEventListener\('push'/);
});
