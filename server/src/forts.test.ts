import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TroopBag } from '../../shared/src/balance/types.ts';
import { productionBonus } from '../../shared/src/bonus.ts';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { FORT_SITES } from '../../shared/src/forts.ts';
import { CHUNK_SIZE } from '../../shared/src/map/constants.ts';
import type { MarchView, Report } from '../../shared/src/protocol.ts';
import { armySize } from '../../shared/src/troops.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const SEED = 777;
const FORT = FORT_SITES.find((site) => site.type === 'fort')!;
const PEACE_MS = balance.forts.peaceSec * 1000;
const STRONG: TroopBag = { inf6: 80, arc6: 80, cav6: 80 };

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
  sent: { to: number; event: NotifyEvent }[];
  ours: number;
}

/**
 * Players 1..5 with castles of level 25 near the fort, an embassy, a hospital and a big army.
 * Players 1..3 are one alliance led by player 1, with a banner on the approaches; 4 and 5 are in none.
 */
function world(): World {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const sent: { to: number; event: NotifyEvent }[] = [];
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, notify: (to, event) => sent.push({ to, event }), battleSeed: () => 5 });
  for (let id = 1; id <= 5; id++) {
    store.createPlayerWithCity(id, `Игрок ${id}`, createCity(balance, clock.now), FORT.x - 12 + 4 * id, FORT.y + 30, clock.now);
    equip(store, clock, id, {
      buildings: { castle: 25, embassy: 20, hospital: 10 },
      troops: { inf6: 300, arc6: 300, cav6: 300, inf1: 50 },
    });
  }
  const ours = ok(game.alliance.create(1, 'Стражи', 'СТ', true)).view.alliance!.id;
  for (let id = 2; id <= 3; id++) ok(game.alliance.join(id, ours));
  bannerNear(store, ours, 1, clock.now);
  return { game, store, clock, sent, ours };
}

/** A built banner of the alliance right below the fort, within the reach of a rally. */
function bannerNear(store: Store, allianceId: number, playerId: number, at: number, dy = 20): void {
  store.alliances.addFlag({ allianceId, x: FORT.x, y: FORT.y + dy, placedBy: playerId, placedAt: at, readyAt: at });
}

function equip(store: Store, clock: { now: number }, id: number, patch: Partial<CityState>): void {
  const record = store.getCity(id)!;
  store.saveCity(id, { ...record.city, ...patch }, clock.now);
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome as Extract<T, { ok: true }>;
}

const rallyOf = (view: { marches: MarchView[] }): MarchView => view.marches.find((m) => m.kind === 'rally' && m.state !== 'returning')!;

function to(w: World, time: number): void {
  w.clock.now = Math.max(w.clock.now, time);
  w.game.processDue();
}

const fortReports = (game: Game, player: number): Extract<Report, { kind: 'fort' }>[] =>
  game.reports(player).map((r) => r.report).filter((r): r is Extract<Report, { kind: 'fort' }> => r.kind === 'fort');

const fortOnMap = (w: World, viewer: number) =>
  (w.game.mapState(Math.floor(FORT.x / CHUNK_SIZE), Math.floor(FORT.y / CHUNK_SIZE), viewer).forts ?? []).find((f) => f.x === FORT.x && f.y === FORT.y)!;

/** `leader` calls a rally on the fort for 5 minutes; `joiners` join with `joinArmy`; the battle is fought. */
function storm(w: World, leader: number, army: TroopBag, joiners: number[] = [], joinArmy: TroopBag = {}): void {
  const rally = rallyOf(ok(w.game.callRally(leader, FORT.x, FORT.y, army, undefined, 5)).view);
  for (const id of joiners) ok(w.game.joinRally(id, rally.id, joinArmy));
  to(w, rally.departAt);
  to(w, rallyOf(w.game.getCity(leader)).arriveAt);
}

