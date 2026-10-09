import assert from 'node:assert/strict';
import { test } from 'node:test';
import { vipOfferPrice, vipPointsForCrystals } from '../../../shared/src/vip.ts';
import { createGame } from '../game.ts';
import { loadBalance } from '../loadBalance.ts';
import { openStore } from '../store/store.ts';
import { ORDER_TTL_MS, OPEN_ORDERS_PER_HOUR, createPayments } from './payments.ts';
import type { TelegramCall } from './payments.ts';

const balance = loadBalance();
const PACK = balance.crystals.packs[1]!;

function shop(
  answer: (method: string, params: Record<string, unknown>) => { ok: boolean; result?: unknown; description?: string } = () => ({ ok: true, result: 'https://t.me/$invoice' }),
  selling = true,
) {
  const store = openStore(':memory:');
  const clock = { now: 1_800_000_000_000 };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  game.ensurePlayer(501, 'Покупатель', 'ru');
  game.ensurePlayer(502, 'Buyer', 'en');
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const call: TelegramCall = async (method, params) => {
    calls.push({ method, params });
    const said = answer(method, params);
    return { ok: said.ok, result: said.result ?? null, description: said.description ?? '' };
  };
  const payments = createPayments({ store, balance, call, now: () => clock.now, langOf: (id) => (id === 502 ? 'en' : 'ru'), selling, takeBack: (chargeId) => game.refundStars(chargeId) });
  return { store, clock, game, calls, payments };
}

const query = (over: Record<string, unknown> = {}) => ({ id: 'q1', from: { id: 501 }, currency: 'XTR', total_amount: PACK.stars, invoice_payload: 'order:1', ...over });
const paidMessage = (over: Record<string, unknown> = {}, from = 501) => ({
  chat: { id: from },
  from: { id: from },
  successful_payment: { currency: 'XTR', total_amount: PACK.stars, invoice_payload: 'order:1', telegram_payment_charge_id: 'ch-1', ...over },
});

test('an invoice is for exactly the pack of the tables, in Stars, in the player language', async () => {
  const { payments, calls, store } = shop();
  assert.deepEqual(await payments.invoice(501, 1, PACK.stars), { ok: true, link: 'https://t.me/$invoice', order: 1 });
  assert.equal(calls[0]!.method, 'createInvoiceLink');
  const params = calls[0]!.params;
  assert.equal(params.currency, 'XTR');
  assert.equal(params.payload, 'order:1');
  assert.deepEqual(params.prices, [{ label: params.title, amount: PACK.stars }]);
  assert.match(String(params.title), /кристаллов/);
  assert.equal(params.provider_token, undefined, 'Stars need no payment provider');
  assert.deepEqual(store.starOrder(1), { id: 1, playerId: 501, stars: PACK.stars, crystals: PACK.crystals, createdAt: 1_800_000_000_000, paidAt: null });
  await payments.invoice(502, 0, balance.crystals.packs[0]!.stars);
  assert.match(String(calls[1]!.params.title), /crystals/);
});

test('an invoice is refused for a wrong pack, a price the player did not see, or too many open orders', async () => {
  const { payments, calls } = shop();
  for (const pack of [-1, balance.crystals.packs.length, 0.5, '1', null]) assert.deepEqual(await payments.invoice(501, pack, PACK.stars), { ok: false, reason: 'bad_pack' });
  for (const price of [undefined, 0, '50', 1.5]) assert.deepEqual(await payments.invoice(501, 1, price), { ok: false, reason: 'bad_price' });
  assert.deepEqual(await payments.invoice(501, 1, PACK.stars - 1), { ok: false, reason: 'price_changed' });
  assert.deepEqual(await payments.invoice(501, 1, PACK.stars + 1), { ok: false, reason: 'price_changed' });
  assert.equal(calls.length, 0);
  for (let i = 0; i < OPEN_ORDERS_PER_HOUR; i++) assert.ok((await payments.invoice(501, 1, PACK.stars)).ok);
  assert.deepEqual(await payments.invoice(501, 1, PACK.stars), { ok: false, reason: 'too_many' });
  assert.ok((await payments.invoice(502, 1, PACK.stars)).ok, 'another player is not held back');
  const failing = shop(() => ({ ok: false, description: 'Bad Request' }));
  assert.deepEqual(await failing.payments.invoice(501, 1, PACK.stars), { ok: false, reason: 'telegram' });
});

