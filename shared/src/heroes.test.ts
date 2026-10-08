import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { HERO_IDS } from './balance/types.ts';
import type { TroopBag } from './balance/types.ts';
import { validateBalance } from './balance/validate.ts';
import { resolveBattle, troopGroups } from './battle.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import {
  armyGroups,
  battleXp,
  checkHero,
  defenceHeroes,
  forgeGear,
  heroPower,
  heroSkillBonus,
  hireHero,
  sparedOf,
  grantHeroXp,
  heroBonus,
  heroCard,
  heroComesHome,
  heroLevel,
  heroesAtHome,
  sendHero,
  suggestHero,
  withHeroes,
} from './heroes.ts';
import type { BattleHero } from './heroes.ts';
import { armyLoad, armyTravelMs, arriveAtMonster, forecastHunt, lootFor, monsterOf, planHunt } from './hunt.ts';
import type { March } from './march.ts';
import { arriveAsScout, arriveAtCastle, dropShield, forecastSiege, planAttack, planScout } from './siege.ts';

const balance = loadBalance();
const table = balance.heroes.xpByLevel;

function cityWith(patch: Partial<CityState>): CityState {
  return dropShield({ ...createCity(balance, 0), ...patch });
}

test('a hero grows with experience and stops at the top of the table', () => {
  assert.equal(heroLevel(balance, 0), 1);
  assert.equal(heroLevel(balance, table[1]! - 1), 1);
  assert.equal(heroLevel(balance, table[1]!), 2);
  assert.equal(heroLevel(balance, table[table.length - 1]!), table.length);
  assert.equal(heroLevel(balance, 1e12), table.length);
  for (const bad of [Number.NaN, -5, Number.NEGATIVE_INFINITY]) assert.equal(heroLevel(balance, bad), 1);

  const pct = balance.heroes.list.warlord.bonusPctPerLevel / 100;
  assert.equal(heroBonus(balance, { id: 'warlord', level: 1 }), pct);
  assert.equal(heroBonus(balance, { id: 'warlord', level: 4 }), 4 * pct);
  // A level from outside (a march saved long ago, a broken number) never gives more than the top one.
  assert.equal(heroBonus(balance, { id: 'warlord', level: 999 }), table.length * pct);
  assert.equal(heroBonus(balance, { id: 'warlord', level: Number.NaN }), pct);
  assert.equal(heroBonus(balance, { id: 'warlord', level: -3 }), pct);
});

test('heroes join when the hall of heroes reaches their level; a city saved before heroes has none away', () => {
  const none = cityWith({ buildings: { castle: 4 } });
  assert.deepEqual(heroesAtHome(none, balance), []);
  assert.equal(heroCard(none, balance, 'warlord').unlocked, false);
  assert.deepEqual(checkHero(none, balance, 'warlord'), { ok: false, reason: 'hero_locked' });

  const one = cityWith({ buildings: { castle: 4, heroHall: 1 } });
  assert.deepEqual(heroesAtHome(one, balance), [{ id: 'warlord', level: 1 }]);
  assert.deepEqual(checkHero(one, balance, 'warlord'), { ok: true, hero: { id: 'warlord', level: 1 } });
  assert.deepEqual(checkHero(one, balance, 'huntress'), { ok: false, reason: 'hero_locked' });
  for (const bad of ['dragon', '', 5, null, undefined, {}, ['warlord'], '__proto__', 'constructor']) {
    assert.deepEqual(checkHero(one, balance, bad), { ok: false, reason: 'unknown_hero' }, JSON.stringify(bad));
  }

  const all = cityWith({ buildings: { castle: 5, heroHall: 3 }, heroes: { huntress: { xp: table[2]! } } });
  assert.deepEqual(heroesAtHome(all, balance), [
    { id: 'warlord', level: 1 },
    { id: 'huntress', level: 3 },
    { id: 'rider', level: 1 },
  ]);
  const card = heroCard(all, balance, 'huntress');
  assert.deepEqual(card, {
    id: 'huntress',
    unlocked: true,
    away: false,
    level: 3,
    xp: table[2]!,
    nextLevelXp: table[3]!,
    heldBack: false,
    bonus: heroBonus(balance, { id: 'huntress', level: 3 }),
    gear: { weapon: 0, armor: 0 },
    skill: balance.heroes.list.huntress.skill,
    skillBonus: 0,
    hireCost: null,
  });
  assert.equal(heroCard(cityWith({ buildings: { castle: balance.maxLevel, heroHall: balance.maxLevel }, heroes: { rider: { xp: 1e9 } } }), balance, 'rider').nextLevelXp, null);

  // A hero grows no higher than the hall of heroes: the experience waits for the hall.
  const small = cityWith({ buildings: { castle: 5, heroHall: 2 }, heroes: { warlord: { xp: table[5]! } } });
  const held = heroCard(small, balance, 'warlord');
  assert.equal(held.level, 2);
  assert.equal(held.heldBack, true);
  assert.equal(held.bonus, heroBonus(balance, { id: 'warlord', level: 2 }));
  assert.deepEqual(checkHero(small, balance, 'warlord'), { ok: true, hero: { id: 'warlord', level: 2 } });
  assert.deepEqual(heroesAtHome(small, balance)[0], { id: 'warlord', level: 2 });
  const grown = heroCard({ ...small, buildings: { castle: 6, heroHall: 6 } }, balance, 'warlord');
  assert.equal(grown.level, 6);
  assert.equal(grown.heldBack, false);
});