/** Every army comes home. */
const settle = (w: World): void => to(w, w.clock.now + 6 * 3_600_000);

test('a fort is taken by a rally of an alliance from the approaches of its land', () => {
  const w = world();
  const { game, store, clock } = w;
  assert.deepEqual(game.callRally(4, FORT.x, FORT.y, { inf6: 1 }, undefined, 5), { ok: false, reason: 'not_in_alliance' });
  assert.deepEqual(game.sendAttack(1, FORT.x, FORT.y, { inf6: 1 }), { ok: false, reason: 'not_a_castle' });
  assert.deepEqual(game.sendReinforce(1, FORT.x, FORT.y, { inf6: 1 }), { ok: false, reason: 'not_ally' });
  // An alliance far from the fort: its only banner is beyond the reach.
  const far = ok(game.alliance.create(4, 'Дальние', 'ДЛ', true)).view.alliance!.id;
  bannerNear(store, far, 4, clock.now, balance.territory.flagRadius + balance.forts.reachTiles + 1);
  assert.deepEqual(game.callRally(4, FORT.x, FORT.y, { inf6: 1 }, undefined, 5), { ok: false, reason: 'fort_far' });

  equip(store, clock, 1, { shieldUntil: clock.now + 3_600_000 });
  const rally = rallyOf(ok(game.callRally(1, FORT.x, FORT.y, { inf6: 1 }, undefined, 5)).view);
  assert.deepEqual([rally.targetName, rally.targetFort], ['Форт', true]);
  assert.ok((game.getCity(1).city.shieldUntil ?? 0) > clock.now, 'a fort nobody holds is no war on players');
  const seen = game.rallies(2).rallies[0]!;
  assert.deepEqual([seen.targetName, seen.fort], ['Форт', 'fort']);
  store.close();
});

test('a strong rally takes the fort: the alliance produces more, the fort paints its land, others see who holds it', () => {
  const w = world();
  const { game, store, clock } = w;
  const before = fortOnMap(w, 4);
  assert.deepEqual([before.tag, before.ours, before.guards], [null, false, armySize(balance.forts.fort.guards)]);
  storm(w, 1, STRONG, [2, 3], STRONG);
  const [report] = fortReports(game, 1);
  assert.equal(report!.outcome, 'won');
  assert.equal(report!.taken, true);
  assert.equal(report!.holderTag, null);
  assert.equal(report!.attackerTag, 'СТ');
  // Taken from its monsters, it brings points to the treasury (Р-143).
  const treasury = game.alliance.view(1).alliance!;
  assert.equal(treasury.points, balance.alliance.points.forts.fort);
  assert.deepEqual(treasury.pointsLog.map((l) => [l.kind, l.amount]), [['fort', balance.alliance.points.forts.fort]]);
  assert.equal(fortReports(game, 2)[0]!.outcome, 'won', 'every member of the rally reads the battle');
  assert.ok(w.sent.some((s) => s.to === 3 && s.event.kind === 'fort' && s.event.outcome === 'won'));
  assert.equal(store.fortRecord(FORT.x, FORT.y)?.allianceId, w.ours);

  // The bonus goes to every member, also to one who stayed at home, and to nobody else.
  const pct = balance.forts.fort.productionPct;
  for (const id of [1, 2, 3]) assert.equal(game.getCity(id).city.fortPct, pct);
  assert.equal(game.getCity(4).city.fortPct ?? 0, 0);
  const member = game.getCity(2).city;
  assert.ok(productionBonus(member, balance, 'food') >= pct / 100);
  assert.equal(game.alliance.view(1).alliance!.fortPct, pct);
  assert.deepEqual(game.alliance.view(1).alliance!.forts.map((f) => [f.x, f.y, f.type]), [[FORT.x, FORT.y, 'fort']]);

  const mine = fortOnMap(w, 1);
  const theirs = fortOnMap(w, 4);
  assert.deepEqual([mine.tag, mine.ours, mine.guards], ['СТ', true, 0]);
  assert.equal(mine.room, balance.forts.fort.capacity);
  assert.equal(theirs.ours, false);
  assert.equal(theirs.room, undefined, 'who stands in a fort is known to its holder only');
  assert.equal(theirs.peaceUntil, store.fortRecord(FORT.x, FORT.y)!.takenAt! + PEACE_MS);
  const land = game.mapState(Math.floor(FORT.x / CHUNK_SIZE), Math.floor(FORT.y / CHUNK_SIZE), 4).flags.find((f) => f.fort);
  assert.deepEqual([land?.x, land?.y, land?.radius, land?.tag], [FORT.x, FORT.y, balance.forts.fort.radius, 'СТ']);

  // A banner may grow the land out of the fort.
  const next = { x: FORT.x + balance.forts.fort.radius + balance.territory.flagRadius + 1, y: FORT.y };
  equip(store, clock, 1, { resources: { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 } });
  for (const flag of store.alliances.flagsOf(w.ours)) ok(game.alliance.removeFlag(1, flag.id));
  ok(game.alliance.placeFlag(1, next.x, next.y));
  store.close();
});

