import type { LiveHello, LiveKind } from '../../shared/src/protocol.ts';
import { ApiError } from './api.ts';

/**
 * The live channel (decision Р-090): one long answer of the server that says when to look again.
 * While it is open the page asks for nothing on a timer, only when told; while it is closed the
 * screens poll as before. A lost channel is opened again with growing, scattered pauses, so a
 * restarted server is not met by every page in the same second.
 */

export type LiveSignal = LiveKind | 'open';

export interface LiveEvents {
  /** The channel is open and has been heard from lately. */
  connected(): boolean;
  /** `open` comes each time the channel is (re)opened: whatever happened while it was closed is unknown. */
  on(kind: LiveSignal, listener: (data: unknown) => void): void;
}

export interface LiveLink extends LiveEvents {
  /** Opens the channel and keeps it open. The page is looked at. */
  start(): void;
  /** Closes it: the page is hidden, the server need not keep it and the bot may write to the player. */
  stop(): void;
}

export interface LiveTimers {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  random(): number;
}

/** The first pause before opening again; it doubles up to the longest. */
const FIRST_RETRY_MS = 1000;
const LONGEST_RETRY_MS = 30_000;
/** A server that holds as many streams as it may: the page polls for a while before asking again. */
const FULL_RETRY_MS = 120_000;
/**
 * A server that ended the stream is restarting for an update: every page comes back at once, so
 * they spread over this many seconds and do not all ask for everything in the same moment.
 */
const RESTART_SPREAD_MS = 5000;
/** A heartbeat may be late this much before the channel counts as dead. */
const HEARTBEAT_SLACK_MS = 10_000;

/**
 * Reads Server-Sent Events: lines `event:` and `data:`, a blank line ends a message, a line that
 * starts with `:` is a comment. Text may come cut anywhere, even inside a line.
 */
export function createEventParser(onEvent: (event: string, data: string) => void): (text: string) => void {
  let buffer = '';
  let event = '';
  let data: string[] = [];
  return (text) => {
    buffer += text;
    for (;;) {
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const line = buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
      if (line === '') {
        if (data.length > 0 || event) onEvent(event || 'message', data.join('\n'));
        event = '';
        data = [];
      } else if (!line.startsWith(':')) {
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
      }
    }
  };
}

const browserTimers: LiveTimers = {
  now: () => performance.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  random: () => Math.random(),
};

/**
 * @param connect opens the stream; rejects with ApiError. 404 means a server without the channel:
 *   the page then polls for the rest of its life.
 */
export function createLive(connect: (signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>, timers: LiveTimers = browserTimers): LiveLink {
  const listeners = new Map<LiveSignal, ((data: unknown) => void)[]>();
  let running = false;
  /** The server has no channel: never ask again. */
  let absent = false;
  let open = false;
  let failures = 0;
  let heartbeatMs = 30_000;
  let heardAt = 0;
  let controller: AbortController | null = null;
  let retryTimer: unknown = null;
  let watchTimer: unknown = null;

  function emit(kind: LiveSignal, data: unknown): void {
    for (const listener of listeners.get(kind) ?? []) {
      try {
        listener(data);
      } catch (error) {
        console.error(error);
      }
    }
  }

  function closed(retryMs: number | null): void {
    open = false;
    controller?.abort();
    controller = null;
    if (watchTimer !== null) timers.clearTimeout(watchTimer);
    watchTimer = null;
    if (!running || absent || retryMs === null || retryTimer !== null) return;
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      connectOnce();
    }, retryMs);
  }

  /** The pause before the next try: doubling, and somewhere in its upper half, so pages scatter. */
  function backoff(): number {
    const base = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** failures);
    failures = Math.min(failures + 1, 10);
    return Math.round(base * (0.5 + timers.random() * 0.5));
  }

  function watch(): void {
    watchTimer = timers.setTimeout(() => {
      watchTimer = null;
      if (!open) return;
      // No heartbeat for too long: a proxy or the network has silently dropped the stream.
      if (timers.now() - heardAt > heartbeatMs + HEARTBEAT_SLACK_MS) closed(backoff());
      else watch();
    }, 5000);
  }

  function connectOnce(): void {
    if (!running || absent || controller) return;
    const mine = new AbortController();
    controller = mine;
    const parse = createEventParser((event, data) => {
      if (controller !== mine) return;
      let body: unknown = null;
      try {
        body = data ? JSON.parse(data) : null;
      } catch {
        return;
      }
      if (event === 'hello') {
        const hello = body as Partial<LiveHello> | null;
        if (typeof hello?.heartbeatMs === 'number' && hello.heartbeatMs > 0) heartbeatMs = hello.heartbeatMs;
        open = true;
        failures = 0;
        watch();
        emit('open', hello);
        return;
      }
      emit(event as LiveKind, body);
    });
    connect(mine.signal)
      .then(async (stream) => {
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        heardAt = timers.now();
        for (;;) {
          const { done, value } = await reader.read();
          if (controller !== mine) {
            void reader.cancel().catch(() => undefined);
            return;
          }
          if (done) break;
          heardAt = timers.now();
          parse(decoder.decode(value, { stream: true }));
        }
        // The server ended the stream (it is restarting): come back soon, but not all at once.
        if (controller === mine) closed(FIRST_RETRY_MS + Math.round(timers.random() * RESTART_SPREAD_MS));
      })
      .catch((error: unknown) => {
        if (controller !== mine) return;
        if (error instanceof ApiError && (error.status === 404 || error.code === 'account_deleted')) {
          absent = true;
          closed(null);
          return;
        }
        closed(error instanceof ApiError && error.status === 503 ? FULL_RETRY_MS : backoff());
      });
  }

  return {
    connected: () => open && timers.now() - heardAt <= heartbeatMs + HEARTBEAT_SLACK_MS,
    on(kind, listener) {
      const list = listeners.get(kind) ?? [];
      list.push(listener);
      listeners.set(kind, list);
    },
    start() {
      if (running) return;
      running = true;
      failures = 0;
      connectOnce();
    },
    stop() {
      running = false;
      if (retryTimer !== null) timers.clearTimeout(retryTimer);
      retryTimer = null;
      closed(null);
    },
  };
}

/** A channel that never opens: for pages and tests without a server. */
export const NO_LIVE: LiveEvents = { connected: () => false, on: () => undefined };
