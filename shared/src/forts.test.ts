import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import type { TroopBoost } from './bonus.ts';
import { FORT_SITES, fightFort, fortFlag, fortGuards, fortPeaceUntil, fortSiteAt, holdPct } from './forts.ts';
import type { FortFight } from './forts.ts';
import { STRONGHOLDS } from './map/generator.ts';
import { territoryOf } from './territory.ts';
import { armySize } from './troops.ts';

const balance = loadBalance();
const FORT = FORT_SITES.find((site) => site.type === 'fort')!;

test('16 forts and 8 fortresses can be held; citadels and the Throne wait for seasons', () => {
  assert.equal(FORT_SITES.filter((s) => s.type === 'fort').length, 16);
  assert.equal(FORT_SITES.filter((s) => s.type === 'fortress').length, 8);
  const citadel = STRONGHOLDS.find((s) => s.type === 'citadel')!;
  assert.equal(fortSiteAt(citadel.x, citadel.y), null);
  assert.deepEqual(fortSiteAt(FORT.x, FORT.y), FORT);
  assert.equal(fortSiteAt(String(FORT.x), FORT.y), null);
});

test('the design promises about 250 monsters in a fort and 900 in a fortress', () => {
  assert.equal(armySize(balance.forts.fort.guards), 250);
  assert.equal(armySize(balance.forts.fortress.guards), 900);
});

test('a fort nobody holds keeps what is left of its garrison; a held one has none of its own', () => {
  assert.deepEqual(fortGuards(balance, 'fort', null), balance.forts.fort.guards);
  assert.deepEqual(fortGuards(balance, 'fort', { allianceId: null, takenAt: null, guards: { inf3: 7 } }), { inf3: 7 });
  assert.deepEqual(fortGuards(balance, 'fort', { allianceId: 3, takenAt: 10, guards: null }), {});
});

test('a new holder has its peace', () => {
  const peace = balance.forts.peaceSec * 1000;
  const held = { allianceId: 3, takenAt: 1000, guards: null };
  assert.equal(fortPeaceUntil(balance, held, 1000), 1000 + peace);
  assert.equal(fortPeaceUntil(balance, held, 1000 + peace), null);
  assert.equal(fortPeaceUntil(balance, null, 0), null);
  assert.equal(fortPeaceUntil(balance, { allianceId: null, takenAt: null, guards: {} }, 0), null);
});

test('the bonus of the forts adds up and stops at the cap', () => {
  assert.equal(holdPct(balance, []), 0);
  assert.equal(holdPct(balance, ['fort']), balance.forts.fort.productionPct);
  assert.equal(holdPct(balance, ['fort', 'fortress']), balance.forts.fort.productionPct + balance.forts.fortress.productionPct);
  assert.equal(holdPct(balance, Array(24).fill('fortress')), balance.forts.productionCapPct);
});

test('a held fort paints its land like a banner built when it was taken, with its own square', () => {
  assert.equal(fortFlag(balance, FORT, { allianceId: null, takenAt: null, guards: null }), null);
  const flag = fortFlag(balance, FORT, { allianceId: 9, takenAt: 500, guards: null })!;
  assert.ok(flag.id < 0, 'never the id of a real banner');
  const r = balance.forts.fort.radius;
  const land = territoryOf(balance, [flag], 1000);
  assert.equal(land.ownerAt(FORT.x + r, FORT.y - r), 9);
  assert.equal(land.ownerAt(FORT.x + r + 1, FORT.y), null);
  assert.equal(territoryOf(balance, [flag], 400).ownerAt(FORT.x, FORT.y), null);
});

test('the battle for a fort: a rally that leaves no defender and lives takes it; survivors are shared among the defenders', () => {
  const strong = fightFort(balance, { inf6: 3000, arc6: 3000, cav6: 3000 }, null, [balance.forts.fort.guards], 5);
  assert.equal(strong.taken, true);
  assert.equal(armySize(strong.defendersLeft[0]), 0);
  assert.ok(strong.xp > 0);

  const weak = fightFort(balance, { inf1: 50 }, null, [{ inf3: 300 }, { arc3: 100 }], 5);
  assert.equal(weak.taken, false);
  assert.equal(weak.defendersLeft.length, 2);
  assert.ok(armySize(weak.defendersLeft[0]) <= 300 && armySize(weak.defendersLeft[1]) <= 100);
  assert.ok(armySize(weak.defendersLeft[0]) + armySize(weak.defendersLeft[1]) > 0);

  const empty = fightFort(balance, { inf1: 1 }, null, [], 5);
  assert.deepEqual([empty.taken, empty.battle.rounds.length], [true, 0], 'an empty fort falls without a battle round');
  assert.deepEqual(fightFort(balance, { inf1: 50 }, null, [{ inf3: 300 }], 9), fightFort(balance, { inf1: 50 }, null, [{ inf3: 300 }], 9), 'the same seed, the same battle');
});

test('the defenders of a fort fight as the research of their guard commander makes them (Р-166)', () => {
  const none = { attack: 0, defense: 0, health: 0 };
  const trained: TroopBoost = { infantry: { attack: 1, defense: 1, health: 1 }, archers: none, cavalry: none };
  const plain = fightFort(balance, { inf3: 200 }, null, [{ inf3: 100 }, { arc3: 50 }], 5);
  const drilled = fightFort(balance, { inf3: 200 }, null, [{ inf3: 100 }, { arc3: 50 }], 5, undefined, trained);
  const left = (fight: FortFight): number => fight.defendersLeft.reduce((sum, part) => sum + armySize(part), 0);
  assert.ok(left(drilled) > left(plain) || armySize(drilled.left) < armySize(plain.left), 'the drilled guards fare better');
  assert.deepEqual(fightFort(balance, { inf3: 200 }, null, [{ inf3: 100 }], 5, trained), fightFort(balance, { inf3: 200 }, null, [{ inf3: 100 }], 5, trained, undefined), 'the attacker\'s research is his own');
  // The monsters of a fort are drilled by nobody: the guard boost changes nothing for them.
  assert.deepEqual(fightFort(balance, { inf6: 500 }, null, [balance.forts.fort.guards], 5), fightFort(balance, { inf6: 500 }, null, [balance.forts.fort.guards], 5, undefined, undefined));
});
