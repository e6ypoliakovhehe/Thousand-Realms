import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESOURCE_IDS } from '../../shared/src/balance/types.ts';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { NEVER } from '../../shared/src/march.ts';
import type { MarchView, Report } from '../../shared/src/protocol.ts';
import { armySize, troopCount } from '../../shared/src/troops.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const NAMES = ['Анна', 'Борис', 'Вера', 'Глеб', 'Дина'];
const TARGET = 4;
const OUTSIDER = 5;

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
  sent: { to: number; event: NotifyEvent }[];
  at: Record<number, { x: number; y: number }>;
}

/** Where the castles stand: the allies live close to each other, as those who rally together do. */
const SPOTS = [
  { x: 500, y: 500 },
  { x: 530, y: 500 },
  { x: 500, y: 540 },
  { x: 560, y: 560 },
  { x: 470, y: 470 },
];

/**
 * Players 1..5 with castles of level 6, an embassy, a hospital and an army. Players 1..3 are in
 * one alliance led by player 1; player 4 is the target, player 5 a stranger. No newcomer's shields.
 */
function world(): World {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const sent: { to: number; event: NotifyEvent }[] = [];
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now, notify: (to, event) => sent.push({ to, event }) });
  const at: Record<number, { x: number; y: number }> = {};
  for (let id = 1; id <= 5; id++) {
    store.createPlayerWithCity(id, NAMES[id - 1]!, createCity(balance, clock.now), SPOTS[id - 1]!.x, SPOTS[id - 1]!.y, clock.now);
    equip(store, clock, id, { buildings: { castle: 6, embassy: 3, hospital: 3, wall: 2, watchtower: 1 }, troops: { inf1: 10, arc1: 4 } });
    at[id] = game.getCity(id).position;
  }
  const allianceId = ok(game.alliance.create(1, 'Стража', 'СТ', true)).view.alliance!.id;
  for (let id = 2; id <= 3; id++) ok(game.alliance.join(id, allianceId));
  return { game, store, clock, sent, at };
}

function equip(store: Store, clock: { now: number }, id: number, patch: Partial<CityState>): void {
  const record = store.getCity(id)!;
  const { shieldUntil: _u, shieldNewbie: _n, ...open } = record.city;
  store.saveCity(id, { ...open, ...patch }, clock.now);
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome as Extract<T, { ok: true }>;
}

const rallyOf = (view: { marches: MarchView[] }): MarchView => view.marches.find((m) => m.kind === 'rally')!;

/** Calls a rally of player 1 on the target for 10 minutes. */
function call(w: World, troops: Record<string, number> = { inf1: 5 }): MarchView {
  return rallyOf(ok(w.game.callRally(1, w.at[TARGET]!.x, w.at[TARGET]!.y, troops, undefined, 10)).view);
}

/** Moves the clock and settles what is due. */
function to(w: World, time: number): void {
  w.clock.now = Math.max(w.clock.now, time);
  w.game.processDue();
}

const reportsOf = <K extends Report['kind']>(game: Game, player: number, kind: K): Extract<Report, { kind: K }>[] =>
  game.reports(player).map((r) => r.report).filter((r): r is Extract<Report, { kind: K }> => r.kind === kind);