test('a hero leaves with a march, cannot lead a second one, and comes back', () => {
  const home = cityWith({ buildings: { castle: 5, heroHall: 2 }, heroes: { warlord: { xp: 40 } } });
  const gone = sendHero(home, 'warlord');
  assert.deepEqual(gone.heroes, { warlord: { xp: 40, away: true } });
  assert.deepEqual(checkHero(gone, balance, 'warlord'), { ok: false, reason: 'hero_away' });
  assert.deepEqual(heroesAtHome(gone, balance), [{ id: 'huntress', level: 1 }]);
  // He learns while he is away and keeps it when he is back.
  const wiser = grantHeroXp(gone, 'warlord', 15.9);
  assert.deepEqual(wiser.heroes!.warlord, { xp: 55, away: true });
  const back = heroComesHome(wiser, 'warlord');
  assert.deepEqual(back.heroes!.warlord, { xp: 55 });
  assert.equal(heroComesHome(back, 'warlord'), back, 'already home: nothing changes');
  for (const nothing of [0, -5, Number.NaN]) assert.equal(grantHeroXp(back, 'warlord', nothing), back);
  // The first experience of a hero the city has no record of.
  assert.deepEqual(grantHeroXp(home, 'huntress', 7).heroes!.huntress, { xp: 7 });
  assert.deepEqual(home.heroes, { warlord: { xp: 40 } }, 'the input is not changed');
});

test('a hero makes only his own troop type stronger; several heroes add up', () => {
  const troops: TroopBag = { inf1: 10, arc1: 10, cav1: 10 };
  const plain = troopGroups(balance, troops);
  const led = armyGroups(balance, troops, { id: 'warlord', level: 5 });
  const k = 1 + heroBonus(balance, { id: 'warlord', level: 5 });
  assert.equal(led[0]!.attack, plain[0]!.attack * k);
  assert.equal(led[0]!.defense, plain[0]!.defense * k);
  assert.equal(led[0]!.health, plain[0]!.health);
  assert.equal(led[0]!.count, 10);
  assert.deepEqual(led.slice(1), plain.slice(1));
  assert.deepEqual(armyGroups(balance, troops, null), plain);
  assert.deepEqual(armyGroups(balance, troops, undefined), plain);

  const both = withHeroes(balance, plain, [
    { id: 'huntress', level: 2 },
    { id: 'huntress', level: 3 },
    { id: 'rider', level: 1 },
  ]);
  assert.equal(both[1]!.attack, plain[1]!.attack * (1 + heroBonus(balance, { id: 'huntress', level: 5 })));
  assert.equal(both[2]!.attack, plain[2]!.attack * (1 + heroBonus(balance, { id: 'rider', level: 1 })));
  assert.deepEqual(both[0], plain[0]);
});

