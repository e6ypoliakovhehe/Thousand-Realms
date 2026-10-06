import { langFromCode, t, withLang } from '../../../shared/src/i18n.ts';
import type { Lang } from '../../../shared/src/i18n.ts';
import type { PaymentProblem } from '../ownerAlerts.ts';
import type { Payments } from './payments.ts';

/**
 * The bot's own side: it greets a player who writes /start and hands him the button that opens
 * the game. It asks Telegram for new messages itself (long polling), so the server needs no
 * webhook. Nothing here can break the game: every failure is waited out and tried again.
 */

export interface BotDeps {
  botToken: string;
  /** Public https address of the game: the button under the greeting and the menu button open it. */
  appUrl: string;
  /** The game's news channel: a «Новости» button next to «Играть» under the greeting and the help. Empty = none. */
  channelUrl?: string;
  /** A request to Telegram. Must give up on its own well after `POLL_TIMEOUT_SEC`. */
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
    status: number;
    json: () => Promise<unknown>;
  }>;
  /** Waits the given time. Injected so tests do not sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** The language a known player plays in; null for somebody who has never opened the game. */
  playerLang?: (telegramId: number) => Lang | null;
  /** Told what went wrong. Never gets the bot token. */
  log?: (message: string) => void;
  /**
   * Keeps a message for the owner, written with /support or /paysupport. Returns false when the
   * sender has written too much lately. Absent = the bot takes no messages.
   */
  support?: (message: SupportMessage) => boolean;
  /** Current time in milliseconds. */
  now?: () => number;
  /** Heard `/start <parameter>` (a link to the bot with ?start=): an invitation, for one. */
  heardStart?: (telegramId: number, startParam: string) => void;
  /** Sales of crystals for Stars. Absent = the bot takes no payments. */
  payments?: Pick<Payments, 'preCheckout' | 'paid'>;
  /** Something about money the owner must see. */
  alert?: (problem: PaymentProblem) => void;
  /**
   * The answer to /admin: the link to the owner's panel for the owner, null for anybody else (he
   * gets the usual help, as for any unknown command). Absent = the command is unknown.
   */
  ownerPanel?: (telegramId: number) => string | null;
}

export interface SupportMessage {
  telegramId: number;
  name: string;
  /** "pay" for questions about purchases (Telegram asks every bot that sells for /paysupport). */
  kind: 'support' | 'pay';
  text: string;
  at: number;
}

/** A message to the owner is cut to this length. */
export const SUPPORT_MAX_CHARS = 2000;

export interface Bot {
  /** Puts the commands, the descriptions and the menu button on the bot. Never throws. */
  setup(): Promise<void>;
  /** Asks Telegram for new messages and answers them, until `stop`. Never throws. */
  run(): Promise<void>;
  /** Ends `run` after the request in flight. */
  stop(): void;
  /** Answers one update. Exposed for tests. */
  handle(update: unknown): Promise<void>;
}

/** Telegram holds a getUpdates request open this long when there is nothing new. */
export const POLL_TIMEOUT_SEC = 25;
const RETRY_MS = 5_000;
/** A payment the database could not take is tried this many times, this far apart. */
const PAYMENT_ATTEMPTS = 3;
const PAYMENT_RETRY_MS = 2_000;
/** Another copy of the server reads the same bot: wait for it to go rather than fight it. */
const CONFLICT_RETRY_MS = 30_000;

/** Texts in Russian: they are translated when read, in the player's language. */
const GREETING =
  'Добро пожаловать в Thousand Realms!\n\nОтстройте замок, соберите войско, найдите союзников и спорьте за земли на одной большой карте вместе с игроками со всего мира.\n\nНажмите «Играть», чтобы начать.';
const HELP =
  'Игра открывается кнопкой «Играть» под этим сообщением или кнопкой меню рядом с полем ввода.\n\nБот напишет, когда на ваш замок идёт войско, когда закончится стройка и когда войско вернётся домой.\n\nВопрос или ошибка в игре — команда /support.';
const SUPPORT_HOW =
  'Напишите вопрос одним сообщением после команды, например:\n/support Не приходит обоз\n\nОтвет придёт сюда, в этот чат.';
const SUPPORT_TAKEN = 'Сообщение передано. Ответ придёт сюда, в этот чат.';
const SUPPORT_TOO_MANY = 'Вы уже написали несколько сообщений подряд. Дождитесь ответа, пожалуйста.';
const SHORT_DESCRIPTION = 'Средневековая стратегия: замок, войско, альянсы и одна карта на весь мир.';
const DESCRIPTION =
  'Thousand Realms — средневековая стратегия прямо в Telegram. Отстройте замок, обучите войско, охотьтесь на чудовищ, вступайте в альянс и воюйте за земли на одной большой карте.';

function langOf(code: unknown): Lang {
  return langFromCode(typeof code === 'string' ? code : '');
}

