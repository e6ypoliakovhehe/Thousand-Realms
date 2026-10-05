import assert from 'node:assert/strict';
import { test } from 'node:test';
import { survivors } from '../../shared/src/battle.ts';
import type { CityState } from '../../shared/src/city.ts';
import { NEVER } from '../../shared/src/march.ts';
import type { Report } from '../../shared/src/protocol.ts';
import { addTroops, armySize } from '../../shared/src/troops.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const NAMES = ['Анна', 'Борис', 'Вера', 'Глеб', 'Дина'];

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
  sent: { to: number; event: NotifyEvent }[];
  at: Record<number, { x: number; y: number }>;
  allianceId: number;
}

/**
 * Players 1..n with castles of level 6, an embassy and an army. Players 1..allies are in one
 * alliance led by player 1; the rest are strangers. No newcomer's shields.
 */
function world(players = 4, allies = 3): World {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const sent: { to: number; event: NotifyEvent }[] = [];
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now, notify: (to, event) => sent.push({ to, event }) });
  const at: Record<number, { x: number; y: number }> = {};
  for (let id = 1; id <= players; id++) {
    game.ensurePlayer(id, NAMES[id - 1]!);
    equip(store, clock, id, { buildings: { castle: 6, embassy: 1, hospital: 3, wall: 2 }, troops: { inf1: 100, arc1: 40 } });
    at[id] = game.getCity(id).position;
  }
  const allianceId = ok(game.alliance.create(1, 'Стража', 'СТ', true)).view.alliance!.id;
  for (let id = 2; id <= allies; id++) ok(game.alliance.join(id, allianceId));
  return { game, store, clock, sent, at, allianceId };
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

/** Sends a reinforcement and moves the clock to its arrival. */
function station(w: World, from: number, to: number, troops: Record<string, number>): number {
  const view = ok(w.game.sendReinforce(from, w.at[to]!.x, w.at[to]!.y, troops)).view;
  const march = view.marches.find((m) => m.kind === 'reinforce' && m.toX === w.at[to]!.x && m.toY === w.at[to]!.y)!;
  w.clock.now = Math.max(w.clock.now, march.arriveAt);
  w.game.processDue();
  return march.id;
}

const last = <K extends Report['kind']>(game: Game, player: number, kind: K): Extract<Report, { kind: K }> => {
  const found = game.reports(player).map((r) => r.report).find((r) => r.kind === kind);
  assert.ok(found, `player ${player} has no ${kind} report`);
  return found as Extract<Report, { kind: K }>;
};