test('a rally is called on an enemy castle from the embassy, by a member of an alliance, with one of the given waits', () => {
  const w = world();
  const { game, store, clock, at } = w;
  const { x, y } = at[TARGET]!;
  const army = { inf1: 5 };
  assert.deepEqual(game.callRally(1, x, y, army, undefined, 7), { ok: false, reason: 'bad_wait' });
  assert.deepEqual(game.callRally(1, x, y, army, undefined, '10'), { ok: false, reason: 'bad_wait' });
  assert.deepEqual(game.callRally(1, x, y, army, undefined, undefined), { ok: false, reason: 'bad_wait' });
  assert.deepEqual(game.callRally(1, 0, 0, army, undefined, 10), { ok: false, reason: 'not_a_castle' });
  assert.deepEqual(game.callRally(1, at[1]!.x, at[1]!.y, army, undefined, 10), { ok: false, reason: 'own_castle' });
  assert.deepEqual(game.callRally(1, at[2]!.x, at[2]!.y, army, undefined, 10), { ok: false, reason: 'ally' });
  assert.deepEqual(game.callRally(OUTSIDER, x, y, army, undefined, 10), { ok: false, reason: 'not_in_alliance' });
  assert.deepEqual(game.callRally(1, x, y, { inf1: -1 }, undefined, 10), { ok: false, reason: 'bad_army' });
  assert.deepEqual(game.callRally(1, x, y, {}, undefined, 10), { ok: false, reason: 'no_troops' });
  assert.deepEqual(game.callRally(1, x, y, { inf1: 10, arc1: 4 }, undefined, 10).ok, true, 'the embassy of level 3 gathers 50');
  // Without an embassy there is no rally; a small one limits the caller's own army as well.
  equip(store, clock, 2, { buildings: { castle: 6 }, troops: { inf1: 10 } });
  assert.deepEqual(game.callRally(2, x, y, army, undefined, 10), { ok: false, reason: 'no_embassy' });
  equip(store, clock, 2, { buildings: { castle: 6, embassy: 1 }, troops: { inf1: 20 } });
  const small = balance.alliance.rallyCapacityByEmbassyLevel[0]!;
  assert.deepEqual(game.callRally(2, x, y, { inf1: small + 1 }, undefined, 10), { ok: false, reason: 'march_size' });
  // A shielded castle and one looted not long ago are refused, as for an attack.
  equip(store, clock, 3, { raided: { [`${x}:${y}`]: clock.now + 60_000 } });
  assert.deepEqual(game.callRally(3, x, y, army, undefined, 10), { ok: false, reason: 'cooldown' });
  equip(store, clock, TARGET, { shieldUntil: clock.now + 3_600_000 });
  assert.deepEqual(game.callRally(2, x, y, army, undefined, 10), { ok: false, reason: 'shielded' });
  store.close();
});

test('the caller waits at home: soldiers out of the castle, the march slot taken, no alarm yet, the allies see it and nobody else', () => {
  const w = world();
  const { game, store, clock, at } = w;
  const rally = call(w);
  const view = game.getCity(1);
  assert.deepEqual(view.city.troops, { inf1: 5, arc1: 4 });
  assert.deepEqual([rally.state, rally.departAt, rally.nextEventAt, rally.targetName], ['waiting', clock.now + 10 * 60_000, clock.now + 10 * 60_000, 'Глеб']);
  assert.equal(store.countMarches(1, 'army'), 1);
  assert.deepEqual(game.getCity(TARGET).incoming, [], 'the target learns of a rally when it sets out');
  assert.equal(game.mapMarches(OUTSIDER, 0, 0, 999, 999).length, 0, 'a waiting rally is not on the road');

  const seen = game.rallies(2);
  assert.equal(seen.rallies.length, 1);
  assert.deepEqual(
    { ...seen.rallies[0]!, members: undefined },
    {
      id: rally.id,
      leaderName: 'Анна',
      fromX: at[1]!.x,
      fromY: at[1]!.y,
      x: at[TARGET]!.x,
      y: at[TARGET]!.y,
      targetName: 'Глеб',
      targetLevel: 6,
      state: 'waiting',
      departAt: rally.departAt,
      arriveAt: rally.arriveAt,
      soldiers: 5,
      capacity: balance.alliance.rallyCapacityByEmbassyLevel[2],
      members: undefined,
      mine: false,
      joined: false,
    },
  );
  assert.deepEqual(seen.rallies[0]!.members, [{ name: 'Анна', soldiers: 5, arrived: true, me: false }]);
  assert.equal(game.rallies(1).rallies[0]!.mine, true);
  assert.deepEqual(game.rallies(OUTSIDER).rallies, [], 'a stranger sees nothing');
  assert.deepEqual(game.rallies(TARGET).rallies, []);
  // The allies who could join see a mark; the caller does not.
  assert.equal(game.getCity(2).alliance!.rallies, 1);
  assert.equal(game.getCity(1).alliance!.rallies, undefined);
  // No account ids anywhere.
  assert.equal(JSON.stringify(seen).includes('playerId'), false);
  assert.equal(JSON.stringify(game.getCity(2)).includes('playerId'), false);
  store.close();
});

