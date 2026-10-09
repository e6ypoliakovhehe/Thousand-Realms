import type { Balance } from '../../../shared/src/balance/types.ts';
import { formatAmount, plural } from '../../../shared/src/format.ts';
import { t, withLang } from '../../../shared/src/i18n.ts';
import type { Lang } from '../../../shared/src/i18n.ts';
import type { PaymentProblem } from '../ownerAlerts.ts';
import type { StarPayment, Store } from '../store/store.ts';

/**
 * Crystals for Telegram Stars (decision Р-074). The player picks a pack; the server writes down an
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
  /**
   * The shop sells now (PAYMENTS=1). When it does not, no new payment is let through; a payment
   * already made is still credited: the Stars are taken either way.
   */
  selling: boolean;
  /**
   * Takes a payment back in the game (С-9): its crystals, and the VIP points they bought, through the
   * rules of the city (`game.refundStars`). Null when the payment is unknown or refunded already.
   */
  takeBack: (chargeId: string) => { taken: number; vipTaken: number; payment: StarPayment } | null;
}

export interface Payments {
  /** A link to pay for the pack. `price` is the number of Stars the player saw on the button. */
  invoice(playerId: number, pack: unknown, price: unknown): Promise<InvoiceOutcome>;
  /** Telegram asks whether to take the Stars. Null = not a query of ours to answer. */
  preCheckout(query: unknown): PreCheckoutAnswer | null;
  /** Telegram tells that the Stars were taken. Null = not a payment. */
  paid(message: unknown): PaidAnswer | null;
  /**
   * Gives the Stars of a payment back and takes back what is left of its crystals, and the VIP points
   * its spent crystals brought. For the owner.
   * A payment the server never wrote down (it broke on it) is given back to the Telegram user
   * named by `payerId`, and written down as refunded.
   */
  refund(
    chargeId: string,
    payerId?: number,
  ): Promise<{ ok: true; payment: StarPayment | null; taken: number; vipTaken: number } | { ok: false; reason: string }>;
}

/** Texts in Russian: they are translated when read, in the player's language. */
const REFUSED = {
  order: 'Этот счёт уже не действует. Откройте магазин в игре и выберите набор снова.',
  player: 'Покупка недоступна для этого аккаунта. Вопросы — командой /paysupport.',
  off: 'Покупка кристаллов сейчас выключена. Stars не списаны.',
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
      // The payer is a Telegram user; his account is the one his Telegram is linked to (Р-092).
      const account = typeof payerId === 'number' ? store.accounts.playerOfTelegram(payerId) : null;
      const refuse = (text: string): PreCheckoutAnswer => ({
        queryId,
        ok: false,
        error: account !== null ? inLang(account, () => t(text)) : t(text),
      });
      if (!deps.selling) return refuse(REFUSED.off);
      if (!order || account === null || order.playerId !== account) return refuse(REFUSED.order);
      if (query.currency !== 'XTR' || query.total_amount !== order.stars) return refuse(REFUSED.order);
      if (order.paidAt !== null || now() - order.createdAt > ORDER_TTL_MS) return refuse(REFUSED.order);
      if (!store.getPlayer(account) || store.sanctions(account).bannedUntil !== null) return refuse(REFUSED.player);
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
      // Told in the language of the payer's account; a payer with no account here hears Russian.
      const speaker = store.accounts.playerOfTelegram(payerId) ?? payerId;
      const chargeId = payment.telegram_payment_charge_id;
      const stars = payment.total_amount;
      if (typeof chargeId !== 'string' || chargeId === '' || typeof stars !== 'number' || payment.currency !== 'XTR') {
        return { chatId, text: inLang(speaker, () => t('Оплата получена, но не распознана. Напишите /paysupport — разберёмся и всё вернём.')), problem: { kind: 'unrecognized', payerId, payment } };
      }
      const orderId = orderIdOf(payment.invoice_payload);
      const result = store.recordStarPayment({ orderId, payerId, chargeId, stars, at: now() });
      if (result.ok) {
        const { crystals, balance: left } = result;
        return { chatId, text: inLang(speaker, () => t`Зачислено: ${crystalsText(crystals)}. Теперь у вас ${formatAmount(left)}. Спасибо за поддержку игры!`) };
      }
      // Told twice: the crystals are already there, the player heard about them the first time.
      if (result.reason === 'duplicate') return { chatId, text: '' };
      return {
        chatId,
        text: inLang(speaker, () => t('Оплата получена, но кристаллы не зачислены. Мы уже знаем и вернём Stars или зачислим вручную.')),
        problem: { kind: 'not_credited', payerId, stars, orderId: orderId ?? 0, chargeId, reason: result.reason },
      };
    },

    async refund(chargeId, payerId) {
      const payment = store.starPayment(chargeId);
      if (!payment && payerId === undefined) return { ok: false, reason: 'no_payment' };
      if (payment?.refundedAt != null) return { ok: false, reason: 'already_refunded' };
      const to = payment?.payerId ?? payerId!;
      const done = await call('refundStarPayment', { user_id: to, telegram_payment_charge_id: chargeId });
      // Telegram says it was refunded before (by hand, or a refund whose answer was lost): mark it all the same.
      if (!done.ok && !/CHARGE_ALREADY_REFUNDED/i.test(done.description)) return { ok: false, reason: done.description };
      if (!payment) {
        store.recordLostStarRefund({ payerId: to, chargeId, at: now() });
        return { ok: true, payment: store.starPayment(chargeId), taken: 0, vipTaken: 0 };
      }
      const back = deps.takeBack(chargeId);
      if (!back) return { ok: false, reason: 'already_refunded' };
      return { ok: true, payment: back.payment, taken: back.taken, vipTaken: back.vipTaken };
    },
  };
}
