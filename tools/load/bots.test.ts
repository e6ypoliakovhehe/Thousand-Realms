import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import type { Balance } from '../../shared/src/balance/types.ts';
import { createGame } from '../../server/src/game.ts';
import { openStore } from '../../server/src/store/store.ts';
import type { CityState } from '../../shared/src/city.ts';
import { NEVER } from '../../shared/src/march.ts';
import { inspect, runLoad } from './bots.ts';
import { loadReport } from './run.ts';

const tables = loadBalance();
const balance: Balance = { ...tables, pvp: { ...tables.pvp, newbieShieldSec: 0 } };

test('bot players live through a few hours: nothing fails, the world stays whole, the run repeats itself', () => {
  const options = { players: 20, hours: 4, dbPath: ':memory:', seed: 7 };
  const first = runLoad(balance, options);
  assert.deepEqual(first.failures, []);
  assert.deepEqual(first.violations, []);
  assert.equal(first.failureCount + first.violationCount, 0);
  assert.ok(first.calls.city!.count > 20, 'the bots came into the game');
  assert.ok(first.calls['send caravan']!.count > 0);
  assert.ok((first.reports.hunt ?? 0) > 0, 'somebody went hunting');
  assert.ok(Object.keys(first.castleLevels).some((level) => Number(level) >= 3), 'castles grew');
  assert.ok((first.calls.demolish?.count ?? 0) > 0, 'somebody changed his mind about the yard');
  assert.equal(Object.values(first.castleLevels).reduce((sum, n) => sum + n, 0), 20);
  assert.ok((first.notifications.trained ?? 0) + (first.notifications.caravans_home ?? 0) > 0, 'players who are away would hear from the bot');

  assert.ok(first.counts.alliances > 0 && first.counts.allianceMembers > first.counts.alliances, 'alliances were founded and joined');
  assert.ok((first.calls['alliance help all']?.count ?? 0) > 0, 'allies helped each other');
  assert.ok((first.calls['send reinforcement']?.count ?? 0) > 0, 'allies sent each other guards');

  // The same seed gives the same world: a failure found by a run can be reproduced.
  const second = runLoad(balance, options);
  assert.deepEqual(second.castleLevels, first.castleLevels);
  assert.deepEqual(second.reports, first.reports);
  assert.deepEqual(second.counts, first.counts);
  assert.equal(second.refusals, first.refusals);
  const other = runLoad(balance, { ...options, seed: 8 });
  assert.notDeepEqual([other.refusals, other.counts], [first.refusals, first.counts]);

  const report = loadReport(first, balance, false);
  assert.match(report, /Бот-игроков: 20/);
  assert.match(report, /Сбоев нет/);
  assert.match(report, /нарушений не нашла/);
  // A broken world is never reported as a whole one, however long the list.
  const broken = loadReport({ ...first, violations: ['player 1: food is -5'], violationCount: 70, failures: ['x'], failureCount: 1 }, balance, false);
  assert.match(broken, /Нарушений: 70, первые 1:/);
  assert.match(broken, /Сбоев: 1:/);
  assert.ok(!/нарушений не нашла|Сбоев нет/.test(broken));
});