test('a weak rally thins the garrison out, and it does not recover', () => {
  const w = world();
  const { game, store } = w;
  storm(w, 1, { inf6: 10 });
  const [report] = fortReports(game, 1);
  assert.equal(report!.outcome, 'lost');
  assert.equal(report!.taken, false);
  const left = fortOnMap(w, 1).guards;
  assert.ok(left < armySize(balance.forts.fort.guards) && left > 0, `${left}`);
  assert.equal(game.getCity(1).city.fortPct ?? 0, 0);
  settle(w);
  assert.equal(fortOnMap(w, 1).guards, left);
  store.close();
});

test('members guard the fort they hold; another alliance takes it after the peace, and the bonus moves with it', () => {
  const w = world();
  const { game, store, clock } = w;
  storm(w, 1, STRONG, [2, 3], STRONG);
  // Another alliance with land near the fort: under the peace it may not call a rally.
  const rivals = ok(game.alliance.create(4, 'Соперники', 'СП', true)).view.alliance!.id;
  ok(game.alliance.join(5, rivals));
  bannerNear(store, rivals, 4, clock.now, -20);
  assert.deepEqual(game.callRally(4, FORT.x, FORT.y, { inf6: 1 }, undefined, 5), { ok: false, reason: 'fort_peace' });
  assert.ok(fortOnMap(w, 4).peaceUntil! > clock.now);
  settle(w);
  // A guard of a member stands in the fort; an outsider may not send one.
  const guard = ok(game.sendReinforce(2, FORT.x, FORT.y, { inf1: 20 })).view.marches.find((m) => m.kind === 'reinforce')!;
  assert.equal(guard.targetFort, true);
  assert.deepEqual(game.sendReinforce(4, FORT.x, FORT.y, { inf1: 1 }), { ok: false, reason: 'not_ally' });
  assert.deepEqual(game.sendReinforce(2, FORT.x, FORT.y, { inf1: 1 }), { ok: false, reason: 'already_there' });
  to(w, guard.arriveAt);
  assert.equal(game.getCity(2).marches.find((m) => m.id === guard.id)?.state, 'stationed');
  assert.equal(fortOnMap(w, 1).room, balance.forts.fort.capacity - 20);

  assert.ok(clock.now >= store.fortRecord(FORT.x, FORT.y)!.takenAt! + PEACE_MS, 'the peace is over');
  assert.equal(fortOnMap(w, 4).peaceUntil, null);
  equip(store, clock, 4, { shieldUntil: clock.now + 3_600_000 });
  storm(w, 4, STRONG, [5], STRONG);
  assert.ok((game.getCity(4).city.shieldUntil ?? 0) <= clock.now, 'a fort held by players is war');

  const [attack] = fortReports(game, 4);
  assert.deepEqual([attack!.outcome, attack!.taken, attack!.holderTag], ['won', true, 'СТ']);
  const [defence] = fortReports(game, 2).filter((r) => r.side === 'defence');
  assert.deepEqual([defence!.outcome, defence!.taken, defence!.attackerTag], ['lost', true, 'СП']);
  assert.ok(w.sent.some((s) => s.to === 2 && s.event.kind === 'fort' && s.event.side === 'defence'));
  assert.equal(game.getCity(2).marches.some((m) => m.id === guard.id), false, 'the guard fell');
  assert.equal(store.fortRecord(FORT.x, FORT.y)?.allianceId, rivals);
  assert.equal(game.alliance.view(4).alliance!.points, 0, 'a fort taken from another alliance brings no points');
  for (const id of [1, 2, 3]) assert.equal(game.getCity(id).city.fortPct, 0);
  for (const id of [4, 5]) assert.equal(game.getCity(id).city.fortPct, balance.forts.fort.productionPct);
  store.close();
});