test('Telegram takes the Stars only for an open order of this very payer, at its price, not too old', async () => {
  const { payments, clock, store } = shop();
  await payments.invoice(501, 1, PACK.stars);
  assert.deepEqual(payments.preCheckout(query()), { queryId: 'q1', ok: true });
  for (const bad of [
    { invoice_payload: 'order:2' },
    { invoice_payload: 'order:x' },
    { invoice_payload: 'order:1 ' },
    { from: { id: 502 } },
    { from: {} },
    { currency: 'USD' },
    { total_amount: PACK.stars - 1 },
    { total_amount: String(PACK.stars) },
  ]) {
    const said = payments.preCheckout(query(bad));
    assert.equal(said?.ok, false, JSON.stringify(bad));
  }
  const refused = payments.preCheckout(query({ from: { id: 502 } }));
  assert.ok(refused && !refused.ok && /no longer valid/.test(refused.error), 'told in the payer language');
  assert.equal(payments.preCheckout({ nothing: true }), null);
  // A banned player buys nothing.
  store.setBan(501, clock.now + 1000);
  assert.equal(payments.preCheckout(query())?.ok, false);
  store.setBan(501, null);
  // An old link sells nothing.
  clock.now += ORDER_TTL_MS + 1;
  assert.equal(payments.preCheckout(query())?.ok, false);
});

test('a payment is credited once, with the order marked paid; the payer is told in his language', async () => {
  const { payments, store } = shop();
  await payments.invoice(501, 1, PACK.stars);
  const first = payments.paid(paidMessage());
  assert.equal(first?.chatId, 501);
  assert.match(first!.text, /Зачислено/);
  assert.equal(first!.problem, undefined);
  assert.equal(store.crystals(501), PACK.crystals);
  assert.deepEqual(payments.paid(paidMessage()), { chatId: 501, text: '' }, 'Telegram told it twice: nothing more');
  assert.equal(store.crystals(501), PACK.crystals);
  assert.notEqual(store.starOrder(1)!.paidAt, null);
  assert.deepEqual(store.starPayment('ch-1'), { chargeId: 'ch-1', payerId: 501, orderId: 1, stars: PACK.stars, credited: PACK.crystals, paidAt: 1_800_000_000_000, refundedAt: null, takenBack: null });
  assert.deepEqual(store.crystalLedger(501, 5).map((e) => [e.delta, e.reason, e.ref]), [[PACK.crystals, 'stars', 'ch-1']]);
  // A second payment of the same link (two devices, both let through) is still money: it is
  // credited and written down too, so it can be refunded on its own.
  const second = payments.paid(paidMessage({ telegram_payment_charge_id: 'ch-2' }));
  assert.match(second!.text, /Зачислено/);
  assert.equal(store.crystals(501), PACK.crystals * 2);
  assert.equal(store.starPayment('ch-2')?.credited, PACK.crystals);
  assert.deepEqual(store.starPayments(10).map((p) => p.chargeId).sort(), ['ch-1', 'ch-2']);
  // Anything that is not a payment is not ours to answer.
  assert.equal(payments.paid({ chat: { id: 1 }, from: { id: 1 }, text: 'hi' }), null);
});

