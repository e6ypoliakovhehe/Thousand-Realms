import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { RESEARCH_IDS, TROOP_TYPES } from './balance/types.ts';
import type { ResearchId, TroopBag } from './balance/types.ts';
import { resolveBattle, survivors, troopGroups } from './battle.ts';
import { NO_BOOST, armyBoost, buildSpeedBonus, builderHutBonus, hospitalBonus, marchSizeBonus, scoutSightBonus, scoutSlots, scoutSpeedBonus, tierOpen, tierResearch, trainSpeedBonus } from './bonus.ts';
import { buildTimeSec, createCity } from './city.ts';
import type { CityState } from './city.ts';
import { armyGroups, withResearch } from './heroes.ts';
import { hospitalCapacity } from './hospital.ts';
import { armyLoad } from './hunt.ts';
import { forageCapacity, planForage } from './forage.ts';
import { arriveAtCastle, dropShield, planAttack } from './siege.ts';
import { armyMarchSize, armySize, checkTrain, marchSizeOf, trainTimeSec } from './troops.ts';

const balance = loadBalance();

/** The top level of every research of the military tab. */
function veteran(extra: Partial<CityState> = {}): CityState {
  const research: Partial<Record<ResearchId, number>> = {};
  for (const id of RESEARCH_IDS) if (balance.research[id].branch === 'military') research[id] = balance.research[id].levels.length;
  return {
    ...createCity(balance, 0),
    resources: { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 },
    buildings: { castle: 25, barracks: 25, range: 25, stable: 25, hospital: 10, academy: 30 },
    research,
    ...extra,
  };
}

function top(id: ResearchId): number {
  const levels = balance.research[id].levels;
  return levels[levels.length - 1]!.bonusPct / 100;
}

test('the military tab: every troop type has attack, defence and health, and the rest of the art of war', () => {
  const military = RESEARCH_IDS.filter((id) => balance.research[id].branch === 'military');
  const economy = RESEARCH_IDS.filter((id) => balance.research[id].branch === 'economy');
  assert.deepEqual(economy, ['farming', 'forestry', 'wagons', 'architecture', 'roads', 'masonry', 'scholarship', 'mining']);
  for (const type of TROOP_TYPES) {
    for (const stat of ['attack', 'defense', 'health'] as const) {
      const found = military.filter((id) => {
        const effect = balance.research[id].effect;
        return effect.kind === 'troopStat' && effect.troop === type && effect.stat === stat;
      });
      assert.equal(found.length, 1, `${type} ${stat}`);
    }
  }
  for (const kind of ['trainSpeed', 'hospitalCapacity', 'marchSize', 'armyLoad']) {
    assert.equal(military.filter((id) => balance.research[id].effect.kind === kind).length, 1, kind);
  }
  assert.equal(tierResearch(balance, 5), 'guards');
  assert.equal(tierResearch(balance, 6), 'throneGuards');
  assert.equal(tierResearch(balance, 4), null, 'the lower tiers need only their building');
  // A tier opens in the academy no later than its building allows it.
  for (const tier of [5, 6]) {
    const id = tierResearch(balance, tier)!;
    const building = Math.min(...Object.values(balance.troops).filter((def) => def.tier === tier).map((def) => def.buildingLevel));
    assert.ok(balance.research[id].levels[0]!.academyLevel <= building, `tier ${tier}`);
  }
});

test('a city without military research has no boost; the top levels add up per troop type', () => {
  assert.deepEqual(armyBoost(createCity(balance, 0), balance), NO_BOOST);
  const boost = armyBoost(veteran(), balance);
  assert.deepEqual(boost.troops.infantry, { attack: top('infAttack'), defense: top('infDefense'), health: top('infHealth') });
  assert.deepEqual(boost.troops.archers, { attack: top('arcAttack'), defense: top('arcDefense'), health: top('arcHealth') });
  assert.deepEqual(boost.troops.cavalry, { attack: top('cavAttack'), defense: top('cavDefense'), health: top('cavHealth') });
  assert.equal(boost.load, top('packs'));
  // Only the cavalry has learnt to fight better: the infantry does not gain from it.
  const riders = armyBoost(veteran({ research: { cavAttack: 3 } }), balance);
  assert.equal(riders.troops.infantry.attack, 0);
  assert.equal(riders.troops.cavalry.attack, balance.research.cavAttack.levels[2]!.bonusPct / 100);
});