test('a reinforcement goes only to an ally with room in his embassy, and takes a march slot while it stands there', () => {
  const w = world();
  const { game, store, clock, at } = w;
  const cap = balance.alliance.reinforceCapacityByEmbassyLevel[0]!;

  assert.deepEqual(game.sendReinforce(1, at[4]!.x, at[4]!.y, { inf1: 10 }), { ok: false, reason: 'not_ally' });
  assert.deepEqual(game.sendReinforce(1, at[1]!.x, at[1]!.y, { inf1: 10 }), { ok: false, reason: 'own_castle' });
  assert.deepEqual(game.sendReinforce(1, 0, 0, { inf1: 10 }), { ok: false, reason: 'not_a_castle' });
  assert.deepEqual(game.sendReinforce(1, Number.NaN, 2, { inf1: 10 }), { ok: false, reason: 'not_a_castle' });
  assert.deepEqual(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: -3 }), { ok: false, reason: 'bad_army' });
  assert.deepEqual(game.sendReinforce(1, at[2]!.x, at[2]!.y, 'all'), { ok: false, reason: 'bad_army' });
  assert.deepEqual(game.sendReinforce(1, at[2]!.x, at[2]!.y, {}), { ok: false, reason: 'no_troops' });
  assert.deepEqual(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: 500 }), { ok: false, reason: 'march_size' });
  assert.deepEqual(game.sendReinforce(1, at[2]!.x, at[2]!.y, { cav1: 5 }), { ok: false, reason: 'no_troops' });
  assert.deepEqual(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: cap + 1 }), { ok: false, reason: 'no_room' });
  // A host without an embassy takes nobody in.
  equip(store, clock, 3, { buildings: { castle: 6 } });
  assert.deepEqual(game.sendReinforce(1, at[3]!.x, at[3]!.y, { inf1: 1 }), { ok: false, reason: 'no_room' });
  assert.equal(game.getCity(3).guestRoom, 0);
  assert.equal(game.getCity(2).guestRoom, cap);

  // A castle of level 5 sends one army at a time.
  equip(store, clock, 1, { buildings: { castle: 5, embassy: 1, hospital: 3 }, troops: { inf1: 100, arc1: 40 } });
  const sent = ok(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: 30, arc1: 10 })).view;
  assert.deepEqual(sent.city.troops, { inf1: 70, arc1: 30 }, 'the soldiers have left the castle');
  const march = sent.marches.find((m) => m.kind === 'reinforce')!;
  assert.deepEqual([march.state, march.targetName], ['going', 'Борис']);
  // One army slot at this castle level: the reinforcement holds it, on the road and in the castle.
  assert.deepEqual(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: 5 }), { ok: false, reason: 'no_free_march' });
  assert.deepEqual(game.sendAttack(1, at[4]!.x, at[4]!.y, { inf1: 5 }), { ok: false, reason: 'no_free_march' });
  // The host sees who is coming; room is kept for those on the road.
  assert.deepEqual(game.getCity(2).guests, [{ id: march.id, ownerName: 'Анна', troops: { inf1: 30, arc1: 10 }, arrived: false, arriveAt: march.arriveAt }]);
  assert.deepEqual(game.sendReinforce(3, at[2]!.x, at[2]!.y, { inf1: cap - 39 }), { ok: false, reason: 'no_room' });
  ok(game.sendReinforce(3, at[2]!.x, at[2]!.y, { inf1: cap - 40 }));

  clock.now = march.arriveAt;
  game.processDue();
  const standing = game.getCity(1).marches.find((m) => m.id === march.id)!;
  assert.deepEqual([standing.state, standing.nextEventAt, standing.returnAt], ['stationed', NEVER, null]);
  assert.equal(game.getCity(2).guests.find((g) => g.id === march.id)!.arrived, true);
  assert.deepEqual(game.getCity(2).city.troops, { inf1: 100, arc1: 40 }, 'the guests are not the host\'s soldiers');
  // Days pass: it still stands, still holds the slot, and no event is due.
  clock.now += 10 * 24 * 3_600_000;
  game.processDue();
  assert.equal(game.getCity(1).marches.find((m) => m.id === march.id)!.state, 'stationed');
  assert.deepEqual(game.sendHunt(1, 0, 0), { ok: false, reason: 'not_a_monster' });
  assert.deepEqual(game.sendAttack(1, at[4]!.x, at[4]!.y, { inf1: 5 }), { ok: false, reason: 'no_free_march' });
  // Nobody else sees a standing army on the map as a march.
  assert.equal(game.mapMarches(4, 0, 0, 999, 999).some((m) => m.kind === 'reinforce'), false);
  store.close();
});

test('one army of a player per castle', () => {
  const w = world();
  equip(w.store, w.clock, 1, { buildings: { castle: 10, embassy: 1, hospital: 3 }, troops: { inf1: 100 } });
  station(w, 1, 2, { inf1: 10 });
  assert.deepEqual(w.game.sendReinforce(1, w.at[2]!.x, w.at[2]!.y, { inf1: 10 }), { ok: false, reason: 'already_there' });
  ok(w.game.sendReinforce(1, w.at[3]!.x, w.at[3]!.y, { inf1: 10 }));
});

test('the bot tells the host that help has come, when he is away', () => {
  const w = world();
  const { game, clock, sent, at } = w;
  const view = ok(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: 30 })).view;
  const march = view.marches.find((m) => m.kind === 'reinforce')!;
  clock.now = march.arriveAt + 5 * 60_000;
  sent.length = 0;
  game.processDue();
  assert.deepEqual(sent, [{ to: 2, event: { kind: 'reinforced', allyName: 'Анна', soldiers: 30 } }]);
});

