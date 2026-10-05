import type { Balance } from '../../../shared/src/balance/types.ts';
import { formatAmount, plural } from '../../../shared/src/format.ts';
import { t, withLang } from '../../../shared/src/i18n.ts';
import type { Lang } from '../../../shared/src/i18n.ts';
import type { PaymentProblem } from '../ownerAlerts.ts';
import type { StarOrder, Store } from '../store/store.ts';

/**
 * Crystals for Telegram Stars (decision Р-072). The player picks a pack; the server writes down an
 * order and asks Telegram for an invoice of exactly that many Stars. Telegram asks the bot before it
 * takes the Stars (pre-checkout) and tells it after (successful payment); only then are the crystals
 * credited, once per payment, however often Telegram tells it. Every number is the server's own:
 * the pack and its price come from the balance tables, never from the page.
 */

/** A Telegram request: the bot token stays inside the address and never reaches a log. */
export type TelegramCall = (method: string, params: Record<string, unknown>) => Promise<{ ok: boolean; result: unknown; description: string }>;

export function telegramCall(
  botToken: string,
  fetchImpl: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json: () => Promise<unknown> }>,
): TelegramCall {
  return async (method, params) => {
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
      });
      const body = (await response.json().catch(() => null)) as { ok?: unknown; result?: unknown; description?: unknown } | null;
      const ok = response.status === 200 && body?.ok === true;
      return { ok, result: ok ? body?.result : null, description: typeof body?.description === 'string' ? body.description : `http_${response.status}` };
    } catch {
      return { ok: false, result: null, description: 'network' };
    }
  };
}

/** An order is paid within this time or not at all: an old link must not sell at an old price. */
export const ORDER_TTL_MS = 24 * 3600_000;
/** Unpaid orders one player may open in an hour. */
export const OPEN_ORDERS_PER_HOUR = 10;
const PAYLOAD = /^order:(\d{1,15})$/;
const CRYSTAL = ['кристалл', 'кристалла', 'кристаллов'] as const;
/** "1 150 crystals", exactly, in the language in force. */
const crystalsText = (n: number): string => `${formatAmount(n)} ${plural(n, CRYSTAL)}`;

export type InvoiceOutcome =
  | { ok: true; link: string; order: number }
  | { ok: false; reason: 'bad_pack' | 'bad_price' | 'price_changed' | 'too_many' | 'telegram' };

/** What the bot answers Telegram before the Stars are taken. */
export type PreCheckoutAnswer = { queryId: string; ok: true } | { queryId: string; ok: false; error: string };

/** What came of a payment Telegram told about. `text` goes to the payer in the chat with the bot. */
export interface PaidAnswer {
  chatId: number;
  text: string;
  /** Something the owner must look at: money taken, crystals not given. */
  problem?: PaymentProblem;
}

export interface PaymentsDeps {
  store: Store;
  balance: Balance;
  call: TelegramCall;
  now: () => number;
  /** The language the player plays in. */
  langOf: (playerId: number) => Lang;
}

export interface Payments {
  /** A link to pay for the pack. `price` is the number of Stars the player saw on the button. */
  invoice(playerId: number, pack: unknown, price: unknown): Promise<InvoiceOutcome>;
  /** Telegram asks whether to take the Stars. Null = not a query of ours to answer. */
  preCheckout(query: unknown): PreCheckoutAnswer | null;
  /** Telegram tells that the Stars were taken. Null = not a payment. */
  paid(message: unknown): PaidAnswer | null;
  /**
   * Gives the Stars of a payment back and takes back what is left of its crystals. For the owner.
   * A payment that matched no order is given back to the Telegram user named by `payerId`.
   */
  refund(chargeId: string, payerId?: number): Promise<{ ok: true; order: StarOrder | null; taken: number } | { ok: false; reason: string }>;
}

/** Texts in Russian: they are translated when read, in the player's language. */
const REFUSED = {
  order: 'Этот счёт уже не действует. Откройте магазин в игре и выберите набор снова.',
  player: 'Покупка недоступна для этого аккаунта. Вопросы — командой /paysupport.',
};

function orderIdOf(payload: unknown): number | null {
  const match = typeof payload === 'string' ? PAYLOAD.exec(payload) : null;
  return match ? Number(match[1]) : null;
}