test('research raises the stats of its own troop type in battle, and heroes come on top of it', () => {
  const bag: TroopBag = { inf2: 10, cav2: 10 };
  const boost = armyBoost(veteran({ research: { infAttack: 10, infHealth: 4 } }), balance);
  const plain = troopGroups(balance, bag);
  const raised = withResearch(plain, boost.troops);
  const inf = raised.find((group) => group.type === 'infantry')!;
  const infPlain = plain.find((group) => group.type === 'infantry')!;
  assert.equal(inf.attack, infPlain.attack * (1 + top('infAttack')));
  assert.equal(inf.defense, infPlain.defense);
  assert.equal(inf.health, infPlain.health * (1 + balance.research.infHealth.levels[3]!.bonusPct / 100));
  assert.deepEqual(raised.find((group) => group.type === 'cavalry'), plain.find((group) => group.type === 'cavalry'));
  assert.deepEqual(withResearch(plain, undefined), plain);
  assert.deepEqual(armyGroups(balance, bag, null, boost.troops), raised);
});

test('a trained army beats the same army without research', () => {
  const bag: TroopBag = { inf3: 100 };
  const enemy = troopGroups(balance, { inf3: 100 });
  const strong = armyBoost(veteran(), balance).troops;
  let better = 0;
  for (const seed of [1, 2, 3, 4, 5, 6, 7]) {
    const trained = resolveBattle(balance.battle, armyGroups(balance, bag, null, strong), enemy, seed);
    const raw = resolveBattle(balance.battle, armyGroups(balance, bag, null), enemy, seed);
    assert.equal(trained.winner, 'attacker', `seed ${seed}`);
    if (armySize(survivors(trained.attacker)) > armySize(survivors(raw.attacker))) better++;
  }
  assert.equal(better, 7);
});

test('the castle defends with the research of its host; the attacker with his own', () => {
  const march = {
    id: 4,
    ...planAttack(balance, {
      playerId: 1,
      from: { x: 100, y: 100 },
      to: { x: 103, y: 104 },
      targetLevel: 3,
      troops: { inf3: 120 },
      city: createCity(balance, 0),
      now: 1000,
    }),
  };
  const names = { attackerName: 'А', defenderName: 'Б', attackerBeds: 0 };
  const base = dropShield({ ...createCity(balance, 0), buildings: { castle: 10 }, troops: { inf3: 100 } });
  const plain = arriveAtCastle(balance, march, base, 7, names);
  const learned = arriveAtCastle(balance, march, { ...base, research: veteran().research }, 7, names);
  const kept = (step: typeof plain) => armySize(step.defender?.troops ?? {});
  assert.ok(kept(learned) > kept(plain), 'the defender keeps more soldiers with research');
  const strong = arriveAtCastle(balance, march, base, 7, { ...names, attackerBoost: armyBoost(veteran(), balance) });
  assert.ok(armySize(strong.march?.troops ?? {}) > armySize(plain.march?.troops ?? {}), 'the attacker keeps more with his research');
});

test('drill shortens training, field medics add beds, marching columns add soldiers, pack bags add load', () => {
  const city = veteran();
  assert.equal(trainSpeedBonus(city, balance), top('drill'));
  assert.equal(trainTimeSec(city, balance, 'inf1', 50), Math.ceil((balance.troops.inf1.trainSec * 50) / (1 + top('drill'))));
  const check = checkTrain(city, balance, 'inf1', 50);
  assert.ok(check.ok && check.timeSec === trainTimeSec(city, balance, 'inf1', 50));
  assert.equal(trainTimeSec(createCity(balance, 0), balance, 'inf1', 7), balance.troops.inf1.trainSec * 7);

  assert.equal(hospitalBonus(city, balance), top('medics'));
  const beds = balance.hospital.capacityByLevel[9]!;
  assert.equal(hospitalCapacity(city, balance), Math.floor((beds * (100 + Math.round(top('medics') * 100))) / 100));
  assert.equal(hospitalCapacity({ ...city, research: {} }, balance), beds);

  assert.equal(marchSizeBonus(city, balance), top('columns'));
  const size = balance.army.marchSizeByCastleLevel[24]!;
  assert.equal(marchSizeOf({ ...city, research: {} }, balance), size);
  assert.equal(marchSizeOf(city, balance), armyMarchSize(balance, 25, 0, top('columns')));
  assert.ok(marchSizeOf(city, balance, 3) > marchSizeOf(city, balance), 'the alliance centre adds on top');

  const bag: TroopBag = { inf1: 100 };
  assert.equal(armyLoad(balance, bag, null, top('packs')), Math.floor(armyLoad(balance, bag) * (1 + top('packs'))));
  assert.equal(forageCapacity(balance, bag, null, top('packs')), armyLoad(balance, bag, null, top('packs')));
  const forage = planForage(balance, {
    playerId: 1,
    from: { x: 10, y: 10 },
    to: { x: 12, y: 10 },
    resource: 'food',
    nodeLevel: 1,
    troops: bag,
    city,
    now: 0,
  });
  assert.equal(forage.capacity, armyLoad(balance, bag, null, top('packs')));
});