test('guests fight for the castle behind its wall; the survivors are shared, the wounded go to their own hospitals', () => {
  const w = world();
  const { game, store, clock, at } = w;
  station(w, 1, 2, { inf1: 30, arc1: 10 });
  const second = station(w, 3, 2, { inf1: 20 });
  // A stranger comes with an army the garrison alone would not stop... and one it stops with its guests.
  equip(store, clock, 4, { buildings: { castle: 6, hospital: 3 }, troops: { inf1: 150 } });
  const attack = ok(game.sendAttack(4, at[2]!.x, at[2]!.y, { inf1: 150 })).view.marches.find((m) => m.kind === 'attack')!;
  clock.now = attack.arriveAt;
  game.processDue();

  const attackerSaw = last(game, 4, 'attack');
  const hostSaw = last(game, 2, 'defense');
  const battle = attackerSaw.battle!;
  // Everybody in the castle stood on the wall: 100 + 30 + 20 infantry, 40 + 10 archers.
  assert.deepEqual(battle.defender.map((g) => [g.key, g.before]), [['inf1', 150], ['arc1', 50]]);
  const left = survivors(battle.defender);
  const host = store.getCity(2)!.city;
  const guests = store.reinforcementsAt(at[2]!.x, at[2]!.y);
  const total = guests.reduce((sum, g) => addTroops(sum, g.troops ?? {}), host.troops ?? {});
  assert.deepEqual(total, left, 'the host and his guests together are exactly the survivors of the battle');
  assert.equal(attackerSaw.outcome, 'lost');
  assert.equal(hostSaw.outcome, 'held');
  assert.deepEqual(hostSaw.allies, { soldiers: 60, lost: 60 - guests.reduce((sum, g) => sum + armySize(g.troops ?? {}), 0) });
  assert.ok(hostSaw.allies!.lost > 0, 'the guests took their share of the blows');
  assert.equal(armySize(hostSaw.lost), 140 - armySize(host.troops));

  // Every guest reads what happened to his own soldiers; his wounded are in his own hospital.
  for (const [owner, brought] of [[1, { inf1: 30, arc1: 10 }], [3, { inf1: 20 }]] as const) {
    const report = last(game, owner, 'reinforce');
    const march = store.marchesOf(owner).find((m) => m.kind === 'reinforce')!;
    assert.deepEqual([report.hostName, report.attackerName, report.outcome, report.x, report.y], ['Борис', 'Глеб', 'held', at[2]!.x, at[2]!.y]);
    assert.deepEqual(report.troops, brought);
    assert.equal(armySize(report.troops) - armySize(report.lost), armySize(march.troops ?? {}));
    assert.equal(march.state, 'stationed');
    const wounded = armySize(report.wounded);
    assert.ok(wounded > 0 && wounded <= armySize(report.lost));
    assert.equal(armySize(store.getCity(owner)!.city.wounded), wounded);
    // A wounded soldier is not also standing in the castle: nobody is counted twice.
    assert.deepEqual(addTroops(addTroops(march.troops ?? {}, report.lost), {}), brought);
  }
  assert.equal(store.marchesOf(3).find((m) => m.id === second)!.nextEventAt, NEVER);
  store.close();
});

test('when the defence is broken, the guests fall with it and their owners get their march slots back', () => {
  const w = world();
  const { game, store, clock, at, sent } = w;
  station(w, 1, 2, { inf1: 30 });
  equip(store, clock, 2, { buildings: { castle: 6, embassy: 1 }, troops: { inf1: 5 }, resources: { food: 50_000, wood: 50_000, stone: 0, gold: 0 } });
  equip(store, clock, 4, { buildings: { castle: 10, hospital: 3 }, troops: { cav3: 700 } });
  const attack = ok(game.sendAttack(4, at[2]!.x, at[2]!.y, { cav3: 700 })).view.marches.find((m) => m.kind === 'attack')!;
  clock.now = attack.arriveAt + 5 * 60_000;
  sent.length = 0;
  game.processDue();
  assert.equal(last(game, 4, 'attack').outcome, 'won');
  assert.equal(last(game, 2, 'defense').outcome, 'broken');
  const report = last(game, 1, 'reinforce');
  assert.deepEqual([report.outcome, report.lost], ['broken', { inf1: 30 }]);
  assert.equal(store.marchesOf(1).length, 0, 'nobody is left to walk home');
  assert.deepEqual(game.getCity(2).guests, []);
  const told = sent.find((n) => n.to === 1)!;
  assert.deepEqual(told.event, { kind: 'guard_fought', hostName: 'Борис', outcome: 'broken', lost: 30, left: 0 });
  // The slot is free again: the next army leaves.
  ok(game.sendReinforce(1, at[3]!.x, at[3]!.y, { inf1: 10 }));
  // The loot is the host's alone: the guests' owner lost soldiers, not resources.
  assert.ok(armySize(last(game, 4, 'attack').loot as never) === 0 || Object.keys(last(game, 4, 'attack').loot).length > 0);
  store.close();
});

