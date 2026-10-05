import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import type { TroopBag } from './balance/types.ts';
import { validateBalance } from './balance/validate.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { resolveBattle, troopGroups } from './battle.ts';
import { armyLoad } from './hunt.ts';
import type { March } from './march.ts';
import {
  arriveAsScout,
  arriveAtCastle,
  dropShield,
  forecastSiege,
  garrisonGroups,
  isShielded,
  noteRaid,
  noticesScouts,
  planAttack,
  planScout,
  plunder,
  protectedAmount,
  raidCooldownLeftMs,
  scoutTravelMs,
  shieldLeftMs,
  wallDefenseBonus,
} from './siege.ts';
import { armySize } from './troops.ts';

const balance = loadBalance();
const HOUR = 3_600_000;

/** A castle open to attack, with the given buildings, soldiers and stores. */
function castle(extra: Partial<CityState> = {}): CityState {
  return dropShield({
    ...createCity(balance, 0),
    resources: { food: 10_000, wood: 6_000, stone: 0, gold: 0 },
    buildings: { castle: 3 },
    ...extra,
  });
}

function attack(troops: TroopBag): March {
  return {
    id: 4,
    ...planAttack(balance, {
      playerId: 1,
      from: { x: 100, y: 100 },
      to: { x: 103, y: 104 },
      targetLevel: 3,
      troops,
      city: createCity(balance, 0),
      now: 1000,
    }),
  };
}

const names = { attackerName: 'Нападающий', defenderName: 'Защитник', attackerBeds: 0 };

test('a new castle is shielded until the time runs out, the castle grows up, or its owner attacks', () => {
  const fresh = createCity(balance, 0);
  const span = balance.pvp.newbieShieldSec * 1000;
  assert.equal(isShielded(fresh, balance, 0), true);
  assert.equal(shieldLeftMs(fresh, balance, HOUR), span - HOUR);
  assert.equal(isShielded(fresh, balance, span - 1), true);
  assert.equal(isShielded(fresh, balance, span), false);
  assert.equal(shieldLeftMs(fresh, balance, span + 5), 0);

  const grown = { ...fresh, buildings: { castle: balance.pvp.newbieShieldMaxCastle } };
  assert.equal(isShielded(grown, balance, 0), false, 'a grown castle is no newcomer');
  assert.equal(isShielded({ ...grown, buildings: { castle: balance.pvp.newbieShieldMaxCastle - 1 } }, balance, 0), true);

  const dropped = dropShield(fresh);
  assert.equal(isShielded(dropped, balance, 0), false);
  assert.ok(!('shieldUntil' in dropped) && !('shieldNewbie' in dropped));
  assert.equal(dropShield(dropped), dropped);

  // A shield earned by a defeat does not care about the castle level.
  // A shield that is not the newcomer's one does not care about the castle level.
  const bought = { ...grown, shieldUntil: 5 * HOUR, shieldNewbie: false };
  assert.equal(isShielded(bought, balance, HOUR), true);
  // A city saved before shields existed has none.
  const { shieldUntil: _u, shieldNewbie: _n, ...old } = fresh;
  assert.equal(isShielded(old, balance, 0), false);
});

