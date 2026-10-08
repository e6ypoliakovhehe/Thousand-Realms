import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESOURCE_IDS } from '../../shared/src/balance/types.ts';
import type { TroopBag } from '../../shared/src/balance/types.ts';
import { bossOf } from '../../shared/src/boss.ts';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { CHUNK_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, tileLevel, tileObject } from '../../shared/src/map/tiles.ts';
import type { MarchView, Report } from '../../shared/src/protocol.ts';
import { armyMarchSize, armySize, troopCount } from '../../shared/src/troops.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { openStore } from './store/store.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const SEED = 777;
const OUTSIDER = 4;

/** The first boss of level 1 on the map of the test seed. */
const BOSS = ((): { x: number; y: number } => {
  for (let y = 40; y < 200; y++) {
    for (let x = 40; x < 200; x++) {
      const tile = tileAt(SEED, x, y);
      if (tileObject(tile) === OBJECT.boss && tileLevel(tile) === 1) return { x, y };
    }
  }
  throw new Error('no boss of level 1 near the corner');
})();

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
  sent: { to: number; event: NotifyEvent }[];
}

/**
 * Players 1..4 with castles of level 15 near the boss, an embassy, a hospital and a big army.
 * Players 1..3 are one alliance led by player 1; player 4 is in none.
 */
function world(): World {
  const store = openStore(':memory:');
  const clock = { now: 1_000_000 };
  const sent: { to: number; event: NotifyEvent }[] = [];
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, notify: (to, event) => sent.push({ to, event }), battleSeed: () => 5 });
  for (let id = 1; id <= 4; id++) {
    store.createPlayerWithCity(id, `Игрок ${id}`, createCity(balance, clock.now), BOSS.x - 8 + 4 * id, BOSS.y + 10, clock.now);
    equip(store, clock, id, {
      buildings: { castle: 15, embassy: 12, hospital: 5 },
      troops: { inf4: 100, arc4: 100, cav4: 100, inf1: 10 },
    });
  }
  const allianceId = ok(game.alliance.create(1, 'Охотники', 'ОХ', true)).view.alliance!.id;
  for (let id = 2; id <= 3; id++) ok(game.alliance.join(id, allianceId));
  return { game, store, clock, sent };
}

function equip(store: Store, clock: { now: number }, id: number, patch: Partial<CityState>): void {
  const record = store.getCity(id)!;
  store.saveCity(id, { ...record.city, ...patch }, clock.now);
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome as Extract<T, { ok: true }>;
}

const rallyOf = (view: { marches: MarchView[] }): MarchView => view.marches.find((m) => m.kind === 'rally')!;

function to(w: World, time: number): void {
  w.clock.now = Math.max(w.clock.now, time);
  w.game.processDue();
}

const bossReports = (game: Game, player: number): Extract<Report, { kind: 'boss' }>[] =>
  game.reports(player).map((r) => r.report).filter((r): r is Extract<Report, { kind: 'boss' }> => r.kind === 'boss');

/** Soldiers of a player wherever they are: at home, in the hospital, on the road. */
function everySoldier(w: World, id: number): number {
  const view = w.game.getCity(id);
  const wounded = Object.values(view.city.wounded ?? {}).reduce((s, n) => s + (n ?? 0), 0);
  return armySize(view.city.troops) + wounded + view.marches.reduce((s, m) => s + armySize(m.troops ?? {}), 0);
}

const bossOnMap = (w: World) => w.game.mapState(Math.floor(BOSS.x / CHUNK_SIZE), Math.floor(BOSS.y / CHUNK_SIZE), 1).bosses ?? [];

/** Player 1 calls a rally on the boss for 5 minutes; players in `joiners` join with `joinArmy`; the battle is fought. */
function raid(w: World, army: TroopBag, joiners: number[] = [], joinArmy: TroopBag = {}): MarchView {
  const rally = rallyOf(ok(w.game.callRally(1, BOSS.x, BOSS.y, army, undefined, 5)).view);
  for (const id of joiners) ok(w.game.joinRally(id, rally.id, joinArmy));
  to(w, rally.departAt);
  to(w, rallyOf(w.game.getCity(1)).arriveAt);
  return rally;
}