test('experience counts the fallen enemies, higher ranks for more', () => {
  const fallen = [
    { key: 'inf1', name: '', type: 'infantry' as const, before: 10, after: 4 },
    { key: 'arc2', name: '', type: 'archers' as const, before: 5, after: 5 },
    { key: 'cav3', name: '', type: 'cavalry' as const, before: 3, after: 0 },
    { key: 'monster', name: '', type: 'infantry' as const, before: 12, after: 2 },
  ];
  assert.equal(battleXp(balance, fallen), (6 * 1 + 0 + 3 * balance.troops.cav3.tier + 10) * balance.heroes.xpPerKill);
  assert.equal(battleXp(balance, []), 0);
});

test('the suggested hero is the one at home whose troops are the most numerous in the army', () => {
  const city = cityWith({ buildings: { castle: 5, heroHall: 3 } });
  assert.equal(suggestHero(city, balance, { inf1: 5, arc1: 6 }), 'huntress');
  assert.equal(suggestHero(city, balance, { inf1: 6, inf2: 1, arc1: 6 }), 'warlord');
  assert.equal(suggestHero(sendHero(city, 'huntress'), balance, { inf1: 5, arc1: 6 }), 'warlord');
  assert.equal(suggestHero(city, balance, {}), null);
  assert.equal(suggestHero(cityWith({ buildings: { castle: 5, heroHall: 1 } }), balance, { cav1: 9 }), null, 'a hero with nobody to lead is not suggested');
  assert.equal(suggestHero(cityWith({}), balance, { inf1: 5 }), null);
});

function hunt(troops: TroopBag, level: number, hero?: BattleHero): March {
  return { id: 1, ...planHunt(balance, { playerId: 1, from: { x: 5, y: 5 }, to: { x: 8, y: 5 }, monsterLevel: level, troops, hero, city: createCity(balance, 0), now: 0 }) };
}

test('a hunt led by a hero: the same battle the forecast plays, and the hero learns from it', () => {
  const troops: TroopBag = { inf1: 20 };
  const hero = { id: 'warlord' as const, level: 10 };
  const alone = hunt(troops, 10);
  assert.equal(alone.hero, undefined);
  const led = hunt(troops, 10, hero);
  assert.deepEqual(led.hero, hero);

  const monster = monsterOf(balance, 10);
  for (const seed of [1, 2, 3, 77]) {
    const plain = arriveAtMonster(balance, alone, true, seed);
    const heroic = arriveAtMonster(balance, led, true, seed);
    assert.equal(plain.report.hero, undefined);
    assert.deepEqual(heroic.report.hero, { ...hero, xp: battleXp(balance, heroic.report.battle!.defender) });
    assert.ok(heroic.report.hero!.xp > 0);
    const lostPlain = 20 - (plain.march?.troops?.inf1 ?? 0);
    const lostHeroic = 20 - (heroic.march?.troops?.inf1 ?? 0);
    assert.ok(lostHeroic <= lostPlain, `seed ${seed}: with the hero ${lostHeroic} lost, without ${lostPlain}`);
    assert.deepEqual(heroic.march?.hero, hero, 'he walks home with the survivors');
  }
  // The forecast with the hero is never worse than without, and for some army it is better.
  let better = false;
  for (let n = 2; n <= 30; n += 2) {
    const without = forecastHunt(balance, { inf1: n }, monster);
    const withHero = forecastHunt(balance, { inf1: n }, monster, hero);
    assert.ok(withHero.losses <= without.losses);
    if (withHero.verdict !== without.verdict || withHero.losses < without.losses) better = true;
  }
  assert.ok(better);
  // A camp that is gone teaches nothing.
  assert.equal(arriveAtMonster(balance, led, false, 1).report.hero, undefined);
});

function attack(troops: TroopBag, hero?: BattleHero): March {
  return { id: 2, ...planAttack(balance, { playerId: 1, from: { x: 5, y: 5 }, to: { x: 8, y: 5 }, targetLevel: 4, troops, hero, city: createCity(balance, 0), now: 0 }) };
}
const names = { attackerName: 'А', defenderName: 'Б', attackerBeds: 0 };

