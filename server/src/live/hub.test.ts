import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { createCity } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import type { March } from '../../../shared/src/march.ts';
import { loadBalance } from '../loadBalance.ts';
import { openStore } from '../store/store.ts';
import { WORLD_GAP_MS, createLive } from './hub.ts';
import type { Live } from './hub.ts';
import { watchStore } from './watch.ts';

const balance = loadBalance();

/** An answer that keeps what is written to it. */
class FakeResponse extends EventEmitter {
  text = '';
  ended = false;
  destroyed = false;
  writableEnded = false;
  writableLength = 0;
  socket = null;
  writeHead(): this {
    return this;
  }
  write(chunk: string): boolean {
    this.text += chunk;
    return true;
  }
  end(): void {
    this.ended = true;
    this.writableEnded = true;
    this.emit('close');
  }
  destroy(): void {
    this.destroyed = true;
    this.emit('close');
  }
  kinds(): string[] {
    return [...this.text.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]!);
  }
}

function hub(clock: { now: number }, members: Record<number, number[]> = {}): Live {
  return createLive({ now: () => clock.now, membersOf: (id) => members[id] ?? [], schedule: () => undefined, heartbeatMs: 1000 });
}

const open = (live: Live, playerId: number): FakeResponse => {
  const res = new FakeResponse();
  assert.ok(live.open(playerId, res as unknown as ServerResponse, 'r1'));
  return res;
};

test('one player keeps a few streams; the oldest gives way, and a full server says no', () => {
  const clock = { now: 0 };
  const live = createLive({ now: () => clock.now, membersOf: () => [], schedule: () => undefined, maxPerPlayer: 2, maxStreams: 3 });
  const first = open(live, 1);
  open(live, 1);
  open(live, 1);
  assert.ok(first.ended, 'the oldest tab gave way');
  assert.equal(live.stats().streams, 2);
  open(live, 2);
  assert.equal(live.open(3, new FakeResponse() as unknown as ServerResponse, 'r1'), false);
  live.closeAll();
  assert.deepEqual(live.stats().streams, 0);
});

test('changes are joined per flush, and only players with a stream hear them', () => {
  const clock = { now: 0 };
  const live = hub(clock, { 7: [1, 2, 3] });
  const a = open(live, 1);
  const b = open(live, 2);
  live.player(1);
  live.player(1);
  live.player(99);
  live.alliance(7);
  live.chat(7);
  live.flush();
  assert.deepEqual(a.kinds(), ['hello', 'city', 'alliance', 'chat']);
  assert.deepEqual(b.kinds(), ['hello', 'alliance', 'chat']);
  // A page that was given its city after the change hears nothing about it.
  live.player(1);
  live.served(1);
  live.flush();
  assert.deepEqual(a.kinds(), ['hello', 'city', 'alliance', 'chat']);
  // A change after the answer is told.
  live.served(1);
  live.player(1);
  live.flush();
  assert.deepEqual(a.kinds(), ['hello', 'city', 'alliance', 'chat', 'city']);
});

test('a word in the world chat is heard by every open page, once per flush', () => {
  const clock = { now: 0 };
  const live = hub(clock, { 7: [1] });
  const a = open(live, 1);
  const b = open(live, 2);
  live.chat(0);
  live.chat(0);
  live.flush();
  assert.deepEqual(a.kinds(), ['hello', 'world']);
  assert.deepEqual(b.kinds(), ['hello', 'world']);
  live.flush();
  assert.deepEqual(b.kinds(), ['hello', 'world'], 'nothing new, nothing said');
  // A lively chat tells the pages at most once in WORLD_GAP_MS; the words in between wait for the tick.
  clock.now += 500;
  live.chat(0);
  live.flush();
  assert.deepEqual(b.kinds(), ['hello', 'world'], 'too soon');
  clock.now += WORLD_GAP_MS;
  live.tick();
  live.flush();
  assert.deepEqual(b.kinds(), ['hello', 'world', 'world']);
  live.closeAll();
});