test('joining: allies only, once, in time, as far as the embassy allows; the army waits in the caller\'s castle', () => {
  const w = world();
  const { game, store, clock, at } = w;
  const rally = call(w, { inf1: 10, arc1: 4 });
  assert.deepEqual(game.joinRally(OUTSIDER, rally.id, { inf1: 1 }), { ok: false, reason: 'no_rally' });
  assert.deepEqual(game.joinRally(2, rally.id + 1000, { inf1: 1 }), { ok: false, reason: 'no_rally' });
  assert.deepEqual(game.joinRally(2, Number.NaN, { inf1: 1 }), { ok: false, reason: 'no_rally' });
  assert.deepEqual(game.joinRally(1, rally.id, { inf1: 1 }), { ok: false, reason: 'own_rally' });
  assert.deepEqual(game.joinRally(2, rally.id, 'all'), { ok: false, reason: 'bad_army' });
  assert.deepEqual(game.joinRally(2, rally.id, { inf1: 0 }), { ok: false, reason: 'no_troops' });
  // Room is counted with the armies on the road: 14 of 50 are there.
  const room = balance.alliance.rallyCapacityByEmbassyLevel[2]! - 14;
  ok(game.joinRally(2, rally.id, { inf1: 10, arc1: 4 }));
  assert.deepEqual(game.joinRally(2, rally.id, { inf1: 1 }), { ok: false, reason: 'already_joined' });
  equip(store, clock, 3, { troops: { inf1: 40 } });
  assert.deepEqual(game.joinRally(3, rally.id, { inf1: room - 14 + 1 }), { ok: false, reason: 'rally_full' });
  // One who looted the target not long ago cannot join a raid on it.
  equip(store, clock, 3, { raided: { [`${at[TARGET]!.x}:${at[TARGET]!.y}`]: clock.now + 3_600_000 } });
  assert.deepEqual(game.joinRally(3, rally.id, { inf1: 1 }), { ok: false, reason: 'cooldown' });
  equip(store, clock, 3, { raided: {} });
  // An army that would come at the moment the rally sets out or later is refused.
  clock.now = rally.departAt - 1000;
  assert.deepEqual(game.joinRally(3, rally.id, { inf1: 1 }), { ok: false, reason: 'too_late' });
  store.close();
});