test('heroes at home lead the defence and learn from it; those away do not', () => {
  const garrison: TroopBag = { arc1: 30 };
  const base = { buildings: { castle: 6, heroHall: 6, wall: 2 }, troops: garrison };
  const ledCity = cityWith({ ...base, heroes: { huntress: { xp: table[5]! }, rider: { xp: 3 } } });
  const emptyHall = cityWith({ ...base, buildings: { castle: 6, wall: 2 } });
  const awayCity = sendHero(ledCity, 'huntress');
  const army = attack({ inf1: 60 }, { id: 'warlord', level: 3 });

  const led = arriveAtCastle(balance, army, ledCity, 5, names);
  const bare = arriveAtCastle(balance, army, emptyHall, 5, names);
  const away = arriveAtCastle(balance, army, awayCity, 5, names);
  const fallenOf = (step: typeof led): number => step.attackerReport.battle!.attacker.reduce((n, g) => n + g.before - g.after, 0);
  assert.ok(fallenOf(led) > fallenOf(bare), 'the huntress makes the archers deadlier');
  // With the huntress away the archers fight as without her (the rider at home leads no archers).
  assert.deepEqual(away.attackerReport.battle, bare.attackerReport.battle);

  // The reports name the heroes of both sides.
  assert.deepEqual(led.attackerReport.defenderHeroes, [
    { id: 'warlord', level: 1 },
    { id: 'huntress', level: 6 },
    { id: 'rider', level: 1 },
  ]);
  assert.deepEqual(led.defenderReport!.attackerHero, { id: 'warlord', level: 3 });
  assert.deepEqual(led.attackerReport.hero, { id: 'warlord', level: 3, xp: battleXp(balance, led.attackerReport.battle!.defender) });
  const xp = battleXp(balance, led.attackerReport.battle!.attacker);
  assert.ok(xp > 0);
  // Only the hero whose soldiers stood on the wall has learnt: the garrison was all archers.
  // The heroes for hire are not in this castle: nobody hired them.
  const joined = HERO_IDS.filter((id) => balance.heroes.list[id].hireCost === undefined);
  assert.deepEqual(led.defenderReport!.heroes, joined.map((id) => ({ id, level: id === 'huntress' ? 6 : 1, xp: id === 'huntress' ? xp : 0 })));
  assert.equal(led.defender!.heroes!.huntress!.xp, table[5]! + xp);
  assert.equal(led.defender!.heroes!.rider!.xp, 3);
  assert.equal(led.defender!.heroes!.warlord, undefined);
  // With her away nobody at home leads archers: nobody learns.
  assert.deepEqual(away.defender!.heroes!.huntress, { xp: table[5]!, away: true });
  assert.equal(away.defender!.heroes!.rider!.xp, 3);
  assert.deepEqual(away.defenderReport!.heroes!.map((h) => h.xp), [0, 0]);

  // Two heroes with soldiers on the wall share the experience; it is not multiplied.
  const mixed = cityWith({ buildings: { castle: 6, heroHall: 6, wall: 2 }, troops: { arc1: 20, inf1: 20 } });
  const shared = arriveAtCastle(balance, army, mixed, 5, names);
  const whole = battleXp(balance, shared.attackerReport.battle!.attacker);
  assert.deepEqual(shared.defenderReport!.heroes!.map((h) => `${h.id}:${h.xp}`), [`warlord:${Math.floor(whole / 2)}`, `huntress:${Math.floor(whole / 2)}`, 'rider:0']);
  assert.ok(shared.defender!.heroes!.warlord!.xp + shared.defender!.heroes!.huntress!.xp <= whole);
  assert.deepEqual(bare.defenderReport!.heroes, []);
  assert.equal(bare.defender!.heroes, undefined);
  assert.equal(arriveAtCastle(balance, attack({ inf1: 60 }), ledCity, 5, names).defenderReport!.attackerHero, undefined);
});