test('a boss is attacked only by a rally of an alliance, called from an embassy, and calling it drops no shield', () => {
  const w = world();
  const { game, store, clock } = w;
  assert.deepEqual(game.sendHunt(1, BOSS.x, BOSS.y, { inf4: 1 }), { ok: false, reason: 'boss_rally_only' });
  assert.deepEqual(game.sendAttack(1, BOSS.x, BOSS.y, { inf4: 1 }), { ok: false, reason: 'not_a_castle' });
  assert.deepEqual(game.callRally(OUTSIDER, BOSS.x, BOSS.y, { inf4: 1 }, undefined, 5), { ok: false, reason: 'not_in_alliance' });
  equip(store, clock, 2, { buildings: { castle: 15 } });
  assert.deepEqual(game.callRally(2, BOSS.x, BOSS.y, { inf4: 1 }, undefined, 5), { ok: false, reason: 'no_embassy' });

  equip(store, clock, 1, { shieldUntil: clock.now + 3_600_000 });
  const rally = rallyOf(ok(game.callRally(1, BOSS.x, BOSS.y, { inf4: 1 }, undefined, 5)).view);
  const boss = bossOf(balance, 1);
  assert.deepEqual([rally.targetName, rally.targetBoss, rally.nodeLevel], [boss.name, true, 1]);
  assert.ok((game.getCity(1).city.shieldUntil ?? 0) > clock.now, 'a hunt for a boss is no war on players');
  const seen = game.rallies(3).rallies[0]!;
  assert.deepEqual([seen.targetName, seen.boss, seen.targetLevel], [boss.name, true, 1]);
  equip(store, clock, 3, { shieldUntil: clock.now + 3_600_000 });
  ok(game.joinRally(3, rally.id, { inf4: 1 }));
  assert.ok((game.getCity(3).city.shieldUntil ?? 0) > clock.now);
  assert.equal(JSON.stringify(game.rallies(3)).includes('playerId'), false);
  store.close();
});

test('a rally too weak for the boss leaves it wounded; the next one meets the wounds; left alone it heals', () => {
  const w = world();
  const { game, store } = w;
  const boss = bossOf(balance, 1);
  const before = [1, 2].map((id) => everySoldier(w, id));
  raid(w, { inf4: 12 }, [2], { inf4: 8 });
  const [report] = bossReports(game, 1);
  assert.ok(report);
  assert.equal(report.outcome, 'lost');
  assert.equal(report.bossBefore, boss.count);
  assert.ok(report.bossAfter > 0 && report.bossAfter < boss.count, `${report.bossAfter} of ${boss.count}`);
  assert.equal(report.trophies, 0);
  assert.deepEqual(report.loot, {});
  assert.equal(game.alliance.view(1).alliance!.trophies, 0);
  // Each member reads his own share of the losses; nobody is lost or made up on the way.
  assert.deepEqual(bossReports(game, 2)[0]!.lost, { inf4: 8 - troopCount(game.getCity(2).marches[0]?.troops ?? {}, 'inf4') });
  assert.deepEqual([1, 2].map((id) => everySoldier(w, id) + armySize(bossReports(game, id)[0]!.lost) - armySize(bossReports(game, id)[0]!.wounded)), before);
  assert.ok(w.sent.some((s) => s.to === 2 && s.event.kind === 'boss' && s.event.outcome === 'lost'), 'the ally away from the game hears of the battle');

  // The map shows the wound; the next rally fights what is left.
  assert.deepEqual(bossOnMap(w), [{ x: BOSS.x, y: BOSS.y, left: report.bossAfter, count: boss.count, backAt: null }]);
  raid(w, { inf1: 1 });
  const second = bossReports(game, 1)[0]!;
  assert.equal(second.bossBefore, report.bossAfter);
  assert.ok(second.bossAfter <= second.bossBefore);

  // Left alone long enough, it is whole again.
  to(w, w.clock.now + balance.bosses.healSec * 1000);
  assert.deepEqual(bossOnMap(w), []);
  store.close();
});

test('the rally that kills the boss shares its loot, gives the trophies to the alliance, and the boss comes back later', () => {
  const w = world();
  const { game, store } = w;
  const boss = bossOf(balance, 1);
  const army = { inf4: 40, arc4: 40, cav4: 40 };
  const sentOut = [1, 2, 3].map((id) => everySoldier(w, id));
  raid(w, army, [2, 3], army);
  const reports = [1, 2, 3].map((id) => bossReports(game, id)[0]!);
  for (const report of reports) {
    assert.equal(report.outcome, 'won');
    assert.equal(report.bossAfter, 0);
    assert.equal(report.trophies, boss.trophies);
    assert.equal(report.rally.members, 3);
    assert.deepEqual(report.items, boss.items);
  }
  // Every member has the boss's items in his inventory at once.
  for (const id of [1, 2, 3]) {
    for (const [item, count] of Object.entries(boss.items ?? {})) assert.equal(store.getCity(id)!.city.items?.[item], count);
  }
  assert.ok(reports[0]!.hero === undefined);
  assert.equal(game.alliance.view(2).alliance!.trophies, boss.trophies);
  assert.equal(game.alliance.view(2).alliance!.points, boss.trophies * balance.alliance.points.perTrophy, 'and points to its treasury (Р-143)');
  // The loot of all three adds up to what the boss gave, as far as the survivors carried it.
  for (const res of RESOURCE_IDS) {
    const total = reports.reduce((sum, report) => sum + (report.loot[res] ?? 0), 0);
    assert.ok(total <= (boss.reward[res] ?? 0));
    if ((boss.reward[res] ?? 0) > 0) assert.ok(total > 0, res);
  }
  // The boss is dead: no rally is called on it until it comes back.
  assert.deepEqual(game.callRally(1, BOSS.x, BOSS.y, army, undefined, 5), { ok: false, reason: 'boss_dead' });
  const dead = bossOnMap(w)[0]!;
  assert.deepEqual([dead.left, dead.backAt], [0, w.clock.now + balance.bosses.respawnSec * 1000]);

  // Everybody walks home with his share; nobody is lost or made up.
  const homes = [1, 2, 3].map((id) => game.getCity(id).marches.find((m) => m.kind === 'rally')!);
  to(w, Math.max(...homes.map((m) => m.returnAt!)));
  [1, 2, 3].forEach((id, i) => {
    const report = reports[i]!;
    assert.equal(everySoldier(w, id) + armySize(report.lost) - armySize(report.wounded), sentOut[i]);
  });
  to(w, dead.backAt!);
  assert.deepEqual(bossOnMap(w), []);
  ok(game.callRally(1, BOSS.x, BOSS.y, { inf4: 1 }, undefined, 5));
  store.close();
});