export function createBot(deps: BotDeps): Bot {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const log = (message: string): void => {
    try {
      deps.log?.(message);
    } catch {
      // A broken log must not stop the bot.
    }
  };
  const base = `https://api.telegram.org/bot${deps.botToken}/`;
  let stopped = false;
  let offset = 0;

  /** Calls a Bot API method. Returns the result, or null when Telegram said no or did not answer. */
  async function call(method: string, params: Record<string, unknown>): Promise<{ status: number; result: unknown } | null> {
    try {
      const response = await deps.fetch(base + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
      });
      const body = (await response.json().catch(() => null)) as { ok?: unknown; result?: unknown } | null;
      return { status: response.status, result: body?.ok === true ? body.result : null };
    } catch {
      // The error text of a failed request may hold the address, and the address holds the token.
      return null;
    }
  }

  /** «Играть», and «Новости» beside it when asked for; null when there is no button to give. */
  function buttons(lang: Lang, withNews: boolean): Record<string, unknown> | null {
    const row = withLang(lang, () => [
      ...(deps.appUrl ? [{ text: t('Играть'), web_app: { url: deps.appUrl } }] : []),
      ...(withNews && deps.channelUrl ? [{ text: t('Новости'), url: deps.channelUrl }] : []),
    ]);
    return row.length ? { inline_keyboard: [row] } : null;
  }

  async function answer(chatId: number, lang: Lang, text: string, withNews = false): Promise<void> {
    const params: Record<string, unknown> = {
      chat_id: chatId,
      text: withLang(lang, () => t(text)),
      link_preview_options: { is_disabled: true },
    };
    const markup = buttons(lang, withNews);
    if (markup) params.reply_markup = markup;
    const sent = await call('sendMessage', params);
    if (!sent || sent.status !== 200) log(`bot: answer to a player was not sent (${sent ? `http_${sent.status}` : 'network'})`);
  }

  const bot: Bot = {
    async setup() {
      // A webhook left from somewhere else would make Telegram refuse getUpdates.
      await call('deleteWebhook', { drop_pending_updates: false });
      for (const lang of ['ru', 'en'] as const) {
        // Russian is the bot's default; English goes to everyone whose Telegram speaks English.
        const scope = lang === 'ru' ? {} : { language_code: 'en' };
        const results = await Promise.all([
          call('setMyCommands', {
            ...scope,
            commands: withLang(lang, () => [
              { command: 'start', description: t('Открыть игру') },
              { command: 'help', description: t('Как играть и о чём пишет бот') },
              ...(deps.support
                ? [
                    { command: 'support', description: t('Написать в поддержку') },
                    { command: 'paysupport', description: t('Вопрос о покупке') },
                  ]
                : []),
            ]),
          }),
          call('setMyShortDescription', { ...scope, short_description: withLang(lang, () => t(SHORT_DESCRIPTION)) }),
          call('setMyDescription', { ...scope, description: withLang(lang, () => t(DESCRIPTION)) }),
        ]);
        if (results.some((r) => !r || r.status !== 200)) log(`bot: commands or descriptions (${lang}) were not set`);
      }
      if (deps.appUrl) {
        const menu = await call('setChatMenuButton', {
          menu_button: { type: 'web_app', text: withLang('ru', () => t('Играть')), web_app: { url: deps.appUrl } },
        });
        if (!menu || menu.status !== 200) log('bot: the menu button was not set');
      }
    },

    async handle(update) {
      const query = (update as { pre_checkout_query?: unknown } | null)?.pre_checkout_query;
      if (query !== undefined) {
        // Telegram waits ten seconds for this answer, then refuses the payment itself.
        const said = deps.payments?.preCheckout(query);
        if (!said) return;
        const sent = await call('answerPreCheckoutQuery', said.ok ? { pre_checkout_query_id: said.queryId, ok: true } : { pre_checkout_query_id: said.queryId, ok: false, error_message: said.error });
        if (!sent || sent.status !== 200) log(`bot: a pre-checkout query was not answered (${sent ? `http_${sent.status}` : 'network'})`);
        return;
      }
      const paid = (update as { message?: { successful_payment?: unknown; from?: { id?: unknown }; refunded_payment?: unknown } } | null)?.message;
      // Telegram's own note that the owner gave the Stars back: nothing to answer.
      if (paid?.refunded_payment !== undefined) return;
      if (paid?.successful_payment !== undefined && deps.payments) {
        let said;
        // The Stars are taken: a busy database is waited out (crediting twice is impossible), and
        // whatever still breaks reaches the owner with the payer, so the Stars can go back.
        for (let attempt = 1; ; attempt++) {
          try {
            said = deps.payments.paid(paid);
            break;
          } catch (error) {
            if (attempt < PAYMENT_ATTEMPTS) {
              await sleep(PAYMENT_RETRY_MS);
              continue;
            }
            const payerId = typeof paid.from?.id === 'number' ? paid.from.id : null;
            deps.alert?.({ kind: 'crashed', payerId, payment: paid.successful_payment, error: error instanceof Error ? error.message : String(error) });
            throw error;
          }
        }
        if (!said) return;
        if (said.problem) deps.alert?.(said.problem);
        if (said.text) {
          const params: Record<string, unknown> = { chat_id: said.chatId, text: said.text, link_preview_options: { is_disabled: true } };
          const sent = await call('sendMessage', params);
          if (!sent || sent.status !== 200) log('bot: the receipt of a payment was not sent');
        }
        return;
      }
      const message = (update as { message?: unknown } | null)?.message as
        | {
            chat?: { id?: unknown; type?: unknown };
            from?: { id?: unknown; language_code?: unknown; first_name?: unknown; username?: unknown };
            text?: unknown;
          }
        | undefined;
      const chatId = message?.chat?.id;
      // The bot talks only in private chats: in a group it keeps quiet.
      if (typeof chatId !== 'number' || message?.chat?.type !== 'private') return;
      const fromId = message.from?.id;
      const known = typeof fromId === 'number' ? (deps.playerLang?.(fromId) ?? null) : null;
      const lang = known ?? langOf(message.from?.language_code);
      const text = typeof message.text === 'string' ? message.text.trim() : '';
      const command = /^\/([a-z_]+)(?:@\w+)?(?:\s|$)/i.exec(text)?.[1]?.toLowerCase();
      if (command === 'start') {
        const param = text.split(/\s+/)[1];
        if (param && typeof fromId === 'number') {
          try {
            deps.heardStart?.(fromId, param);
          } catch (error) {
            log(`bot: a start parameter was not kept (${error instanceof Error ? error.message : String(error)})`);
          }
        }
        await answer(chatId, lang, GREETING, true);
        // The menu button speaks the player's language too.
        if (deps.appUrl) {
          await call('setChatMenuButton', {
            chat_id: chatId,
            menu_button: { type: 'web_app', text: withLang(lang, () => t('Играть')), web_app: { url: deps.appUrl } },
          });
        }
        return;
      }
      if ((command === 'support' || command === 'paysupport') && deps.support) {
        const body = text.replace(/^\/\w+(?:@\w+)?\s*/, '').slice(0, SUPPORT_MAX_CHARS);
        if (!body || typeof fromId !== 'number') return answer(chatId, lang, SUPPORT_HOW);
        const from = message.from as { first_name?: unknown; username?: unknown };
        const name = [from.first_name, from.username ? `@${String(from.username)}` : '']
          .filter((part) => typeof part === 'string' && part)
          .join(' ')
          .slice(0, 100);
        const taken = deps.support({ telegramId: fromId, name, kind: command === 'paysupport' ? 'pay' : 'support', text: body, at: deps.now?.() ?? Date.now() });
        return answer(chatId, lang, taken ? SUPPORT_TAKEN : SUPPORT_TOO_MANY);
      }
      if (command === 'admin' && typeof fromId === 'number') {
        const panel = deps.ownerPanel?.(fromId) ?? null;
        if (panel) {
          const sent = await call('sendMessage', { chat_id: chatId, text: panel, link_preview_options: { is_disabled: true } });
          if (!sent || sent.status !== 200) log('bot: the link to the panel was not sent');
          return;
        }
      }
      await answer(chatId, lang, HELP, true);
    },

    async run() {
      while (!stopped) {
        const got = await call('getUpdates', { offset, timeout: POLL_TIMEOUT_SEC, allowed_updates: deps.payments ? ['message', 'pre_checkout_query'] : ['message'] });
        if (stopped) return;
        if (!got || got.status !== 200 || !Array.isArray(got.result)) {
          if (got?.status === 409) log('bot: another server reads this bot; waiting');
          else if (got?.status === 401) log('bot: Telegram does not accept BOT_TOKEN');
          else log(`bot: no updates (${got ? `http_${got.status}` : 'network'}); retrying`);
          await sleep(got?.status === 409 || got?.status === 401 ? CONFLICT_RETRY_MS : RETRY_MS);
          continue;
        }
        const updates = got.result as { update_id?: unknown; pre_checkout_query?: unknown }[];
        // Telegram waits ten seconds for a pre-checkout answer: those go first, before slower replies.
        const ordered = [...updates.filter((u) => u?.pre_checkout_query !== undefined), ...updates.filter((u) => u?.pre_checkout_query === undefined)];
        for (const update of ordered) {
          if (typeof update?.update_id === 'number') offset = Math.max(offset, update.update_id + 1);
          try {
            await bot.handle(update);
          } catch {
            log('bot: an update could not be answered');
          }
        }
      }
    },

    stop() {
      stopped = true;
    },
  };
  return bot;
}