test('the warehouse protects its amount of every resource; the rest is taken as far as the army can carry', () => {
  const bare = castle();
  assert.equal(protectedAmount(bare, balance), balance.pvp.protectedWithoutWarehouse);
  const stocked = castle({ buildings: { castle: 3, warehouse: 2 } });
  const safe = balance.buildings.warehouse.levels[1]!.protectedAmount!;
  assert.equal(protectedAmount(stocked, balance), safe);

  assert.deepEqual(plunder(balance, stocked, 1e9), { food: 10_000 - safe, wood: 6_000 - safe });
  // Half the open stores fit: every resource is cut by the same share.
  const open = 10_000 - safe + (6_000 - safe);
  const half = plunder(balance, stocked, open / 2);
  assert.deepEqual(half, { food: Math.floor((10_000 - safe) / 2), wood: Math.floor((6_000 - safe) / 2) });
  assert.deepEqual(plunder(balance, stocked, 0), {});
  const lean = castle({ buildings: { castle: 3, warehouse: 2 }, resources: { food: safe, wood: safe - 1, stone: 0, gold: 0 } });
  assert.deepEqual(plunder(balance, lean, 1e9), {}, 'nothing above the protected amount, nothing to take');
  // Fractions of a resource stay with the owner.
  const odd = castle({ resources: { food: 700.9, wood: 0, stone: 0, gold: 0 } });
  assert.deepEqual(plunder(balance, odd, 1e9), { food: 700 - balance.pvp.protectedWithoutWarehouse });

  assert.equal(wallDefenseBonus(bare, balance), 0);
  assert.equal(wallDefenseBonus(castle({ buildings: { castle: 3, wall: 3 } }), balance), balance.pvp.wallDefensePctByLevel[2]! / 100);
});

test('an undefended castle is looted: the loot leaves the city, and the city gets a breathing space', () => {
  const march = attack({ inf1: 20 });
  const defender = castle();
  const step = arriveAtCastle(balance, march, defender, 7, names);
  assert.equal(step.attackerReport.outcome, 'won');
  assert.equal(step.defenderReport!.outcome, 'broken');
  assert.equal(step.attackerReport.battle!.rounds.length, 0, 'nobody to fight');
  assert.deepEqual(step.march!.troops, { inf1: 20 });
  assert.equal(step.march!.state, 'returning');

  const load = armyLoad(balance, { inf1: 20 });
  const loot = step.attackerReport.loot;
  assert.deepEqual(loot, plunder(balance, defender, load));
  assert.ok((loot.food ?? 0) + (loot.wood ?? 0) <= load);
  assert.deepEqual(step.march!.loot, loot);
  assert.deepEqual(step.defenderReport!.loot, loot);
  assert.equal(step.defender!.resources.food, defender.resources.food - (loot.food ?? 0));
  assert.equal(step.defender!.resources.wood, defender.resources.wood - (loot.wood ?? 0));

  assert.equal(step.looted, true);
  assert.equal(isShielded(step.defender!, balance, march.arriveAt), false, 'a raid gives the castle no shield against others');
  assert.deepEqual(arriveAtCastle(balance, march, defender, 7, names), step, 'the same seed replays the same siege');
});

test('after looting a castle the same attacker must wait; the note cleans itself up', () => {
  const span = balance.pvp.repeatAttackCooldownSec * 1000;
  assert.ok(span > 0);
  const city = createCity(balance, 0);
  assert.equal(raidCooldownLeftMs(city, 5, 6, 0), 0);
  const once = noteRaid(city, balance, 5, 6, 1000);
  assert.equal(raidCooldownLeftMs(once, 5, 6, 1000), span);
  assert.equal(raidCooldownLeftMs(once, 5, 6, 1000 + span - 1), 1);
  assert.equal(raidCooldownLeftMs(once, 5, 6, 1000 + span), 0);
  assert.equal(raidCooldownLeftMs(once, 6, 5, 1000), 0, 'another castle is another matter');
  // A later raid elsewhere drops the note that has run out and keeps the one that has not.
  const twice = noteRaid(noteRaid(once, balance, 7, 7, 2000), balance, 9, 9, 1000 + span);
  assert.deepEqual(Object.keys(twice.raided ?? {}).sort(), ['7:7', '9:9']);
  const never = { ...balance, pvp: { ...balance.pvp, repeatAttackCooldownSec: 0 } };
  assert.equal(raidCooldownLeftMs(noteRaid(city, never, 5, 6, 1000), 5, 6, 1000), 0);
});

