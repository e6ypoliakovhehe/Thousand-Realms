import assert from 'node:assert/strict';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildingLevel } from '../../shared/src/city.ts';
import { MAP_VERSION, TILES_PER_CHUNK } from '../../shared/src/map/constants.ts';
import { chunkFromBytes, chunkToBytes, generateChunk, tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, tileLevel, tileObject } from '../../shared/src/map/tiles.ts';
import { acceptsGzip, createApp, etagMatches, isCanonical } from './app.ts';
import type { ClientErrorReport } from './app.ts';
import { signInitData } from './auth/telegram.ts';
import type {
  AllianceListResponse,
  AllianceView,
  ChatResponse,
  DmChatResponse,
  DmListResponse,
  InvitesClaimResponse,
  InvitesResponse,
  CityResponse,
  TradeResponse,
  LoginResponse,
  MapMarchesResponse,
  MapStateResponse,
  ReportsResponse,
} from '../../shared/src/protocol.ts';
import type { Config } from './config.ts';
import { configFromEnv } from './config.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import { dayOf } from './analytics.ts';
import { buildDashboard } from './stats.ts';
import { PANEL_CRYSTALS_PER_DAY, ownerGifts } from './gifts.ts';
import type { Dashboard } from './stats.ts';
import { createFeedback } from './feedback.ts';
import type { FeedbackRow } from './store/feedbackStore.ts';

const BOT_TOKEN = '123456:TEST-TOKEN-not-a-real-one';
const NOW_MS = 1_800_000_000_000;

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
  // The tests ask faster than any player: no limits here, they have a test of their own.
  limits: { ip: { burst: 0, perSec: 0 }, player: { burst: 0, perSec: 0 } },
  backupEveryHours: 0,
  backupKeep: 3,
  backupDir: 'data/backups',
  initDataMaxAgeSec: 86_400,
  sessionTtlSec: 3600,
  smtp: null,
};

let clock = NOW_MS;
const now = (): number => clock;
const balance = loadBalance();
const store = clearSky(openStore(':memory:'));
const game = createGame({ store, balance, worldSeed: config.worldSeed, now });
const rootDir = fileURLToPath(new URL('../../', import.meta.url));
const clientErrors: ClientErrorReport[] = [];
const forwarded: { row: FeedbackRow; image: boolean }[] = [];
const feedback = createFeedback({ store, now, onReport: (row, image) => forwarded.push({ row, image: image !== null }) });
const app = createApp({ config, game, balance, now, rootDir, onClientError: (error) => clientErrors.push(error), journal: (row) => store.anticheat.logAction(row), feedback });

async function loginAs(id: number, name: string): Promise<string> {
  const initData = signInitData(
    { auth_date: String(Math.floor(clock / 1000) - 5), user: JSON.stringify({ id, first_name: name }) },
    BOT_TOKEN,
  );
  const res = await fetch(`${base}/api/auth/telegram`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData }),
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as LoginResponse).token;
}

const authed = (token: string): { authorization: string; 'content-type': string } => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});

function upgrade(token: string, building: string): Promise<Response> {
  return fetch(`${base}/api/city/upgrade`, { method: 'POST', headers: authed(token), body: JSON.stringify({ building }) });
}
let base = '';
const chunkToBytesOf = (cx: number, cy: number): Uint8Array => new Uint8Array(chunkToBytes(generateChunk(config.worldSeed, cx, cy)));

before(async () => {
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => app.close(() => resolve()));
  store.close();
});

test('health and map meta respond', async () => {
  const answer = await fetch(`${base}/api/health`);
  assert.match(answer.headers.get('x-release') ?? '', /^[0-9a-f]{12}$/, 'every answer names the release');
  const health = await answer.json();
  assert.deepEqual(health, { ok: true, time: NOW_MS });
  const meta = await (await fetch(`${base}/api/map/meta`)).json();
  assert.deepEqual(meta, { size: 1000, chunkSize: 25, chunksPerSide: 40, seed: 777, version: MAP_VERSION });
});

test('a chunk from the server equals the chunk generated from the seed', async () => {
  const res = await fetch(`${base}/api/map/chunk/12/39`);
  assert.equal(res.status, 200);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(bytes.length, TILES_PER_CHUNK * 2);
  assert.deepEqual(chunkFromBytes(bytes), generateChunk(777, 12, 39));
});

test('chunks outside the map and unknown routes return 404', async () => {
  assert.equal((await fetch(`${base}/api/map/chunk/40/0`)).status, 404);
  assert.equal((await fetch(`${base}/api/map/chunk/-1/0`)).status, 404);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

test('Telegram login issues a session that /api/me accepts', async () => {
  const initData = signInitData(
    { auth_date: String(NOW_MS / 1000 - 5), user: JSON.stringify({ id: 42, first_name: 'Лев' }) },
    BOT_TOKEN,
  );
  const login = await fetch(`${base}/api/auth/telegram`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData }),
  });
  assert.equal(login.status, 200);
  const { token, player } = (await login.json()) as { token: string; player: { id: number; name: string } };
  assert.deepEqual(player, { id: 42, name: 'Лев' });

  const me = await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(me.status, 200);
  assert.equal(((await me.json()) as { playerId: number }).playerId, 42);

  // The session stops working after it expires.
  clock = NOW_MS + 2 * 3600 * 1000;
  const expired = await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(expired.status, 401);
  clock = NOW_MS;
});

test('bad login attempts are refused', async () => {
  const post = (body: string): Promise<Response> =>
    fetch(`${base}/api/auth/telegram`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const forged = await post(JSON.stringify({ initData: 'auth_date=1&user=%7B%22id%22%3A1%7D&hash=' + '0'.repeat(64) }));
  assert.equal(forged.status, 401);
  assert.deepEqual(await forged.json(), { error: 'init_data_bad_hash' });
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post(JSON.stringify({ initData: 'x'.repeat(100_000) }))).status, 413);
  assert.equal((await fetch(`${base}/api/me`)).status, 401);
  // Dev login does not exist unless DEV_AUTH is on.
  const dev = await fetch(`${base}/api/auth/dev`, { method: 'POST', body: JSON.stringify({ playerId: 1 }) });
  assert.equal(dev.status, 404);
});

test('the client is served with TypeScript stripped, and nothing outside client/ and shared/', async () => {
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type') ?? '', /text\/html/);

  const script = await fetch(`${base}/shared/src/map/zones.ts`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /text\/javascript/);
  const code = await script.text();
  assert.ok(code.includes('export function zoneAt'));
  assert.ok(!code.includes(': ZoneId'), 'type annotations are stripped');

  assert.equal((await fetch(`${base}/server/src/config.ts`)).status, 404);
  assert.equal((await fetch(`${base}/client/%2e%2e/server/src/config.ts`)).status, 404);
  assert.equal((await fetch(`${base}/package.json`)).status, 404);
  assert.equal((await fetch(`${base}/shared/src/city.test.ts`)).status, 404);
  assert.equal((await fetch(`${base}/shared/src/city.TEST.ts`)).status, 404);
  assert.equal((await fetch(`${base}/shared/src/map/zones.ts/`)).status, 404);
});

test('the font comes from the game itself, never from Google', async () => {
  const page = await (await fetch(`${base}/`)).text();
  assert.ok(!/googleapis|gstatic/.test(page), 'no request leaves for Google');
  assert.ok(page.includes('/client/fonts/rubik.woff2'));
  const font = await fetch(`${base}/client/fonts/rubik.woff2`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.equal(font.headers.get('content-encoding'), null, 'a woff2 is packed already');
  assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString('latin1'), 'wOF2');
  const license = await fetch(`${base}/client/fonts/OFL.txt`);
  assert.match(await license.text(), /SIL Open Font License/);
});

