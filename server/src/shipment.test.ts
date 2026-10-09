import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { caravanSlots } from '../../shared/src/march.ts';
import type { Report } from '../../shared/src/protocol.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const NAMES = ['Анна', 'Борис', 'Вера', 'Глеб'];
const RICH = { food: 50_000, wood: 50_000, stone: 50_000, gold: 50_000 };
/** The market of level 10: its fee and its daily limit. */
const MARKET = balance.buildings.market.levels[9]!;
const FEE = MARKET.feePct!;
const LIMIT = MARKET.dailyLimit!;

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
  sent: { to: number; event: NotifyEvent }[];
  at: Record<number, { x: number; y: number }>;
  allianceId: number;
}

/** Players 1..4 with castles of level 10; 1..3 are in one alliance, 4 is a stranger. Player 1 has a market of level 10. */
function world(): World {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const sent: { to: number; event: NotifyEvent }[] = [];
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now, notify: (to, event) => sent.push({ to, event }) });
  const at: Record<number, { x: number; y: number }> = {};
  for (let id = 1; id <= 4; id++) {
    game.ensurePlayer(id, NAMES[id - 1]!);
    equip(store, clock, id, { buildings: { castle: 10, embassy: 1, ...(id === 1 ? { market: 10 } : {}) }, resources: { ...RICH } });
    at[id] = game.getCity(id).position;
  }
  const allianceId = ok(game.alliance.create(1, 'Стража', 'СТ', true)).view.alliance!.id;
  for (let id = 2; id <= 3; id++) ok(game.alliance.join(id, allianceId));
  return { game, store, clock, sent, at, allianceId };
}

function equip(store: Store, clock: { now: number }, id: number, patch: Partial<CityState>): void {
  const record = store.getCity(id)!;
  const { shieldUntil: _u, shieldNewbie: _n, ...open } = record.city;
  store.saveCity(id, { ...open, ...patch, resourcesAt: clock.now }, clock.now);
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome as Extract<T, { ok: true }>;
}

const reportsOf = (game: Game, player: number): Extract<Report, { kind: 'ship' }>[] =>
  game.reports(player).map((r) => r.report).filter((r): r is Extract<Report, { kind: 'ship' }> => r.kind === 'ship');

const stock = (store: Store, id: number): CityState['resources'] => store.getCity(id)!.city.resources;

test('resources go to an ally from the market: the fee stays at the market, the rest arrives', () => {
  const { game, store, clock, sent, at } = world();
  const view = ok(game.sendShipment(1, at[2]!.x, at[2]!.y, { food: 1000, gold: 500 })).view;
  assert.equal(view.city.resources.food, RICH.food - 1000, 'the whole cargo leaves the city at once');
  assert.equal(view.city.resources.gold, RICH.gold - 500);
  assert.equal(view.city.market?.sent, 1500);
  const march = view.marches.find((m) => m.kind === 'ship')!;
  const net = { food: Math.floor((1000 * (100 - FEE)) / 100), gold: Math.floor((500 * (100 - FEE)) / 100) };
  assert.deepEqual([march.state, march.targetName, march.loot], ['going', 'Борис', net]);
  // Others see a caravan on the road, not what it carries or to whom.
  const seen = game.mapMarches(4, 0, 0, 999, 999);
  assert.deepEqual(seen.map((m) => m.kind), ['gather']);
  assert.equal('loot' in seen[0]!, false);
  // It is a caravan: it takes a caravan slot.
  assert.equal(game.getCity(1).marches.length, 1);

  clock.now = march.arriveAt;
  sent.length = 0;
  game.processDue();
  const got = stock(store, 2);
  assert.equal(got.food, RICH.food + net.food);
  assert.equal(got.gold, RICH.gold + net.gold);
  assert.deepEqual(reportsOf(game, 2)[0], { kind: 'ship', side: 'received', x: at[1]!.x, y: at[1]!.y, name: 'Анна', cargo: net });
  assert.deepEqual(reportsOf(game, 1)[0], { kind: 'ship', side: 'sent', x: at[2]!.x, y: at[2]!.y, name: 'Борис', cargo: net });
  assert.deepEqual(sent.filter((n) => n.event.kind === 'shipment'), [{ to: 2, event: { kind: 'shipment', allyName: 'Анна', cargo: net } }]);
  const back = store.marchesOf(1)[0]!;
  assert.deepEqual([back.state, back.loot], ['returning', null], 'it rides home empty');

  clock.now = back.returnAt!;
  game.processDue();
  assert.deepEqual(store.marchesOf(1), []);
  assert.equal(stock(store, 1).food, RICH.food - 1000, 'nothing comes back of a delivered cargo');
  // The journal of transfers has it, at the market's prices.
  const transfers = store.anticheat.transfersSince(0).filter((t) => t.kind === 'ship');
  assert.deepEqual(transfers.map((t) => [t.fromId, t.toId, t.amount]), [[1, 2, net.food * 1 + net.gold * 2]]);
  store.close();
});