test('chunks go to those who looked at them, the latest few per player', () => {
  const clock = { now: 0 };
  const live = hub(clock);
  const a = open(live, 1);
  live.watchChunk(1, 2, 3);
  live.tile(2 * 25 + 5, 3 * 25 + 7);
  live.tile(500, 500);
  live.tile(-3, -1);
  live.flush();
  assert.match(a.text, /event: map\ndata: \{"chunks":\[122\]\}/);
  // Looking at many chunks forgets the first ones.
  for (let i = 0; i < 60; i++) live.watchChunk(1, i % 40, 10 + Math.floor(i / 40));
  a.text = '';
  live.tile(2 * 25, 3 * 25);
  live.flush();
  assert.equal(a.text, '');
});

test('a castle whose look changes by the clock is told at that moment', () => {
  const clock = { now: 1000 };
  const live = hub(clock);
  const a = open(live, 1);
  live.watchChunk(1, 0, 0);
  live.tileAt(5, 3, 3, [5000, 0, 3000]);
  clock.now = 2000;
  live.tick();
  live.flush();
  assert.ok(!a.kinds().includes('map'));
  clock.now = 3000;
  live.tick();
  live.flush();
  assert.equal(a.kinds().filter((k) => k === 'map').length, 1);
  clock.now = 6000;
  live.tick();
  live.flush();
  assert.equal(a.kinds().filter((k) => k === 'map').length, 2);
});

test('heartbeats keep the stream and the player present; a page that does not read is cut off', () => {
  const clock = { now: 0 };
  const present: number[] = [];
  const live = createLive({ now: () => clock.now, membersOf: () => [], schedule: () => undefined, heartbeatMs: 1000, onPresent: (id) => present.push(id) });
  const a = open(live, 1);
  assert.deepEqual(present, [1]);
  clock.now = 1000;
  live.tick();
  assert.match(a.text, /: ping\n\n$/);
  assert.deepEqual(present, [1, 1]);
  a.writableLength = 1_000_000;
  live.player(1);
  live.flush();
  assert.ok(a.destroyed);
  assert.equal(live.stats().streams, 0);
});

/** A live hub that writes down what it was told. */
function recorder(): Live & { calls: string[] } {
  const calls: string[] = [];
  const note =
    (name: string) =>
    (...args: unknown[]): void => {
      calls.push(`${name}:${args.join(',')}`);
    };
  return {
    calls,
    open: () => true,
    player: note('player'),
    alliance: note('alliance'),
    chat: note('chat'),
    fog: note('fog'),
    tile: note('tile'),
    tileAt: note('tileAt'),
    march: note('march'),
    served: note('served'),
    watchChunk: note('watchChunk'),
    watchArea: note('watchArea'),
    tick: () => undefined,
    flush: () => undefined,
    closeAll: () => undefined,
    closePlayer: () => undefined,
    stats: () => ({ streams: 0, players: 0, sent: { city: 0, alliance: 0, chat: 0, world: 0, map: 0, marches: 0, fog: 0 } }),
  };
}

const march = (playerId: number, kind: March['kind'], from: [number, number], to: [number, number], extra: Partial<March> = {}): Omit<March, 'id'> => ({
  playerId,
  kind,
  state: 'going',
  fromX: from[0],
  fromY: from[1],
  toX: to[0],
  toY: to[1],
  resource: 'food',
  nodeLevel: 1,
  capacity: 0,
  amount: 0,
  troops: { inf1: 5 },
  loot: null,
  departAt: 0,
  arriveAt: 1000,
  gatherUntil: null,
  returnAt: null,
  nextEventAt: 1000,
  ...extra,
});