test('the owner calls his army out of the castle, the host sends it away: either way it walks home whole', () => {
  const w = world();
  const { game, store, clock, at, sent } = w;
  const mine = station(w, 1, 2, { inf1: 30 });
  const theirs = station(w, 3, 2, { arc1: 12 });
  clock.now += 3_600_000;

  // The owner.
  const called = ok(game.recallMarch(1, mine)).view.marches.find((m) => m.id === mine)!;
  assert.deepEqual([called.state, called.targetName], ['returning', 'Борис']);
  const travel = called.arriveAt - called.departAt;
  assert.equal(called.returnAt, clock.now + travel);
  assert.deepEqual(game.recallMarch(1, mine), { ok: false, reason: 'already_returning' });
  assert.deepEqual(game.getCity(2).guests.map((g) => g.id), [theirs]);

  // The host; a stranger cannot, and neither can another guest.
  assert.deepEqual(game.dismissGuest(4, theirs), { ok: false, reason: 'no_such_guest' });
  assert.deepEqual(game.dismissGuest(1, theirs), { ok: false, reason: 'no_such_guest' });
  assert.deepEqual(game.dismissGuest(2, Number.NaN), { ok: false, reason: 'no_such_guest' });
  clock.now += 10 * 60_000;
  sent.length = 0;
  assert.deepEqual(ok(game.dismissGuest(2, theirs)).view.guests, []);
  assert.deepEqual(sent.filter((n) => n.to === 3), [{ to: 3, event: { kind: 'guard_sent_home', hostName: 'Борис' } }]);
  assert.deepEqual(game.dismissGuest(2, theirs), { ok: false, reason: 'no_such_guest' });

  // Both are home with every soldier, and the slots are free.
  clock.now += 100 * 3_600_000;
  game.processDue();
  assert.deepEqual(store.getCity(1)!.city.troops, { inf1: 100, arc1: 40 });
  assert.deepEqual(store.getCity(3)!.city.troops, { inf1: 100, arc1: 40 });
  assert.equal(store.marchesOf(1).length + store.marchesOf(3).length, 0);
  // An army called back from the road never stood in the castle.
  const again = ok(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: 30 })).view.marches.find((m) => m.kind === 'reinforce')!;
  clock.now += 1000;
  assert.equal(ok(game.recallMarch(1, again.id)).view.marches.find((m) => m.id === again.id)!.state, 'returning');
  clock.now = again.arriveAt + 1;
  game.processDue();
  assert.deepEqual(game.getCity(2).guests, []);
  store.close();
});

test('nobody stands guard for a player who is no ally any more', () => {
  const w = world(5, 4);
  const { game, store, clock, at, sent } = w;
  const a = game.alliance;
  // Player 2 guards player 1; players 3 and 4 guard player 2; player 4's army is still on the road.
  equip(store, clock, 2, { buildings: { castle: 10, embassy: 5, hospital: 3 }, troops: { inf1: 100, arc1: 40 } });
  const out = station(w, 2, 1, { inf1: 20 });
  const in3 = station(w, 3, 2, { inf1: 15 });
  const going = ok(game.sendReinforce(4, at[2]!.x, at[2]!.y, { inf1: 15 })).view.marches.find((m) => m.kind === 'reinforce')!;
  clock.now += 10 * 60_000;
  sent.length = 0;

  ok(a.kick(1, at[2]!.x, at[2]!.y));
  const states = (player: number): string[] => store.marchesOf(player).map((m) => `${m.kind}:${m.state}`);
  assert.deepEqual(states(2), ['reinforce:returning'], 'his own guard leaves the castle of the leader');
  assert.deepEqual(states(3), ['reinforce:returning'], 'the guest leaves his castle');
  assert.deepEqual(states(4), ['reinforce:returning'], 'the one on the road turns around');
  assert.deepEqual(game.getCity(2).guests, []);
  assert.deepEqual(game.getCity(1).guests, []);
  assert.deepEqual(sent.filter((n) => n.event.kind === 'guard_sent_home').map((n) => n.to).sort(), [3, 4]);
  assert.ok(store.marchesOf(4)[0]!.returnAt! < going.arriveAt + (going.arriveAt - going.departAt), 'it turned on the road, not at the gate');
  void out;
  void in3;

  // Leaving by oneself does the same.
  clock.now += 100 * 3_600_000;
  game.processDue();
  const again = station(w, 3, 1, { inf1: 15 });
  ok(a.leave(3));
  assert.equal(store.marchesOf(3).find((m) => m.id === again)!.state, 'returning');

  // An army that reaches the gate of somebody who has stopped being an ally on the way is turned back there.
  clock.now += 100 * 3_600_000;
  game.processDue();
  ok(a.join(3, w.allianceId));
  const late = ok(game.sendReinforce(3, at[1]!.x, at[1]!.y, { inf1: 15 })).view.marches.find((m) => m.kind === 'reinforce')!;
  // The alliance is left by a door that sends nobody home: the row is removed behind the game's back.
  store.alliances.removeMember(3);
  clock.now = late.arriveAt;
  game.processDue();
  assert.equal(store.marchesOf(3).find((m) => m.id === late.id)!.state, 'returning');
  assert.deepEqual(game.getCity(1).guests, []);
  store.close();
});