test('a scout sees the heroes at home, and the forecast with them is the real battle', () => {
  const city = cityWith({ buildings: { castle: 5, heroHall: 4, wall: 3 }, troops: { inf2: 20, arc1: 15 }, heroes: { warlord: { xp: table[3]! }, huntress: { xp: 0, away: true }, rider: { xp: 0, away: true } } });
  const scout = { id: 3, ...planScout(balance, { playerId: 1, from: { x: 5, y: 5 }, to: { x: 8, y: 5 }, targetLevel: 5, city: createCity(balance, 0), now: 0 }) };
  const seen = arriveAsScout(balance, scout, city, names).report;
  assert.deepEqual(seen.heroes, [{ id: 'warlord', level: 4 }]);
  assert.deepEqual(arriveAsScout(balance, scout, null, names).report.heroes, []);

  // What the scout brought, through JSON as it travels to the client, gives the battle the server would play.
  const report = JSON.parse(JSON.stringify(seen)) as typeof seen;
  const hero = { id: 'rider' as const, level: 7 };
  const army: TroopBag = { cav1: 50, inf1: 10 };
  for (const seed of [11, 23, 37]) {
    const real = arriveAtCastle(balance, attack(army, hero), city, seed, names).attackerReport.battle!;
    const groups = withHeroes(
      balance,
      troopGroups(balance, report.troops).map((g) => ({ ...g, defense: g.defense * (1 + balance.pvp.wallDefensePctByLevel[2]! / 100) })),
      report.heroes!,
    );
    assert.deepEqual(resolveBattle(balance.battle, armyGroups(balance, army, hero), groups, seed), real);
  }
  const strong = forecastSiege(balance, army, report.troops, report.wallLevel, hero, report.heroes);
  const blind = forecastSiege(balance, army, report.troops, report.wallLevel);
  assert.ok(['win', 'risky', 'loss'].includes(strong.verdict) && ['win', 'risky', 'loss'].includes(blind.verdict));
  assert.notDeepEqual(strong, blind, 'heroes change the forecast');
});

test('broken hero tables are refused', () => {
  const cases: [string, (b: any) => void, RegExp][] = [
    ['no heroes', (b) => delete b.heroes, /heroes/],
    ['first level', (b) => (b.heroes.xpByLevel[0] = 5), /xpByLevel\[0\]/],
    ['falling table', (b) => (b.heroes.xpByLevel[3] = 10), /xpByLevel\[3\]/],
    ['empty table', (b) => (b.heroes.xpByLevel = []), /xpByLevel/],
    ['missing hero', (b) => delete b.heroes.list.rider, /heroes\.list\.rider/],
    ['type', (b) => (b.heroes.list.warlord.type = 'dragons'), /warlord\.type/],
    ['hall level', (b) => (b.heroes.list.warlord.hallLevel = 99), /warlord\.hallLevel/],
    ['bonus too big', (b) => (b.heroes.list.warlord.bonusPctPerLevel = 50), /bonusPctPerLevel/],
    ['unknown hero', (b) => (b.heroes.list.dragon = { ...b.heroes.list.rider }), /heroes\.list\.dragon/],
    ['negative bonus', (b) => (b.heroes.list.warlord.bonusPctPerLevel = -1), /bonusPctPerLevel/],
    ['xp per kill', (b) => (b.heroes.xpPerKill = 0), /xpPerKill/],
  ];
  for (const [name, breakIt, pattern] of cases) {
    const copy = structuredClone(balance) as any;
    breakIt(copy);
    assert.throws(() => validateBalance(copy), pattern, name);
  }
});

// ---- Skills, gear and hiring

const rich = { food: 1e9, wood: 1e9, stone: 1e9, gold: 1e9 };

test('the march skill opens at its level and grows with the hero', () => {
  const from = balance.heroes.skillFromLevel;
  const def = balance.heroes.list.rider;
  assert.equal(def.skill, 'speed');
  assert.equal(heroSkillBonus(balance, { id: 'rider', level: from - 1 }, 'speed'), 0, 'not yet');
  assert.equal(heroSkillBonus(balance, { id: 'rider', level: from }, 'speed'), (from * def.skillPctPerLevel) / 100);
  assert.equal(heroSkillBonus(balance, { id: 'rider', level: from }, 'load'), 0, 'only his own skill');
  assert.equal(heroSkillBonus(balance, { id: 'rider', level: 999 }, 'speed'), (table.length * def.skillPctPerLevel) / 100, 'never above the top level');
  assert.equal(heroSkillBonus(balance, null, 'speed'), 0);
  // Every hero has one, and the three skills are all there.
  assert.deepEqual(new Set(HERO_IDS.map((id) => balance.heroes.list[id].skill)), new Set(['speed', 'load', 'losses']));
});

