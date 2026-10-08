import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import { createGame } from './game.ts';
import { GiftError, giftWords, ownerGifts, parseGiftBag, parseRecipients, sendGift } from './gifts.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';

const balance = loadBalance();
const HOUR = 3_600_000;

function world(players = 3) {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 5_000_000 };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  for (let id = 1; id <= players; id++) store.createPlayerWithCity(id, `Игрок ${id}`, createCity(balance, clock.now), 300 + id * 12, 300, clock.now);
  return { store, clock, game };
}

const words = (title: string, text = ''): { title: string; text: string } => ({ title, text });

test('the owner names who gets it and what: all or numbers, resources, soldiers, items and crystals', () => {
  assert.equal(parseRecipients(' all '), 'all');
  assert.deepEqual(parseRecipients('12, 40 12;7'), [12, 40, 7]);
  for (const bad of ['', '12, abc', '0', '-3', '1.5']) assert.throws(() => parseRecipients(bad), GiftError, bad);
  const bag = parseGiftBag(balance, ['food=1000', 'crystals=50', 'inf1=10', 'speed_any_1h=2', 'food=500']);
  assert.deepEqual(bag, { resources: { food: 1500 }, items: { speed_any_1h: 2 }, troops: { inf1: 10 }, crystals: 50 });
  assert.equal(giftWords(bag), 'food=1500 inf1=10 speed_any_1h=2 crystals=50');
  assert.throws(() => parseGiftBag(balance, ['constructor=1']), /constructor/);
  for (const bad of [[], ['food'], ['food=-1'], ['food=0'], ['mana=5'], ['crystals=1000000']]) assert.throws(() => parseGiftBag(balance, bad), GiftError, bad.join(' '));
});

test('a gift reaches the players named, waits in the mail and is taken once, crystals into the ledger', () => {
  const { store, clock, game } = world();
  const sent = sendGift(store, balance, { to: [1, 2, 99], ru: words('Компенсация', 'Простите\nза сбой'), en: words(''), bag: parseGiftBag(balance, ['food=1000', 'inf1=5', 'speed_any_1h=2', 'crystals=30']), hours: 48 }, clock.now);
  assert.deepEqual(sent.players, [1, 2]);
  assert.deepEqual(sent.missing, [99]);
  assert.deepEqual(game.getCity(1).gifts, { waiting: 1, last: sent.id });
  assert.deepEqual(game.getCity(3).gifts, { waiting: 0, last: 0 });

  const [letter] = game.gifts(1);
  assert.equal(letter!.title, 'Компенсация');
  assert.equal(letter!.text, 'Простите\nза сбой');
  assert.equal(letter!.expiresAt, clock.now + 48 * HOUR);
  assert.equal(letter!.claimedAt, null);

  const before = game.getCity(1);
  const taken = game.claimGift(1, sent.id);
  assert.ok(taken.ok, JSON.stringify(taken));
  assert.equal(taken.view.city.resources.food, before.city.resources.food + 1000);
  assert.equal(taken.view.city.troops?.inf1, (before.city.troops?.inf1 ?? 0) + 5);
  assert.equal(taken.view.city.items?.speed_any_1h, (before.city.items?.speed_any_1h ?? 0) + 2);
  assert.equal(taken.view.crystals, before.crystals + 30);
  assert.deepEqual(taken.view.gifts, { waiting: 0, last: sent.id });
  const entry = store.crystalLedger(1, 5)[0]!;
  assert.equal(entry.reason, 'gift');
  assert.equal(entry.delta, 30);
  assert.equal(game.gifts(1)[0]!.claimedAt, clock.now);

  assert.deepEqual(game.claimGift(1, sent.id), { ok: false, reason: 'claimed' });
  assert.equal(game.getCity(1).crystals, before.crystals + 30, 'nothing twice');
  assert.deepEqual(game.claimGift(3, sent.id), { ok: false, reason: 'no_gift' }, 'not his letter');
  assert.deepEqual(game.claimGift(1, '1'), { ok: false, reason: 'no_gift' });

  clock.now += 49 * HOUR;
  assert.deepEqual(game.claimGift(2, sent.id), { ok: false, reason: 'expired' });
  assert.deepEqual(game.getCity(2).gifts, { waiting: 0, last: sent.id });
  store.close();
});

