import { t, withLang } from '../../../shared/src/i18n.ts';
import type { Lang } from '../../../shared/src/i18n.ts';
import { messageFor } from './messages.ts';
import type { NotifyEvent } from './messages.ts';

/**
 * Sends notifications to players through the bot.
 * A player id is his Telegram id, so the chat with the bot has the same number.
 * Messages leave one at a time; the game never waits for them and never fails because of them.
 */

export interface TelegramNotifierDeps {
  botToken: string;
  /** Address of the game. With it every message gets a button that opens the game. Empty = no button. */
  appUrl: string;
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
    status: number;
    json: () => Promise<unknown>;
  }>;
  /** Current time in milliseconds. */
  now: () => number;
  /** Waits the given time. Injected so tests do not sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** A player gets at most one message of a kind in this time. */
  minGapMs?: number;
  /** Messages waiting to be sent. New ones are dropped when the queue is full. */
  maxQueue?: number;
  /** Told about a message that could not be sent. Never gets the bot token. */
  onError?: (playerId: number, reason: string) => void;
}

export interface Notifier {
  /** Queues a message about the event, written in the player's language (Russian when none is given). */
  notify(playerId: number, event: NotifyEvent, lang?: Lang): void;
  /** Resolves when everything queued so far has been sent or dropped. For tests and for shutdown. */
  idle(): Promise<void>;
}

const DEFAULT_MIN_GAP_MS = 2 * 60_000;
const DEFAULT_MAX_QUEUE = 1000;
/** A player who cannot be written to is left alone for this long. */
const MUTE_MS = 24 * 3600_000;
/** Telegram allows about 30 messages a second to different chats. */
const SEND_GAP_MS = 50;
const MAX_RETRY_AFTER_MS = 60_000;
/** The outcome of a siege is worth telling for this long. An alarm is worth telling until the army arrives. */
const OUTCOME_TTL_MS = 30 * 60_000;

interface Queued {
  playerId: number;
  text: string;
  /** The words on the button under the message, in the language of the message. */
  openText: string;
  retried: boolean;
  /** After this moment the message is old news and is dropped unsent. */
  expiresAt: number;
}

function retryAfterMs(body: unknown): number {
  const parameters = (body as { parameters?: { retry_after?: unknown } } | null)?.parameters;
  const seconds = typeof parameters?.retry_after === 'number' ? parameters.retry_after : 1;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(1, seconds) * 1000);
}

export function createTelegramNotifier(deps: TelegramNotifierDeps): Notifier {
  const minGap = deps.minGapMs ?? DEFAULT_MIN_GAP_MS;
  const maxQueue = deps.maxQueue ?? DEFAULT_MAX_QUEUE;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const url = `https://api.telegram.org/bot${deps.botToken}/sendMessage`;

  const queue: Queued[] = [];
  /** "player:kind" → when the last message of that kind was accepted. */
  const lastSent = new Map<string, number>();
  /** player → until when he is not written to. */
  const muted = new Map<number, number>();
  let running = false;
  let done: Promise<void> = Promise.resolve();

  function report(playerId: number, reason: string): void {
    try {
      deps.onError?.(playerId, reason);
    } catch {
      // A broken listener must not stop the queue.
    }
  }

  async function send(item: Queued): Promise<void> {
    const body: Record<string, unknown> = {
      chat_id: item.playerId,
      text: item.text,
      link_preview_options: { is_disabled: true },
    };
    if (deps.appUrl) {
      body.reply_markup = { inline_keyboard: [[{ text: item.openText, web_app: { url: deps.appUrl } }]] };
    }
    let status: number;
    let answer: unknown = null;
    try {
      const response = await deps.fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      status = response.status;
      answer = await response.json().catch(() => null);
    } catch {
      // The error text of a failed request may hold the address, and the address holds the token.
      report(item.playerId, 'network');
      return;
    }
    if (status === 200) return;
    if (status === 429) {
      await sleep(retryAfterMs(answer));
      if (!item.retried) queue.unshift({ ...item, retried: true });
      else report(item.playerId, 'rate_limited');
      return;
    }
    const said = (answer as { description?: unknown } | null)?.description;
    const description = typeof said === 'string' ? said : '';
    if (status === 403 || (status === 400 && /chat not found/i.test(description))) {
      // The player has blocked the bot or never opened it: there is nobody to write to.
      muted.set(item.playerId, deps.now() + MUTE_MS);
      return;
    }
    report(item.playerId, `http_${status}`);
  }

  async function run(): Promise<void> {
    for (let item = queue.shift(); item; item = queue.shift()) {
      if ((muted.get(item.playerId) ?? 0) > deps.now() || deps.now() >= item.expiresAt) continue;
      await send(item);
      if (queue.length > 0) await sleep(SEND_GAP_MS);
    }
    // Set in the same step as the last look at the queue: a message added later starts a new run.
    running = false;
  }

  return {
    notify(playerId, event, lang = 'ru') {
      const at = deps.now();
      if ((muted.get(playerId) ?? 0) > at) return;
      // A looted castle is never hidden behind an attack that was beaten off a minute earlier.
      // Nor is the end of one order hidden behind the end of another: the key names the subject.
      const subject =
        event.kind === 'defense' || event.kind === 'attack'
          ? event.outcome
          : event.kind === 'built'
            ? event.building
            : event.kind === 'researched'
              ? event.research
              : event.kind === 'trained'
                ? event.troop
                : event.kind === 'reinforced'
                  ? event.allyName
                  : event.kind === 'guard_fought'
                    ? // A guard that fell is never hidden behind one that held a minute earlier.
                      `${event.hostName}:${event.outcome}`
                    : event.kind === 'guard_sent_home'
                      ? event.hostName
                      : '';
      const key = `${playerId}:${event.kind}:${subject}`;
      const last = lastSent.get(key);
      if (last !== undefined && at - last < minGap) return;
      if (queue.length >= maxQueue) return;
      lastSent.set(key, at);
      // The table of last messages must not grow for ever.
      if (lastSent.size > 50_000) {
        for (const [k, t] of lastSent) if (at - t >= minGap) lastSent.delete(k);
      }
      const expiresAt = event.kind === 'incoming' ? event.arriveAt : at + OUTCOME_TTL_MS;
      queue.push({ playerId, text: messageFor(event, lang), openText: withLang(lang, () => t('Открыть игру')), retried: false, expiresAt });
      if (!running) {
        running = true;
        // Whatever goes wrong inside, the next message starts a fresh run and the process lives on.
        done = run().catch(() => {
          running = false;
        });
      }
    },

    idle() {
      return done;
    },
  };
}