test('a rally sets out on time, fights as one army, and shares survivors, wounded and loot without losing or making anything', () => {
  const w = world();
  const { game, store, at, sent } = w;
  equip(store, w.clock, TARGET, {
    buildings: { castle: 6, wall: 1, hospital: 1, watchtower: 1 },
    troops: { inf1: 3 },
    resources: { food: 20_000, wood: 20_000, stone: 5_000, gold: 0 },
  });
  const rally = call(w, { inf1: 6, arc1: 3 });
  const joined2 = rallyOf(ok(game.joinRally(2, rally.id, { inf1: 8, arc1: 2 })).view);
  const joined3 = rallyOf(ok(game.joinRally(3, rally.id, { arc1: 4 })).view);
  assert.deepEqual([joined2.state, joined2.rallyLeader, joined2.targetName, joined2.rallyX], ['going', 'Анна', 'Глеб', at[TARGET]!.x]);
  assert.deepEqual(game.getCity(1).incoming, [], 'allies on their way to the caller are no attack on him');

  to(w, Math.max(joined2.arriveAt, joined3.arriveAt));
  assert.deepEqual(game.getCity(2).marches.map((m) => [m.state, m.nextEventAt]), [['stationed', NEVER]]);
  assert.deepEqual(game.rallies(3).rallies[0]!.members.map((m) => [m.name, m.soldiers, m.arrived, m.me]), [
    ['Анна', 9, true, false],
    ['Борис', 10, true, false],
    ['Вера', 4, true, true],
  ]);
  assert.equal(game.getCity(3).alliance!.rallies, undefined, 'nothing more to join');

  sent.length = 0;
  to(w, rally.departAt);
  const marching = rallyOf(game.getCity(1));
  assert.equal(marching.state, 'going');
  assert.ok(marching.arriveAt > rally.departAt);
  const riding = rallyOf(game.getCity(2));
  assert.deepEqual(
    [riding.state, riding.fromX, riding.fromY, riding.toX, riding.toY, riding.arriveAt, riding.nextEventAt],
    ['going', at[1]!.x, at[1]!.y, at[TARGET]!.x, at[TARGET]!.y, marching.arriveAt, NEVER],
  );
  // The target hears of one army: the rally, with all its soldiers (he has a watchtower).
  const alarm = game.getCity(TARGET).incoming;
  assert.deepEqual(alarm.map((a) => [a.kind, a.attackerName, a.soldiers, a.rally, a.arriveAt]), [['attack', 'Анна', 23, true, marching.arriveAt]]);
  assert.ok(sent.some((s) => s.to === TARGET && s.event.kind === 'incoming' && s.event.rally === true));
  // On the map the rally is one march; the allies ride along unseen.
  const seen = game.mapMarches(OUTSIDER, 0, 0, 999, 999);
  assert.deepEqual(seen.map((m) => m.kind), ['rally']);
  // Nobody turns back on the way to the battle.
  assert.deepEqual(game.recallMarch(1, marching.id), { ok: false, reason: 'rally_marching' });
  assert.deepEqual(game.recallMarch(2, riding.id), { ok: false, reason: 'rally_marching' });

  const before = (id: number): CityState => store.getCity(id)!.city;
  const defenderBefore = before(TARGET);
  const woundedBefore = [1, 2, 3].map((id) => armySize(before(id).wounded));
  to(w, marching.arriveAt);
  const brought = [{ inf1: 6, arc1: 3 }, { inf1: 8, arc1: 2 }, { arc1: 4 }];
  const reports = [1, 2, 3].map((id) => reportsOf(game, id, 'attack')[0]!);
  assert.equal(reports[0]!.outcome, 'won');
  for (const report of reports) assert.deepEqual(report.rally, { leaderName: 'Анна', members: 3, soldiers: 23 });
  // Every soldier is somewhere: on the way home or lost; the lost of each add up to the battle's.
  const marches = [1, 2, 3].map((id) => game.getCity(id).marches.find((m) => m.kind === 'rally'));
  for (const troop of ['inf1', 'arc1'] as const) {
    let lostAll = 0;
    brought.forEach((army, i) => {
      const left = troopCount(marches[i]?.troops ?? {}, troop);
      const lost = troopCount(reports[i]!.lost, troop);
      assert.equal(left + lost, troopCount(army, troop), `player ${i + 1}, ${troop}`);
      lostAll += lost;
    });
    const fought = reports[0]!.battle!.attacker.filter((g) => g.key === troop);
    assert.equal(lostAll, fought.reduce((sum, g) => sum + g.before - g.after, 0));
  }
  // The wounded went to each one's own hospital.
  [1, 2, 3].forEach((id, i) => assert.equal(armySize(before(id).wounded) - woundedBefore[i]!, armySize(reports[i]!.wounded)));
  // The loot is shared: what left the defender's stores is exactly what the three carry.
  const taken = reportsOf(game, TARGET, 'defense')[0]!;
  assert.deepEqual(taken.rally, { members: 3 });
  assert.equal(taken.attackerName, 'Анна');
  for (const res of RESOURCE_IDS) {
    const carried = marches.reduce((sum, m) => sum + (m?.loot?.[res] ?? 0), 0);
    const shares = reports.reduce((sum, r) => sum + (r.loot[res] ?? 0), 0);
    assert.equal(carried, taken.loot[res] ?? 0, res);
    assert.equal(shares, taken.loot[res] ?? 0, res);
    assert.equal(Math.floor(defenderBefore.resources[res]) - Math.floor(before(TARGET).resources[res]) >= (taken.loot[res] ?? 0), true, res);
  }
  // Every army walks to its own castle.
  marches.forEach((m, i) => {
    assert.ok(m, `player ${i + 1} has survivors`);
    assert.deepEqual([m.state, m.fromX, m.fromY], ['returning', at[i + 1]!.x, at[i + 1]!.y]);
  });
  // Each of them looted the castle and is held back from it for a while.
  for (const id of [1, 2, 3]) assert.ok(Object.keys(before(id).raided ?? {}).length === 1, `player ${id} has a cooldown`);

  const homeAt = Math.max(...marches.map((m) => m!.returnAt!));
  const troopsBefore = [1, 2, 3].map((id) => armySize(before(id).troops));
  const lootBefore = [1, 2, 3].map((id) => before(id).resources.food);
  to(w, homeAt);
  [1, 2, 3].forEach((id, i) => {
    assert.equal(game.getCity(id).marches.length, 0);
    assert.equal(armySize(before(id).troops) - troopsBefore[i]!, armySize(marches[i]!.troops ?? {}));
    assert.ok(before(id).resources.food - lootBefore[i]! >= (marches[i]!.loot?.food ?? 0));
  });
  assert.deepEqual(game.rallies(2).rallies, []);
  store.close();
});

