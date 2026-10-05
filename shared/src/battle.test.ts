import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import type { TroopBag } from './balance/types.ts';
import { monsterGroups, resolveBattle, survivors, troopGroups } from './battle.ts';
import type { BattleResult } from './battle.ts';
import { arriveAtMonster, armyLoad, armySpeed, armyTravelMs, forecastHunt, lootFor, monsterOf, planHunt } from './hunt.ts';
import { createCity } from './city.ts';
import { tileDistance } from './march.ts';
import type { March } from './march.ts';
import { armyMarchSize, armySize } from './troops.ts';

const balance = loadBalance();
const rules = balance.battle;

const fight = (a: TroopBag, d: TroopBag, seed = 1): BattleResult =>
  resolveBattle(rules, troopGroups(balance, a), troopGroups(balance, d), seed);
const left = (side: BattleResult['attacker']): number => side.reduce((sum, g) => sum + g.after, 0);

test('the same seed gives the same battle, and another seed stays within the random swing', () => {
  const a = { inf1: 60, arc1: 40 };
  const d = { cav1: 50, inf1: 40 };
  assert.deepEqual(fight(a, d, 42), fight(a, d, 42));
  const spread = new Set<number>();
  for (let seed = 1; seed <= 40; seed++) spread.add(left(fight(a, d, seed).attacker) - left(fight(a, d, seed).defender));
  assert.ok(spread.size > 1, 'the seed matters');
  assert.ok(Math.max(...spread) - Math.min(...spread) <= 20, `swing ${[...spread].join(',')}`);
});

test('the triangle: archers beat infantry, cavalry beats archers, infantry beats cavalry', () => {
  for (const [strong, weak] of [['arc1', 'inf1'], ['cav1', 'arc1'], ['inf1', 'cav1']] as const) {
    for (let seed = 1; seed <= 20; seed++) {
      const asAttacker = fight({ [strong]: 100 }, { [weak]: 100 }, seed);
      assert.equal(asAttacker.winner, 'attacker', `${strong} attacks ${weak}, seed ${seed}`);
      assert.ok(left(asAttacker.attacker) >= 30);
      const asDefender = fight({ [weak]: 100 }, { [strong]: 100 }, seed);
      assert.equal(asDefender.winner, 'defender', `${weak} attacks ${strong}, seed ${seed}`);
      assert.equal(left(asDefender.attacker), 0);
    }
  }
});

test('nobody is raised from the dead, and the count of fighters only goes down', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const result = fight({ inf1: 37, arc2: 11, cav1: 5 }, { inf2: 20, arc1: 30, cav2: 9 }, seed);
    for (const group of [...result.attacker, ...result.defender]) {
      assert.ok(Number.isInteger(group.after) && group.after >= 0 && group.after <= group.before, JSON.stringify(group));
    }
    let previous = { attacker: 53, defender: 59 };
    for (const round of result.rounds) {
      assert.ok(round.attacker <= previous.attacker && round.defender <= previous.defender);
      previous = round;
    }
    assert.ok(result.rounds.length <= rules.maxRounds);
    assert.equal(left(result.attacker), previous.attacker);
  }
});

test('an attacker who has not won when the rounds run out has lost; empty sides are handled', () => {
  const mirror = fight({ inf1: 100 }, { inf1: 100 });
  assert.equal(mirror.rounds.length, rules.maxRounds);
  assert.ok(left(mirror.attacker) > 0 && left(mirror.defender) > 0);
  assert.equal(mirror.winner, 'defender');

  const nobody = fight({}, { inf1: 5 });
  assert.equal(nobody.winner, 'defender');
  assert.equal(nobody.rounds.length, 0);
  const walkover = fight({ inf1: 5 }, {});
  assert.equal(walkover.winner, 'attacker');
  assert.deepEqual(survivors(walkover.attacker), { inf1: 5 });
  assert.equal(fight({}, {}).winner, 'defender');
});

test('a bigger army wins with fewer losses', () => {
  const monster = monsterGroups(monsterOf(balance, 3));
  let previousLost = Infinity;
  for (const size of [30, 50, 80, 130, 200]) {
    const result = resolveBattle(rules, troopGroups(balance, { inf1: size }), monster, 5);
    assert.equal(result.winner, 'attacker', `${size} soldiers`);
    const lost = size - left(result.attacker);
    assert.ok(lost <= previousLost, `${size} soldiers lost ${lost}, fewer soldiers lost ${previousLost}`);
    previousLost = lost;
  }
});

