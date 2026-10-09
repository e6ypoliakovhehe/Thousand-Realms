import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHUNK_SIZE, mapEdition } from '../../../shared/src/map/constants.ts';
import type { CityResponse, LiveMapChange, LoginResponse } from '../../../shared/src/protocol.ts';
import { createEventParser } from '../../../client/src/live.ts';
import { createApp } from '../app.ts';
import { signInitData } from '../auth/telegram.ts';
import type { Config } from '../config.ts';
import { createGame } from '../game.ts';
import { loadBalance } from '../loadBalance.ts';
import { openStore } from '../store/store.ts';
import { createLive } from './hub.ts';
import { watchStore } from './watch.ts';

const BOT_TOKEN = '123456:TEST-TOKEN-not-a-real-one';
const config: Config = {
  host: '127.0.0.1',
  port: 0,
  worldSeed: 4242,
  botToken: BOT_TOKEN,
  ownerTelegramId: 0,
  payments: false,
  appUrl: '',
  channelUrl: '',
  sessionSecret: 'live-secret',
  adminKey: 'live-admin-key-0123456789abcdef',
  adminWriteKey: 'live-admin-write-key-0123456789',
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

let clock = 1_800_000_000_000;
const now = (): number => clock;
const balance = loadBalance();
const store = openStore(':memory:');
const present: number[] = [];
let game: ReturnType<typeof createGame>;
const live = createLive({
  now,
  membersOf: (id) => store.alliances.members(id).map((member) => member.playerId),
  onPresent: (id) => present.push(id),
  heartbeatMs: 1000,
});
const watched = watchStore(store, live, balance);
game = createGame({ store: watched, balance, worldSeed: config.worldSeed, now });
const rootDir = fileURLToPath(new URL('../../../', import.meta.url));
const app = createApp({ config, game, balance, now, rootDir, live });
let base = '';

before(async () => {
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  live.closeAll();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  store.close();
});

async function loginAs(id: number, name: string): Promise<string> {
  const initData = signInitData({ auth_date: String(Math.floor(clock / 1000) - 5), user: JSON.stringify({ id, first_name: name }) }, BOT_TOKEN);
  const res = await fetch(`${base}/api/auth/telegram`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData }) });
  assert.equal(res.status, 200);
  return ((await res.json()) as LoginResponse).token;
}

const headers = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

async function post(token: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${base}${path}`, { method: 'POST', headers: headers(token), body: JSON.stringify(body) });
}

interface Listener {
  events: { event: string; data: unknown }[];
  /** Waits for the next message of the kind that comes after those already looked at. */
  next(kind: string, timeoutMs?: number): Promise<unknown>;
  /** Forgets what came so far. */
  clear(): void;
  close(): void;
}

async function listen(token: string): Promise<Listener> {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/live`, { headers: headers(token), signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/);
  const events: { event: string; data: unknown }[] = [];
  let wake: (() => void) | null = null;
  const parse = createEventParser((event, data) => {
    events.push({ event, data: data ? JSON.parse(data) : null });
    wake?.();
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        parse(decoder.decode(value, { stream: true }));
      }
    } catch {
      // Closed by the test.
    }
  })();
  let seen = 0;
  const listener: Listener = {
    events,
    async next(kind, timeoutMs = 2000) {
      const until = Date.now() + timeoutMs;
      for (;;) {
        const found = events.findIndex((e, i) => i >= seen && e.event === kind);
        if (found >= 0) {
          seen = found + 1;
          return events[found]!.data;
        }
        const left = until - Date.now();
        if (left <= 0) throw new Error(`no "${kind}" message; got ${JSON.stringify(events.slice(seen))}`);
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, left);
        });
      }
    },
    clear() {
      seen = events.length;
    },
    close() {
      controller.abort();
    },
  };
  await listener.next('hello');
  return listener;
}

const settle = (ms = 400): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('the live channel needs a session, says hello and marks the player present', async () => {
  assert.equal((await fetch(`${base}/api/live`)).status, 401);
  const token = await loginAs(91001, 'Слушатель');
  present.length = 0;
  const stream = await listen(token);
  assert.deepEqual(stream.events[0]!.data, { heartbeatMs: 1000, release: (await fetch(`${base}/api/health`)).headers.get('x-release') });
  assert.ok(present.includes(91001));
  // Heartbeats come as comments; the presence is renewed with them.
  present.length = 0;
  clock += 1000;
  live.tick();
  assert.deepEqual(present, [91001]);
  assert.equal(live.stats().players >= 1, true);
  stream.close();
  await settle(100);
});

test('a server without the channel answers 404: pages keep polling', async () => {
  const bare = createApp({ config, game, balance, now, rootDir });
  await new Promise<void>((resolve) => bare.listen(0, '127.0.0.1', resolve));
  const token = await loginAs(91002, 'Без канала');
  const res = await fetch(`http://127.0.0.1:${(bare.address() as AddressInfo).port}/api/live`, { headers: headers(token) });
  assert.equal(res.status, 404);
  await new Promise<void>((resolve) => bare.close(() => resolve()));
});