test('a client file the browser already has is answered with 304 and no body', async () => {
  const first = await fetch(`${base}/client/src/main.ts`);
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag') ?? '';
  assert.match(etag, /^"[\w-]{22}"$/);
  assert.equal(first.headers.get('cache-control'), 'no-cache');
  await first.text();

  const again = await fetch(`${base}/client/src/main.ts`, { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304);
  assert.equal(await again.text(), '');
  const weak = await fetch(`${base}/client/src/main.ts`, { headers: { 'if-none-match': `"old", W/${etag}` } });
  assert.equal(weak.status, 304);
  await weak.text();
  const other = await fetch(`${base}/client/src/main.ts`, { headers: { 'if-none-match': '"something-else"' } });
  assert.equal(other.status, 200);
  assert.ok((await other.text()).length > 0);

  // Another file has another tag.
  const index = await fetch(`${base}/`);
  assert.notEqual(index.headers.get('etag'), etag);
  await index.text();
});

test('If-None-Match is read the way browsers write it', () => {
  assert.equal(etagMatches(undefined, '"a"'), false);
  assert.equal(etagMatches('', '"a"'), false);
  assert.equal(etagMatches('"a"', '"a"'), true);
  assert.equal(etagMatches('"b" , "a"', '"a"'), true);
  assert.equal(etagMatches('W/"a"', '"a"'), true);
  assert.equal(etagMatches('*', '"a"'), true);
  assert.equal(etagMatches('"ab"', '"a"'), false);
});

test('an account is deleted only on the word, and its session is dead after that', async () => {
  const token = await loginAs(7070, 'Уходящий');
  const unconfirmed = await fetch(`${base}/api/account/delete`, { method: 'POST', headers: authed(token), body: JSON.stringify({}) });
  assert.deepEqual([unconfirmed.status, await unconfirmed.json()], [400, { error: 'not_confirmed' }]);
  const nobody = await fetch(`${base}/api/account/delete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'delete' }) });
  assert.equal(nobody.status, 401);
  await nobody.text();
  assert.ok(store.getPlayer(7070));

  const deleted = await fetch(`${base}/api/account/delete`, { method: 'POST', headers: authed(token), body: JSON.stringify({ confirm: 'delete' }) });
  assert.deepEqual([deleted.status, await deleted.json()], [200, { deleted: true }]);
  assert.equal(store.getPlayer(7070), null);
  const city = await fetch(`${base}/api/city`, { headers: authed(token) });
  assert.equal(city.status, 401);
  await city.text();
});

test('a banned player is turned away at login and with a session he already has, until the ban is lifted', async () => {
  const token = await loginAs(7171, 'Нарушитель');
  store.setBan(7171, clock + 3_600_000);
  const city = await fetch(`${base}/api/city`, { headers: authed(token) });
  assert.deepEqual([city.status, await city.json()], [403, { error: 'banned' }]);
  const initData = signInitData({ auth_date: String(Math.floor(clock / 1000) - 5), user: JSON.stringify({ id: 7171, first_name: 'Нарушитель' }) }, BOT_TOKEN);
  const login = await fetch(`${base}/api/auth/telegram`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData }) });
  assert.deepEqual([login.status, await login.json()], [403, { error: 'banned' }]);
  store.setBan(7171, null);
  const again = await fetch(`${base}/api/city`, { headers: authed(token) });
  assert.equal(again.status, 200);
  await again.text();
});

test('a chat message is reported over HTTP; the world chat is read and written without an alliance', async () => {
  const lonely = await loginAs(7272, 'Одиночка');
  const missing = await fetch(`${base}/api/alliance/chat/report`, { method: 'POST', headers: authed(lonely), body: JSON.stringify({ id: 999_999 }) });
  assert.deepEqual([missing.status, await missing.json()], [404, { error: 'no_message' }]);

  const said = await fetch(`${base}/api/world/chat`, { method: 'POST', headers: authed(await loginAs(7171, 'Глашатай')), body: JSON.stringify({ text: 'Всем привет' }) });
  assert.equal(said.status, 200);
  const { id } = (await said.json()) as { id: number };
  const read = await fetch(`${base}/api/world/chat?after=0`, { headers: authed(lonely) });
  const { messages } = (await read.json()) as ChatResponse;
  assert.deepEqual(messages.map((m) => [m.text, m.mine]), [['Всем привет', false]]);
  const reported = await fetch(`${base}/api/alliance/chat/report`, { method: 'POST', headers: authed(lonely), body: JSON.stringify({ id }) });
  assert.deepEqual([reported.status, await reported.json()], [200, { reported: true }]);
  const empty = await fetch(`${base}/api/world/chat`, { method: 'POST', headers: authed(lonely), body: JSON.stringify({ text: '   ' }) });
  assert.deepEqual([empty.status, await empty.json()], [400, { error: 'bad_text' }]);
});

test('a private conversation is opened, written, read and blocked over HTTP (Р-142)', async () => {
  const writer = await loginAs(7373, 'Писарь');
  const reader = await loginAs(7474, 'Читатель');
  const said = await fetch(`${base}/api/world/chat`, { method: 'POST', headers: authed(reader), body: JSON.stringify({ text: 'Кто со мной?' }) });
  const { id: messageId } = (await said.json()) as { id: number };
  const opened = await fetch(`${base}/api/dm/open`, { method: 'POST', headers: authed(writer), body: JSON.stringify({ message: messageId }) });
  assert.equal(opened.status, 200);
  const { chat } = (await opened.json()) as DmChatResponse;
  assert.equal(chat.name, 'Читатель');
  const sent = await fetch(`${base}/api/dm/say`, { method: 'POST', headers: authed(writer), body: JSON.stringify({ chat: chat.id, text: 'Я!' }) });
  assert.equal(sent.status, 200);
  const list = (await (await fetch(`${base}/api/dm`, { headers: authed(reader) })).json()) as DmListResponse;
  assert.deepEqual(list.chats.map((c) => [c.name, c.text, c.unread]), [['Писарь', 'Я!', true]]);
  const read = await fetch(`${base}/api/dm/messages?chat=${chat.id}&after=0`, { headers: authed(reader) });
  assert.deepEqual(((await read.json()) as ChatResponse).messages.map((m) => m.text), ['Я!']);
  const stranger = await fetch(`${base}/api/dm/messages?chat=${chat.id}&after=0`, { headers: authed(await loginAs(7575, 'Чужой')) });
  assert.deepEqual([stranger.status, await stranger.json()], [404, { error: 'no_chat' }]);
  const blocked = await fetch(`${base}/api/dm/block`, { method: 'POST', headers: authed(reader), body: JSON.stringify({ chat: chat.id, on: true }) });
  assert.equal(((await blocked.json()) as DmChatResponse).chat.blocked, true);
  const refused = await fetch(`${base}/api/dm/say`, { method: 'POST', headers: authed(writer), body: JSON.stringify({ chat: chat.id, text: 'Ау' }) });
  assert.equal(refused.status, 409);
});

test('an oversized body gets 413 and the server keeps answering', async () => {
  for (let i = 0; i < 5; i++) {
    const res = await fetch(`${base}/api/auth/telegram`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ initData: 'x'.repeat(300_000) }),
    });
    assert.equal(res.status, 413);
    assert.equal(res.headers.get('connection'), 'close');
    await res.text();
  }
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
});

test('a request target that is not a URL gets 400, not 500', async () => {
  const port = (app.address() as AddressInfo).port;
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write('GET //[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
    });
    let data = '';
    socket.on('data', (chunk) => (data += chunk.toString('utf8')));
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
  assert.match(reply, /^HTTP\/1\.1 400 /);
  assert.match(reply, /bad_request/);
});

test('config refuses to start without a session secret outside dev mode', () => {
  assert.throws(() => configFromEnv({}), /SESSION_SECRET/);
  assert.equal(configFromEnv({ DEV_AUTH: '1' }).devAuth, true);
  // The panel's two keys (Р-151): made apart from one secret, never the same.
  const dev = configFromEnv({ DEV_AUTH: '1' });
  assert.notEqual(dev.adminWriteKey, dev.adminKey);
  assert.ok(dev.adminWriteKey.length >= 24);
  assert.throws(() => configFromEnv({ DEV_AUTH: '1', ADMIN_KEY: 'same-key-same-key-same-key-1', ADMIN_WRITE_KEY: 'same-key-same-key-same-key-1' }), /ADMIN_WRITE_KEY/);
  assert.throws(() => configFromEnv({ DEV_AUTH: '1', ADMIN_WRITE_KEY: 'short' }), /ADMIN_WRITE_KEY/);
  // Dev login keeps the server on this computer unless HOST is set explicitly.
  assert.equal(configFromEnv({ DEV_AUTH: '1' }).host, '127.0.0.1');
  assert.equal(configFromEnv({ DEV_AUTH: '1', HOST: '0.0.0.0' }).host, '0.0.0.0');
  assert.equal(configFromEnv({ SESSION_SECRET: 's' }).host, '0.0.0.0');
  assert.equal(configFromEnv({ SESSION_SECRET: 's', PORT: '8080' }).port, 8080);
  assert.throws(() => configFromEnv({ SESSION_SECRET: 's', PORT: 'abc' }), /PORT/);
  // The button under a bot message opens only an https address.
  assert.equal(configFromEnv({ SESSION_SECRET: 's' }).appUrl, '');
  assert.equal(configFromEnv({ SESSION_SECRET: 's', APP_URL: 'https://game.example/' }).appUrl, 'https://game.example/');
  assert.throws(() => configFromEnv({ SESSION_SECRET: 's', APP_URL: 'http://game.example/' }), /APP_URL/);
  // Behind a proxy the port is for the proxy only, unless the owner says otherwise.
  assert.equal(configFromEnv({ SESSION_SECRET: 's', TRUST_PROXY: '1' }).host, '127.0.0.1');
  assert.equal(configFromEnv({ SESSION_SECRET: 's', TRUST_PROXY: '1', HOST: '0.0.0.0' }).host, '0.0.0.0');
  assert.equal(configFromEnv({ SESSION_SECRET: 's' }).trustProxy, false);
  assert.equal(configFromEnv({ SESSION_SECRET: 's', RATE_LIMIT: '0' }).limits.player.burst, 0);
  assert.ok(configFromEnv({ SESSION_SECRET: 's' }).limits.player.burst > 0);
  assert.equal(configFromEnv({ SESSION_SECRET: 's' }).backupEveryHours, 6);
  assert.equal(configFromEnv({ SESSION_SECRET: 's', BACKUP_EVERY_HOURS: '0' }).backupEveryHours, 0);
  // A timer cannot wait a month: such a setting would mean a copy every millisecond.
  assert.throws(() => configFromEnv({ SESSION_SECRET: 's', BACKUP_EVERY_HOURS: '720' }), /BACKUP_EVERY_HOURS/);
  assert.throws(() => configFromEnv({ SESSION_SECRET: 's', BACKUP_KEEP: '0' }), /BACKUP_KEEP/);
});

test('the balance tables are served to the client', async () => {
  const res = await fetch(`${base}/api/balance`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), balance);
});

test('a first login creates a city with a castle on the outskirts', async () => {
  const token = await loginAs(1001, 'Анна');
  const res = await fetch(`${base}/api/city`, { headers: authed(token) });
  assert.equal(res.status, 200);
  const view = (await res.json()) as CityResponse;
  assert.equal(view.now, clock);
  assert.deepEqual(view.player, { id: 1001, name: 'Анна' });
  assert.deepEqual(view.city.resources, balance.start.resources);
  assert.equal(view.city.buildings.castle, 1);
  const { x, y } = view.position;
  assert.ok(x < 150 || x >= 850 || y < 150 || y >= 850, `castle at ${x}:${y} is on the outskirts`);

  // A second login keeps the same city in the same place.
  const again = await loginAs(1001, 'Анна');
  const second = (await (await fetch(`${base}/api/city`, { headers: authed(again) })).json()) as CityResponse;
  assert.deepEqual(second.position, view.position);
});

test('the city needs a session', async () => {
  assert.equal((await fetch(`${base}/api/city`)).status, 401);
  assert.equal((await fetch(`${base}/api/city/upgrade`, { method: 'POST', body: '{"building":"farm"}' })).status, 401);
});

test('an upgrade is paid, queued, finished by time and survives in storage', async () => {
  const token = await loginAs(1002, 'Борис');
  const started = await upgrade(token, 'farm');
  assert.equal(started.status, 200);
  const view = (await started.json()) as CityResponse;
  const level = balance.buildings.farm.levels[0]!;
  assert.equal(view.city.resources.food, balance.start.resources.food - (level.cost.food ?? 0));
  assert.equal(view.city.buildQueue?.building, 'farm');
  assert.equal(view.city.buildQueue?.finishAt, clock + level.timeSec * 1000);

  clock += level.timeSec * 1000 + 1_800_000;
  const later = (await (await fetch(`${base}/api/city`, { headers: authed(token) })).json()) as CityResponse;
  assert.equal(buildingLevel(later.city, 'farm'), 1);
  assert.equal(later.city.buildQueue, null);
  assert.ok(later.city.resources.food > view.city.resources.food, 'the farm produced food for half an hour');
  // The finished build was written down, not just computed for this response.
  assert.equal(buildingLevel(store.getCity(1002)!.city, 'farm'), 1);
  clock = NOW_MS;
});

test('upgrade refusals: unknown building, locked, busy queue', async () => {
  const token = await loginAs(1003, 'Вера');
  const unknown = await upgrade(token, 'deathstar');
  assert.equal(unknown.status, 400);
  assert.deepEqual(await unknown.json(), { error: 'unknown_building' });
  const locked = await upgrade(token, 'stable');
  assert.equal(locked.status, 409);
  assert.deepEqual(await locked.json(), { error: 'locked' });
  assert.equal((await upgrade(token, 'farm')).status, 200);
  const busy = await upgrade(token, 'sawmill');
  assert.equal(busy.status, 409);
  assert.deepEqual(await busy.json(), { error: 'queue_busy' });
});

test('ten simultaneous upgrade requests charge the player once', async () => {
  const token = await loginAs(1004, 'Глеб');
  const responses = await Promise.all(Array.from({ length: 10 }, () => upgrade(token, 'farm')));
  const statuses = responses.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409, 409, 409, 409, 409, 409, 409, 409, 409]);
  const view = (await (await fetch(`${base}/api/city`, { headers: authed(token) })).json()) as CityResponse;
  const cost = balance.buildings.farm.levels[0]!.cost.food ?? 0;
  assert.equal(view.city.resources.food, balance.start.resources.food - cost);
});

test('the language: Telegram picks it at the first login, the player changes it, the server keeps it', async () => {
  const login = async (id: number, languageCode?: string): Promise<LoginResponse> => {
    const user = languageCode === undefined ? { id, first_name: 'Lang' } : { id, first_name: 'Lang', language_code: languageCode };
    const initData = signInitData({ auth_date: String(Math.floor(clock / 1000) - 5), user: JSON.stringify(user) }, BOT_TOKEN);
    const res = await fetch(`${base}/api/auth/telegram`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData }) });
    assert.equal(res.status, 200);
    return (await res.json()) as LoginResponse;
  };
  // A new player starts in Russian if his Telegram is Russian, in English otherwise.
  assert.equal((await login(1101, 'ru')).lang, 'ru');
  assert.equal((await login(1102, 'en')).lang, 'en');
  assert.equal((await login(1103, 'de')).lang, 'en');
  assert.equal((await login(1104)).lang, 'en', 'an account that names no language');
  assert.equal(game.lang(1101), 'ru');
  assert.equal(game.lang(1103), 'en');
  // The language of Telegram is asked once: a later login does not undo the player's choice.
  const { token } = await login(1101, 'ru');
  const set = (lang: unknown): Promise<Response> => fetch(`${base}/api/lang`, { method: 'POST', headers: authed(token), body: JSON.stringify({ lang }) });
  const changed = await set('en');
  assert.deepEqual([changed.status, await changed.json()], [200, { lang: 'en' }]);
  assert.equal((await login(1101, 'ru')).lang, 'en');
  assert.equal(store.playerLang(1101), 'en');
  // Only the languages the game has.
  for (const bad of ['de', '', 'EN', 1, null, ['en'], undefined]) {
    const res = await set(bad);
    assert.deepEqual([res.status, await res.json()], [400, { error: 'bad_lang' }], JSON.stringify(bad));
  }
  assert.equal(game.lang(1101), 'en');
  assert.equal((await fetch(`${base}/api/lang`, { method: 'POST', body: '{"lang":"en"}' })).status, 401);
  // A player who brings no name is named by his number, in his language.
  const nameless = async (id: number, languageCode: string): Promise<string> => {
    const initData = signInitData({ auth_date: String(Math.floor(clock / 1000) - 5), user: JSON.stringify({ id, first_name: '', language_code: languageCode }) }, BOT_TOKEN);
    const res = await fetch(`${base}/api/auth/telegram`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData }) });
    return ((await res.json()) as LoginResponse).player.name;
  };
  assert.equal(await nameless(1105, 'en'), 'Player 1105');
  assert.equal(await nameless(1106, 'ru'), 'Игрок 1106');
  // A player the server made without asking for a language is spoken to in Russian until he says otherwise.
  game.ensurePlayer(1199, 'Без языка');
  assert.equal(store.playerLang(1199), null);
  assert.equal(game.lang(1199), 'ru');
});

test('the yard over HTTP: a building goes to the plot named, a plot is a number, a building is pulled down', async () => {
  const token = await loginAs(1005, 'Двор');
  const post = (path: string, body: unknown): Promise<Response> =>
    fetch(`${base}${path}`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
  // Not numbers, and numbers that are no plots: the request itself is wrong.
  for (const plot of ['1', true, null, [1], 0.5, -1]) {
    const res = await post('/api/city/upgrade', { building: 'farm', plot });
    assert.equal(res.status, 400, JSON.stringify(plot));
    assert.deepEqual(await res.json(), { error: 'bad_plot' });
  }
  const wall = await post('/api/city/upgrade', { building: 'wall', plot: 0 });
  assert.deepEqual([wall.status, await wall.json()], [400, { error: 'bad_plot' }]);
  // A plot the castle has not opened yet.
  const locked = await post('/api/city/upgrade', { building: 'farm', plot: balance.plots.countByCastleLevel[0] });
  assert.deepEqual([locked.status, await locked.json()], [409, { error: 'plot_locked' }]);

  const started = await post('/api/city/upgrade', { building: 'sawmill', plot: 1 });
  assert.equal(started.status, 200);
  const order = ((await started.json()) as CityResponse).city.buildQueue!;
  assert.deepEqual([order.building, order.plot, order.toLevel], ['sawmill', 1, 1]);
  // The builders are on the plot: it cannot be cleared from under them.
  const busy = await post('/api/city/demolish', { plot: 1 });
  assert.deepEqual([busy.status, await busy.json()], [409, { error: 'plot_busy' }]);

  clock = order.finishAt;
  const built = (await (await fetch(`${base}/api/city`, { headers: authed(token) })).json()) as CityResponse;
  assert.deepEqual(built.city.plots, [null, { building: 'sawmill', level: 1 }]);
  // Another building cannot be put over it.
  const taken = await post('/api/city/upgrade', { building: 'farm', plot: 1 });
  assert.deepEqual([taken.status, await taken.json()], [409, { error: 'plot_taken' }]);

  for (const plot of ['1', undefined, 1.5]) {
    const res = await post('/api/city/demolish', { plot });
    assert.deepEqual([res.status, await res.json()], [400, { error: 'bad_plot' }], JSON.stringify(plot));
  }
  const empty = await post('/api/city/demolish', { plot: 0 });
  assert.deepEqual([empty.status, await empty.json()], [409, { error: 'plot_empty' }]);
  const before = built.city.resources;
  const pulled = await post('/api/city/demolish', { plot: 1 });
  assert.equal(pulled.status, 200);
  const after = ((await pulled.json()) as CityResponse).city;
  assert.deepEqual(after.plots, [null, null]);
  assert.deepEqual(after.resources, before, 'nothing is paid back');
  assert.deepEqual(store.getCity(1005)!.city.plots, [null, null], 'the cleared plot is written down');
  // The plot is free for whatever the player wants now.
  assert.equal((await post('/api/city/upgrade', { building: 'farm', plot: 1 })).status, 200);
  assert.equal((await fetch(`${base}/api/city/demolish`, { method: 'POST', body: '{"plot":1}' })).status, 401);
  clock = NOW_MS;
});

test('the market over HTTP: a trade moves the resources and is written down; a wrong one is refused', async () => {
  const token = await loginAs(1006, 'Рынок');
  const post = (body: unknown): Promise<Response> =>
    fetch(`${base}/api/market/trade`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
  const none = await post({ give: 'food', get: 'wood', amount: 10 });
  assert.deepEqual([none.status, await none.json()], [409, { error: 'no_market' }]);
  const city = store.getCity(1006)!.city;
  store.saveCity(1006, { ...city, buildings: { ...city.buildings, castle: 5, market: 1 }, resources: { food: 1000, wood: 0, stone: 0, gold: 0 } }, clock);
  for (const body of [{ give: 'food', get: 'food', amount: 10 }, { give: 'food', get: 'wood', amount: '10' }, { give: 'food', get: 'wood' }, { give: 'gems', get: 'wood', amount: 1 }]) {
    const res = await post(body);
    assert.deepEqual([res.status, await res.json()], [400, { error: 'bad_trade' }], JSON.stringify(body));
  }
  const res = await post({ give: 'food', get: 'wood', amount: 100 });
  assert.equal(res.status, 200);
  const answer = (await res.json()) as TradeResponse;
  assert.equal(answer.got, 100 - balance.buildings.market.levels[0]!.feePct!);
  assert.equal(answer.city.resources.food, 900);
  assert.equal(store.getCity(1006)!.city.resources.wood, answer.got, 'the trade is written down');
  const over = await post({ give: 'food', get: 'wood', amount: balance.buildings.market.levels[0]!.dailyLimit! });
  assert.deepEqual([over.status, await over.json()], [409, { error: 'limit' }]);
});

test('sending to an ally over HTTP: a stranger is refused, an odd cargo is a bad request', async () => {
  const token = await loginAs(89001, 'Обозник');
  await loginAs(89002, 'Чужой');
  const city = store.getCity(89001)!.city;
  store.saveCity(89001, { ...city, buildings: { ...city.buildings, castle: 5, market: 1 }, resources: { food: 1000, wood: 0, stone: 0, gold: 0 } }, clock);
  const there = store.getCity(89002)!;
  const post = (body: unknown): Promise<Response> =>
    fetch(`${base}/api/market/ship`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
  const odd = await post({ x: there.x, y: there.y, cargo: { food: -1 } });
  assert.deepEqual([odd.status, await odd.json()], [400, { error: 'bad_cargo' }]);
  const stranger = await post({ x: there.x, y: there.y, cargo: { food: 100 } });
  assert.deepEqual([stranger.status, await stranger.json()], [409, { error: 'not_ally' }]);
  assert.equal(store.getCity(89001)!.city.resources.food, 1000);
  assert.equal((await fetch(`${base}/api/market/ship`, { method: 'POST', body: '{}' })).status, 401);
});

test('the secret shop over HTTP: the shelf is kept, a lot sells once for resources or crystals, a refresh costs crystals', async () => {
  const token = await loginAs(1009, 'Лавка');
  const post = (path: string, body: unknown = {}): Promise<Response> =>
    fetch(`${base}/api/secret-shop/${path}`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
  const none = await post('open');
  assert.deepEqual([none.status, await none.json()], [409, { error: 'no_shop' }]);
  const city = store.getCity(1009)!.city;
  store.saveCity(1009, { ...city, buildings: { ...city.buildings, castle: 12, secretShop: 1 }, resources: { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 } }, clock);
  const opened = await post('open');
  assert.equal(opened.status, 200);
  const shop = ((await opened.json()) as CityResponse).city.secretShop!;
  const shelf = { window: shop.window, refreshes: shop.refreshes };
  assert.equal(shop.lots.length, balance.buildings.secretShop.levels[0]!.slots);
  assert.deepEqual(store.getCity(1009)!.city.secretShop, shop, 'the shelf is written down as rolled');
  assert.deepEqual(((await (await post('open')).json()) as CityResponse).city.secretShop, shop, 'and the same shelf comes back');

  const b = shop.lots.findIndex((l) => l.pay !== 'crystals');
  const bundle = shop.lots[b]!;
  for (const body of [{ ...shelf, index: 99, offer: bundle.offer, price: bundle.price }, { ...shelf, index: b, offer: 'other', price: bundle.price }, { ...shelf, index: '0', offer: bundle.offer, price: bundle.price }]) {
    const res = await post('buy', body);
    assert.deepEqual([res.status, await res.json()], [400, { error: 'bad_lot' }], JSON.stringify(body));
  }
  const cheap = await post('buy', { ...shelf, index: b, offer: bundle.offer, price: bundle.price - 1 });
  assert.deepEqual([cheap.status, await cheap.json()], [409, { error: 'price_changed' }]);
  const bought = await post('buy', { ...shelf, index: b, offer: bundle.offer, price: bundle.price });
  assert.equal(bought.status, 200);
  const after = ((await bought.json()) as CityResponse).city;
  assert.equal(after.resources[bundle.pay as 'food'], 1e6 - bundle.price);
  for (const [id, count] of Object.entries(bundle.items)) assert.equal(store.getCity(1009)!.city.items?.[id], count);
  const twice = await post('buy', { ...shelf, index: b, offer: bundle.offer, price: bundle.price });
  assert.deepEqual([twice.status, await twice.json()], [409, { error: 'sold' }]);

  const c = shop.lots.findIndex((l) => l.pay === 'crystals');
  const lot = shop.lots[c]!;
  const poor = await post('buy', { ...shelf, index: c, offer: lot.offer, price: lot.price });
  assert.deepEqual([poor.status, await poor.json()], [409, { error: 'not_enough_crystals' }]);
  assert.equal(store.getCity(1009)!.city.secretShop!.lots[c]!.bought, undefined, 'nothing is saved without the crystals');
  store.changeCrystals({ playerId: 1009, delta: lot.price + 20, reason: 'admin', at: clock });
  const paid = await post('buy', { ...shelf, index: c, offer: lot.offer, price: lot.price });
  assert.equal(paid.status, 200);
  assert.equal(((await paid.json()) as CityResponse).crystals, 20);

  const refreshed = await post('refresh', { ...shelf, price: balance.secretShop.refreshCrystals[0] });
  assert.equal(refreshed.status, 200);
  const fresh = ((await refreshed.json()) as CityResponse);
  assert.equal(fresh.crystals, 20 - balance.secretShop.refreshCrystals[0]!);
  assert.equal(fresh.city.secretShop!.refreshes, 1);
  assert.ok(fresh.city.secretShop!.lots.filter((l) => l.pay === 'crystals').every((l) => !l.bought), 'new items');
  assert.equal(fresh.city.secretShop!.lots[b]!.bought, true, 'the bundles stay as they were');
  const stale = await post('buy', { ...shelf, index: c, offer: lot.offer, price: lot.price });
  assert.deepEqual([stale.status, await stale.json()], [409, { error: 'refreshed' }], 'the shelf seen before the refresh is gone');
  const broke = await post('refresh', { window: shop.window, refreshes: 1, price: balance.secretShop.refreshCrystals[1] });
  assert.deepEqual([broke.status, await broke.json()], [409, { error: 'not_enough_crystals' }]);
});

test('a session for a player the database does not know is refused', async () => {
  const { issueSession } = await import('./auth/session.ts');
  const ghost = issueSession(999_999, config.sessionSecret, Math.floor(clock / 1000), 3600);
  const res = await fetch(`${base}/api/city`, { headers: authed(ghost) });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'unknown_player' });
});

test('castles appear on the map in their chunk', async () => {
  const token = await loginAs(1005, 'Дарья');
  const view = (await (await fetch(`${base}/api/city`, { headers: authed(token) })).json()) as CityResponse;
  const cx = Math.floor(view.position.x / 25);
  const cy = Math.floor(view.position.y / 25);
  const res = await fetch(`${base}/api/map/state/${cx}/${cy}`, { headers: authed(token) });
  assert.equal(res.status, 200);
  const { castles } = (await res.json()) as MapStateResponse;
  const mine = castles.filter((c) => c.mine);
  assert.equal(mine.length, 1);
  assert.deepEqual(Object.keys(mine[0]!).sort(), ['ally', 'banner', 'level', 'mine', 'name', 'shielded', 'tag', 'x', 'y']);
  assert.deepEqual(
    { ...mine[0], banner: 0 },
    { name: 'Дарья', x: view.position.x, y: view.position.y, level: 1, banner: 0, mine: true, shielded: true, tag: null, ally: false },
  );
  assert.ok(mine[0]!.banner >= 0 && mine[0]!.banner < 5);

  // Another player sees the same castle as someone else's, with no account id anywhere in the answer.
  const other = await loginAs(1006, 'Егор');
  const seen = await fetch(`${base}/api/map/state/${cx}/${cy}`, { headers: authed(other) });
  const text = await seen.text();
  assert.ok(!text.includes('1005'), 'the Telegram id is not in the response');
  const theirs = (JSON.parse(text) as MapStateResponse).castles.find((c) => c.x === view.position.x && c.y === view.position.y);
  assert.equal(theirs?.mine, false);
  assert.equal(theirs?.banner, mine[0]!.banner);

  assert.equal((await fetch(`${base}/api/map/state/${cx}/${cy}`)).status, 401);
  assert.equal((await fetch(`${base}/api/map/state/40/0`, { headers: authed(token) })).status, 404);
});

test('a caravan is sent and a quest is claimed over HTTP', async () => {
  const token = await loginAs(1007, 'Жанна');
  const view = (await (await fetch(`${base}/api/city`, { headers: authed(token) })).json()) as CityResponse;
  assert.deepEqual(view.marches, []);

  const gather = (x: unknown, y: unknown): Promise<Response> =>
    fetch(`${base}/api/march/gather`, { method: 'POST', headers: authed(token), body: JSON.stringify({ x, y }) });
  const notNode = await gather(view.position.x, view.position.y);
  assert.equal(notNode.status, 409);
  assert.deepEqual(await notNode.json(), { error: 'not_a_node' });
  assert.equal((await gather('abc', null)).status, 409);
  assert.equal((await fetch(`${base}/api/march/gather`, { method: 'POST', body: '{"x":1,"y":1}' })).status, 401);

  let target: { x: number; y: number } | null = null;
  for (let r = 1; r < 40 && !target; r++) {
    for (let dy = -r; dy <= r && !target; dy++) {
      for (let dx = -r; dx <= r && !target; dx++) {
        const x = view.position.x + dx;
        const y = view.position.y + dy;
        if (x < 0 || y < 0 || x >= 1000 || y >= 1000) continue;
        if (tileObject(tileAt(config.worldSeed, x, y)) === OBJECT.resource) target = { x, y };
      }
    }
  }
  assert.ok(target, 'there is a resource node near the castle');
  const sent = await gather(target.x, target.y);
  assert.equal(sent.status, 200);
  const after = (await sent.json()) as CityResponse;
  assert.equal(after.marches.length, 1);
  assert.equal(after.marches[0]!.toX, target.x);
  const busy = await gather(target.x, target.y);
  assert.equal(busy.status, 409);
  assert.deepEqual(await busy.json(), { error: 'no_free_caravan' });

  const claim = (): Promise<Response> => fetch(`${base}/api/quest/claim`, { method: 'POST', headers: authed(token), body: '{}' });
  const early = await claim();
  assert.equal(early.status, 409);
  assert.deepEqual(await early.json(), { error: 'not_done' });
  assert.equal((await upgrade(token, 'farm')).status, 200);
  clock += 10_000;
  const paid = await claim();
  assert.equal(paid.status, 200);
  assert.deepEqual(((await paid.json()) as CityResponse).city.questsDone, ['farm1']);

  // Recall: only with a session, only the player's own march.
  const recall = (id: unknown, withToken = token): Promise<Response> =>
    fetch(`${base}/api/march/recall`, { method: 'POST', headers: authed(withToken), body: JSON.stringify({ id }) });
  assert.equal((await fetch(`${base}/api/march/recall`, { method: 'POST', body: '{}' })).status, 401);
  const garbage = await recall('abc');
  assert.equal(garbage.status, 409);
  assert.deepEqual(await garbage.json(), { error: 'no_such_march' });
  const stranger = await recall(after.marches[0]!.id, await loginAs(1008, 'Чужой'));
  assert.equal(stranger.status, 409);
  assert.deepEqual(await stranger.json(), { error: 'no_such_march' });
  const recalled = await recall(after.marches[0]!.id);
  assert.equal(recalled.status, 200);
  assert.equal(((await recalled.json()) as CityResponse).marches[0]!.state, 'returning');
  const again = await recall(after.marches[0]!.id);
  assert.equal(again.status, 409);
  assert.deepEqual(await again.json(), { error: 'already_returning' });

  // Research: unknown ids are a bad request, a city without an academy is refused.
  const research = (id: unknown): Promise<Response> =>
    fetch(`${base}/api/research/start`, { method: 'POST', headers: authed(token), body: JSON.stringify({ research: id }) });
  assert.equal((await fetch(`${base}/api/research/start`, { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await research('alchemy')).status, 400);
  assert.equal((await research(42)).status, 400);
  const noAcademy = await research('farming');
  assert.equal(noAcademy.status, 409);
  assert.deepEqual(await noAcademy.json(), { error: 'no_academy' });
  clock = NOW_MS;
});

test('training, hunting and reports over HTTP: sessions, bad input and refusals', async () => {
  const token = await loginAs(1010, 'Воевода');
  const post = (path: string, body: unknown, withAuth = true): Promise<Response> =>
    fetch(`${base}${path}`, { method: 'POST', headers: withAuth ? authed(token) : {}, body: JSON.stringify(body) });

  for (const path of ['/api/troops/train', '/api/march/hunt', '/api/march/attack', '/api/hospital/heal', '/api/heroes/hire', '/api/heroes/forge']) {
    assert.equal((await post(path, {}, false)).status, 401, path);
  }
  // Heroes: a bad name or slot is a bad request; what the rules refuse is a conflict.
  assert.equal((await post('/api/heroes/hire', { hero: 'dragon' })).status, 400);
  const hire = await post('/api/heroes/hire', { hero: 'guardian' });
  assert.equal(hire.status, 409);
  assert.deepEqual(await hire.json(), { error: 'hall_level' });
  assert.equal((await post('/api/heroes/forge', { hero: 'warlord', slot: 'helmet' })).status, 400);
  const forge = await post('/api/heroes/forge', { hero: 'warlord', slot: 'weapon' });
  assert.equal(forge.status, 409);
  assert.deepEqual(await forge.json(), { error: 'hero_locked' });
  assert.equal((await fetch(`${base}/api/reports`)).status, 401);

  assert.equal((await post('/api/troops/train', { troop: 'dragon', count: 1 })).status, 400);
  assert.equal((await post('/api/troops/train', { count: 1 })).status, 400);
  const noBarracks = await post('/api/troops/train', { troop: 'inf1', count: 5 });
  assert.equal(noBarracks.status, 409);
  assert.deepEqual(await noBarracks.json(), { error: 'no_building' });

  const view = (await (await fetch(`${base}/api/city`, { headers: authed(token) })).json()) as CityResponse;
  assert.equal(view.lastReportId, 0);
  const notCamp = await post('/api/march/hunt', { x: view.position.x, y: view.position.y });
  assert.equal(notCamp.status, 409);
  assert.deepEqual(await notCamp.json(), { error: 'not_a_monster' });
  const garbage = await post('/api/march/hunt', { x: 'a', y: null });
  assert.equal(garbage.status, 409);
  assert.deepEqual(await garbage.json(), { error: 'not_a_monster' });

  const reports = await fetch(`${base}/api/reports`, { headers: authed(token) });
  assert.equal(reports.status, 200);
  assert.deepEqual(await reports.json(), { reports: [], more: false });

  // Attacks: one's own castle and empty land are refused; a newcomer's castle is shielded.
  const own = await post('/api/march/attack', { x: view.position.x, y: view.position.y });
  assert.equal(own.status, 409);
  assert.deepEqual(await own.json(), { error: 'own_castle' });
  const nowhere = await post('/api/march/attack', { x: '5', y: 5 });
  assert.equal(nowhere.status, 409);
  assert.deepEqual(await nowhere.json(), { error: 'not_a_castle' });
  const neighbourToken = await loginAs(1013, 'Мирный');
  const neighbour = (await (await fetch(`${base}/api/city`, { headers: authed(neighbourToken) })).json()) as CityResponse;
  assert.deepEqual(neighbour.incoming, []);
  const shielded = await post('/api/march/attack', { ...neighbour.position, troops: { inf1: 1 } });
  assert.equal(shielded.status, 409);
  assert.deepEqual(await shielded.json(), { error: 'shielded' });

  const nobody = await post('/api/hospital/heal', {});
  assert.equal(nobody.status, 409);
  assert.deepEqual(await nobody.json(), { error: 'no_wounded' });
});

test('one player attacks another over HTTP: the alarm, the battle, a report for each', async () => {
  const names = { a: 'Агрессор', b: 'Жертва' };
  await loginAs(1020, names.a);
  await loginAs(1021, names.b);
  // Three days later the newcomers' shields are gone. Sessions are an hour long, so both log in again.
  clock += balance.pvp.newbieShieldSec * 1000 + 1000;
  const a = await loginAs(1020, names.a);
  const b = await loginAs(1021, names.b);
  const get = async <T>(token: string, path: string): Promise<T> =>
    (await (await fetch(`${base}${path}`, { headers: authed(token) })).json()) as T;
  const post = async (token: string, path: string, body: unknown): Promise<{ status: number; json: any }> => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };

  assert.equal((await upgrade(a, 'castle')).status, 200);
  clock += 15_000;
  assert.equal((await upgrade(a, 'barracks')).status, 200);
  clock += 5_000;
  assert.equal((await post(a, '/api/troops/train', { troop: 'inf1', count: 5 })).status, 200);
  clock += balance.troops.inf1.trainSec * 5 * 1000;

  const victim = await get<CityResponse>(b, '/api/city');
  const sent = await post(a, '/api/march/attack', { ...victim.position, troops: { inf1: 5 } });
  assert.equal(sent.status, 200);
  const march = (sent.json as CityResponse).marches.find((m) => m.kind === 'attack')!;
  assert.equal(march.targetName, names.b);

  const warned = await get<CityResponse>(b, '/api/city');
  assert.equal(warned.incoming.length, 1);
  assert.equal(warned.incoming[0]!.attackerName, names.a);
  assert.equal(warned.incoming[0]!.soldiers, null, 'no watchtower, no head count');
  // ... and the turning points of its road, when it bends round a ridge (Р-128).
  assert.deepEqual(Object.keys(warned.incoming[0]!).filter((key) => key !== 'via').sort(), ['arriveAt', 'attackerName', 'departAt', 'fromX', 'fromY', 'kind', 'soldiers']);

  // The road may be longer than a session: both log in again after the battle.
  clock = march.arriveAt;
  const a2 = await loginAs(1020, names.a);
  const b2 = await loginAs(1021, names.b);
  const attack = (await get<ReportsResponse>(a2, '/api/reports')).reports[0]!.report;
  const defence = (await get<ReportsResponse>(b2, '/api/reports')).reports[0]!.report;
  assert.ok(attack.kind === 'attack' && defence.kind === 'defense');
  assert.equal(attack.outcome, 'won');
  assert.equal(attack.defenderName, names.b);
  assert.equal(defence.outcome, 'broken');
  assert.equal(defence.attackerName, names.a);
  assert.deepEqual(attack.loot, defence.loot);
  assert.ok((attack.loot.food ?? 0) > 0);
  assert.deepEqual((await get<CityResponse>(b2, '/api/city')).incoming, []);
  const again = await post(a2, '/api/march/attack', { ...victim.position });
  assert.equal(again.status, 409);
  assert.ok(['cooldown', 'no_troops'].includes(again.json.error));

  // Scouting: a number that is not a number is no castle; one scout at a time.
  assert.deepEqual((await post(a2, '/api/march/scout', { x: String(victim.position.x), y: victim.position.y })).json, { error: 'not_a_castle' });
  const scouted = await post(a2, '/api/march/scout', victim.position);
  assert.equal(scouted.status, 200);
  const scout = (scouted.json as CityResponse).marches.find((m) => m.kind === 'scout')!;
  assert.equal(scout.targetName, names.b);
  assert.equal(scout.troops, null);
  const second = await post(a2, '/api/march/scout', victim.position);
  assert.equal(second.status, 409);
  assert.deepEqual(second.json, { error: 'no_free_scout' });
  assert.equal((await fetch(`${base}/api/march/scout`, { method: 'POST', body: '{}' })).status, 401);

  // Marches of others on the map: the victim sees the army going home, nobody sees the scout.
  const p = victim.position;
  const area = `x0=${Math.max(0, p.x - 60)}&y0=${Math.max(0, p.y - 60)}&x1=${Math.min(999, p.x + 60)}&y1=${Math.min(999, p.y + 60)}`;
  const seen = await get<MapMarchesResponse>(b2, `/api/map/marches?${area}`);
  assert.deepEqual(seen.marches.map((m) => `${m.kind}:${m.state}`), ['attack:returning']);
  // The turning points of the road are there when it bends round a ridge (Р-128).
  assert.deepEqual(Object.keys(seen.marches[0]!).filter((key) => key !== 'via').sort(), ['arriveAt', 'departAt', 'fromX', 'fromY', 'kind', 'returnAt', 'state', 'toX', 'toY']);
  assert.deepEqual((await get<MapMarchesResponse>(a2, `/api/map/marches?${area}`)).marches, [], 'not the viewer own');
  assert.equal((await fetch(`${base}/api/map/marches?${area}`)).status, 401);
  for (const bad of ['', 'x0=0&y0=0&x1=10', 'x0=0&y0=0&x1=200&y1=10', 'x0=5&y0=0&x1=4&y1=10', 'x0=0&y0=0&x1=10&y1=1000', 'x0=-1&y0=0&x1=10&y1=10', 'x0=0.5&y0=0&x1=10&y1=10', 'x0=a&y0=0&x1=10&y1=10']) {
    const refused = await fetch(`${base}/api/map/marches?${bad}`, { headers: authed(b2) });
    assert.equal(refused.status, 400, bad);
    assert.deepEqual(await refused.json(), { error: 'bad_area' });
  }

  clock = scout.arriveAt;
  const report = (await get<ReportsResponse>(a2, '/api/reports')).reports[0]!.report;
  assert.ok(report.kind === 'scout');
  assert.equal(report.outcome, 'done');
  assert.equal(report.defenderName, names.b);
  clock = NOW_MS;
});

test('a soldier is trained, sent on a hunt and the report is read, all over HTTP', async () => {
  const token = await loginAs(1011, 'Охотник');
  const post = async (path: string, body: unknown): Promise<{ status: number; json: any }> => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  const city = async (): Promise<CityResponse> =>
    (await (await fetch(`${base}/api/city`, { headers: authed(token) })).json()) as CityResponse;

  assert.equal((await upgrade(token, 'castle')).status, 200);
  clock += 15_000;
  assert.equal((await upgrade(token, 'barracks')).status, 200);
  clock += 5_000;

  // Only real JSON numbers are numbers.
  for (const count of [true, '5', [4], null, '0x5']) {
    const refused = await post('/api/troops/train', { troop: 'inf1', count });
    assert.equal(refused.status, 409, JSON.stringify(count));
    assert.deepEqual(refused.json, { error: 'bad_count' });
  }
  // Ten requests at once: one batch is trained and paid for.
  const food = (await city()).city.resources.food;
  const answers = await Promise.all(Array.from({ length: 10 }, () => post('/api/troops/train', { troop: 'inf1', count: 5 })));
  assert.equal(answers.filter((a) => a.status === 200).length, 1);
  assert.equal(answers.filter((a) => a.status === 409 && a.json.error === 'queue_busy').length, 9);
  assert.ok(Math.abs((await city()).city.resources.food - (food - 5 * (balance.troops.inf1.cost.food ?? 0))) < 1);

  clock += balance.troops.inf1.trainSec * 5 * 1000;
  const ready = await city();
  assert.deepEqual(ready.city.troops, { inf1: 5 });

  let camp: { x: number; y: number } | null = null;
  for (let r = 1; r < 60 && !camp; r++) {
    for (let dy = -r; dy <= r && !camp; dy++) {
      for (let dx = -r; dx <= r && !camp; dx++) {
        const x = ready.position.x + dx;
        const y = ready.position.y + dy;
        if (x < 0 || y < 0 || x >= 1000 || y >= 1000) continue;
        const tile = tileAt(config.worldSeed, x, y);
        if (tileObject(tile) === OBJECT.monster && tileLevel(tile) === 1) camp = { x, y };
      }
    }
  }
  assert.ok(camp, 'there is a level-1 camp near the castle');
  assert.deepEqual((await post('/api/march/hunt', { x: String(camp.x), y: camp.y })).json, { error: 'not_a_monster' });
  // A picked army must be an object of whole counts; anything else is a bad request.
  for (const troops of [[10], 'inf1', null, { inf1: '10' }, { dragon: 1 }]) {
    const refused = await post('/api/march/hunt', { ...camp, troops });
    assert.equal(refused.status, 400, JSON.stringify(troops));
    assert.deepEqual(refused.json, { error: 'bad_army' });
  }
  assert.deepEqual((await post('/api/march/hunt', { ...camp, troops: { inf1: 6 } })).json, { error: 'no_troops' });
  // A hero is named by its id; anything else is a malformed request, a hero not yet in the hall a refusal by the rules.
  for (const hero of ['dragon', 5, true, ['warlord'], { id: 'warlord' }]) {
    const refused = await post('/api/march/hunt', { ...camp, hero });
    assert.equal(refused.status, 400, JSON.stringify(hero));
    assert.deepEqual(refused.json, { error: 'unknown_hero' });
  }
  const locked = await post('/api/march/hunt', { ...camp, hero: 'warlord' });
  assert.equal(locked.status, 409);
  assert.deepEqual(locked.json, { error: 'hero_locked' });
  const sent = await post('/api/march/hunt', camp);
  assert.equal(sent.status, 200);
  const march = (sent.json as CityResponse).marches.find((m) => m.kind === 'hunt')!;
  assert.deepEqual(march.troops, { inf1: 5 });
  assert.deepEqual((sent.json as CityResponse).city.troops, {});

  clock = march.arriveAt;
  const fought = await city();
  assert.ok(fought.lastReportId > 0);
  const list = (await (await fetch(`${base}/api/reports`, { headers: authed(token) })).json()) as ReportsResponse;
  assert.equal(list.reports.length, 1);
  assert.equal(list.reports[0]!.id, fought.lastReportId);
  const first = list.reports[0]!.report;
  assert.ok(first.kind === 'hunt');
  assert.equal(first.outcome, 'won');
  assert.equal(first.battle!.attacker[0]!.before, 5);

  // Reports are private.
  const other = await loginAs(1012, 'Сосед');
  const theirs = (await (await fetch(`${base}/api/reports`, { headers: authed(other) })).json()) as ReportsResponse;
  assert.deepEqual(theirs.reports, []);
  // A letter stays until its owner deletes it; nobody else can.
  const drop = (who: string, ids: unknown) =>
    fetch(`${base}/api/reports/delete`, { method: 'POST', headers: { ...authed(who), 'content-type': 'application/json' }, body: JSON.stringify({ ids }) });
  assert.deepEqual(await (await drop(other, [fought.lastReportId])).json(), { deleted: 0 });
  assert.equal((await drop(token, 'all')).status, 400);
  assert.deepEqual(await (await drop(token, [fought.lastReportId])).json(), { deleted: 1 });
  const after = (await (await fetch(`${base}/api/reports`, { headers: authed(token) })).json()) as ReportsResponse;
  assert.deepEqual(after, { reports: [], more: false });
  clock = NOW_MS;
});

test('answers are packed for a caller who can unpack them, and only when it is worth it', async () => {
  const token = await loginAs(1040, 'Сжатый');
  const packed = await fetch(`${base}/api/balance`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(packed.headers.get('content-encoding'), 'gzip');
  assert.equal(packed.headers.get('vary'), 'Accept-Encoding');
  assert.equal(((await packed.json()) as { version: number }).version, balance.version);
  const plain = await fetch(`${base}/api/balance`, { headers: { 'accept-encoding': 'identity' } });
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.ok(Number(plain.headers.get('content-length')) > 5 * Number(packed.headers.get('content-length')), 'the tables pack well');
  for (const yes of ['gzip', 'br, gzip', 'GZIP', 'gzip;q=0.5', 'deflate, gzip; q=1', '*']) assert.equal(acceptsGzip(yes), true, yes);
  for (const no of ['', 'identity', 'br', 'gzip;q=0', 'gzip; q=0.0', 'xgzip', '*;q=0']) assert.equal(acceptsGzip(no), false, no);
  const declined = await fetch(`${base}/api/balance`, { headers: { 'accept-encoding': 'gzip;q=0' } });
  assert.equal(declined.headers.get('content-encoding'), null);
  await declined.arrayBuffer();
  // A short answer is sent as it is.
  const health = await fetch(`${base}/api/health`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(health.headers.get('content-encoding'), null);
  assert.deepEqual(await health.json(), { ok: true, time: clock });
  // The city, the client code and a map chunk: packed or not, the same bytes arrive.
  for (const path of ['/api/city', '/client/src/screens/map.ts', '/api/map/chunk/3/4', '/client/styles.css']) {
    const a = await fetch(`${base}${path}`, { headers: { ...authed(token), 'accept-encoding': 'gzip' } });
    const b = await fetch(`${base}${path}`, { headers: { ...authed(token), 'accept-encoding': 'identity' } });
    assert.equal(a.status, 200, path);
    assert.equal(b.headers.get('content-encoding'), null, path);
    const whole = Buffer.from(await b.arrayBuffer());
    assert.equal(a.headers.get('content-encoding'), whole.length >= 1024 ? 'gzip' : null, path);
    assert.deepEqual(Buffer.from(await a.arrayBuffer()), whole, path);
    if (path !== '/api/city') assert.ok(whole.length >= 1024, `${path} is long enough to be packed`);
  }
  // A chunk served twice is the same chunk (it is generated once and kept).
  const again = await fetch(`${base}/api/map/chunk/3/4`);
  assert.deepEqual(new Uint8Array(await again.arrayBuffer()), chunkToBytesOf(3, 4));
});

test('a caller who asks too fast is told to slow down; a player is limited whatever address he comes from', async () => {
  let time = NOW_MS;
  const limited = createApp({
    config: { ...config, trustProxy: true, limits: { ip: { burst: 12, perSec: 1 }, player: { burst: 4, perSec: 1 } } },
    game,
    balance,
    now: () => time,
    rootDir,
  });
  await new Promise<void>((resolve) => limited.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(limited.address() as AddressInfo).port}`;
  try {
    const from = (ip: string, extra: Record<string, string> = {}) => ({ 'x-forwarded-for': `10.9.9.9, ${ip}`, ...extra });
    // One address: twelve at once, the thirteenth is refused with a hint when to come back.
    const statuses: number[] = [];
    for (let i = 0; i < 14; i++) statuses.push((await fetch(`${url}/api/health`, { headers: from('1.1.1.1') })).status);
    assert.deepEqual(statuses, [...Array(12).fill(200), 429, 429]);
    const refused = await fetch(`${url}/api/health`, { headers: from('1.1.1.1') });
    assert.equal(refused.headers.get('retry-after'), '1');
    assert.deepEqual(await refused.json(), { error: 'rate_limited' });
    // Another address is not held back by the first; the address is the one the proxy wrote, not the one the caller claims.
    assert.equal((await fetch(`${url}/api/health`, { headers: from('2.2.2.2') })).status, 200);
    assert.equal((await fetch(`${url}/api/health`, { headers: { 'x-forwarded-for': '2.2.2.2, 1.1.1.1' } })).status, 429);
    // Tokens come back with time.
    time += 3000;
    const later: number[] = [];
    for (let i = 0; i < 5; i++) later.push((await fetch(`${url}/api/health`, { headers: from('1.1.1.1') })).status);
    assert.deepEqual(later, [200, 200, 200, 429, 429]);

    // One player from many addresses: his own bucket holds him.
    clock = time;
    const token = await loginAs(1041, 'Торопыга');
    const mine: number[] = [];
    for (let i = 0; i < 7; i++) {
      mine.push((await fetch(`${url}/api/city`, { headers: from(`3.3.3.${i}`, authed(token)) })).status);
    }
    assert.deepEqual(mine, [200, 200, 200, 200, 429, 429, 429]);
    // Another player is not held back by him.
    const other = await loginAs(1042, 'Спокойный');
    assert.equal((await fetch(`${url}/api/city`, { headers: from('4.4.4.4', authed(other)) })).status, 200);
    // A request without a session does not spend the player's tokens: it is refused as before.
    assert.equal((await fetch(`${url}/api/city`, { headers: from('5.5.5.5') })).status, 401);
    // A page that keeps failing reports ten times at once from one address, then is told to wait.
    const reports: number[] = [];
    for (let i = 0; i < 11; i++) {
      const sent = await fetch(`${url}/api/client-error`, { method: 'POST', headers: from('6.6.6.6'), body: JSON.stringify({ message: 'boom' }) });
      reports.push(sent.status);
    }
    assert.deepEqual(reports, [...Array(10).fill(200), 429]);
  } finally {
    clock = NOW_MS;
    await new Promise<void>((resolve) => limited.close(() => resolve()));
  }
});

test('alliances over HTTP: found, join, talk; nobody without a session, no account ids anywhere', async () => {
  const leader = await loginAs(77001, 'Основатель');
  const friend = await loginAs(77002, 'Друг');
  const stranger = await loginAs(77003, 'Чужой');
  const get = async <T>(token: string, path: string): Promise<{ status: number; json: T; text: string }> => {
    const res = await fetch(`${base}${path}`, { headers: authed(token) });
    const text = await res.text();
    return { status: res.status, json: JSON.parse(text) as T, text };
  };
  const post = async (token: string, path: string, body: unknown): Promise<{ status: number; json: any; text: string }> => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: JSON.parse(text), text };
  };

  // No embassy yet: the rules refuse; a malformed name is a malformed request.
  assert.deepEqual((await post(leader, '/api/alliance/create', { name: 'Первые', tag: 'ПР' })).json, { error: 'no_embassy' });
  const record = store.getCity(77001)!;
  store.saveCity(77001, { ...record.city, buildings: { ...record.city.buildings, castle: 3, embassy: 1 } }, clock);
  const badName = await post(leader, '/api/alliance/create', { name: 'x', tag: 'ПР' });
  assert.equal(badName.status, 400);
  assert.deepEqual(badName.json, { error: 'bad_name' });
  const founded = await post(leader, '/api/alliance/create', { name: 'Первые', tag: 'пр', open: true });
  assert.equal(founded.status, 200);
  const view = founded.json as AllianceView;
  assert.equal(view.alliance!.tag, 'ПР');
  const id = view.alliance!.id;

  const list = await get<AllianceListResponse>(stranger, '/api/alliances?q=%D0%BF%D0%B5%D1%80%D0%B2');
  assert.deepEqual(list.json.alliances.map((a) => a.id), [id]);
  const joined = await post(friend, '/api/alliance/join', { id });
  assert.equal(joined.status, 200);
  assert.deepEqual((joined.json as AllianceView).alliance!.roster.map((m) => `${m.name}:${m.rank}:${m.me}`), ['Основатель:5:false', 'Друг:1:true']);
  assert.deepEqual((await post(friend, '/api/alliance/join', { id: String(id) })).json, { error: 'in_alliance' });
  assert.deepEqual((await post(stranger, '/api/alliance/join', { id: String(id) })).json, { error: 'no_alliance' });

  // The city answer and the map carry the alliance.
  const city = await get<CityResponse>(friend, '/api/city');
  assert.deepEqual(city.json.alliance, { id, name: 'Первые', tag: 'ПР', rank: 1, toHelp: 0, waiting: 0, lastMessageId: 0, centerLevel: 0 });
  const p = city.json.position;
  const onMap = await get<MapStateResponse>(leader, `/api/map/state/${Math.floor(p.x / 25)}/${Math.floor(p.y / 25)}`);
  const castle = onMap.json.castles.find((c) => c.x === p.x && c.y === p.y)!;
  assert.deepEqual([castle.tag, castle.ally], ['ПР', true]);

  // The chat.
  const said = await post(friend, '/api/alliance/chat', { text: ' всем привет ' });
  assert.equal(said.status, 200);
  assert.equal((await post(friend, '/api/alliance/chat', { text: '' })).status, 400);
  assert.deepEqual((await post(friend, '/api/alliance/chat', { text: 'ещё' })).json, { error: 'too_fast' });
  const chat = await get<ChatResponse>(leader, '/api/alliance/chat?after=0');
  assert.deepEqual(chat.json.messages.map((m) => `${m.name}:${m.text}:${m.mine}`), ['Друг:всем привет:false']);
  assert.equal((await get<ChatResponse>(leader, `/api/alliance/chat?after=${said.json.id}`)).json.messages.length, 0);
  assert.equal((await get<ChatResponse>(leader, '/api/alliance/chat?after=abc')).json.messages.length, 1);
  const outside = await get<{ error: string }>(stranger, '/api/alliance/chat');
  assert.equal(outside.status, 409);
  assert.deepEqual(outside.json, { error: 'not_in_alliance' });

  // Help: asked through HTTP, a kind that is not a kind is refused.
  assert.deepEqual((await post(friend, '/api/alliance/help/ask', { kind: 'build' })).json, { error: 'no_order' });
  assert.deepEqual((await post(friend, '/api/alliance/help/ask', { kind: ['build'] })).json, { error: 'no_order' });
  assert.equal((await post(friend, '/api/alliance/help/all', {})).status, 200);

  // Unknown actions find nothing, whatever they are called; nothing works without a session.
  for (const action of ['dance', 'constructor', '__proto__', 'toString', 'help/', '']) {
    const res = await post(leader, `/api/alliance/${action}`, {});
    assert.equal(res.status, 404, action);
  }
  for (const path of ['/api/alliance', '/api/alliances', '/api/alliance/chat']) assert.equal((await fetch(`${base}${path}`)).status, 401, path);
  assert.equal((await fetch(`${base}/api/alliance/leave`, { method: 'POST', body: '{}' })).status, 401);

  // Account ids never leave the server.
  const everything = [founded.text, joined.text, list.text, chat.text, onMap.text, (await get(friend, '/api/alliance')).text].join('\n');
  for (const secret of ['77001', '77002', '77003', 'playerId', 'player_id']) assert.ok(!everything.includes(secret), secret);

  assert.equal((await post(friend, '/api/alliance/leave', {})).status, 200);
  assert.deepEqual((await post(friend, '/api/alliance/leave', {})).json, { error: 'not_in_alliance' });
});