test('the caller calls the rally off before it sets out: everybody goes home and is told', () => {
  const w = world();
  const { game, store, sent } = w;
  const rally = call(w);
  const joined = rallyOf(ok(game.joinRally(2, rally.id, { inf1: 3 })).view);
  to(w, joined.arriveAt);
  sent.length = 0;
  const after = ok(game.recallMarch(1, rally.id)).view;
  assert.deepEqual(after.marches, []);
  assert.deepEqual(after.city.troops, { inf1: 10, arc1: 4 }, 'the caller\'s army never left');
  const back = rallyOf(game.getCity(2));
  assert.equal(back.state, 'returning');
  assert.deepEqual(sent.map((s) => [s.to, s.event.kind, 'reason' in s.event ? s.event.reason : '']), [[2, 'rally_off', 'cancelled']]);
  to(w, back.returnAt!);
  assert.deepEqual(game.getCity(2).city.troops, { inf1: 10, arc1: 4 });
  assert.equal(store.countMarches(1, 'army') + store.countMarches(2, 'army'), 0);
  assert.deepEqual(game.recallMarch(1, rally.id), { ok: false, reason: 'no_such_march' });
  store.close();
});

test('an ally takes his army back before the rally sets out, on the road or from the caller\'s castle', () => {
  const w = world();
  const { game, store } = w;
  const rally = call(w);
  const going = rallyOf(ok(game.joinRally(2, rally.id, { inf1: 3 })).view);
  const turned = rallyOf(ok(game.recallMarch(2, going.id)).view);
  assert.equal(turned.state, 'returning');
  const waiting = rallyOf(ok(game.joinRally(3, rally.id, { inf1: 3 })).view);
  to(w, waiting.arriveAt);
  assert.equal(rallyOf(ok(game.recallMarch(3, waiting.id)).view).state, 'returning');
  assert.deepEqual(game.rallies(1).rallies[0]!.members.map((m) => m.name), ['Анна']);
  // The rally goes on alone.
  to(w, rally.departAt);
  assert.equal(rallyOf(game.getCity(1)).state, 'going');
  store.close();
});