test('a payment that cannot be credited reaches the owner with the way to give the Stars back', async () => {
  const { payments, store, game } = shop();
  await payments.invoice(501, 1, PACK.stars);
  await payments.invoice(502, 1, PACK.stars);
  const strange = payments.paid(paidMessage({ invoice_payload: 'order:99' }));
  assert.deepEqual(strange?.problem, { kind: 'not_credited', payerId: 501, stars: PACK.stars, orderId: 99, chargeId: 'ch-1', reason: 'no_order' });
  // Not credited, but written down: the owner refunds it by its number alone.
  assert.deepEqual(store.starPayment('ch-1'), { chargeId: 'ch-1', payerId: 501, orderId: null, stars: PACK.stars, credited: 0, paidAt: 1_800_000_000_000, refundedAt: null, takenBack: null });
  assert.match(strange!.text, /не зачислены/);
  const others = payments.paid(paidMessage({ invoice_payload: 'order:2', telegram_payment_charge_id: 'ch-2' }));
  assert.equal(others?.problem?.kind === 'not_credited' && others.problem.reason, 'not_his');
  const noCharge = payments.paid(paidMessage({ telegram_payment_charge_id: '' }));
  assert.equal(noCharge?.problem?.kind, 'unrecognized');
  assert.equal(store.crystals(501), 0);
  // The account is gone between the invoice and the payment: its unpaid order went with it, and
  // the owner gets the payer's id to give the Stars back.
  assert.deepEqual(game.deleteAccount(502), { ok: true });
  assert.equal(store.starOrder(2), null);
  const gone = payments.paid(paidMessage({ invoice_payload: 'order:2', telegram_payment_charge_id: 'ch-3' }, 502));
  assert.deepEqual(gone?.problem, { kind: 'not_credited', payerId: 502, stars: PACK.stars, orderId: 2, chargeId: 'ch-3', reason: 'no_order' });
  assert.match(gone!.text, /not credited/);
  assert.equal(store.starPayment('ch-3')?.payerId, 502);
});

test('with the shop turned off no new payment is let through, but one already made is credited', async () => {
  const { payments, store } = shop(undefined, false);
  await payments.invoice(501, 1, PACK.stars);
  const said = payments.preCheckout(query());
  assert.ok(said && !said.ok && /выключена/.test(said.error));
  assert.match(payments.paid(paidMessage())!.text, /Зачислено/);
  assert.equal(store.crystals(501), PACK.crystals);
});

test('a refund gives the Stars back and takes back what is left of the crystals, once', async () => {
  const refused = new Set<string>();
  const { payments, store, calls, clock } = shop((method, params) =>
    method === 'refundStarPayment' && refused.has(String(params.telegram_payment_charge_id)) ? { ok: false, description: 'Bad Request: CHARGE_ALREADY_REFUNDED' } : { ok: true, result: method === 'createInvoiceLink' ? 'link' : true },
  );
  await payments.invoice(501, 1, PACK.stars);
  payments.paid(paidMessage());
  store.changeCrystals({ playerId: 501, delta: -(PACK.crystals - 40), reason: 'speedup', at: clock.now });
  const back = await payments.refund('ch-1');
  assert.ok(back.ok);
  assert.equal(back.taken, 40, 'only what is left');
  assert.deepEqual(calls.at(-1), { method: 'refundStarPayment', params: { user_id: 501, telegram_payment_charge_id: 'ch-1' } });
  assert.equal(store.crystals(501), 0);
  assert.equal(store.starPayment('ch-1')?.takenBack, 40);
  assert.notEqual(store.starPayment('ch-1')?.refundedAt, null);
  assert.deepEqual(await payments.refund('ch-1'), { ok: false, reason: 'already_refunded' });
  assert.deepEqual(await payments.refund('nope'), { ok: false, reason: 'no_payment' });
  // A payment the server never wrote down goes back to the payer named by the owner, and is written down.
  const loose = await payments.refund('ch-9', 777);
  assert.ok(loose.ok && loose.taken === 0 && loose.payment?.refundedAt !== null);
  assert.deepEqual(calls.at(-1)!.params, { user_id: 777, telegram_payment_charge_id: 'ch-9' });
  assert.deepEqual(await payments.refund('ch-9', 777), { ok: false, reason: 'already_refunded' });
  // Refunded by hand before: the order is marked all the same.
  await payments.invoice(501, 0, balance.crystals.packs[0]!.stars);
  payments.paid(paidMessage({ invoice_payload: 'order:2', total_amount: balance.crystals.packs[0]!.stars, telegram_payment_charge_id: 'ch-5' }));
  refused.add('ch-5');
  const marked = await payments.refund('ch-5');
  assert.ok(marked.ok);
  assert.equal(marked.taken, balance.crystals.packs[0]!.crystals);
});