test('reinforcements over HTTP: an ally sends a guard, the host sees it and sends it home; no account ids in the answers', async () => {
  const host = await loginAs(78001, 'Хозяин');
  const guard = await loginAs(78002, 'Страж');
  const stranger = await loginAs(78003, 'Прохожий');
  const post = async (token: string, path: string, body: unknown): Promise<{ status: number; json: any; text: string }> => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: JSON.parse(text), text };
  };
  for (const id of [78001, 78002, 78003]) {
    const record = store.getCity(id)!;
    store.saveCity(id, { ...record.city, buildings: { ...record.city.buildings, castle: 5, embassy: 1 }, troops: { inf1: 5 } }, clock);
  }
  const at = store.getCity(78001)!;
  const where = { x: at.x, y: at.y };

  // Not an ally yet; then a malformed army; then the real thing.
  assert.deepEqual((await post(guard, '/api/march/reinforce', { ...where, troops: { inf1: 2 } })).json, { error: 'not_ally' });
  const id = (await post(host, '/api/alliance/create', { name: 'Заставa', tag: 'ЗС' })).json.alliance.id as number;
  assert.equal((await post(guard, '/api/alliance/join', { id })).status, 200);
  const bad = await post(guard, '/api/march/reinforce', { ...where, troops: { inf1: '20' } });
  assert.deepEqual([bad.status, bad.json], [400, { error: 'bad_army' }]);
  assert.equal((await post(guard, '/api/march/reinforce', { x: String(where.x), y: where.y, troops: { inf1: 2 } })).status, 409);
  assert.equal((await fetch(`${base}/api/march/reinforce`, { method: 'POST', body: '{}' })).status, 401);
  const sent = await post(guard, '/api/march/reinforce', { ...where, troops: { inf1: 2 } });
  assert.equal(sent.status, 200);
  const march = (sent.json as CityResponse).marches.find((m) => m.kind === 'reinforce')!;
  assert.deepEqual([march.state, march.targetName, march.troops], ['going', 'Хозяин', { inf1: 2 }]);

  const seen = await fetch(`${base}/api/city`, { headers: authed(host) });
  const text = await seen.text();
  const view = JSON.parse(text) as CityResponse;
  assert.deepEqual(view.guests, [{ id: march.id, ownerName: 'Страж', troops: { inf1: 2 }, arrived: false, arriveAt: march.arriveAt }]);
  assert.ok(view.guestRoom > 0);
  assert.ok(!text.includes('78002') && !sent.text.includes('78001'), 'account ids stay on the server');

  // Only the host sends it home.
  assert.deepEqual((await post(stranger, '/api/guest/dismiss', { id: march.id })).json, { error: 'no_such_guest' });
  assert.deepEqual((await post(guard, '/api/guest/dismiss', { id: march.id })).json, { error: 'no_such_guest' });
  assert.deepEqual((await post(host, '/api/guest/dismiss', { id: String(march.id) })).json, { error: 'no_such_guest' });
  const dismissed = await post(host, '/api/guest/dismiss', { id: march.id });
  assert.equal(dismissed.status, 200);
  assert.deepEqual((dismissed.json as CityResponse).guests, []);
  const back = JSON.parse(await (await fetch(`${base}/api/city`, { headers: authed(guard) })).text()) as CityResponse;
  assert.equal(back.marches.find((m) => m.id === march.id)!.state, 'returning');
});

