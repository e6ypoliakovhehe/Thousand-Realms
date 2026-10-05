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
import { arriveAtMonster, forecastHunt, monsterOf, planHunt } from './hunt.ts';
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

function hunt(troops: TroopBag, level: number, hero?: { id: 'warlord' | 'huntress' | 'rider'; level: number }): March {
  return { id: 1, ...planHunt(balance, { playerId: 1, from: { x: 5, y: 5 }, to: { x: 8, y: 5 }, monsterLevel: level, troops, hero, city: createCity(balance, 0), now: 0 }) };
}

test('a hunt led by a hero: the same battle the forecast plays, and the hero learns from it', () => {
  const troops: TroopBag = { inf1: 40 };
  const hero = { id: 'warlord' as const, level: 10 };
  const alone = hunt(troops, 4);
  assert.equal(alone.hero, undefined);
  const led = hunt(troops, 4, hero);
  assert.deepEqual(led.hero, hero);

  const monster = monsterOf(balance, 4);
  for (const seed of [1, 2, 3, 77]) {
    const plain = arriveAtMonster(balance, alone, true, seed);
    const heroic = arriveAtMonster(balance, led, true, seed);
    assert.equal(plain.report.hero, undefined);
    assert.deepEqual(heroic.report.hero, { ...hero, xp: battleXp(balance, heroic.report.battle!.defender) });
    assert.ok(heroic.report.hero!.xp > 0);
    const lostPlain = 40 - (plain.march?.troops?.inf1 ?? 0);
    const lostHeroic = 40 - (heroic.march?.troops?.inf1 ?? 0);
    assert.ok(lostHeroic <= lostPlain, `seed ${seed}: with the hero ${lostHeroic} lost, without ${lostPlain}`);
    assert.deepEqual(heroic.march?.hero, hero, 'he walks home with the survivors');
  }
  // The forecast with the hero is never worse than without, and for some army it is better.
  let better = false;
  for (let n = 5; n <= 60; n += 5) {
    const without = forecastHunt(balance, { inf1: n }, monster);
    const withHero = forecastHunt(balance, { inf1: n }, monster, hero);
    assert.ok(withHero.losses <= without.losses);
    if (withHero.verdict !== without.verdict || withHero.losses < without.losses) better = true;
  }
  assert.ok(better);
  // A camp that is gone teaches nothing.
  assert.equal(arriveAtMonster(balance, led, false, 1).report.hero, undefined);
});

function attack(troops: TroopBag, hero?: { id: 'warlord' | 'huntress' | 'rider'; level: number }): March {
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
  assert.deepEqual(led.defenderReport!.heroes, HERO_IDS.map((id) => ({ id, level: id === 'huntress' ? 6 : 1, xp: id === 'huntress' ? xp : 0 })));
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