test('speed shortens the way, load makes the loot bigger, fewer losses brings the fallen home', () => {
  const top = table.length;
  const city = createCity(balance, 0);
  const troops: TroopBag = { cav1: 20 };
  const slow = armyTravelMs(balance, city, troops, 40);
  const fast = armyTravelMs(balance, city, troops, 40, { id: 'rider', level: top });
  assert.ok(fast < slow, `${fast} < ${slow}`);
  assert.equal(armyTravelMs(balance, city, troops, 40, { id: 'rider', level: 1 }), slow, 'below the skill level nothing changes');
  const march = { id: 1, ...planHunt(balance, { playerId: 1, from: { x: 5, y: 5 }, to: { x: 45, y: 5 }, monsterLevel: 3, troops, hero: { id: 'rider', level: top }, city, now: 0 }) };
  assert.equal(march.arriveAt, fast);

  const load = armyLoad(balance, troops);
  assert.equal(armyLoad(balance, troops, { id: 'huntress', level: top }), Math.floor(load * (1 + heroSkillBonus(balance, { id: 'huntress', level: top }, 'load'))));
  const monster = monsterOf(balance, 10);
  const few: TroopBag = { inf1: 3 };
  const plainLoot = lootFor(balance, monster, few);
  const heavyLoot = lootFor(balance, monster, few, { id: 'huntress', level: top });
  assert.ok((heavyLoot.food ?? 0) + (heavyLoot.wood ?? 0) + (heavyLoot.gold ?? 0) + (heavyLoot.stone ?? 0) > (plainLoot.food ?? 0) + (plainLoot.wood ?? 0) + (plainLoot.gold ?? 0) + (plainLoot.stone ?? 0));

  const share = heroSkillBonus(balance, { id: 'warlord', level: top }, 'losses');
  assert.ok(share > 0 && share < 1);
  assert.deepEqual(sparedOf(balance, { id: 'warlord', level: top }, { inf1: 100, arc1: 3 }), { inf1: Math.floor(100 * share) });
  assert.deepEqual(sparedOf(balance, { id: 'rider', level: top }, { inf1: 100 }), {}, 'another skill saves nobody');

  // In a hunt: the same battle, but some of the fallen walk home. Nobody is lost or made up.
  const led = hunt({ inf1: 8 }, 10, { id: 'warlord', level: top });
  let saw = false;
  for (const seed of [1, 2, 3, 4, 5]) {
    const step = arriveAtMonster(balance, led, true, seed);
    const fallen = step.report.battle!.attacker.reduce((n, g) => n + g.before - g.after, 0);
    const spared = step.report.spared?.inf1 ?? 0;
    assert.equal(spared, Math.floor(fallen * share));
    assert.equal((step.march?.troops?.inf1 ?? 0) + (step.report.lost.inf1 ?? 0), 8);
    if (spared > 0) saw = true;
  }
  assert.ok(saw, 'the fixture needs losses');
});

test('fewer losses at a castle: the fallen attackers come home, the loot is what the survivors carry', () => {
  const top = table.length;
  const target = cityWith({ buildings: { castle: 6, wall: 3, warehouse: 1 }, troops: { arc1: 40 }, resources: { food: 50_000, wood: 50_000, stone: 50_000, gold: 0 } });
  const plain = arriveAtCastle(balance, attack({ inf1: 80 }), target, 9, names);
  const led = arriveAtCastle(balance, attack({ inf1: 80 }, { id: 'warlord', level: top }), target, 9, names);
  const fallen = led.attackerReport.battle!.attacker.reduce((n, g) => n + g.before - g.after, 0);
  const spared = led.attackerReport.spared?.inf1 ?? 0;
  assert.ok(fallen > 0);
  assert.equal(spared, Math.floor(fallen * heroSkillBonus(balance, { id: 'warlord', level: top }, 'losses')));
  assert.equal((led.march?.troops?.inf1 ?? 0) + (led.attackerReport.lost.inf1 ?? 0), 80);
  assert.equal(plain.attackerReport.spared, undefined);
});