test('a shield or an alliance at the time of setting out call the rally off', () => {
  for (const change of ['shielded', 'allied'] as const) {
    const w = world();
    const { game, store, clock, sent } = w;
    const rally = call(w, { inf1: 5 });
    const joined = rallyOf(ok(game.joinRally(2, rally.id, { inf1: 3 })).view);
    to(w, joined.arriveAt);
    if (change === 'shielded') equip(store, clock, TARGET, { shieldUntil: rally.departAt + 3_600_000 });
    if (change === 'allied') ok(game.alliance.join(TARGET, game.getCity(1).alliance!.id));
    sent.length = 0;
    to(w, rally.departAt);
    assert.deepEqual(game.getCity(1).marches, [], change);
    assert.deepEqual(game.getCity(1).city.troops, { inf1: 10, arc1: 4 }, change);
    assert.equal(rallyOf(game.getCity(2)).state, 'returning', change);
    const told = sent.filter((s) => s.event.kind === 'rally_off').map((s) => [s.to, 'reason' in s.event ? s.event.reason : '']);
    assert.deepEqual(told, [[2, change], [1, change]], change);
    assert.deepEqual(game.getCity(TARGET).incoming, []);
    store.close();
  }
});

test('one who looted the target meanwhile does not ride with the rally; the caller who did calls it off', () => {
  const w = world();
  const { game, store, clock, at, sent } = w;
  const key = `${at[TARGET]!.x}:${at[TARGET]!.y}`;
  const rally = call(w);
  const joined = rallyOf(ok(game.joinRally(2, rally.id, { inf1: 3 })).view);
  ok(game.joinRally(3, rally.id, { inf1: 3 }));
  to(w, joined.arriveAt + 60_000);
  // Player 2 raided the castle on his own in the meantime.
  equip(store, clock, 2, { raided: { [key]: rally.departAt + 3_600_000 } });
  sent.length = 0;
  to(w, rally.departAt);
  assert.equal(rallyOf(game.getCity(2)).state, 'returning');
  assert.equal(rallyOf(game.getCity(3)).nextEventAt, NEVER, 'the others ride on');
  assert.deepEqual(sent.filter((s) => s.event.kind === 'rally_off').map((s) => [s.to, 'reason' in s.event ? s.event.reason : '']), [[2, 'own_cooldown']]);
  store.close();

  const v = world();
  const second = call(v);
  equip(v.store, v.clock, 1, { raided: { [key]: second.departAt + 3_600_000 } });
  to(v, second.departAt);
  assert.deepEqual(v.game.getCity(1).marches, []);
  assert.ok(v.sent.some((s) => s.to === 1 && s.event.kind === 'rally_off' && s.event.mine && s.event.reason === 'cooldown'));
  v.store.close();
});

test('leaving the alliance: the rally one called is off, from another\'s one goes home', () => {
  const w = world();
  const { game, store } = w;
  const rally = call(w);
  const joined = rallyOf(ok(game.joinRally(2, rally.id, { inf1: 3 })).view);
  ok(game.joinRally(3, rally.id, { inf1: 3 }));
  to(w, joined.arriveAt);
  ok(game.alliance.leave(3));
  assert.equal(rallyOf(game.getCity(3)).state, 'returning');
  assert.deepEqual(game.rallies(1).rallies[0]!.members.map((m) => m.name), ['Анна', 'Борис']);
  // The caller hands the alliance over and leaves: his rally is off.
  ok(game.alliance.transfer(1, w.at[2]!.x, w.at[2]!.y));
  ok(game.alliance.leave(1));
  assert.deepEqual(game.getCity(1).marches, []);
  assert.deepEqual(game.getCity(1).city.troops, { inf1: 10, arc1: 4 });
  assert.equal(rallyOf(game.getCity(2)).state, 'returning');
  store.close();
});