test('tiers 5 and 6 need their research in the academy as well as the building', () => {
  const city = veteran({ research: {} });
  assert.equal(tierOpen(city, balance, 4), true);
  assert.equal(tierOpen(city, balance, 5), false);
  assert.deepEqual(checkTrain(city, balance, 'inf5', 1), { ok: false, reason: 'research', needResearch: 'guards' });
  assert.deepEqual(checkTrain(city, balance, 'cav6', 1), { ok: false, reason: 'research', needResearch: 'throneGuards' });
  assert.ok(checkTrain(city, balance, 'inf4', 1).ok);
  const guards = { ...city, research: { guards: 1 } };
  assert.ok(checkTrain(guards, balance, 'arc5', 1).ok);
  assert.equal(checkTrain(guards, balance, 'arc6', 1).ok, false);
  // The building is asked first: without it the research is not the reason.
  const low = { ...guards, buildings: { ...guards.buildings, barracks: 10 } };
  assert.deepEqual(checkTrain(low, balance, 'inf5', 1), { ok: false, reason: 'building_level', needLevel: balance.troops.inf5.buildingLevel });
});

test('the scout camp: more scouts, faster and farther-seeing with its level; without it as before (Р-137)', () => {
  const city = createCity(balance, 0);
  const levels = balance.buildings.scoutCamp.levels;
  assert.equal(scoutSlots(city, balance), balance.pvp.scoutSlots);
  assert.equal(scoutSpeedBonus(city, balance), 0);
  assert.equal(scoutSightBonus(city, balance), 0);
  let before = { slots: 0, speed: -1, sight: -1 };
  for (let level = 1; level <= levels.length; level++) {
    const camp: CityState = { ...city, buildings: { ...city.buildings, scoutCamp: level } };
    const now = { slots: scoutSlots(camp, balance), speed: scoutSpeedBonus(camp, balance), sight: scoutSightBonus(camp, balance) };
    assert.ok(now.slots >= balance.pvp.scoutSlots && now.slots >= before.slots, `level ${level}: never fewer scouts`);
    assert.ok(now.speed > before.speed && now.sight >= before.sight, `level ${level}: every level gives something`);
    before = now;
  }
  assert.equal(before.slots, levels[levels.length - 1]!.scouts);
});

test("the builder's hut speeds up building a little, more with every few levels, and adds to research and VIP (Р-138)", () => {
  const levels = balance.buildings.builderHut.levels;
  assert.equal(levels.length, balance.maxLevel);
  assert.equal(balance.buildings.builderHut.unlockCastleLevel, 2);
  for (let i = 1; i < levels.length; i++) assert.ok(levels[i]!.buildSpeedPct! >= levels[i - 1]!.buildSpeedPct!);
  // Modest: well below the architecture research and VIP 10 together.
  assert.equal(levels[levels.length - 1]!.buildSpeedPct, 10);

  const city = { ...createCity(balance, 0), buildings: { castle: 10 } };
  assert.equal(builderHutBonus(city, balance), 0);
  const withHut = { ...city, buildings: { castle: 10, builderHut: 30 } };
  assert.equal(builderHutBonus(withHut, balance), 0.1);
  assert.equal(buildSpeedBonus(withHut, balance), buildSpeedBonus(city, balance) + 0.1);
  // Levels past the table read its last row; a broken level reads as none.
  assert.equal(builderHutBonus({ ...city, buildings: { builderHut: 99 } }, balance), 0.1);
  assert.equal(builderHutBonus({ ...city, buildings: { builderHut: Number.NaN } }, balance), 0);
  // Every build of the city is shorter with the hut.
  assert.ok(buildTimeSec(withHut, balance, 10_000) < buildTimeSec(city, balance, 10_000));
});