test('the shop speaks HTTP: crystals in the city, refusals by name, a speed-up for crystals', async () => {
  const token = await loginAs(7373, 'Покупатель');
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
  const city = await fetch(`${base}/api/city`, { headers: authed(token) });
  assert.equal(((await city.json()) as { crystals: number }).crystals, 0);

  const unknown = await post('/api/shop/speedup', { target: 'castle', price: 10 });
  assert.deepEqual([unknown.status, await unknown.json()], [400, { error: 'unknown_order' }]);
  const idle = await post('/api/shop/speedup', { target: 'build', price: 10 });
  assert.deepEqual([idle.status, await idle.json()], [409, { error: 'no_order' }]);
  const badOffer = await post('/api/shop/shield', { offer: 99, price: 1000 });
  assert.deepEqual([badOffer.status, await badOffer.json()], [400, { error: 'bad_offer' }]);
  // A newcomer's shield is longer than the shortest one on sale.
  const longer = await post('/api/shop/shield', { offer: 0, price: 1000 });
  assert.deepEqual([longer.status, await longer.json()], [409, { error: 'shield_longer' }]);

  const built = await post('/api/city/upgrade', { building: 'farm' });
  assert.equal(built.status, 200);
  await built.text();
  const poor = await post('/api/shop/speedup', { target: 'build', price: 100 });
  const noPrice = await post('/api/shop/speedup', { target: 'build' });
  assert.deepEqual([noPrice.status, await noPrice.json()], [400, { error: 'bad_price' }]);
  assert.deepEqual([poor.status, await poor.json()], [409, { error: 'not_enough_crystals' }]);
  store.changeCrystals({ playerId: 7373, delta: 100, reason: 'admin', at: clock });
  const fast = await post('/api/shop/speedup', { target: 'build', price: 100 });
  assert.equal(fast.status, 200);
  const view = (await fast.json()) as { crystals: number; city: { buildQueue: unknown } };
  assert.ok(view.crystals < 100);
  assert.equal(view.city.buildQueue, null);
});