test('a rally that meets a stronger garrison: the dead stay dead, the caller\'s hero comes home alone if all fell', () => {
  const w = world();
  const { game, store, clock } = w;
  equip(store, clock, TARGET, { buildings: { castle: 6, wall: 6, hospital: 1 }, troops: { inf1: 200 } });
  const rally = call(w, { arc1: 1 });
  const joined = rallyOf(ok(game.joinRally(2, rally.id, { arc1: 1 })).view);
  to(w, joined.arriveAt);
  to(w, rally.departAt);
  to(w, rallyOf(game.getCity(1)).arriveAt);
  for (const id of [1, 2]) {
    const report = reportsOf(game, id, 'attack')[0]!;
    assert.equal(report.outcome, 'lost');
    assert.deepEqual(report.loot, {});
    assert.equal(armySize(report.lost), 1);
    assert.deepEqual(game.getCity(id).marches, []);
    assert.equal(store.countMarches(id, 'army'), 0);
  }
  assert.deepEqual(reportsOf(game, TARGET, 'defense')[0]!.outcome, 'held');
  store.close();
});

test('an ally who comes over to the target\'s alliance on the way, or loots it meanwhile, turns back at the gate', () => {
  const w = world();
  const { game, store, clock, at } = w;
  equip(store, clock, TARGET, { troops: {}, resources: { food: 20_000, wood: 20_000, stone: 0, gold: 0 } });
  const theirs = ok(game.alliance.create(TARGET, 'Чужие', 'ЧЖ', true)).view.alliance!.id;
  const rally = call(w, { inf1: 5 });
  const joined2 = rallyOf(ok(game.joinRally(2, rally.id, { inf1: 3 })).view);
  ok(game.joinRally(3, rally.id, { inf1: 3 }));
  to(w, joined2.arriveAt + 60_000);
  to(w, rally.departAt);
  // On the way player 2 goes over to the target, and player 3 loots it with another army.
  clock.now += 1000;
  ok(game.alliance.leave(2));
  ok(game.alliance.join(2, theirs));
  equip(store, clock, 3, { raided: { [`${at[TARGET]!.x}:${at[TARGET]!.y}`]: clock.now + 3_600_000 } });
  to(w, rallyOf(game.getCity(1)).arriveAt);
  assert.deepEqual([reportsOf(game, 2, 'attack')[0]!.outcome, reportsOf(game, 3, 'attack')[0]!.outcome], ['allied', 'cooldown']);
  for (const id of [2, 3]) {
    const back = rallyOf(game.getCity(id));
    assert.deepEqual([back.state, back.troops, back.loot], ['returning', { inf1: 3 }, null]);
  }
  const caller = reportsOf(game, 1, 'attack')[0]!;
  assert.equal(caller.outcome, 'won');
  assert.equal(caller.rally!.members, 1, 'only the caller fought');
  assert.equal(reportsOf(game, TARGET, 'defense')[0]!.rally!.members, 1);
  store.close();
});

test('the caller\'s army waiting at home defends his castle; if it falls, the rally is off', () => {
  const w = world();
  const { game, store, clock, at, sent } = w;
  // The caller sends his whole army into the rally: it still stands in his castle and fights there.
  const rally = call(w, { inf1: 10, arc1: 4 });
  const joined = rallyOf(ok(game.joinRally(2, rally.id, { inf1: 3 })).view);
  to(w, joined.arriveAt);
  equip(store, clock, OUTSIDER, { troops: { inf1: 200 } });
  const attack = ok(game.sendAttack(OUTSIDER, at[1]!.x, at[1]!.y, { inf1: 23 })).view.marches.find((m) => m.kind === 'attack')!;
  sent.length = 0;
  to(w, attack.arriveAt);
  const defense = reportsOf(game, 1, 'defense')[0]!;
  assert.equal(defense.battle.defender.reduce((sum, g) => sum + g.before, 0), 17, 'the waiting army and the ally who came to it fought');
  assert.equal(defense.allies?.soldiers, 3, 'the caller\'s own army is not counted as allies; the ally\'s is (Р-166)');
  const left = game.getCity(1).marches.find((m) => m.kind === 'rally');
  const lost = armySize(defense.lost);
  assert.equal((left ? armySize(left.troops ?? {}) : 0) + lost, 14, 'every soldier is either still waiting or among the lost');
  if (!left) {
    // The ally who fought with him walks home, or fell with the last of his soldiers and has heard of it.
    const ally = game.getCity(2).marches.find((m) => m.kind === 'rally');
    assert.ok(!ally || ally.state === 'returning');
    if (ally) assert.ok(sent.some((s) => s.to === 2 && s.event.kind === 'rally_off' && s.event.reason === 'fallen'));
    else assert.ok(sent.some((s) => s.to === 2 && s.event.kind === 'guard_fought' && s.event.left === 0));
  }
  store.close();
});