test('a shielded castle and an empty tile send the army home without a battle', () => {
  const march = attack({ inf1: 20, arc1: 5 });
  const shielded = arriveAtCastle(balance, march, { ...castle(), shieldUntil: march.arriveAt + 1, shieldNewbie: false }, 1, names);
  assert.equal(shielded.attackerReport.outcome, 'shielded');
  assert.equal(shielded.attackerReport.battle, null);
  assert.equal(shielded.defender, null, 'the castle is not touched');
  assert.equal(shielded.defenderReport, null);
  assert.deepEqual(shielded.march!.troops, { inf1: 20, arc1: 5 });
  assert.equal(shielded.march!.loot, null);

  const gone = arriveAtCastle(balance, march, null, 1, names);
  assert.equal(gone.attackerReport.outcome, 'gone');
  assert.deepEqual(gone.march!.troops, { inf1: 20, arc1: 5 });
});

test('a garrison that holds keeps its stores; the dead and the wounded are counted on both sides', () => {
  const march = attack({ inf1: 30 });
  const defender = castle({ troops: { arc1: 40 }, buildings: { castle: 3, hospital: 1 } });
  const step = arriveAtCastle(balance, march, defender, 3, { ...names, attackerBeds: 100 });
  assert.equal(step.attackerReport.outcome, 'lost', 'archers cut infantry down');
  assert.equal(step.defenderReport!.outcome, 'held');
  assert.deepEqual(step.attackerReport.loot, {});
  assert.deepEqual(step.defender!.resources, defender.resources);
  assert.equal(step.looted, false);

  // Attackers: everyone is either marching home or lost; of the lost, the hospital share is wounded.
  const home = step.march ? armySize(step.march.troops!) : 0;
  const lost = armySize(step.attackerReport.lost);
  assert.equal(home + lost, 30);
  assert.equal(armySize(step.attackerWounded), Math.round((lost * balance.hospital.woundedPct) / 100));
  assert.deepEqual(step.attackerReport.wounded, step.attackerWounded);

  // Defenders: the survivors stay, the wounded lie in the hospital, at the defender's better share.
  const fell = armySize(step.defenderReport!.lost);
  assert.ok(fell > 0, 'the fixture needs losses on the defending side');
  assert.equal(armySize(step.defender!.troops) + fell, 40);
  const beds = balance.hospital.capacityByLevel[0]!;
  const wounded = armySize(step.defenderReport!.wounded);
  assert.equal(wounded, Math.min(beds, Math.round((fell * balance.pvp.defenderWoundedPct) / 100)));
  assert.deepEqual(step.defender!.wounded, step.defenderReport!.wounded);
  assert.ok(balance.pvp.defenderWoundedPct > balance.hospital.woundedPct);

  // Without a hospital the defender's losses are all dead.
  const noBeds = arriveAtCastle(balance, march, castle({ troops: { arc1: 40 } }), 3, names);
  assert.deepEqual(noBeds.defenderReport!.wounded, {});
  assert.deepEqual(noBeds.defender!.wounded ?? {}, {});
});

test('the wall decides close fights', () => {
  // The same armies, the same seed: a high wall turns a lost defence into a held one.
  let turned = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const march = attack({ inf1: 38 });
    const open = arriveAtCastle(balance, march, castle({ troops: { inf1: 30 } }), seed, names);
    const walled = arriveAtCastle(balance, march, castle({ troops: { inf1: 30 }, buildings: { castle: 10, wall: 10 } }), seed, names);
    assert.ok(armySize(walled.defender!.troops) >= armySize(open.defender!.troops), `seed ${seed}: the wall never costs defenders`);
    if (open.attackerReport.outcome === 'won' && walled.attackerReport.outcome === 'lost') turned++;
  }
  assert.equal(turned, 30, 'every one of these sieges is turned by the wall');
});

test('both sides fall: the castle is not looted and gets no shield', () => {
  // One militiaman against one: they kill each other in the same round.
  const step = arriveAtCastle(balance, attack({ inf1: 1 }), castle({ troops: { inf1: 1 } }), 1, names);
  assert.equal(step.attackerReport.outcome, 'draw');
  assert.equal(step.defenderReport!.outcome, 'draw');
  assert.equal(step.march, null);
  assert.deepEqual(step.attackerReport.loot, {});
  assert.equal(armySize(step.defender!.troops), 0);
  assert.equal(step.looted, false);
  assert.equal(step.defender!.resources.food, 10_000);
});