test('a page reports its errors without a session; the report is checked and cut to size', async () => {
  const report = (body: unknown) =>
    fetch(`${base}/api/client-error`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  clientErrors.length = 0;
  const ok = await report({ message: '  TypeError: x is undefined ', source: 'hud.ts:10:5', release: 'abc123def456' });
  assert.deepEqual([ok.status, await ok.json()], [200, { ok: true }]);
  const long = await report({ message: 'м'.repeat(1000), source: 's'.repeat(1000), release: '<script>' });
  assert.equal(long.status, 200);
  for (const bad of [{}, { message: '   ' }, { message: 42 }]) {
    const refused = await report(bad);
    assert.deepEqual([refused.status, await refused.json()], [400, { error: 'bad_report' }]);
  }
  assert.deepEqual(clientErrors[0], { message: 'TypeError: x is undefined', source: 'hud.ts:10:5', release: 'abc123def456' });
  assert.deepEqual([clientErrors[1]!.message.length, clientErrors[1]!.source.length, clientErrors[1]!.release], [300, 600, '']);
  assert.equal(clientErrors.length, 2);
});

test('the shop says whether it sells for Stars, and hands out an invoice only when it does', async () => {
  const token = await loginAs(7474, 'Покупатель');
  const status = await fetch(`${base}/api/shop/status`, { headers: authed(token) });
  assert.deepEqual(await status.json(), { payments: false, telegram: true });
  const off = await fetch(`${base}/api/shop/invoice`, { method: 'POST', headers: authed(token), body: JSON.stringify({ pack: 0, price: 50 }) });
  assert.deepEqual([off.status, await off.json()], [503, { error: 'payments_off' }]);
  assert.equal((await fetch(`${base}/api/shop/status`)).status, 401);

  const asked: unknown[][] = [];
  const selling = createApp({
    config,
    game,
    balance,
    now,
    rootDir,
    payments: {
      invoice: async (playerId, pack, price) => {
        asked.push([playerId, pack, price]);
        if (pack === 9) return { ok: false, reason: 'bad_pack' };
        if (price === 1) return { ok: false, reason: 'price_changed' };
        if (price === 2) return { ok: false, reason: 'too_many' };
        if (price === 3) return { ok: false, reason: 'telegram' };
        return { ok: true, link: 'https://t.me/$abc', order: 1 };
      },
    },
  });
  await new Promise<void>((resolve) => selling.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(selling.address() as AddressInfo).port}`;
  try {
    const post = async (body: unknown) => {
      const res = await fetch(`${url}/api/shop/invoice`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
      return [res.status, await res.json()];
    };
    assert.deepEqual(await (await fetch(`${url}/api/shop/status`, { headers: authed(token) })).json(), { payments: true, telegram: true });
    assert.deepEqual(await post({ pack: 0, price: 50 }), [200, { link: 'https://t.me/$abc' }]);
    assert.deepEqual(await post({ pack: 9, price: 50 }), [400, { error: 'bad_pack' }]);
    assert.deepEqual(await post({ pack: 0, price: 1 }), [409, { error: 'price_changed' }]);
    assert.deepEqual(await post({ pack: 0, price: 2 }), [429, { error: 'too_many' }]);
    assert.deepEqual(await post({ pack: 0, price: 3 }), [502, { error: 'telegram' }]);
    // The player is the one of the session, whatever the body says.
    assert.deepEqual(await post({ pack: 0, price: 50, playerId: 1 }), [200, { link: 'https://t.me/$abc' }]);
    assert.ok(asked.every(([id]) => id === 7474));
  } finally {
    await new Promise<void>((resolve) => selling.close(() => resolve()));
  }
});

test('invitations over HTTP: a friend comes by the start parameter, the reward is taken; no account ids in the answers', async () => {
  const host = await loginAs(9101, 'Зазывала');
  const mine = await fetch(`${base}/api/invites`, { headers: authed(host) });
  assert.equal(mine.status, 200);
  assert.deepEqual(await mine.json(), { link: null, friends: [], ready: 0, rewarded: 0, invitedBy: null, message: false });
  assert.equal((await fetch(`${base}/api/invites`)).status, 401);
  const code = store.inviteCode(9101, () => 'unused');

  const initData = signInitData(
    { auth_date: String(Math.floor(clock / 1000) - 5), user: JSON.stringify({ id: 9102, first_name: 'Приглашённый' }), start_param: `inv_${code}` },
    BOT_TOKEN,
  );
  const login = await fetch(`${base}/api/auth/telegram`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData }) });
  assert.equal(login.status, 200);
  const friend = ((await login.json()) as LoginResponse).token;
  assert.equal(((await (await fetch(`${base}/api/invites`, { headers: authed(friend) })).json()) as InvitesResponse).invitedBy, 'Зазывала');

  const early = await fetch(`${base}/api/invites/claim`, { method: 'POST', headers: authed(host), body: '{}' });
  assert.equal(early.status, 409);
  const record = store.getCity(9102)!;
  store.saveCity(9102, { ...record.city, buildings: { ...record.city.buildings, castle: balance.invites.needCastle } }, clock);
  const listed = await (await fetch(`${base}/api/invites`, { headers: authed(host) })).text();
  assert.ok(!listed.includes('9102'));
  assert.deepEqual(JSON.parse(listed).friends, [{ name: 'Приглашённый', castle: balance.invites.needCastle, rewarded: false }]);
  const claim = await fetch(`${base}/api/invites/claim`, { method: 'POST', headers: authed(host), body: '{}' });
  assert.equal(claim.status, 200);
  const taken = (await claim.json()) as InvitesClaimResponse;
  assert.equal(taken.friends, 1);
  assert.ok((taken.reward.food ?? 0) > 0);
});

test('a ready invitation message is prepared by the bot for the player of the session; sharing is counted for the report', async () => {
  const token = await loginAs(9201, 'Глашатай');
  assert.equal((await fetch(`${base}/api/invites/message`, { method: 'POST', headers: authed(token), body: '{}' })).status, 503);

  const asked: [number, string][] = [];
  let answer: string | null = 'prepared-1';
  const linked = createGame({ store, balance, worldSeed: config.worldSeed, now, gameLink: (param) => `https://t.me/ThousandRealmsBot?startapp=${param}` });
  const sharing = createApp({
    config,
    game: linked,
    balance,
    now,
    rootDir,
    inviteMessage: async (playerId, link) => {
      asked.push([playerId, link]);
      return answer;
    },
  });
  await new Promise<void>((resolve) => sharing.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(sharing.address() as AddressInfo).port}`;
  try {
    const invites = (await (await fetch(`${url}/api/invites`, { headers: authed(token) })).json()) as InvitesResponse;
    assert.equal(invites.message, true);
    assert.match(invites.link!, /startapp=inv_/);
    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${url}${path}`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
      return [res.status, await res.json()];
    };
    assert.deepEqual(await post('/api/invites/message', { link: 'https://evil.example' }), [200, { id: 'prepared-1' }]);
    // The link is the player's own, whatever the body says.
    assert.deepEqual(asked, [[9201, invites.link]]);
    answer = null;
    assert.deepEqual(await post('/api/invites/message', {}), [502, { error: 'share_failed' }]);

    assert.deepEqual(await post('/api/invites/shared', { how: 'story' }), [200, { ok: true }]);
    assert.deepEqual(await post('/api/invites/shared', { how: 'spam' }), [400, { error: 'bad_share' }]);
    assert.equal((await fetch(`${url}/api/invites/shared`, { method: 'POST', body: '{"how":"story"}' })).status, 401);
    const keys = store.analyticsRows().milestones.filter((m) => m.playerId === 9201).map((m) => m.key);
    assert.deepEqual(keys, ['share:story']);
  } finally {
    await new Promise<void>((resolve) => sharing.close(() => resolve()));
  }
});