test('heroes for hire: the hall must be big enough, the price is paid once, and he joins like the others', () => {
  const def = balance.heroes.list.guardian;
  assert.ok(def.hireCost, 'the guardian is for hire');
  const small = cityWith({ buildings: { castle: 10, heroHall: def.hallLevel - 1 }, resources: rich });
  assert.equal(heroCard(small, balance, 'guardian').unlocked, false);
  assert.deepEqual(hireHero(small, balance, 'guardian'), { ok: false, reason: 'hall_level' });
  const hall = cityWith({ buildings: { castle: 10, heroHall: def.hallLevel }, resources: rich });
  // A hall big enough is not enough: he has to be hired.
  assert.equal(heroCard(hall, balance, 'guardian').unlocked, false);
  assert.deepEqual(heroCard(hall, balance, 'guardian').hireCost, def.hireCost);
  assert.deepEqual(checkHero(hall, balance, 'guardian'), { ok: false, reason: 'hero_locked' });
  assert.deepEqual(hireHero(hall, balance, 'warlord'), { ok: false, reason: 'not_for_hire' });
  for (const bad of ['dragon', null, 5, '__proto__']) assert.deepEqual(hireHero(hall, balance, bad), { ok: false, reason: 'unknown_hero' });
  const poor = cityWith({ buildings: { castle: 10, heroHall: def.hallLevel } });
  assert.deepEqual(hireHero(poor, balance, 'guardian'), { ok: false, reason: 'resources' });

  const hired = hireHero(hall, balance, 'guardian');
  assert.ok(hired.ok);
  assert.equal(hired.city.resources.food, rich.food - (def.hireCost.food ?? 0));
  assert.equal(hired.city.resources.stone, rich.stone - (def.hireCost.stone ?? 0));
  assert.equal(hall.heroes, undefined, 'the input is not changed');
  assert.equal(heroCard(hired.city, balance, 'guardian').unlocked, true);
  assert.equal(heroCard(hired.city, balance, 'guardian').hireCost, null);
  assert.deepEqual(hireHero(hired.city, balance, 'guardian'), { ok: false, reason: 'hero_hired' });
  assert.deepEqual(checkHero(hired.city, balance, 'guardian'), { ok: true, hero: { id: 'guardian', level: 1 } });
  // Leading a march and coming home keeps him hired.
  const back = heroComesHome(sendHero(hired.city, 'guardian'), 'guardian');
  assert.deepEqual(back.heroes!.guardian, { xp: 0, hired: true });
});