test('only to an ally, only with a market, only what the city has and the day allows', () => {
  const { game, store, clock, at } = world();
  assert.deepEqual(game.sendShipment(1, at[4]!.x, at[4]!.y, { food: 100 }), { ok: false, reason: 'not_ally' });
  assert.deepEqual(game.sendShipment(1, at[1]!.x, at[1]!.y, { food: 100 }), { ok: false, reason: 'own_castle' });
  assert.deepEqual(game.sendShipment(1, 0, 0, { food: 100 }), { ok: false, reason: 'not_a_castle' });
  assert.deepEqual(game.sendShipment(1, Number.NaN, 0, { food: 100 }), { ok: false, reason: 'not_a_castle' });
  for (const odd of [{}, { food: 0 }, { food: -5 }, { food: 1.5 }, { crystals: 5 }, { food: '100' }, [100], 'all', null]) {
    assert.deepEqual(game.sendShipment(1, at[2]!.x, at[2]!.y, odd), { ok: false, reason: 'bad_cargo' }, JSON.stringify(odd));
  }
  assert.deepEqual(game.sendShipment(2, at[1]!.x, at[1]!.y, { food: 100 }), { ok: false, reason: 'no_market' });
  assert.deepEqual(game.sendShipment(1, at[2]!.x, at[2]!.y, { gold: RICH.gold + 1 }), { ok: false, reason: 'resources' });
  assert.deepEqual(game.sendShipment(1, at[2]!.x, at[2]!.y, { food: LIMIT + 1 }), { ok: false, reason: 'limit' });
  assert.deepEqual(game.sendShipment(1, at[2]!.x, at[2]!.y, { food: 1 }), { ok: false, reason: 'too_little' });
  assert.equal(stock(store, 1).food, RICH.food, 'a refused shipment takes nothing');

  // Trades and shipments count apart: a day of trading leaves the shipments whole.
  ok(game.trade(1, 'food', 'wood', LIMIT));
  ok(game.sendShipment(1, at[2]!.x, at[2]!.y, { food: LIMIT - 100 }));
  assert.deepEqual(game.sendShipment(1, at[3]!.x, at[3]!.y, { food: 101 }), { ok: false, reason: 'limit' });
  const slots = caravanSlots(balance, 10);
  assert.ok(slots >= 2);
  ok(game.sendShipment(1, at[3]!.x, at[3]!.y, { food: 100 }));
  // The next UTC day the limit is whole again.
  clock.now += 24 * 3_600_000;
  game.processDue();
  ok(game.sendShipment(1, at[3]!.x, at[3]!.y, { food: LIMIT }));
  assert.deepEqual(game.sendShipment(1, at[2]!.x, at[2]!.y, { food: 100 }), { ok: false, reason: 'limit' });
  store.close();
});

test('every caravan counts: a shipment takes the slot of a gathering caravan', () => {
  const { game, store, clock, at } = world();
  const slots = caravanSlots(balance, 10);
  for (let i = 0; i < slots; i++) ok(game.sendShipment(1, at[2]!.x, at[2]!.y, { food: 100 }));
  assert.deepEqual(game.sendShipment(1, at[3]!.x, at[3]!.y, { food: 100 }), { ok: false, reason: 'no_free_caravan' });
  void clock;
  store.close();
});

test('an ally who left the alliance, or a castle gone from the tile, gets nothing: the caravan brings the cargo home', () => {
  const { game, store, clock, at } = world();
  const march = ok(game.sendShipment(1, at[2]!.x, at[2]!.y, { wood: 1000 })).view.marches.find((m) => m.kind === 'ship')!;
  ok(game.alliance.leave(2));
  clock.now = march.arriveAt;
  game.processDue();
  assert.equal(stock(store, 2).wood, RICH.wood, 'he got nothing');
  const net = Math.floor((1000 * (100 - FEE)) / 100);
  assert.deepEqual(reportsOf(game, 1)[0], { kind: 'ship', side: 'returned', x: at[2]!.x, y: at[2]!.y, name: 'Борис', cargo: { wood: net } });
  assert.equal(reportsOf(game, 2).length, 0);
  const back = store.marchesOf(1)[0]!;
  assert.deepEqual([back.state, back.loot], ['returning', { wood: net }]);
  clock.now = back.returnAt!;
  game.processDue();
  assert.equal(stock(store, 1).wood, RICH.wood - 1000 + net, 'the fee stays at the market, the rest is home again');
  store.close();
});

test('a caravan called back from the road brings its cargo home', () => {
  const { game, store, clock, at } = world();
  const march = ok(game.sendShipment(1, at[3]!.x, at[3]!.y, { stone: 400 })).view.marches.find((m) => m.kind === 'ship')!;
  clock.now += Math.floor((march.arriveAt - march.departAt) / 2);
  const back = ok(game.recallMarch(1, march.id)).view.marches.find((m) => m.id === march.id)!;
  assert.equal(back.state, 'returning');
  clock.now = back.returnAt!;
  game.processDue();
  const net = Math.floor((400 * (100 - FEE)) / 100);
  assert.equal(stock(store, 1).stone, RICH.stone - 400 + net);
  assert.equal(stock(store, 3).stone, RICH.stone);
  assert.deepEqual(store.marchesOf(1), []);
  store.close();
});