test('the watched store tells who is touched by a march: its owner, the castle it goes to, the rally', () => {
  const live = recorder();
  const store = watchStore(openStore(':memory:'), live, balance);
  const city = createCity(balance, 0);
  store.createPlayerWithCity(1, 'Нападающий', city, 10, 10, 0);
  store.createPlayerWithCity(2, 'Цель', city, 60, 60, 0);
  live.calls.length = 0;
  const attack = store.insertMarch(march(1, 'attack', [10, 10], [60, 60]));
  assert.deepEqual(live.calls, ['march:1,10,10,60,60', 'player:2']);
  live.calls.length = 0;
  store.deleteMarch(attack.id);
  assert.deepEqual(live.calls, ['march:1,10,10,60,60', 'player:2']);

  // A guard changes the room left in the ally's castle: its chunk is named.
  live.calls.length = 0;
  store.insertMarch(march(1, 'reinforce', [10, 10], [60, 60]));
  assert.deepEqual(live.calls, ['march:1,10,10,60,60', 'player:2', 'tile:60,60']);

  // An ally joins a rally: the leader and the alliance hear.
  const alliance = store.alliances.create({ name: 'Сбор', nameKey: 'сбор', tag: 'СБ', tagKey: 'сб', open: true, now: 0 });
  store.alliances.addMember(alliance, 1, 5, 0);
  store.createPlayerWithCity(3, 'Союзник', city, 12, 12, 0);
  store.alliances.addMember(alliance, 3, 1, 0);
  const leader = store.insertMarch(march(1, 'rally', [10, 10], [60, 60], { state: 'waiting' as March['state'] }));
  live.calls.length = 0;
  store.insertMarch(march(3, 'rally', [12, 12], [10, 10], { rallyId: leader.id }));
  assert.ok(live.calls.includes('player:1'));
  assert.ok(live.calls.includes(`alliance:${alliance}`));
});

test('the watched store names the chunk only when the castle looks different on the map', () => {
  const live = recorder();
  const store = watchStore(openStore(':memory:'), live, balance);
  const city: CityState = createCity(balance, 0);
  store.createPlayerWithCity(1, 'Замок', city, 30, 40, 0);
  store.saveCity(1, city, 0);
  live.calls.length = 0;
  // Resources change every minute: the map shows nothing of them.
  store.saveCity(1, { ...city, resources: { ...city.resources, food: 1 } }, 1);
  assert.deepEqual(live.calls, ['player:1']);
  live.calls.length = 0;
  store.saveCity(1, { ...city, shieldUntil: 9000 }, 2);
  assert.deepEqual(live.calls, ['player:1', 'tile:30,40', 'tileAt:1,30,40,0,9000']);
  // A node and a camp are on the map too.
  live.calls.length = 0;
  store.saveNode(31, 41, { remaining: 5, busyBy: null, depletedAt: null });
  store.markMonsterKilled(32, 42, 5);
  assert.deepEqual(live.calls, ['tile:31,41', 'tile:32,42']);
});

test('the streams of a player whose sessions ended are closed; the others stay', () => {
  const clock = { now: 0 };
  const live = hub(clock);
  const phone = open(live, 1);
  const laptop = open(live, 1);
  const other = open(live, 2);
  live.closePlayer(1);
  assert.ok(phone.ended && laptop.ended);
  assert.ok(!other.ended);
  assert.deepEqual(live.stats().streams, 1);
  live.closeAll();
});

test('a change under the viewer\'s fog is not told to him: neither the chunk nor the march (Р-106)', () => {
  const clock = { now: 0 };
  // Anna sees everything, Boris sees nothing: the fog is asked per tile and per end of a march.
  const live = createLive({ now: () => clock.now, membersOf: () => [], schedule: () => undefined, sees: (playerId) => playerId === 1 });
  const a = open(live, 1);
  const b = open(live, 2);
  live.watchChunk(1, 2, 3);
  live.watchChunk(2, 2, 3);
  live.tile(2 * 25 + 5, 3 * 25 + 7);
  live.watchArea(1, 0, 0, 100, 100);
  live.watchArea(2, 0, 0, 100, 100);
  live.march(3, 10, 10, 20, 20);
  live.flush();
  assert.deepEqual(a.kinds(), ['hello', 'map', 'marches']);
  assert.deepEqual(b.kinds(), ['hello']);
});
