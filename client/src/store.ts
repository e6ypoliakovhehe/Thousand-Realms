import type { CityResponse } from '../../shared/src/protocol.ts';
import type { Api } from './api.ts';
import { NO_LIVE } from './live.ts';
import type { LiveEvents } from './live.ts';

/**
 * The one copy of the game state on the client. Both screens read it from here,
 * so the city and the map can never disagree about resources or caravans.
 */

export interface GameStore {
  /** The latest answer from the server. */
  view(): CityResponse;
  /** Server time in milliseconds. */
  now(): number;
  /** Asks the server for the current state. Errors are swallowed: the next action retries. */
  refresh(): Promise<void>;
  /** Runs an action that returns the new state. Rejects with ApiError when the server refuses. */
  run(action: () => Promise<CityResponse>): Promise<void>;
  subscribe(listener: () => void): void;
  /** Call often. Refreshes when a caravan event, a build or a research is due: the server has the outcome. */
  poll(): void;
  /** The live channel (Р-090): while it is open, screens ask the server only when it says so. */
  live: LiveEvents;
}

const POLL_GAP_MS = 2000;
/** With nothing due, the state is still re-read this often: an attack on the castle starts on someone else's clock. */
const IDLE_REFRESH_MS = 30_000;
/** While allies may still shorten a running order, its end moves on their clock: ask more often. */
const HELPED_REFRESH_MS = 10_000;
/** The server settles events once a second; asking a little later gets the settled state. */
const EVENT_SLACK_MS = 700;

/** After a refresh that failed, or that left the same event overdue, the next one waits this long. */
const BACKOFF_MS = 10_000;
/**
 * With the live channel open the server says when the state changed, and a march event it settles
 * is told within a second. A finished build or training is not a change on the server, only the
 * time passing: it is asked for after this grace. And now and then anyway, in case a word was lost.
 */
const LIVE_EVENT_GRACE_MS = 3000;
const LIVE_IDLE_REFRESH_MS = 180_000;

/** The moment of the next thing the server will settle for this player, or Infinity. */
function nextEventOf(view: CityResponse): number {
  let next = Infinity;
  for (const march of view.marches) next = Math.min(next, march.nextEventAt);
  if (view.city.buildQueue) next = Math.min(next, view.city.buildQueue.finishAt);
  if (view.city.researchQueue) next = Math.min(next, view.city.researchQueue.finishAt);
  for (const order of Object.values(view.city.training ?? {})) next = Math.min(next, order.finishAt);
  if (view.city.healing) next = Math.min(next, view.city.healing.finishAt);
  for (const attack of view.incoming) next = Math.min(next, attack.arriveAt);
  return next;
}

export function createGameStore(api: Api, initial: CityResponse, live: LiveEvents = NO_LIVE): GameStore {
  let current = initial;
  const listeners: (() => void)[] = [];
  // Answers can arrive out of order. Each request gets a number; an answer older than the one
  // already applied is dropped.
  let lastRequest = 0;
  let appliedRequest = 0;
  let refreshing = false;
  /** Asked to refresh while a refresh was on its way: its answer may be older than the change. */
  let again = false;
  /** When the state was last asked for or received, whatever the outcome. */
  let lastTouchAt = performance.now();
  /** The last refresh failed, or answered with the same event still overdue: slow down. */
  let slow = false;

  function apply(request: number, view: CityResponse): void {
    if (request < appliedRequest) return;
    appliedRequest = request;
    lastTouchAt = performance.now();
    current = view;
    for (const listener of listeners) listener();
  }

  async function refresh(): Promise<void> {
    if (refreshing) {
      again = true;
      return;
    }
    refreshing = true;
    again = false;
    lastTouchAt = performance.now();
    const request = ++lastRequest;
    const overdueBefore = nextEventOf(current);
    try {
      apply(request, await api.city());
      // The server still lists the event we came for (it failed there and waits for a retry): no hurry.
      slow = nextEventOf(current) === overdueBefore && api.now() >= overdueBefore;
    } catch {
      // The screens keep showing the local forecast.
      slow = true;
    } finally {
      refreshing = false;
    }
    if (again && !slow) await refresh();
  }

  // The server says the city, the alliance or its chat changed; a reopened channel may have missed something.
  for (const kind of ['city', 'alliance', 'chat', 'open'] as const) live.on(kind, () => void refresh());

  return {
    view: () => current,
    now: () => api.now(),
    refresh,
    async run(action) {
      const request = ++lastRequest;
      apply(request, await action());
      slow = false;
    },
    subscribe(listener) {
      listeners.push(listener);
    },
    live,
    poll() {
      // A window nobody looks at asks for nothing; the server then knows the player is away.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      // Whatever ends next: a march event, a build, a research, a training, a healing, an enemy's arrival.
      const connected = live.connected();
      const due = api.now() >= nextEventOf(current) + (connected ? LIVE_EVENT_GRACE_MS : EVENT_SLACK_MS);
      const since = performance.now() - lastTouchAt;
      // Something is due: ask soon, but not in a tight loop. Nothing is due: ask now and then anyway.
      const helped = [current.city.buildQueue, current.city.researchQueue].some((order) => order?.help && !order.help.closed && order.help.count < order.help.max);
      const idle = connected ? LIVE_IDLE_REFRESH_MS : helped ? HELPED_REFRESH_MS : IDLE_REFRESH_MS;
      const wait = due ? (slow ? BACKOFF_MS : POLL_GAP_MS) : slow ? Math.max(idle, BACKOFF_MS) : idle;
      if (since < wait) return;
      void refresh();
    },
  };
}