test('a gift to all reaches every castle of the moment, in the player\'s language; the owner can close it', () => {
  const { store, clock, game } = world(3);
  store.setPlayerLang(2, 'en');
  const sent = sendGift(store, balance, { to: 'all', ru: words('Награда', 'Спасибо'), en: words('Reward', 'Thanks'), bag: { crystals: 10 }, hours: null }, clock.now);
  assert.deepEqual(sent.players, [1, 2, 3]);
  assert.equal(game.gifts(1)[0]!.title, 'Награда');
  assert.deepEqual([game.gifts(2)[0]!.title, game.gifts(2)[0]!.text], ['Reward', 'Thanks']);
  assert.equal(game.gifts(2)[0]!.expiresAt, null);
  store.createPlayerWithCity(4, 'Новичок', createCity(balance, clock.now), 400, 400, clock.now);
  assert.equal(game.gifts(4).length, 0, 'a newcomer after the sending has no letter');

  assert.ok(game.claimGift(1, sent.id).ok);
  assert.ok(store.gifts.close(sent.id, clock.now));
  assert.equal(store.gifts.close(sent.id, clock.now), false, 'closed already');
  assert.deepEqual(game.claimGift(3, sent.id), { ok: false, reason: 'expired' });
  const summary = store.gifts.get(sent.id)!;
  assert.deepEqual([summary.letters, summary.claimed, summary.gift.audience], [3, 1, 'all']);
  store.close();
});

test('an item that has left the tables is dropped from a letter; the rest of it is still taken', () => {
  const { store, clock, game } = world(1);
  const sent = sendGift(store, balance, { to: [1], ru: words('Т'), en: words(''), bag: { crystals: 7 }, hours: null }, clock.now);
  // As if the tables lost an item after the sending.
  store.gifts.send({ to: [1], at: clock.now, expiresAt: null, source: 'owner', ru: words('Старое'), en: words(''), bag: { crystals: 5, items: { gone_item: 1 } } });
  const before = game.getCity(1).crystals;
  assert.ok(game.claimGift(1, sent.id + 1).ok);
  assert.equal(game.getCity(1).crystals, before + 5);
  store.close();
});

test('a wrong sending is refused whole; a deleted player leaves no letters', () => {
  const { store, clock, game } = world(2);
  const ok = { to: [1], ru: words('Т'), en: words(''), bag: { crystals: 5 }, hours: null };
  assert.throws(() => sendGift(store, balance, { ...ok, ru: words('  ') }, clock.now), GiftError);
  assert.throws(() => sendGift(store, balance, { ...ok, bag: {} }, clock.now), GiftError);
  assert.throws(() => sendGift(store, balance, { ...ok, en: words('', 'text without a title') }, clock.now), GiftError);
  assert.throws(() => sendGift(store, balance, { ...ok, hours: 0 }, clock.now), GiftError);
  assert.throws(() => sendGift(store, balance, { ...ok, to: [50, 51] }, clock.now), GiftError);
  assert.equal(store.gifts.list(10).length, 0, 'nothing was written');

  const sent = sendGift(store, balance, ok, clock.now);
  assert.ok(game.deleteAccount(1).ok);
  assert.equal(store.gifts.get(sent.id)!.letters, 0);
  store.close();
});

test('the owner\'s panel sends from its form and lists the sendings', () => {
  const { store, clock, game } = world(2);
  const panel = ownerGifts(store, balance, () => clock.now);
  assert.throws(() => panel.send({ to: '1', gift: 'food=10', title: '' }), GiftError);
  const sent = panel.send({ to: '1, 2', gift: 'food=10 speed_any_1h=1', title: 'Приз', text: 'За первое место', hours: '24' });
  assert.deepEqual(sent, { id: 1, players: 2, missing: [] });
  assert.equal(game.gifts(2)[0]!.expiresAt, clock.now + 24 * HOUR);
  const [row] = panel.list();
  assert.deepEqual([row!.title, row!.gift, row!.letters, row!.claimed], ['Приз', 'food=10 speed_any_1h=1', 2, 0]);
  assert.ok(panel.ids().includes('crystals') && panel.ids().includes('speed_any_1h'));
  assert.ok(panel.close(1));
  assert.equal(panel.close('1'), false);
  store.close();
});