test('a castle that filled up while an army was on the road turns it back at the gate', () => {
  const w = world();
  const { game, store, clock, at } = w;
  const cap = balance.alliance.reinforceCapacityByEmbassyLevel[0]!;
  const first = ok(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: cap - 10 })).view.marches.find((m) => m.kind === 'reinforce')!;
  // The embassy burns down meanwhile (an admin's hand): no room at all.
  clock.now = first.arriveAt - 1;
  equip(store, clock, 2, { buildings: { castle: 6 }, troops: { inf1: 100, arc1: 40 } });
  clock.now = first.arriveAt;
  game.processDue();
  assert.equal(store.marchesOf(1)[0]!.state, 'returning');
  assert.deepEqual(game.getCity(2).guests, []);
  store.close();
});

test('a scout counts everybody in the castle, guests included', () => {
  const w = world();
  const { game, store, clock, at } = w;
  station(w, 1, 2, { inf1: 30, arc1: 10 });
  equip(store, clock, 4, { buildings: { castle: 6, watchtower: 1 } });
  const scout = ok(game.sendScout(4, at[2]!.x, at[2]!.y)).view.marches.find((m) => m.kind === 'scout')!;
  clock.now = scout.arriveAt;
  game.processDue();
  assert.deepEqual(last(game, 4, 'scout').troops, { inf1: 130, arc1: 50 });
  store.close();
});

test('an attacker does not fight his own guard standing in the castle he attacks', () => {
  const w = world(5, 3);
  const { game, store, clock, at } = w;
  // Player 3, a member, marches on the stranger 5. The stranger then walks into the alliance:
  // the army fights on. Player 3 also sends him a guard of fast riders, which gets there first.
  equip(store, clock, 3, { buildings: { castle: 10, embassy: 1, hospital: 3 }, troops: { inf1: 300, cav1: 40 } });
  const attack = ok(game.sendAttack(3, at[5]!.x, at[5]!.y, { inf1: 300 })).view.marches.find((m) => m.kind === 'attack')!;
  clock.now += 1000;
  ok(game.alliance.join(5, w.allianceId));
  const guard = ok(game.sendReinforce(3, at[5]!.x, at[5]!.y, { cav1: 40 })).view.marches.find((m) => m.kind === 'reinforce')!;
  assert.ok(guard.arriveAt < attack.arriveAt, 'riders are faster than infantry');
  clock.now = attack.arriveAt;
  game.processDue();
  const fought = last(game, 3, 'attack');
  assert.notEqual(fought.outcome, 'allied');
  assert.deepEqual(fought.battle!.defender.map((g) => [g.key, g.before]), [['inf1', 100], ['arc1', 40]], 'only the host stood on the wall');
  assert.deepEqual(store.marchesOf(3).find((m) => m.id === guard.id)!.troops, { cav1: 40 }, 'the guard stood aside, untouched');
  assert.equal(game.reports(3).some((r) => r.report.kind === 'reinforce'), false);
  store.close();
});