test('a refund takes nothing from an account made after the payment', async () => {
  const { payments, store, game, clock } = shop((method) => ({ ok: true, result: method === 'createInvoiceLink' ? 'link' : true }));
  await payments.invoice(501, 1, PACK.stars);
  payments.paid(paidMessage());
  assert.ok(game.alliance.view(501));
  assert.deepEqual(game.deleteAccount(501), { ok: true });
  clock.now += 60_000;
  game.ensurePlayer(501, 'Снова');
  store.changeCrystals({ playerId: 501, delta: 500, reason: 'admin', at: clock.now });
  const back = await payments.refund('ch-1');
  assert.ok(back.ok);
  assert.equal(back.taken, 0);
  assert.equal(store.crystals(501), 500);
});

test('a refund takes back the VIP points its crystals bought, and no more (Р-118)', async () => {
  const { payments, store, game, clock } = shop((method) => ({ ok: true, result: method === 'createInvoiceLink' ? 'link' : true }));
  // VIP bought before the payment, with other crystals, is not the payment's.
  store.changeCrystals({ playerId: 501, delta: 100, reason: 'admin', at: clock.now });
  const offer = 0;
  const price = vipOfferPrice(balance, balance.vip.offers[offer]!);
  assert.ok(game.buyVip(501, offer, price).ok);
  const before = balance.vip.offers[offer]!;
  clock.now += 1000;
  await payments.invoice(501, 1, PACK.stars);
  payments.paid(paidMessage());
  // A two-hour build finished and VIP points bought with the payment's crystals.
  const city = store.getCity(501)!.city;
  store.saveCity(501, { ...city, buildQueue: { building: 'castle', toLevel: 2, startedAt: clock.now, finishAt: clock.now + 120 * 60_000 } }, clock.now);
  const sped = game.speedup(501, 'build', PACK.crystals);
  assert.ok(sped.ok, JSON.stringify(sped));
  assert.ok(game.buyVip(501, offer, price).ok);
  const bought = vipPointsForCrystals(balance, price);
  assert.equal(store.getCity(501)!.city.vipPoints, before + bought, 'the speedup brought no points');
  // Points from coming to the game are his whatever happens to the payment.
  const after = store.getCity(501)!.city;
  // The points leave through the rules of the city (С-9): a build that finished meanwhile is in when they do.
  store.saveCity(501, { ...after, vipPoints: before + bought + 30, buildQueue: { building: 'wall', toLevel: 1, startedAt: clock.now, finishAt: clock.now + 1000 } }, clock.now);
  clock.now += 2000;
  const back = await payments.refund('ch-1');
  assert.ok(back.ok);
  assert.equal(back.taken, PACK.crystals - sped.price - price);
  assert.equal(back.vipTaken, bought);
  assert.equal(store.getCity(501)!.city.vipPoints, before + 30);
  assert.equal(store.getCity(501)!.city.buildings.wall, 1, 'the city was advanced and saved as the rules save it');
});

test('two refunds never take back the same VIP purchase twice (Р-118)', async () => {
  const { payments, store, game, clock } = shop((method) => ({ ok: true, result: method === 'createInvoiceLink' ? 'link' : true }));
  await payments.invoice(501, 1, PACK.stars);
  payments.paid(paidMessage());
  clock.now += 1000;
  await payments.invoice(501, 1, PACK.stars);
  payments.paid(paidMessage({ invoice_payload: 'order:2', telegram_payment_charge_id: 'ch-2' }));
  // One VIP purchase; the rest of both payments goes on speedups and to the owner's hand.
  const price = vipOfferPrice(balance, balance.vip.offers[0]!);
  assert.ok(game.buyVip(501, 0, price).ok);
  store.changeCrystals({ playerId: 501, delta: -store.crystals(501), reason: 'admin', at: clock.now });
  const bought = vipPointsForCrystals(balance, price);
  const city = store.getCity(501)!.city;
  store.saveCity(501, { ...city, vipPoints: bought + 30 }, clock.now);
  const first = await payments.refund('ch-1');
  assert.ok(first.ok);
  assert.equal(first.vipTaken, bought);
  const second = await payments.refund('ch-2');
  assert.ok(second.ok);
  assert.equal(second.vipTaken, 0, 'that purchase was already counted');
  assert.equal(store.getCity(501)!.city.vipPoints, 30, 'points from coming to the game stay');
});