test('the monster table fits the armies of each castle level', () => {
  // The first army a newcomer has: one batch of militia against the weakest camp.
  for (let seed = 1; seed <= 30; seed++) {
    const first = resolveBattle(rules, troopGroups(balance, { inf1: 10 }), monsterGroups(monsterOf(balance, 1)), seed);
    assert.equal(first.winner, 'attacker', `seed ${seed}`);
    assert.ok(left(first.attacker) >= 8, `seed ${seed}: ${left(first.attacker)} of 10 left`);
  }
  // The same ten men are not enough two levels up.
  assert.equal(resolveBattle(rules, troopGroups(balance, { inf1: 10 }), monsterGroups(monsterOf(balance, 3)), 1).winner, 'defender');
  // A full march of castle 4 clears the middle of the Outskirts, a full march of castle 10 the Midlands.
  const castle4 = { inf2: armyMarchSize(balance, 4) / 2, arc1: armyMarchSize(balance, 4) / 2 };
  assert.equal(resolveBattle(rules, troopGroups(balance, castle4), monsterGroups(monsterOf(balance, 7)), 1).winner, 'attacker');
  const third = armyMarchSize(balance, 10) / 3;
  const castle10 = { inf4: third, arc4: third, cav4: third };
  assert.equal(resolveBattle(rules, troopGroups(balance, castle10), monsterGroups(monsterOf(balance, 20)), 1).winner, 'attacker');
  assert.equal(resolveBattle(rules, troopGroups(balance, castle10), monsterGroups(monsterOf(balance, 30)), 1).winner, 'defender');
  // Camps get stronger and richer with every level.
  for (let level = 2; level <= 30; level++) {
    const lower = monsterOf(balance, level - 1);
    const upper = monsterOf(balance, level);
    assert.ok(upper.count * upper.health * upper.attack > lower.count * lower.health * lower.attack, `level ${level}`);
    assert.ok((upper.reward.food ?? 0) > (lower.reward.food ?? 0), `level ${level}`);
  }
  assert.deepEqual(monsterOf(balance, 99), monsterOf(balance, 30));
});

test('camps of the three kinds are equally strong and fight as their own troops', () => {
  for (let level = 1; level <= 30; level++) {
    const kinds = [0, 1, 2].map((kind) => monsterOf(balance, level, kind));
    assert.deepEqual(kinds.map((camp) => camp.type), ['infantry', 'archers', 'cavalry']);
    for (const camp of kinds) {
      assert.equal(camp.count, kinds[0]!.count);
      assert.equal(camp.attack, kinds[0]!.attack);
      assert.deepEqual(camp.reward, kinds[0]!.reward);
    }
    // Names change every few levels and differ between kinds.
    assert.equal(new Set(kinds.map((camp) => camp.name)).size, 3, `level ${level}`);
  }
  assert.equal(monsterOf(balance, 1, 2).name, 'Волки');
  assert.equal(monsterOf(balance, 30, 0).name, 'Драконьи стражи');
  // An unknown kind is the first one: the map never names one, but a table may lose a kind.
  assert.deepEqual(monsterOf(balance, 5, 7), monsterOf(balance, 5, 0));
  // The triangle makes the kind matter: spearmen beat the wolves that the same number of archers lose to.
  const spears = resolveBattle(rules, troopGroups(balance, { inf2: 60 }), monsterGroups(monsterOf(balance, 9, 2)), 1);
  const bows = resolveBattle(rules, troopGroups(balance, { arc2: 60 }), monsterGroups(monsterOf(balance, 9, 2)), 1);
  assert.ok(left(spears.attacker) > left(bows.attacker), `${left(spears.attacker)} vs ${left(bows.attacker)}`);
});

function hunt(troops: TroopBag, level: number): March {
  return {
    id: 9,
    ...planHunt(balance, {
      playerId: 1,
      from: { x: 100, y: 100 },
      to: { x: 130, y: 140 },
      monsterLevel: level,
      troops,
      city: createCity(balance, 0),
      now: 1000,
    }),
  };
}

test('an army moves at the speed of its slowest soldier and carries what its soldiers can', () => {
  assert.equal(armySpeed(balance, { cav1: 10 }), balance.troops.cav1.speed);
  assert.equal(armySpeed(balance, { cav1: 10, inf1: 1 }), balance.troops.inf1.speed);
  assert.equal(armyLoad(balance, { inf1: 3, cav1: 2 }), 3 * balance.troops.inf1.load + 2 * balance.troops.cav1.load);
  const city = createCity(balance, 0);
  const distance = tileDistance(100, 100, 130, 140);
  assert.equal(distance, 50);
  const riders = hunt({ cav1: 10 }, 1);
  const mixed = hunt({ cav1: 10, inf1: 1 }, 1);
  assert.equal(riders.arriveAt - riders.departAt, armyTravelMs(balance, city, { cav1: 10 }, 50));
  assert.equal(mixed.arriveAt - mixed.departAt, 300_000, '50 tiles at 10 tiles per minute');
  assert.ok(riders.arriveAt < mixed.arriveAt);
  assert.equal(riders.kind, 'hunt');
  assert.deepEqual(riders.troops, { cav1: 10 });
  const roads = { ...city, research: { roads: 5 } };
  assert.ok(armyTravelMs(balance, roads, { inf1: 1 }, 50) < 300_000);
});

