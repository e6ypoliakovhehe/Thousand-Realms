import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';

/**
 * The bot writes to the owner of the game: about trouble on the server, and with the backup
 * copies of the database, so a copy lives somewhere else than the server's own disk.
 * The owner's Telegram id comes from OWNER_TELEGRAM_ID. The texts are for the owner only and are in Russian.
 * Nothing here can stop the game: every failure is logged without the bot token and forgotten.
 */

export interface OwnerAlertsDeps {
  botToken: string;
  ownerId: number;
  fetch: (url: string, init: { method: string; headers?: Record<string, string>; body: string | FormData }) => Promise<{
    status: number;
    json: () => Promise<unknown>;
  }>;
  now: () => number;
  /** Told about a message or file that could not be sent. Never gets the bot token. */
  log: (message: string) => void;
  /** One message about a kind of trouble per this time. */
  quietMs?: number;
  /** Opens a file to send. Injected so tests need no file. */
  openFile?: (path: string) => Promise<Blob>;
}

export interface OwnerAlerts {
  /** Tells the owner about trouble of the given kind, unless he was told about that kind lately. */
  alert(kind: string, text: string): void;
  /** Tells the owner something every time: a message that is not about trouble (a player's report). */
  say(text: string): void;
  /** Sends a picture to the owner, after whatever was started before it. */
  sendPhoto(bytes: Uint8Array, type: string, name: string, caption: string): void;
  /** Sends a file to the owner; resolves to the id of the message that holds it, or null if it did not arrive. */
  sendFile(path: string, caption: string): Promise<number | null>;
  /** Removes a message of the bot from the owner's chat. Telegram lets a bot do it for 48 hours. */
  deleteMessage(messageId: number): Promise<boolean>;
  /** Resolves when what was started has been sent or has failed. For tests and for shutdown. */
  idle(): Promise<void>;
}

/** Telegram takes files from a bot up to 50 MB. */
export const TELEGRAM_FILE_LIMIT = 50 * 1024 * 1024;
const QUIET_MS = 3600_000;
/** Messages and pictures that may wait to be sent; more are dropped. Copies of the database always wait. */
const MAX_WAITING = 200;
const MAX_WAITING_PHOTOS = 10;
/** A Telegram message holds up to 4096 characters. */
const MAX_TEXT = 3500;