test('a rally whose boss was killed by others before it set out is off, and its armies come home', () => {
  const w = world();
  const { game, store, clock } = w;
  const waiting = rallyOf(ok(game.callRally(2, BOSS.x, BOSS.y, { inf4: 10 }, undefined, 30)).view);
  ok(game.joinRally(3, waiting.id, { inf4: 5 }));
  // Another rally of the same alliance kills it first.
  const army = { inf4: 40, arc4: 40, cav4: 40 };
  raid(w, army);
  assert.equal(bossReports(game, 1)[0]!.outcome, 'won');
  to(w, waiting.departAt);
  assert.equal(game.getCity(2).marches.some((m) => m.kind === 'rally'), false);
  assert.equal(troopCount(game.getCity(2).city.troops, 'inf4'), 100);
  assert.ok(w.sent.some((s) => s.to === 2 && s.event.kind === 'rally_off' && s.event.reason === 'boss_dead'));
  assert.ok(w.sent.some((s) => s.to === 3 && s.event.kind === 'rally_off' && s.event.reason === 'boss_dead'));
  to(w, clock.now + 3_600_000);
  assert.equal(troopCount(game.getCity(3).city.troops, 'inf4'), 100);
  store.close();
});

test('the alliance centre is raised for trophies by the leader or an officer, and makes every member\'s march bigger', () => {
  const w = world();
  const { game, store } = w;
  const allianceId = game.alliance.view(1).alliance!.id;
  const price = balance.alliance.centerTrophies[0]!;
  assert.deepEqual(game.alliance.upgradeCenter(OUTSIDER), { ok: false, reason: 'not_in_alliance' });
  assert.deepEqual(game.alliance.upgradeCenter(1), { ok: false, reason: 'not_enough_trophies' });
  game.alliance.addTrophies(allianceId, price + 2);
  assert.deepEqual(game.alliance.upgradeCenter(2), { ok: false, reason: 'no_rights' });
  const raised = ok(game.alliance.upgradeCenter(1)).view.alliance!;
  assert.deepEqual([raised.centerLevel, raised.trophies], [1, 2]);
  assert.equal(game.getCity(3).alliance!.centerLevel, 1);
  assert.equal(game.getCity(OUTSIDER).alliance, null);

  // A march of the castle's size plus the centre's bonus goes; one soldier more does not.
  const size = armyMarchSize(balance, 15, 1);
  assert.equal(size, Math.floor((armyMarchSize(balance, 15) * (100 + balance.alliance.centerMarchPct[0]!)) / 100));
  assert.ok(size > armyMarchSize(balance, 15));
  const camp = ((): { x: number; y: number } => {
    for (let d = 1; d < 60; d++) {
      for (let x = BOSS.x - d; x <= BOSS.x + d; x++) {
        if (tileObject(tileAt(SEED, x, BOSS.y + d)) === OBJECT.monster) return { x, y: BOSS.y + d };
      }
    }
    throw new Error('no camp');
  })();
  for (const id of [2, 3, OUTSIDER]) equip(store, w.clock, id, { troops: { inf4: 300 } });
  assert.deepEqual(game.sendHunt(3, camp.x, camp.y, { inf4: size + 1 }), { ok: false, reason: 'march_size' });
  ok(game.sendHunt(3, camp.x, camp.y, { inf4: size }));
  assert.deepEqual(game.sendHunt(OUTSIDER, camp.x, camp.y, { inf4: size }), { ok: false, reason: 'march_size' });
  // Without a choice of soldiers the server picks a march of the bigger size too.
  const picked = ok(game.sendHunt(2, camp.x, camp.y)).view.marches.find((m) => m.kind === 'hunt')!;
  assert.equal(armySize(picked.troops ?? {}), size);

  // The centre stops at the top of the table.
  for (const cost of balance.alliance.centerTrophies) game.alliance.addTrophies(allianceId, cost);
  for (let level = 1; level < balance.alliance.centerTrophies.length; level++) ok(game.alliance.upgradeCenter(1));
  assert.equal(game.alliance.view(1).alliance!.centerLevel, balance.alliance.centerTrophies.length);
  assert.deepEqual(game.alliance.upgradeCenter(1), { ok: false, reason: 'center_max' });
  // Kept in the database.
  assert.equal(store.alliances.byId(allianceId)!.centerLevel, balance.alliance.centerTrophies.length);
  store.close();
});