test('the inspection of the world sees what is broken', () => {
  const store = openStore(':memory:');
  const now = 1_000_000;
  const game = createGame({ store, balance, worldSeed: 777, now: () => now });
  for (const id of [1, 2, 3]) game.ensurePlayer(id, `Игрок ${id}`);
  assert.deepEqual(inspect(store, game, balance, now, [1, 2, 3]), { found: [], count: 0 });

  const city = store.getCity(1)!.city;
  const broken = {
    ...city,
    resources: { ...city.resources, food: -5, wood: Number.NaN },
    troops: { inf1: 2.5, dragon: 3 },
    wounded: { inf1: 1_000_000 },
    training: { barracks: { troop: 'inf1', count: -7, startedAt: 0, finishAt: now + 1000 } },
    buildings: { castle: 99 },
    research: { farming: 999 },
    heroes: { warlord: { xp: 5, away: true }, rider: { xp: -1 }, ghost: { xp: 1 } },
  } as unknown as CityState;
  store.saveCity(1, broken, now);
  store.saveNode(10, 10, { remaining: 5, busyBy: 424242, depletedAt: null });
  // Alliances: one with two leaders and a request for help nothing stands behind; an order marked by a player who is in none.
  const db = store.alliances;
  const allianceId = db.create({ name: 'Двое главных', nameKey: 'двое главных', tag: 'ДГ', tagKey: 'дг', open: true, now });
  db.addMember(allianceId, 2, 'leader', now);
  db.addMember(allianceId, 3, 'leader', now);
  game.ensurePlayer(4, 'Игрок 4');
  db.addMember(allianceId, 4, 'boss' as 'member', now);
  db.addRequest(allianceId, 3, now);
  db.addHelp({ allianceId, playerId: 2, kind: 'build', startedAt: now - 5, finishAt: now + 60_000, max: 6, what: 'farm', level: 2 });
  const lonely = store.getCity(1)!.city;
  store.saveCity(
    1,
    {
      ...lonely,
      buildQueue: { building: 'farm', toLevel: 2, startedAt: now, finishAt: now + 60_000, help: { count: 9, max: 6 } },
      researchQueue: { research: 'farming', toLevel: 1, startedAt: now, finishAt: now + 60_000, help: { count: 0, max: 6 } },
    } as CityState,
    now,
  );
  // A member whose order is open for help with no request behind it, and a request that has had all its help and still stands.
  const third = store.getCity(3)!.city;
  store.saveCity(3, { ...third, buildQueue: { building: 'farm', toLevel: 2, startedAt: now, finishAt: now + 60_000, help: { count: 0, max: 6 } } } as CityState, now);
  const fourth = store.getCity(4)!.city;
  store.saveCity(4, { ...fourth, buildQueue: { building: 'farm', toLevel: 2, startedAt: now - 9, finishAt: now + 60_000, help: { count: 6, max: 6 } } } as CityState, now);
  const spent = db.addHelp({ allianceId, playerId: 4, kind: 'build', startedAt: now - 9, finishAt: now + 60_000, max: 6, what: 'farm', level: 2 });
  db.bumpHelp(spent, now + 60_000, 6);
  // Guards where they must not be: two armies of a stranger in the castle of player 2, more soldiers than it holds;
  // and a caravan that "stands in a castle".
  const there = game.getCity(2).position;
  const from = game.getCity(1).position;
  const guard = { playerId: 1, kind: 'reinforce', state: 'stationed', fromX: from.x, fromY: from.y, toX: there.x, toY: there.y, resource: 'food', nodeLevel: 1, capacity: 0, amount: 0, troops: { inf1: 5000 }, loot: null, departAt: now - 10, arriveAt: now - 5, gatherUntil: null, returnAt: null, nextEventAt: now + 1000 } as const;
  store.insertMarch(guard);
  store.insertMarch({ ...guard, troops: { inf1: 1 } });
  store.insertMarch({ ...guard, kind: 'gather', troops: null, toX: 10, toY: 10 });
  // A march on its way home that no clock will ever bring there; a guard walking to somebody who is no ally.
  store.insertMarch({ ...guard, playerId: 3, state: 'returning', troops: { inf1: 1 }, nextEventAt: NEVER });
  const third3 = game.getCity(3).position;
  store.insertMarch({ ...guard, state: 'going', troops: { inf1: 1 }, toX: third3.x, toY: third3.y, nextEventAt: now + 1000 });
  const { found, count } = inspect(store, game, balance, now, [1, 2, 3, 4]);
  assert.equal(count, found.length);
  for (const sign of ['food is -5', 'wood is', 'inf1 is 2.5', 'unknown soldier "dragon"', 'in a hospital for', 'trains -7', 'castle is at level 99', 'research "farming"', 'node 10:10 is held by march 424242', 'hero warlord is away, but 0 marches', 'hero rider has -1', 'unknown hero "ghost"', '2 leaders', 'asks to join, being in an alliance', 'the order is not there', 'but he is in none', 'helped 9 times of 6', 'has the rank "boss"', 'no request stands for it', 'helped 6 times of 6', 'soldiers of allies in a castle that holds', 'two armies of player 1', 'and they are not allies', 'has an event at', '(gather) stands in a castle', 'has no event to come', 'walks to his castle, and they are not allies']) {
    assert.ok(found.some((line) => line.includes(sign)), `${sign} not found in: ${found.join(' | ')}`);
  }
  store.close();
});

test('the inspection of the world looks into the yard', () => {
  const store = openStore(':memory:');
  const now = 1_000_000;
  const game = createGame({ store, balance, worldSeed: 777, now: () => now });
  game.ensurePlayer(1, 'Игрок 1');
  const city: CityState = store.getCity(1)!.city;
  const yard = (plots: unknown): string[] => {
    store.saveCity(1, { ...city, plots: plots as CityState['plots'] }, now);
    return inspect(store, game, balance, now, [1]).found;
  };
  assert.deepEqual(yard([{ building: 'farm', level: 1 }, null]), []);
  assert.match(yard([{ building: 'wall', level: 1 }]).join('\n'), /plot 0 holds "wall"/);
  assert.match(yard([{ building: 'farm', level: 4 }]).join('\n'), /farm on plot 0 is at level 4/);
  assert.match(yard([null, null, null, { building: 'farm', level: 1 }]).join('\n'), /4 plots in a yard of 3/);
  store.close();
});