test('gear is forged for resources, level by level, as the hall allows; it makes the troops stronger', () => {
  const levels = balance.heroes.gear.levels;
  const city = cityWith({ buildings: { castle: 10, heroHall: levels[1]!.hallLevel }, resources: rich });
  for (const [hero, slot, reason] of [
    ['dragon', 'weapon', 'unknown_hero'],
    ['warlord', 'shield', 'bad_slot'],
    ['guardian', 'weapon', 'hero_locked'],
  ] as const) {
    assert.deepEqual(forgeGear(city, balance, hero, slot), { ok: false, reason });
  }
  const one = forgeGear(city, balance, 'warlord', 'weapon');
  assert.ok(one.ok);
  assert.equal(one.city.resources.food, rich.food - (levels[0]!.cost.food ?? 0));
  const two = forgeGear(one.city, balance, 'warlord', 'weapon');
  assert.ok(two.ok);
  assert.deepEqual(two.city.heroes!.warlord!.gear, { weapon: 2 });
  assert.deepEqual(forgeGear(two.city, balance, 'warlord', 'weapon'), { ok: false, reason: 'hall_level' });
  assert.deepEqual(forgeGear(cityWith({ buildings: { castle: 10, heroHall: 5 }, resources: { food: 0, wood: 0, stone: 0, gold: 0 } }), balance, 'warlord', 'armor'), { ok: false, reason: 'resources' });
  const top = cityWith({ buildings: { castle: 30, heroHall: 30 }, heroes: { warlord: { xp: 0, gear: { weapon: levels.length } } }, resources: rich });
  assert.deepEqual(forgeGear(top, balance, 'warlord', 'weapon'), { ok: false, reason: 'gear_max' });

  // The hero leads with his gear; it raises attack (weapon) and defence (armour) of his type.
  const card = heroCard(two.city, balance, 'warlord');
  assert.deepEqual(card.gear, { weapon: 2, armor: 0 });
  const led = checkHero(two.city, balance, 'warlord');
  assert.ok(led.ok);
  assert.deepEqual(led.hero, { id: 'warlord', level: 1, gear: { weapon: 2 } });
  const power = heroPower(balance, led.hero);
  assert.equal(power.attack, heroBonus(balance, led.hero) + levels[1]!.pct / 100);
  assert.equal(power.defense, heroBonus(balance, led.hero));
  const plain = armyGroups(balance, { inf1: 10 }, { id: 'warlord', level: 1 })[0]!;
  const armed = armyGroups(balance, { inf1: 10 }, led.hero)[0]!;
  assert.ok(armed.attack > plain.attack);
  assert.equal(armed.defense, plain.defense);
  // A march away keeps what he wore; the hero keeps his gear when he leaves and comes back.
  const away = sendHero(two.city, 'warlord');
  assert.deepEqual(away.heroes!.warlord!.gear, { weapon: 2 });
  assert.deepEqual(heroComesHome(away, 'warlord').heroes!.warlord, { xp: 0, gear: { weapon: 2 } });
  // A broken level from an old save gives nothing and never more than the table.
  const broken = cityWith({ buildings: { castle: 10, heroHall: 3 }, heroes: { warlord: { xp: 0, gear: { weapon: Number.NaN, armor: 999 } } } });
  assert.deepEqual(heroCard(broken, balance, 'warlord').gear, { weapon: 0, armor: levels.length });
});

test('the defence is led by the strongest hero of each type, two of one type do not add up', () => {
  const city = cityWith({
    buildings: { castle: 10, heroHall: 10, wall: 1 },
    troops: { inf1: 30 },
    heroes: { warlord: { xp: table[2]! }, guardian: { xp: table[6]!, hired: true } },
  });
  const home = defenceHeroes(city, balance);
  assert.deepEqual(home.map((h) => h.id), ['huntress', 'rider', 'guardian']);
  // With the guardian away, the warlord leads the infantry again.
  assert.deepEqual(defenceHeroes(sendHero(city, 'guardian'), balance).map((h) => h.id), ['warlord', 'huntress', 'rider']);
  // The scout and the battle see the same heroes.
  const army = attack({ cav1: 40 });
  const step = arriveAtCastle(balance, army, city, 3, names);
  assert.deepEqual(step.attackerReport.defenderHeroes, home);
  // The suggestion for a march picks the stronger of two infantry heroes.
  assert.equal(suggestHero(city, balance, { inf1: 5 }), 'guardian');
});

test('a march and a city saved before gear and hiring still work', () => {
  const old = cityWith({ buildings: { castle: 6, heroHall: 6 }, heroes: { warlord: { xp: table[4]!, away: true } } });
  const card = heroCard(old, balance, 'warlord');
  assert.equal(card.level, 5);
  assert.deepEqual(card.gear, { weapon: 0, armor: 0 });
  // An old march carries a hero without gear: the battle is as before plus nothing.
  const march = attack({ inf1: 20 }, { id: 'warlord', level: 5 });
  assert.equal(march.hero!.gear, undefined);
  assert.deepEqual(armyGroups(balance, { inf1: 20 }, march.hero), withHeroes(balance, troopGroups(balance, { inf1: 20 }), [{ id: 'warlord', level: 5 }]));
  assert.deepEqual(heroComesHome(old, 'warlord').heroes!.warlord, { xp: table[4]! });
});