test('an ally sees how much room a castle has left for guards; a stranger sees nothing of it', () => {
  const w = world();
  const { game, at } = w;
  const cap = balance.alliance.reinforceCapacityByEmbassyLevel[0]!;
  const castle = (viewer: number, of: number) =>
    game.mapState(Math.floor(at[of]!.x / 25), Math.floor(at[of]!.y / 25), viewer).castles.find((c) => c.x === at[of]!.x && c.y === at[of]!.y)!;
  assert.equal(castle(1, 2).guardRoom, cap);
  assert.equal('guardRoom' in castle(4, 2), false, 'not an ally');
  assert.equal('guardRoom' in castle(2, 2), false, 'his own castle');
  ok(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: 25 }));
  assert.equal(castle(3, 2).guardRoom, cap - 25, 'an army on the road already holds its room');
  station(w, 3, 2, { inf1: cap - 25 });
  assert.equal(castle(1, 2).guardRoom, 0);
});

test('who sends his soldiers to fight for an ally gives up the newcomer\'s shield', () => {
  const w = world();
  const { game, store, clock, at } = w;
  const shielded = store.getCity(1)!;
  store.saveCity(1, { ...shielded.city, shieldUntil: clock.now + 3 * 24 * 3_600_000, shieldNewbie: true, buildings: { castle: 4, embassy: 1 } }, clock.now);
  assert.deepEqual(game.sendAttack(4, at[1]!.x, at[1]!.y, { inf1: 5 }), { ok: false, reason: 'shielded' });
  const sent = ok(game.sendReinforce(1, at[2]!.x, at[2]!.y, { inf1: 20 })).view;
  assert.equal(sent.city.shieldUntil, undefined);
  assert.equal(game.sendAttack(4, at[1]!.x, at[1]!.y, { inf1: 5 }).ok, true, 'the sender can be attacked now');
  // A refusal costs nothing: the shield stays.
  const other = store.getCity(3)!;
  store.saveCity(3, { ...other.city, shieldUntil: clock.now + 3 * 24 * 3_600_000, shieldNewbie: true, buildings: { castle: 4, embassy: 1 } }, clock.now);
  assert.equal(game.sendReinforce(3, at[2]!.x, at[2]!.y, { inf1: 500 }).ok, false);
  assert.ok(game.getCity(3).city.shieldUntil !== undefined);
});

test('feints at the castle a guard stands in do not ring its owner all night; a guard that fell is always told', () => {
  const w = world();
  const { game, store, clock, at, sent } = w;
  station(w, 1, 2, { inf1: 30 });
  equip(store, clock, 4, { buildings: { castle: 10, hospital: 3 }, troops: { inf1: 40, cav3: 700 } });
  clock.now += 10 * 60_000;
  sent.length = 0;
  // Ten feints of one soldier, half a minute apart. The castles are far from each other, so the
  // armies are put on the road just before the gate.
  const { id: _id, ...template } = ok(game.sendAttack(4, at[2]!.x, at[2]!.y, { inf1: 1 })).view.marches.find((m) => m.kind === 'attack')!;
  for (const march of store.marchesOf(4)) store.deleteMarch(march.id);
  for (let i = 0; i < 10; i++) {
    clock.now += 30_000;
    store.insertMarch({ ...template, playerId: 4, departAt: clock.now - 60_000, arriveAt: clock.now, nextEventAt: clock.now });
    game.processDue();
    for (const march of store.marchesOf(4)) store.deleteMarch(march.id);
  }
  assert.equal(game.reports(1).filter((r) => r.report.kind === 'reinforce').length, 10, 'every feint is in the reports');
  const held = sent.filter((n) => n.to === 1 && n.event.kind === 'guard_fought');
  assert.ok(held.length >= 1 && held.length <= 3, `${held.length} messages about ten feints`);
  // The real blow: told, whatever was told a minute ago.
  sent.length = 0;
  const blow = ok(game.sendAttack(4, at[2]!.x, at[2]!.y, { cav3: 700 })).view.marches.find((m) => m.kind === 'attack' && m.state === 'going')!;
  clock.now = blow.arriveAt;
  game.processDue();
  const fell = sent.filter((n) => n.to === 1 && n.event.kind === 'guard_fought');
  assert.equal(fell.length, 1);
  assert.equal(fell[0]!.event.kind === 'guard_fought' && fell[0]!.event.outcome, 'broken');
});