export function createPayments(deps: PaymentsDeps): Payments {
  const { store, balance, call, now } = deps;
  const inLang = (playerId: number, text: () => string): string => withLang(deps.langOf(playerId), text);

  return {
    async invoice(playerId, pack, price) {
      const packs = balance.crystals.packs;
      if (typeof pack !== 'number' || !Number.isInteger(pack) || pack < 0 || pack >= packs.length) return { ok: false, reason: 'bad_pack' };
      if (typeof price !== 'number' || !Number.isSafeInteger(price) || price < 1) return { ok: false, reason: 'bad_price' };
      const { stars, crystals } = packs[pack]!;
      // The page showed another price: the player is asked again, never charged other than he saw.
      if (stars !== price) return { ok: false, reason: 'price_changed' };
      const at = now();
      if (store.openStarOrdersSince(playerId, at - 3600_000) >= OPEN_ORDERS_PER_HOUR) return { ok: false, reason: 'too_many' };
      // Written down before Telegram is asked: the order exists by the time anyone can pay it.
      const order = store.createStarOrder({ playerId, stars, crystals, at });
      const title = inLang(playerId, () => crystalsText(crystals));
      const made = await call('createInvoiceLink', {
        title,
        description: inLang(playerId, () => t('Кристаллы для Thousand Realms: закончить стройку сразу, поставить щит.')),
        payload: `order:${order}`,
        currency: 'XTR',
        prices: [{ label: title, amount: stars }],
      });
      if (!made.ok || typeof made.result !== 'string') return { ok: false, reason: 'telegram' };
      return { ok: true, link: made.result, order };
    },

    preCheckout(raw) {
      const query = raw as { id?: unknown; from?: { id?: unknown }; currency?: unknown; total_amount?: unknown; invoice_payload?: unknown } | null;
      if (typeof query?.id !== 'string') return null;
      const queryId = query.id;
      const payerId = query.from?.id;
      const orderId = orderIdOf(query.invoice_payload);
      const order = orderId === null ? null : store.starOrder(orderId);
      const refuse = (text: string): PreCheckoutAnswer => ({
        queryId,
        ok: false,
        error: typeof payerId === 'number' ? inLang(payerId, () => t(text)) : t(text),
      });
      if (!order || typeof payerId !== 'number' || order.playerId !== payerId) return refuse(REFUSED.order);
      if (query.currency !== 'XTR' || query.total_amount !== order.stars) return refuse(REFUSED.order);
      if (order.paidAt !== null || now() - order.createdAt > ORDER_TTL_MS) return refuse(REFUSED.order);
      if (!store.getPlayer(payerId) || store.sanctions(payerId).bannedUntil !== null) return refuse(REFUSED.player);
      return { queryId, ok: true };
    },

    paid(raw) {
      const message = raw as {
        chat?: { id?: unknown };
        from?: { id?: unknown };
        successful_payment?: { currency?: unknown; total_amount?: unknown; invoice_payload?: unknown; telegram_payment_charge_id?: unknown };
      } | null;
      const payment = message?.successful_payment;
      const chatId = message?.chat?.id;
      const payerId = message?.from?.id;
      if (!payment || typeof chatId !== 'number' || typeof payerId !== 'number') return null;
      const chargeId = payment.telegram_payment_charge_id;
      const stars = payment.total_amount;
      if (typeof chargeId !== 'string' || chargeId === '' || typeof stars !== 'number' || payment.currency !== 'XTR') {
        return { chatId, text: inLang(payerId, () => t('Оплата получена, но не распознана. Напишите /paysupport — разберёмся и всё вернём.')), problem: { kind: 'unrecognized', payerId, payment } };
      }
      const orderId = orderIdOf(payment.invoice_payload) ?? 0;
      const result = store.payStarOrder({ orderId, payerId, chargeId, stars, at: now() });
      if (result.ok) {
        const { crystals } = result.order;
        const { balance: left } = result;
        return { chatId, text: inLang(payerId, () => t`Зачислено: ${crystalsText(crystals)}. Теперь у вас ${formatAmount(left)}. Спасибо за поддержку игры!`) };
      }
      // Told twice: the crystals are already there, the player heard about them the first time.
      if (result.reason === 'duplicate') return { chatId, text: '' };
      return {
        chatId,
        text: inLang(payerId, () => t('Оплата получена, но кристаллы не зачислены. Мы уже знаем и вернём Stars или зачислим вручную.')),
        problem: { kind: 'not_credited', payerId, stars, orderId, chargeId, reason: result.reason },
      };
    },

    async refund(chargeId, payerId) {
      const order = store.starOrderByCharge(chargeId);
      if (!order) {
        if (payerId === undefined) return { ok: false, reason: 'no_order' };
        const back = await call('refundStarPayment', { user_id: payerId, telegram_payment_charge_id: chargeId });
        return back.ok ? { ok: true, order: null, taken: 0 } : { ok: false, reason: back.description };
      }
      if (order.refundedAt !== null) return { ok: false, reason: 'already_refunded' };
      const done = await call('refundStarPayment', { user_id: order.playerId, telegram_payment_charge_id: chargeId });
      // Telegram says it was refunded before (by hand, or a refund whose answer was lost): mark it all the same.
      if (!done.ok && !/CHARGE_ALREADY_REFUNDED/i.test(done.description)) return { ok: false, reason: done.description };
      const taken = store.refundStarOrder(chargeId, now());
      if (!taken) return { ok: false, reason: 'already_refunded' };
      return { ok: true, order: taken.order, taken: taken.taken };
    },
  };
}