test('broken pvp tables are refused', () => {
  const wall = structuredClone(balance) as any;
  wall.pvp.wallDefensePctByLevel = [5, 10];
  assert.throws(() => validateBalance(wall), /pvp\.wallDefensePctByLevel/);
  const noNewbies = structuredClone(balance) as any;
  noNewbies.pvp.newbieShieldMaxCastle = 1;
  assert.throws(() => validateBalance(noNewbies), /pvp\.newbieShieldMaxCastle/);
  const fallingWall = structuredClone(balance) as any;
  fallingWall.pvp.wallDefensePctByLevel[4] = 1;
  assert.throws(() => validateBalance(fallingWall), /pvp\.wallDefensePctByLevel\[4\]/);
  const steelWall = structuredClone(balance) as any;
  steelWall.pvp.wallDefensePctByLevel[9] = 100000;
  assert.throws(() => validateBalance(steelWall), /pvp\.wallDefensePctByLevel\[9\]/);
  const overSafe = structuredClone(balance) as any;
  overSafe.buildings.warehouse.levels[0].protectedAmount = overSafe.buildings.warehouse.levels[0].capacity + 1;
  assert.throws(() => validateBalance(overSafe), /warehouse\.levels\[0\]\.protectedAmount/);
  const openSafe = structuredClone(balance) as any;
  openSafe.pvp.protectedWithoutWarehouse = openSafe.buildings.warehouse.levels[0].protectedAmount + 1;
  assert.throws(() => validateBalance(openSafe), /warehouse\.levels\[0\]\.protectedAmount/);
  const share = structuredClone(balance) as any;
  share.pvp.defenderWoundedPct = -1;
  assert.throws(() => validateBalance(share), /pvp\.defenderWoundedPct/);
  const missing = structuredClone(balance) as any;
  delete missing.pvp;
  assert.throws(() => validateBalance(missing), /pvp/);
});

// ---- Scouting

function scout(): March {
  return {
    id: 9,
    ...planScout(balance, {
      playerId: 1,
      from: { x: 100, y: 100 },
      to: { x: 103, y: 104 },
      targetLevel: 3,
      city: createCity(balance, 0),
      now: 1000,
    }),
  };
}

test('a scout rides faster than any army and carries nobody', () => {
  const march = scout();
  assert.equal(march.kind, 'scout');
  assert.equal(march.troops, null);
  assert.equal(march.arriveAt - march.departAt, scoutTravelMs(balance, createCity(balance, 0), 5));
  const army = attack({ cav1: 1 });
  assert.ok(march.arriveAt < army.arriveAt, 'faster than cavalry');
  assert.equal(march.nextEventAt, march.arriveAt);
});

test('a scout sees the stores, the wall and the soldiers at home, and what could be carried away', () => {
  const city = castle({
    buildings: { castle: 4, wall: 2, warehouse: 1 },
    troops: { inf1: 12, arc1: 3 },
    wounded: { inf1: 7 },
    resources: { food: 10_000.9, wood: 6_000, stone: 12.5, gold: 0 },
  });
  const step = arriveAsScout(balance, scout(), city, names);
  assert.equal(step.report.outcome, 'done');
  assert.deepEqual(step.report.resources, { food: 10_000, wood: 6_000, stone: 12, gold: 0 });
  assert.deepEqual(step.report.troops, { inf1: 12, arc1: 3 }, 'the wounded do not fight and are not counted');
  assert.equal(step.report.wallLevel, 2);
  assert.equal(step.report.defenderLevel, 4);
  assert.deepEqual(step.report.lootable, plunder(balance, city, Number.POSITIVE_INFINITY));
  assert.equal(step.report.lootable.food, 10_000 - protectedAmount(city, balance));
  // The scout turns home empty-handed.
  assert.equal(step.march.state, 'returning');
  assert.equal(step.march.troops, null);
  assert.equal(step.march.loot, null);
  assert.equal(step.march.returnAt, step.march.arriveAt + (step.march.arriveAt - step.march.departAt));
  // No watchtower: the owner never learns.
  assert.equal(noticesScouts(city), false);
  assert.equal(step.defenderReport, null);
});