test('on a real server the page lists every module of its release, and those modules are kept for good', async () => {
  const release = (await fetch(`${base}/api/health`)).headers.get('x-release')!;
  const page = await (await fetch(`${base}/`)).text();
  assert.match(page, new RegExp(`<script type="module" src="/client/src/main\\.ts\\?r=${release}"></script>`));
  const preloads = [...page.matchAll(/<link rel="modulepreload" href="([^"]+)" \/>/g)].map((m) => m[1]!);
  assert.ok(preloads.length > 20, `only ${preloads.length} modules listed`);
  assert.ok(preloads.includes(`/client/src/main.ts?r=${release}`));
  assert.ok(preloads.includes(`/shared/src/city.ts?r=${release}`));
  for (const href of preloads) {
    const res = await fetch(`${base}${href}`);
    assert.equal(res.status, 200, href);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable', href);
    // Every import inside a pinned module is pinned too, and listed on the page.
    for (const m of (await res.text()).matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)) {
      if (m[1]!.startsWith('node:')) continue;
      assert.ok(preloads.includes(m[1]!), `${href} imports ${m[1]} which the page does not list`);
    }
  }
  // Another release, or none: the module is asked about each time, as before.
  const old = await fetch(`${base}/client/src/main.ts?r=000000000000`);
  assert.equal(old.headers.get('cache-control'), 'no-cache');
  assert.match(await old.text(), /from '\.\/api\.ts'/);
});