test('the allies waiting in the caller\'s castle for his rally defend it with him (Р-166)', () => {
  const w = world();
  const { game, store, clock, at, sent } = w;
  // The caller keeps 5 infantry and 4 archers at home; 5 more wait for the rally; an ally brings 3.
  const rally = call(w, { inf1: 5 });
  const joined = rallyOf(ok(game.joinRally(2, rally.id, { inf1: 3 })).view);
  to(w, joined.arriveAt);
  assert.equal(game.getCity(2).marches.find((m) => m.kind === 'rally')?.state, 'stationed');
  equip(store, clock, OUTSIDER, { troops: { inf1: 200 } });
  const attack = ok(game.sendAttack(OUTSIDER, at[1]!.x, at[1]!.y, { inf1: 23 })).view.marches.find((m) => m.kind === 'attack')!;
  sent.length = 0;
  to(w, attack.arriveAt);
  const defense = reportsOf(game, 1, 'defense')[0]!;
  assert.equal(defense.battle.defender.reduce((sum, g) => sum + g.before, 0), 17, 'the garrison, the waiting army and the ally fought');
  assert.equal(defense.allies?.soldiers, 3, 'the ally is counted among the allies');
  const guard = reportsOf(game, 2, 'reinforce')[0]!;
  assert.deepEqual([guard.hostName, guard.attackerName, armySize(guard.troops)], [NAMES[0], NAMES[OUTSIDER - 1], 3]);
  const member = game.getCity(2).marches.find((m) => m.kind === 'rally');
  assert.equal((member ? armySize(member.troops ?? {}) : 0) + armySize(guard.lost), 3, 'every soldier of the ally is either still waiting or among the lost');
  if (member) assert.equal(member.state, 'stationed', 'who lives keeps waiting for the rally');
  assert.ok(sent.some((s) => s.to === 2 && s.event.kind === 'guard_fought'));
  store.close();
});

test('while a rally gathers, strangers see the allies walking to it as reinforcements; a solo army that comes after a raid turns back', () => {
  const w = world();
  const { game, store } = w;
  const rally = call(w);
  ok(game.joinRally(2, rally.id, { inf1: 3 }));
  assert.deepEqual(game.mapMarches(TARGET, 0, 0, 999, 999).map((m) => m.kind), ['reinforce']);
  assert.deepEqual(game.mapMarches(OUTSIDER, 0, 0, 999, 999).map((m) => m.kind), ['reinforce']);
  store.close();

  const v = world();
  const attack = ok(v.game.sendAttack(3, v.at[TARGET]!.x, v.at[TARGET]!.y, { inf1: 1 })).view.marches.find((m) => m.kind === 'attack')!;
  equip(v.store, v.clock, 3, { raided: { [`${v.at[TARGET]!.x}:${v.at[TARGET]!.y}`]: attack.arriveAt + 3_600_000 } });
  to(v, attack.arriveAt);
  assert.equal(reportsOf(v.game, 3, 'attack')[0]!.outcome, 'cooldown');
  assert.equal(reportsOf(v.game, TARGET, 'defense').length, 0);
  v.store.close();
});