test('a watchtower notices the scout: the owner learns who looked and from where', () => {
  const city = castle({ buildings: { castle: 4, watchtower: 1 } });
  assert.equal(noticesScouts(city), true);
  const step = arriveAsScout(balance, scout(), city, names);
  assert.deepEqual(step.defenderReport, { kind: 'scouted', attackerName: 'Нападающий', fromX: 100, fromY: 100 });
});

test('a scout sees nothing behind a shield or on an empty tile, and nobody is told', () => {
  const shielded = { ...createCity(balance, 0), buildings: { castle: 2, watchtower: 1 }, troops: { inf1: 50 } } as CityState;
  assert.equal(isShielded(shielded, balance, scout().arriveAt), true);
  const behind = arriveAsScout(balance, scout(), shielded, names);
  assert.equal(behind.report.outcome, 'shielded');
  assert.equal(behind.report.resources, null);
  assert.deepEqual(behind.report.troops, {});
  assert.deepEqual(behind.report.lootable, {});
  assert.equal(behind.defenderReport, null);
  assert.equal(behind.march.state, 'returning');

  const gone = arriveAsScout(balance, scout(), null, names);
  assert.equal(gone.report.outcome, 'gone');
  assert.equal(gone.report.resources, null);
  assert.equal(gone.report.defenderLevel, 3, 'the level known when the scout left');
  assert.equal(gone.defenderReport, null);
});

test('broken scouting tables are refused', () => {
  const slow = structuredClone(balance) as any;
  slow.pvp.scoutSpeedTilesPerMin = 0;
  assert.throws(() => validateBalance(slow), /pvp\.scoutSpeedTilesPerMin/);
  const none = structuredClone(balance) as any;
  none.pvp.scoutSlots = 0;
  assert.throws(() => validateBalance(none), /pvp\.scoutSlots/);
  const half = structuredClone(balance) as any;
  half.pvp.scoutSlots = 1.5;
  assert.throws(() => validateBalance(half), /pvp\.scoutSlots/);
});

test('the forecast of a siege plays the real battle against what the scout saw', () => {
  // The same groups the real battle uses: one seed, one result.
  const city = castle({ buildings: { castle: 5, wall: 3 }, troops: { inf2: 30, arc1: 10 } });
  const army: TroopBag = { cav1: 40, inf1: 20 };
  const real = arriveAtCastle(balance, attack(army), city, 777, names).attackerReport.battle!;
  assert.deepEqual(resolveBattle(balance.battle, troopGroups(balance, army), garrisonGroups(balance, city.troops!, 3), 777), real);

  assert.deepEqual(forecastSiege(balance, { inf1: 20 }, {}, 0), { verdict: 'win', losses: 0 });
  assert.equal(forecastSiege(balance, { inf1: 20 }, { arc1: 4 }, 2).verdict, 'win');
  assert.equal(forecastSiege(balance, { inf1: 2 }, { arc1: 50 }, 0).verdict, 'loss');
  // The wall can turn a won fight into a lost one, and a wall above the table counts as the highest.
  let turned = false;
  for (let n = 5; n <= 60 && !turned; n++) {
    const open = forecastSiege(balance, { inf1: n }, { inf1: 20 }, 0).verdict;
    const walled = forecastSiege(balance, { inf1: n }, { inf1: 20 }, 10).verdict;
    if (open === 'win' && walled !== 'win') turned = true;
  }
  assert.ok(turned);
  assert.deepEqual(forecastSiege(balance, { inf1: 30 }, { inf1: 20 }, 99), forecastSiege(balance, { inf1: 30 }, { inf1: 20 }, balance.maxLevel));
  assert.deepEqual(forecastSiege(balance, { inf1: 30 }, { inf1: 20 }, Number.NaN), forecastSiege(balance, { inf1: 30 }, { inf1: 20 }, 0));
});