test('the journal of actions: logins and POSTs of a known player, with the refusal and a network fingerprint, never the address', async () => {
  const token = await loginAs(7070, 'Журнал');
  await fetch(`${base}/api/city`, { headers: authed(token) });
  assert.equal((await upgrade(token, 'farm')).status, 200);
  assert.equal((await upgrade(token, 'dragon')).status, 400);
  await fetch(`${base}/api/city/upgrade`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const rows = store.anticheat.actionsOf(7070, 0, 10).reverse();
  assert.deepEqual(
    rows.map((r) => [r.action, r.status, r.reason]),
    [
      ['auth/telegram', 200, null],
      ['city/upgrade', 200, null],
      ['city/upgrade', 400, 'unknown_building'],
    ],
    'a GET and a request without a session are not written',
  );
  assert.ok(rows.every((r) => r.at === clock && typeof r.net === 'string' && r.net.length === 16));
  assert.equal(new Set(rows.map((r) => r.net)).size, 1, 'one network, one fingerprint');
  assert.ok(!rows.some((r) => r.net!.includes('127')), 'the address is not stored');
});

test('a bug report from the game: kept with its context and picture, forwarded, limited, shown back with the answer', async () => {
  const token = await loginAs(88001, 'Тестер');
  const send = (body: unknown, as = token): Promise<Response> =>
    fetch(`${base}/api/feedback`, { method: 'POST', headers: authed(as), body: JSON.stringify(body) });
  // The smallest JPEG header is enough: the server checks the first bytes, not the whole picture.
  const jpeg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')}`;
  forwarded.length = 0;

  const anonymous = await fetch(`${base}/api/feedback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(anonymous.status, 401);
  const ok = await send({
    kind: 'bug',
    text: '  Карта не двигается\nпосле разведки  ',
    image: jpeg,
    context: { release: 'abc123', platform: 'telegram', client: 'ios', screen: { w: 390, h: 844, dpr: 3 }, view: 'map', x: 512, y: 204, lang: 'ru', errors: ['TypeError: x'], evil: '<b>' },
  });
  assert.equal(ok.status, 200);
  const { id } = (await ok.json()) as { id: number };
  const row = store.feedback.get(id)!;
  assert.equal(row.text, 'Карта не двигается\nпосле разведки');
  assert.deepEqual(row.context, { release: 'abc123', platform: 'telegram', client: 'ios', screen: { w: 390, h: 844, dpr: 3 }, view: 'map', x: 512, y: 204, lang: 'ru', errors: ['TypeError: x'] });
  assert.equal(store.feedback.image(id)?.type, 'image/jpeg');
  assert.deepEqual(forwarded.map((f) => [f.row.id, f.image]), [[id, true]]);

  for (const [body, error] of [
    [{ kind: 'rant', text: 'всё плохо' }, 'bad_kind'],
    [{ kind: 'bug', text: 'a' }, 'bad_text'],
    [{ kind: 'idea', text: 'x'.repeat(2001) }, 'bad_text'],
    [{ kind: 'bug', text: 'Не картинка', image: 'data:image/jpeg;base64,PHN2Zz4=' }, 'bad_image'],
    [{ kind: 'bug', text: 'Не картинка', image: 'https://example.com/a.jpg' }, 'bad_image'],
  ] as const) {
    const refused = await send(body);
    assert.deepEqual([refused.status, await refused.json()], [400, { error }]);
  }
  // A picture far over the limit is refused before it is read whole.
  const huge = await send({ kind: 'bug', text: 'Большая', image: `data:image/jpeg;base64,${'A'.repeat(700 * 1024)}` });
  assert.equal(huge.status, 413);

  // Five an hour, then "too many"; an hour later the player may write again.
  for (let i = 0; i < 4; i++) assert.equal((await send({ kind: 'idea', text: `Идея номер ${i}` })).status, 200);
  const sixth = await send({ kind: 'other', text: 'Ещё одно' });
  assert.deepEqual([sixth.status, await sixth.json()], [429, { error: 'too_many' }]);
  clock += 3_600_001;
  try {
    // The session of an hour ago is over: the same player logs in again.
    assert.equal((await send({ kind: 'other', text: 'Через час' }, await loginAs(88001, 'Тестер'))).status, 200);
  } finally {
    clock = NOW_MS;
  }

  // The player sees his latest five, the newest first, with the owner's answer and nobody else's reports.
  store.feedback.answer(id, 'Спасибо, чиним', NOW_MS + 10);
  const other = await loginAs(88002, 'Другой');
  assert.equal((await send({ kind: 'bug', text: 'Чужое сообщение' }, other)).status, 200);
  const own = (await (await fetch(`${base}/api/feedback`, { headers: authed(token) })).json()) as { reports: { id: number; text: string; answer: string | null }[] };
  assert.equal(own.reports.length, 5);
  assert.equal(own.reports[0]!.text, 'Через час');
  assert.ok(own.reports.every((report) => report.text !== 'Чужое сообщение'));
  const first = await (await fetch(`${base}/api/feedback`, { headers: authed(token) })).text();
  assert.doesNotMatch(first, /playerId|context/);
});

test('a pinned module is kept under one spelling only: other spellings of its path are not stored', async () => {
  assert.ok(isCanonical('/client/src/main.ts'));
  assert.ok(!isCanonical('/client//src/main.ts'));
  assert.ok(!isCanonical('/client/./src/main.ts'));
  assert.ok(!isCanonical('/shared/src/i18n/%65n.ts'));
  const release = (await fetch(`${base}/api/health`)).headers.get('x-release')!;
  const res = await fetch(`${base}/client//src/main.ts?r=${release}`);
  assert.equal(res.status, 404);
});

test('the owner sends a gift from the panel with both keys; the player sees the letter and takes it once', async () => {
  const told: string[] = [];
  const panel = createApp({
    config,
    game,
    balance,
    now,
    rootDir,
    stats: () => buildDashboard(store.analyticsRows(), store.stats.rows(0), now(), 7),
    gifts: ownerGifts(store, balance, now, { told: (text) => told.push(text) }),
  });
  await new Promise<void>((done) => panel.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(panel.address() as AddressInfo).port}`;
  const reader = { 'x-admin-key': config.adminKey, 'content-type': 'application/json' };
  const owner = { ...reader, 'x-admin-write-key': config.adminWriteKey };
  try {
    const token = await loginAs(7676, 'Счастливчик');
    const form = { to: '7676', gift: 'gold=777 crystals=5', title: 'Компенсация', text: '', titleEn: '', textEn: '', hours: '' };
    assert.equal((await fetch(`${url}/api/admin/gifts`, { method: 'POST', body: JSON.stringify(form) })).status, 401);
    // The link's key alone shows the numbers; giving out asks the second key, which the bot never sends.
    const readOnly = await fetch(`${url}/api/admin/gifts`, { method: 'POST', headers: reader, body: JSON.stringify(form) });
    assert.equal(readOnly.status, 401);
    assert.deepEqual(await readOnly.json(), { error: 'write_key' });
    assert.equal((await fetch(`${url}/api/admin/gifts`, { method: 'POST', headers: { ...reader, 'x-admin-write-key': config.adminKey }, body: JSON.stringify(form) })).status, 401);
    const wrong = await fetch(`${url}/api/admin/gifts`, { method: 'POST', headers: owner, body: JSON.stringify({ ...form, gift: 'mana=5' }) });
    assert.equal(wrong.status, 400);
    assert.match(((await wrong.json()) as { message: string }).message, /mana/);
    // A day's worth of crystals is capped: a leaked key cannot flood the game, and nothing of the refused letter stays.
    const flood = await fetch(`${url}/api/admin/gifts`, { method: 'POST', headers: owner, body: JSON.stringify({ ...form, gift: `crystals=${PANEL_CRYSTALS_PER_DAY + 1}` }) });
    assert.equal(flood.status, 400);
    assert.match(((await flood.json()) as { message: string }).message, /за сутки/);
    assert.equal(store.gifts.list(10).length, 0);
    assert.deepEqual(told, []);
    const sent = await fetch(`${url}/api/admin/gifts`, { method: 'POST', headers: owner, body: JSON.stringify(form) });
    assert.equal(sent.status, 200);
    const { id } = (await sent.json()) as { id: number };
    assert.equal(told.length, 1);
    assert.match(told[0]!, new RegExp(`№${id}: gold=777 crystals=5 — 1 игрокам`));
    const listed = (await (await fetch(`${url}/api/admin/gifts`, { headers: reader })).json()) as { gifts: { id: number; source: string }[]; ids: string[] };
    assert.equal(listed.gifts[0]!.id, id);
    assert.equal(listed.gifts[0]!.source, 'panel');

    const city = (await (await fetch(`${base}/api/city`, { headers: authed(token) })).json()) as CityResponse;
    assert.deepEqual(city.gifts, { waiting: 1, last: id });
    const { letters } = (await (await fetch(`${base}/api/gifts`, { headers: authed(token) })).json()) as { letters: { id: number; title: string }[] };
    assert.equal(letters[0]!.title, 'Компенсация');
    const claim = (): Promise<Response> => fetch(`${base}/api/gifts/claim`, { method: 'POST', headers: authed(token), body: JSON.stringify({ id }) });
    const taken = await claim();
    assert.equal(taken.status, 200);
    const view = (await taken.json()) as CityResponse;
    assert.equal(view.city.resources.gold, city.city.resources.gold + 777);
    assert.equal(view.crystals, city.crystals + 5);
    const again = await claim();
    assert.equal(again.status, 409);
    assert.deepEqual(await again.json(), { error: 'claimed' });
    assert.equal((await fetch(`${url}/api/admin/gifts/close`, { method: 'POST', headers: reader, body: JSON.stringify({ id }) })).status, 401);
    assert.equal((await fetch(`${url}/api/admin/gifts/close`, { method: 'POST', headers: owner, body: JSON.stringify({ id }) })).status, 200);
    // The game's own server sends no gifts: the panel's addresses are not there.
    assert.equal((await fetch(`${base}/api/admin/gifts`, { headers: reader })).status, 404);
  } finally {
    await new Promise<void>((resolve) => panel.close(() => resolve()));
  }
});

test('the owner\'s panel opens with its key only, and the shop counts who opened it', async () => {
  const page = await fetch(`${base}/admin`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /admin\.ts/);

  const panel = createApp({
    config,
    game,
    balance,
    now,
    rootDir,
    stats: (days) => buildDashboard(store.analyticsRows(), store.stats.rows(dayOf(now()) - days + 1), now(), days),
  });
  await new Promise<void>((done) => panel.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(panel.address() as AddressInfo).port}`;
  try {
    const token = await loginAs(7575, 'Зритель');
    await fetch(`${base}/api/shop/status`, { headers: authed(token) });
    assert.ok(store.analyticsRows().milestones.some((m) => m.playerId === 7575 && m.key === 'shop'));

    assert.equal((await fetch(`${url}/api/admin/stats?days=7`)).status, 401);
    assert.equal((await fetch(`${url}/api/admin/stats?days=7`, { headers: { 'x-admin-key': 'test-admin-key-0123456789abcdeX' } })).status, 401);
    assert.equal((await fetch(`${url}/api/admin/stats?days=5`, { headers: { 'x-admin-key': config.adminKey } })).status, 400);
    const res = await fetch(`${url}/api/admin/stats?days=7`, { headers: { 'x-admin-key': config.adminKey } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const data = (await res.json()) as Dashboard;
    assert.equal(data.days, 7);
    assert.equal(data.daily.length, 7);
    assert.ok(data.summary.players > 0);
    assert.ok(data.funnel.some((step) => step.key === 'shop' && step.players >= 1));
    // The game's own server has no panel: its numbers are not there for anybody.
    assert.equal((await fetch(`${base}/api/admin/stats?days=7`, { headers: { 'x-admin-key': config.adminKey } })).status, 404);
  } finally {
    await new Promise<void>((resolve) => panel.close(() => resolve()));
  }
});

test('avatars over HTTP: a stock one, an uploaded picture served by its key, a report, no Telegram photo without a bot', async () => {
  const token = await loginAs(8181, 'Аватар');
  const choose = await fetch(`${base}/api/avatar`, { method: 'POST', headers: authed(token), body: JSON.stringify({ avatar: 'crown' }) });
  assert.equal(choose.status, 200);
  assert.equal(((await choose.json()) as CityResponse).player.avatar, 'crown');
  assert.equal((await fetch(`${base}/api/avatar`, { method: 'POST', headers: authed(token), body: JSON.stringify({ avatar: 'nope' }) })).status, 400);

  const webp =
    'UklGRrwAAABXRUJQVlA4WAoAAAAIAAAAfwAAfwAAVlA4IF4AAACwBgCdASqAAIAAPm02mUmkIyKhIIgAgA2JaW7hdJlwAAE9tiLxBUc9sReIKjntiLxBUc9sReIKjntiLxBNgAD+/mx9//WpkY+sh//+wd/+g7/9B3+ypjDoOECAAAAARVhJRjgAAABNTQAqAAAACAACAQ8AAgAAAAcAAAAmARAAAgAAAAkAAAAuAAAAAFNweUNhbQAAR1BTLUhFUkUAAA==';
  const upload = await fetch(`${base}/api/avatar/upload`, { method: 'POST', headers: authed(token), body: JSON.stringify({ image: `data:image/webp;base64,${webp}` }) });
  assert.equal(upload.status, 200);
  const avatar = ((await upload.json()) as CityResponse).player.avatar ?? '';
  assert.match(avatar, /^u:[0-9a-f]{16}$/);
  const picture = await fetch(`${base}/avatars/${avatar.slice(2)}`);
  assert.equal(picture.status, 200);
  assert.equal(picture.headers.get('content-type'), 'image/webp');
  assert.equal(picture.headers.get('x-content-type-options'), 'nosniff');
  assert.match(picture.headers.get('cache-control') ?? '', /immutable/);
  const bytes = Buffer.from(await picture.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString(), 'RIFF');
  assert.ok(!bytes.includes('SpyCam'), 'no EXIF reaches anybody');
  assert.equal((await fetch(`${base}/avatars/0000000000000000`)).status, 404);
  assert.equal((await fetch(`${base}/api/avatar/upload`, { method: 'POST', headers: authed(token), body: JSON.stringify({ image: 'data:image/png;base64,AAAA' }) })).status, 400);

  const other = await loginAs(8182, 'Соседка');
  const castle = store.getCity(8181)!;
  const report = await fetch(`${base}/api/avatar/report`, { method: 'POST', headers: authed(other), body: JSON.stringify({ x: castle.x, y: castle.y }) });
  assert.equal(report.status, 200);
  assert.ok(store.avatars.complaints(50, false).some((c) => c.authorId === 8181));
  assert.equal((await fetch(`${base}/api/avatar/report`, { method: 'POST', headers: authed(token), body: JSON.stringify({ x: castle.x, y: castle.y }) })).status, 409, 'not one\'s own');
  assert.equal((await fetch(`${base}/api/avatar/telegram`, { headers: authed(token) })).status, 404);
});
