import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityResponse } from '../../shared/src/protocol.ts';
import { ApiError } from './api.ts';
import type { Api } from './api.ts';
import { createEventParser, createLive } from './live.ts';
import type { LiveTimers } from './live.ts';
import { createGameStore } from './store.ts';

test('the event parser joins text cut anywhere and skips comments', () => {
  const got: string[] = [];
  const push = createEventParser((event, data) => got.push(`${event}=${data}`));
  push('event: hel');
  push('lo\ndata: {"a":1}\n');
  push('\n: ping\n\nevent: city\r\ndata: {}\r\n\r\n');
  push('data: line1\ndata: line2\n\nevent: map\ndata: {"chunks":[1]}');
  assert.deepEqual(got, ['hello={"a":1}', 'city={}', 'message=line1\nline2']);
  push('\n\n');
  assert.equal(got.at(-1), 'map={"chunks":[1]}');
});

/** Timers the test moves by hand. */
function fakeTimers(): LiveTimers & { advance(ms: number): Promise<void>; pending(): number[] } {
  let clock = 0;
  let next = 1;
  const queue = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => clock,
    setTimeout(run, ms) {
      const id = next++;
      queue.set(id, { at: clock + ms, run });
      return id;
    },
    clearTimeout(handle) {
      queue.delete(handle as number);
    },
    random: () => 0.5,
    async advance(ms) {
      const until = clock + ms;
      for (;;) {
        const due = [...queue.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        queue.delete(due[0]);
        clock = due[1].at;
        due[1].run();
        await flushPromises();
      }
      clock = until;
      await flushPromises();
    },
    pending: () => [...queue.values()].map((t) => t.at - clock),
  };
}

const flushPromises = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** A stream the test writes server messages into. */
function serverStream(): { stream: ReadableStream<Uint8Array>; say(text: string): void; end(): void } {
  let control!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => (control = c) });
  const encoder = new TextEncoder();
  return { stream, say: (text) => control.enqueue(encoder.encode(text)), end: () => control.close() };
}

test('the channel opens, tells what changed, and comes back after the server ends it', async () => {
  const timers = fakeTimers();
  const servers: ReturnType<typeof serverStream>[] = [];
  const live = createLive(async () => {
    const server = serverStream();
    servers.push(server);
    return server.stream;
  }, timers);
  const heard: string[] = [];
  for (const kind of ['open', 'city', 'map'] as const) live.on(kind, (data) => heard.push(`${kind}:${JSON.stringify(data)}`));
  live.start();
  await flushPromises();
  assert.equal(servers.length, 1);
  assert.equal(live.connected(), false, 'not before the hello');
  servers[0]!.say('event: hello\ndata: {"heartbeatMs":25000,"release":"r"}\n\n');
  await flushPromises();
  assert.equal(live.connected(), true);
  servers[0]!.say('event: city\ndata: {}\n\nevent: map\ndata: {"chunks":[5]}\n\n');
  await flushPromises();
  assert.deepEqual(heard, ['open:{"heartbeatMs":25000,"release":"r"}', 'city:{}', 'map:{"chunks":[5]}']);

  // The server restarts: the page waits a scattered moment and opens again.
  servers[0]!.end();
  await flushPromises();
  assert.equal(live.connected(), false);
  assert.deepEqual(timers.pending(), [3500]);
  await timers.advance(3500);
  assert.equal(servers.length, 2);
  servers[1]!.say('event: hello\ndata: {"heartbeatMs":25000,"release":"r"}\n\n');
  await flushPromises();
  assert.equal(live.connected(), true);
  assert.equal(heard.filter((h) => h.startsWith('open')).length, 2, 'a reopened channel says so: the page looks again');
  live.stop();
  assert.equal(live.connected(), false);
});

test('a silent stream counts as dead after a missed heartbeat; failures wait longer and longer', async () => {
  const timers = fakeTimers();
  let tries = 0;
  const servers: ReturnType<typeof serverStream>[] = [];
  const live = createLive(async () => {
    tries++;
    if (tries <= 3) throw new ApiError(0, 'network');
    const server = serverStream();
    servers.push(server);
    return server.stream;
  }, timers);
  live.start();
  await flushPromises();
  // 1 s, 2 s, 4 s, each somewhere in its upper half.
  assert.deepEqual(timers.pending(), [750]);
  await timers.advance(750);
  assert.deepEqual(timers.pending(), [1500]);
  await timers.advance(1500);
  assert.deepEqual(timers.pending(), [3000]);
  await timers.advance(3000);
  assert.equal(tries, 4);
  servers[0]!.say('event: hello\ndata: {"heartbeatMs":1000,"release":"r"}\n\n');
  await flushPromises();
  assert.equal(live.connected(), true);
  // Nothing at all for longer than a heartbeat and its slack: the stream is dropped and opened again.
  await timers.advance(15_000);
  assert.equal(live.connected(), false);
  await timers.advance(1000);
  assert.equal(tries, 5);
  live.stop();
});

test('a server without the channel is not asked again; a full one only after a long pause', async () => {
  const timers = fakeTimers();
  let tries = 0;
  const live = createLive(async () => {
    tries++;
    throw new ApiError(404, 'not_found');
  }, timers);
  live.start();
  await timers.advance(600_000);
  assert.equal(tries, 1);

  const full = fakeTimers();
  let fullTries = 0;
  const busy = createLive(async () => {
    fullTries++;
    throw new ApiError(503, 'live_full');
  }, full);
  busy.start();
  await flushPromises();
  assert.deepEqual(full.pending(), [120_000]);
  busy.stop();
  assert.deepEqual(full.pending(), []);
  assert.equal(fullTries, 1);
});

const view = (n: number): CityResponse => ({ now: n, city: { buildings: {} }, marches: [], incoming: [] }) as unknown as CityResponse;

test('the store looks again when the channel says so, and once more if told while asking', async () => {
  const listeners = new Map<string, (data: unknown) => void>();
  let calls = 0;
  let release: (() => void) | null = null;
  const api = {
    now: () => 0,
    city: () =>
      new Promise<CityResponse>((resolve) => {
        calls++;
        release = () => resolve(view(calls));
      }),
  } as unknown as Api;
  const store = createGameStore(api, view(0), { connected: () => true, on: (kind, fn) => listeners.set(kind, fn) });
  listeners.get('city')!(null);
  await flushPromises();
  assert.equal(calls, 1);
  // Told again while the first answer is on its way: that answer may be older than the change.
  listeners.get('chat')!(null);
  await flushPromises();
  assert.equal(calls, 1);
  release!();
  await flushPromises();
  assert.equal(calls, 2);
  release!();
  await flushPromises();
  assert.equal(store.view().now, 2);
});