test('the guards of a fort fight as the research of the first of them makes them (Р-166)', () => {
  /** The alliance takes the fort, two members guard it, another alliance storms it: what the first guard loses. */
  const lostBy = (drilled: boolean): number => {
    const w = world();
    const { game, store, clock } = w;
    storm(w, 1, STRONG);
    settle(w);
    const top = balance.research.infDefense.levels.length;
    if (drilled) equip(store, clock, 2, { research: { infDefense: top, infHealth: top, infAttack: top } });
    const first = ok(game.sendReinforce(2, FORT.x, FORT.y, { inf6: 250 })).view.marches.find((m) => m.kind === 'reinforce')!;
    const second = ok(game.sendReinforce(3, FORT.x, FORT.y, { inf6: 200 })).view.marches.find((m) => m.kind === 'reinforce')!;
    to(w, Math.max(first.arriveAt, second.arriveAt));
    const rivals = ok(game.alliance.create(4, 'Соперники', 'СП', true)).view.alliance!.id;
    ok(game.alliance.join(5, rivals));
    bannerNear(store, rivals, 4, clock.now, -20);
    to(w, store.fortRecord(FORT.x, FORT.y)!.takenAt! + PEACE_MS);
    storm(w, 4, STRONG);
    const [defence] = fortReports(game, 2).filter((r) => r.side === 'defence');
    const lost = armySize(defence!.lost);
    assert.ok(lost > 0 && lost < 250, `the battle cost the guard some soldiers: ${lost} of 250, ${defence!.outcome}`);
    store.close();
    return lost;
  };
  assert.ok(lostBy(true) < lostBy(false), 'the drilled guards lose fewer');
});

test('who leaves loses the bonus and his guard; who joins gains it; a disbanded alliance loses its forts', () => {
  const w = world();
  const { game, store } = w;
  storm(w, 1, STRONG, [2, 3], STRONG);
  settle(w);
  const guard = ok(game.sendReinforce(3, FORT.x, FORT.y, { inf1: 10 })).view.marches.find((m) => m.kind === 'reinforce')!;
  to(w, guard.arriveAt);
  ok(game.alliance.leave(3));
  assert.equal(game.getCity(3).city.fortPct, 0);
  assert.equal(game.getCity(3).marches.find((m) => m.id === guard.id)?.state, 'returning');
  ok(game.alliance.join(4, w.ours));
  assert.equal(game.getCity(4).city.fortPct, balance.forts.fort.productionPct);

  for (const id of [2, 4]) ok(game.alliance.leave(id));
  ok(game.alliance.leave(1));
  assert.equal(store.fortRecord(FORT.x, FORT.y), null);
  const back = fortOnMap(w, 1);
  assert.deepEqual([back.tag, back.guards], [null, armySize(balance.forts.fort.guards)], 'nobody\'s again, with its whole garrison');
  store.close();
});