test('a won hunt sends the survivors home with loot they can carry', () => {
  const march = hunt({ inf1: 40 }, 2);
  const step = arriveAtMonster(balance, march, true, 77);
  assert.equal(step.report.outcome, 'won');
  assert.ok(step.march);
  assert.equal(step.march.state, 'returning');
  assert.equal(step.march.returnAt, march.arriveAt + (march.arriveAt - march.departAt));
  const home = step.march.troops!;
  assert.equal(armySize(home) + armySize(step.report.lost), 40, 'every soldier is either home or lost');
  assert.deepEqual(step.march.loot, step.report.loot);
  assert.deepEqual(step.report.loot, monsterOf(balance, 2).reward, '40 men carry the whole reward');
  assert.equal(step.report.battle!.seed, 77);
  assert.deepEqual(arriveAtMonster(balance, march, true, 77), step, 'the same seed replays the same hunt');

  // Too few hands for a rich camp: every resource is cut by the same share.
  const rich = { ...monsterOf(balance, 2), reward: { food: 3000, wood: 1000 } };
  const loot = lootFor(balance, rich, { inf1: 10 });
  assert.equal(armyLoad(balance, { inf1: 10 }), 500);
  assert.deepEqual(loot, { food: 375, wood: 125 });
  assert.deepEqual(lootFor(balance, rich, {}), {});
});

test('a lost hunt brings nothing, and an army that dies to the last man does not come back', () => {
  const beaten = arriveAtMonster(balance, hunt({ inf1: 10 }, 3), true, 1);
  assert.equal(beaten.report.outcome, 'lost');
  assert.deepEqual(beaten.report.loot, {});
  assert.ok(beaten.march, 'a few men got away');
  assert.equal(beaten.march.loot, null);
  assert.ok(armySize(beaten.march.troops!) > 0);
  assert.equal(armySize(beaten.march.troops!) + armySize(beaten.report.lost), 10);
  const wiped = arriveAtMonster(balance, hunt({ inf1: 3 }, 10), true, 1);
  assert.equal(wiped.march, null);
  assert.deepEqual(wiped.report.lost, { inf1: 3 });
});

test('a camp someone else destroyed first sends the army home untouched', () => {
  const march = hunt({ inf1: 20, arc1: 5 }, 4);
  const step = arriveAtMonster(balance, march, false, 1);
  assert.equal(step.report.outcome, 'gone');
  assert.equal(step.report.battle, null);
  assert.deepEqual(step.march!.troops, { inf1: 20, arc1: 5 });
  assert.equal(step.march!.loot, null);
  assert.deepEqual(step.report.lost, {});
});

test('the forecast knows the triangle and agrees with what really happens', () => {
  // Raw power says 80 against 58, but goblin archers cut militia down: the forecast must say so.
  assert.equal(forecastHunt(balance, { inf1: 40 }, monsterOf(balance, 7)).verdict, 'loss');
  const easy = forecastHunt(balance, { inf1: 30 }, monsterOf(balance, 1));
  assert.deepEqual(easy, { verdict: 'win', losses: 0 });
  assert.equal(forecastHunt(balance, {}, monsterOf(balance, 1)).verdict, 'loss');

  // Whatever the forecast promises holds on seeds it has never seen.
  for (const [troop, sizes] of [['inf1', [10, 20, 40, 80]], ['arc1', [10, 20, 40, 80]], ['cav1', [10, 20, 40, 80]]] as const) {
    for (const size of sizes) {
      for (let level = 1; level <= 10; level++) {
        const monster = monsterOf(balance, level);
        const forecast = forecastHunt(balance, { [troop]: size }, monster);
        let wins = 0;
        for (let seed = 1000; seed < 1040; seed++) {
          if (resolveBattle(rules, troopGroups(balance, { [troop]: size }), monsterGroups(monster), seed).winner === 'attacker') wins++;
        }
        const label = `${size} ${troop} against level ${level}: forecast ${forecast.verdict}, won ${wins}/40`;
        if (forecast.verdict === 'win') assert.ok(wins >= 36, label);
        if (forecast.verdict === 'loss') assert.ok(wins <= 4, label);
      }
    }
  }
});

test('a draw: the last fighters of both sides fall in the same round', () => {
  const draw = resolveBattle(rules, troopGroups(balance, { cav1: 6 }), monsterGroups(monsterOf(balance, 1)), 9);
  assert.equal(draw.winner, 'none');
  const step = arriveAtMonster(balance, hunt({ cav1: 6 }, 1), true, 9);
  assert.equal(step.report.outcome, 'draw');
  assert.equal(step.march, null);
  assert.deepEqual(step.report.loot, {});
});