export function createOwnerAlerts(deps: OwnerAlertsDeps): OwnerAlerts {
  const quiet = deps.quietMs ?? QUIET_MS;
  const openFile = deps.openFile ?? ((path: string) => openAsBlob(path));
  const base = `https://api.telegram.org/bot${deps.botToken}`;
  const lastTold = new Map<string, number>();
  let chain: Promise<unknown> = Promise.resolve();
  /** Requests started and not yet done. Telegram may be slower than a flood of reports. */
  let waiting = 0;

  /** One request at a time, in order: an alert never overtakes the copy it is about. */
  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    waiting++;
    const run = (): Promise<T> => job().finally(() => waiting--);
    const next = chain.then(run, run);
    chain = next.catch(() => undefined);
    return next;
  }

  /** A message or picture that would wait behind too many others is dropped: memory is not a queue. */
  function full(limit: number, what: string): boolean {
    if (waiting < limit) return false;
    deps.log(`владельцу не отправлено (${what}): очередь полна`);
    return true;
  }

  /** What Telegram answered, or null when the request failed. */
  async function call(method: string, body: string | FormData, what: string): Promise<unknown> {
    try {
      const response = await deps.fetch(`${base}/${method}`, {
        method: 'POST',
        headers: typeof body === 'string' ? { 'content-type': 'application/json' } : undefined,
        body,
      });
      const answer = (await response.json().catch(() => null)) as { description?: unknown; result?: unknown } | null;
      if (response.status === 200) return answer?.result ?? true;
      const said = typeof answer?.description === 'string' ? `: ${answer.description}` : '';
      deps.log(`владельцу не отправлено (${what}): http_${response.status}${said}`);
    } catch {
      // The error of a failed request may hold the address, and the address holds the token.
      deps.log(`владельцу не отправлено (${what}): network`);
    }
    return null;
  }

  return {
    alert(kind, text) {
      const at = deps.now();
      const last = lastTold.get(kind);
      if (last !== undefined && at - last < quiet) return;
      lastTold.set(kind, at);
      const body = JSON.stringify({ chat_id: deps.ownerId, text: text.slice(0, MAX_TEXT), link_preview_options: { is_disabled: true } });
      void enqueue(() => call('sendMessage', body, kind));
    },

    say(text) {
      if (full(MAX_WAITING, 'сообщение')) return;
      const body = JSON.stringify({ chat_id: deps.ownerId, text: text.slice(0, MAX_TEXT), link_preview_options: { is_disabled: true } });
      void enqueue(() => call('sendMessage', body, 'сообщение'));
    },

    sendPhoto(bytes, type, name, caption) {
      // The picture of a report stays in the database (npm run admin -- bugs), so it is the first to go.
      if (full(MAX_WAITING_PHOTOS, `картинка ${name}`)) return;
      const form = new FormData();
      form.set('chat_id', String(deps.ownerId));
      form.set('caption', caption.slice(0, 1000));
      form.set('photo', new Blob([new Uint8Array(bytes)], { type }), name);
      void enqueue(() => call('sendPhoto', form, `картинка ${name}`));
    },

    sendFile(path, caption) {
      return enqueue(async () => {
        let file: Blob;
        try {
          file = await openFile(path);
        } catch {
          deps.log(`владельцу не отправлено (файл ${basename(path)}): не читается`);
          return null;
        }
        const form = new FormData();
        form.set('chat_id', String(deps.ownerId));
        form.set('caption', caption.slice(0, 1000));
        form.set('document', file, basename(path));
        const result = (await call('sendDocument', form, `файл ${basename(path)}`)) as { message_id?: unknown } | null;
        return typeof result?.message_id === 'number' ? result.message_id : null;
      });
    },

    deleteMessage(messageId) {
      const body = JSON.stringify({ chat_id: deps.ownerId, message_id: messageId });
      return enqueue(async () => (await call('deleteMessage', body, `удаление ${messageId}`)) !== null);
    },

    idle() {
      return chain.then(() => undefined);
    },
  };
}

/** A payment that needs the owner: Stars taken, crystals not given. */
export type PaymentProblem =
  | { kind: 'unrecognized'; payerId: number; payment: unknown }
  | { kind: 'not_credited'; payerId: number; stars: number; orderId: number; chargeId: string; reason: 'no_player' | 'no_order' | 'not_his' }
  | { kind: 'crashed'; payerId: number | null; payment: unknown; error: string };

/** What the owner reads about a payment problem, with the command that sets it right. */
export function paymentProblemText(problem: PaymentProblem): string {
  if (problem.kind === 'unrecognized') {
    return `Оплата без номера или не в Stars от ${problem.payerId}: ${JSON.stringify(problem.payment).slice(0, 300)}`;
  }
  if (problem.kind === 'crashed') {
    const charge = (problem.payment as { telegram_payment_charge_id?: unknown } | null)?.telegram_payment_charge_id;
    const how = typeof charge === 'string' && problem.payerId !== null ? ` Вернуть Stars: npm run admin -- refund ${charge} ${problem.payerId}` : '';
    return `Оплата от ${problem.payerId ?? '?'} не обработана из-за ошибки сервера: ${JSON.stringify(problem.payment).slice(0, 400)} — ${problem.error.slice(0, 300)}.${how}`;
  }
  const why = problem.reason === 'no_player' ? 'аккаунта больше нет' : problem.reason === 'not_his' ? 'заказ другого игрока' : 'заказ не найден';
  return `Оплата ${problem.stars} Stars от ${problem.payerId} не зачислена: ${why} (заказ ${problem.orderId}). Вернуть Stars: npm run admin -- refund ${problem.chargeId}`;
}