test('a change the player made himself is not told back; a change made by someone else is', async () => {
  const token = await loginAs(91010, 'Строитель');
  const stream = await listen(token);
  const res = await post(token, '/api/city/upgrade', { building: 'farm' });
  assert.equal(res.status, 200);
  await settle();
  assert.deepEqual(stream.events.filter((e) => e.event === 'city'), [], 'the answer to the request carried the city already');
  // The owner's crystals change by another hand (a payment, the owner of the game).
  watched.changeCrystals({ playerId: 91010, delta: 5, reason: 'admin', ref: null, note: 'тест', at: clock });
  await stream.next('city');
  stream.close();
  await settle(100);
});

test('members hear about requests to join and about the chat; the map hears about tags', async () => {
  const leader = await loginAs(91020, 'Глава');
  const asker = await loginAs(91021, 'Проситель');
  const record = store.getCity(91020)!;
  store.saveCity(91020, { ...record.city, buildings: { ...record.city.buildings, castle: 3, embassy: 1 } }, clock);
  const founded = await post(leader, '/api/alliance/create', { name: 'Слушатели', tag: 'СЛ', open: false });
  assert.equal(founded.status, 200);
  const id = ((await founded.json()) as { alliance: { id: number } }).alliance.id;

  const heard = await listen(leader);
  // The leader looks at the chunk of the asker's castle.
  const city = (await (await fetch(`${base}/api/city`, { headers: headers(asker) })).json()) as CityResponse;
  const cx = Math.floor(city.position.x / CHUNK_SIZE);
  const cy = Math.floor(city.position.y / CHUNK_SIZE);
  assert.equal((await fetch(`${base}/api/map/state/${cx}/${cy}`, { headers: headers(leader) })).status, 200);

  assert.equal((await post(asker, '/api/alliance/join', { id })).status, 200);
  await heard.next('alliance');
  assert.equal((await post(leader, '/api/alliance/accept', { x: city.position.x, y: city.position.y })).status, 200);
  // The new member's castle now flies the alliance's tag: the chunk is named.
  const change = (await heard.next('map')) as LiveMapChange;
  assert.ok(change.chunks.includes(cy * 40 + cx));

  const member = await listen(asker);
  assert.equal((await post(leader, '/api/alliance/chat', { text: 'Привет' })).status, 200);
  await member.next('chat');
  await heard.next('chat');
  heard.close();
  member.close();
  await settle(100);
});

test('a resource node that changes is told only to those who look at its chunk', async () => {
  const looker = await loginAs(91030, 'Смотрящий');
  const away = await loginAs(91031, 'Не смотрит');
  const a = await listen(looker);
  const b = await listen(away);
  assert.equal((await fetch(`${base}/api/map/state/10/11`, { headers: headers(looker) })).status, 200);
  watched.saveNode(10 * CHUNK_SIZE + 3, 11 * CHUNK_SIZE + 4, { remaining: 1, busyBy: null, depletedAt: null });
  assert.deepEqual(await a.next('map'), { chunks: [11 * 40 + 10] });
  await settle();
  assert.deepEqual(b.events.filter((e) => e.event === 'map'), []);
  a.close();
  b.close();
  await settle(100);
});

test('marches in the area a player looks at are told to him, not to their owner', async () => {
  const looker = await loginAs(91040, 'Дозорный');
  const owner = await loginAs(91041, 'Путник');
  const a = await listen(looker);
  const b = await listen(owner);
  assert.equal((await fetch(`${base}/api/map/marches?x0=100&y0=100&x1=200&y1=200`, { headers: headers(looker) })).status, 200);
  assert.equal((await fetch(`${base}/api/map/marches?x0=100&y0=100&x1=200&y1=200`, { headers: headers(owner) })).status, 200);
  live.march(91041, 150, 150, 400, 400);
  await a.next('marches');
  await b.next('city');
  assert.deepEqual(b.events.filter((e) => e.event === 'marches'), []);
  a.close();
  b.close();
  await settle(100);
});

test('chunks are kept by the browser under the name of the world', async () => {
  const kept = await fetch(`${base}/api/map/chunk/3/4?v=${mapEdition(config.worldSeed)}`);
  assert.equal(kept.status, 200);
  assert.equal(kept.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  const etag = kept.headers.get('etag')!;
  // Under another name (another world, another generator) the browser must ask again.
  const other = await fetch(`${base}/api/map/chunk/3/4?v=1-0`);
  assert.equal(other.headers.get('cache-control'), 'no-cache');
  const again = await fetch(`${base}/api/map/chunk/3/4`, { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304);
});
