import { HERO_IDS, TROOP_IDS } from './balance/types.ts';
import type { Balance, HeroId, TroopBag } from './balance/types.ts';
import type { BattleGroup, GroupOutcome } from './battle.ts';
import { troopGroups } from './battle.ts';
import { buildingLevel } from './city.ts';
import type { CityState } from './city.ts';
import { troopCount } from './troops.ts';

/**
 * Heroes. A hero joins the player when the hall of heroes reaches his level, leads one march
 * at a time, and makes the soldiers of his own type stronger: in the march he leads and,
 * while he is at home, in the defence of the castle. He grows with the battles he takes part in.
 * Pure rules: the server decides when a battle happens and saves the result.
 */

/** What the city remembers about a hero. A hero the city has no record of has no experience yet. */
export interface HeroState {
  xp: number;
  /** He is leading a march right now. */
  away?: boolean;
}

/** A hero as a battle needs him: who and how good. A march carries this while he leads it. */
export interface BattleHero {
  id: HeroId;
  level: number;
}

export function isHeroId(value: unknown): value is HeroId {
  return typeof value === 'string' && (HERO_IDS as readonly string[]).includes(value);
}

/** The level for an amount of experience: the highest row of the table the hero has reached. */
export function heroLevel(balance: Balance, xp: number): number {
  const table = balance.heroes.xpByLevel;
  let level = 1;
  for (let i = 1; i < table.length; i++) {
    if (xp >= table[i]!) level = i + 1;
  }
  return level;
}

export function heroXp(city: CityState, id: HeroId): number {
  const xp = city.heroes?.[id]?.xp;
  return typeof xp === 'number' && Number.isFinite(xp) && xp > 0 ? xp : 0;
}

/** Has the hall of heroes grown enough for this hero to join? */
export function heroUnlocked(city: CityState, balance: Balance, id: HeroId): boolean {
  return buildingLevel(city, 'heroHall') >= balance.heroes.list[id].hallLevel;
}

export interface HeroCard {
  id: HeroId;
  unlocked: boolean;
  away: boolean;
  /** Never above the level of the hall of heroes: the hall is where a hero grows. */
  level: number;
  xp: number;
  /** Experience at which the next level comes, or null at the top level. */
  nextLevelXp: number | null;
  /** He has the experience for a higher level, but the hall of heroes is too small for it. */
  heldBack: boolean;
  /** Bonus to attack and defence of his troops at this level, as a fraction. */
  bonus: number;
}

export function heroCard(city: CityState, balance: Balance, id: HeroId): HeroCard {
  const xp = heroXp(city, id);
  const earned = heroLevel(balance, xp);
  const level = Math.min(earned, Math.max(1, buildingLevel(city, 'heroHall')));
  return {
    id,
    unlocked: heroUnlocked(city, balance, id),
    away: city.heroes?.[id]?.away === true,
    level,
    xp,
    nextLevelXp: balance.heroes.xpByLevel[level] ?? null,
    heldBack: earned > level,
    bonus: heroBonus(balance, { id, level }),
  };
}

/** How much stronger the hero makes his troops, as a fraction: 0.04 = +4 %. */
export function heroBonus(balance: Balance, hero: BattleHero): number {
  const top = balance.heroes.xpByLevel.length;
  const level = Number.isFinite(hero.level) ? Math.min(top, Math.max(1, Math.floor(hero.level))) : 1;
  return (level * balance.heroes.list[hero.id].bonusPctPerLevel) / 100;
}

/** The groups as they fight under these heroes: attack and defence of each hero's troop type are raised. */
export function withHeroes(balance: Balance, groups: BattleGroup[], heroes: readonly BattleHero[]): BattleGroup[] {
  if (heroes.length === 0) return groups;
  return groups.map((group) => {
    let bonus = 0;
    for (const hero of heroes) {
      if (balance.heroes.list[hero.id]?.type === group.type) bonus += heroBonus(balance, hero);
    }
    return bonus > 0 ? { ...group, attack: group.attack * (1 + bonus), defense: group.defense * (1 + bonus) } : group;
  });
}

/** An army on the march as it fights: its soldiers, led by its hero if it has one. */
export function armyGroups(balance: Balance, troops: TroopBag, hero: BattleHero | null | undefined): BattleGroup[] {
  return withHeroes(balance, troopGroups(balance, troops), hero ? [hero] : []);
}

/** The heroes who are in the castle and defend it. */
export function heroesAtHome(city: CityState, balance: Balance): BattleHero[] {
  const home: BattleHero[] = [];
  for (const id of HERO_IDS) {
    const card = heroCard(city, balance, id);
    if (card.unlocked && !card.away) home.push({ id, level: card.level });
  }
  return home;
}

export type HeroBlock = 'unknown_hero' | 'hero_locked' | 'hero_away';

/** May this hero lead a march that leaves right now? */
export function checkHero(city: CityState, balance: Balance, id: unknown): { ok: true; hero: BattleHero } | { ok: false; reason: HeroBlock } {
  if (!isHeroId(id)) return { ok: false, reason: 'unknown_hero' };
  const card = heroCard(city, balance, id);
  if (!card.unlocked) return { ok: false, reason: 'hero_locked' };
  if (card.away) return { ok: false, reason: 'hero_away' };
  return { ok: true, hero: { id, level: card.level } };
}

/** The hero leaves with a march. */
export function sendHero(city: CityState, id: HeroId): CityState {
  return { ...city, heroes: { ...city.heroes, [id]: { xp: heroXp(city, id), away: true } } };
}

/** The hero is back in the castle: his march came home, or nobody of it lived. */
export function heroComesHome(city: CityState, id: HeroId): CityState {
  if (city.heroes?.[id]?.away !== true) return city;
  return { ...city, heroes: { ...city.heroes, [id]: { xp: heroXp(city, id) } } };
}

/** Adds experience to a hero. Past the top level it is still counted, the level stays. */
export function grantHeroXp(city: CityState, id: HeroId, xp: number): CityState {
  if (!(xp > 0)) return city;
  const state = city.heroes?.[id];
  return { ...city, heroes: { ...city.heroes, [id]: { ...state, xp: heroXp(city, id) + Math.floor(xp) } } };
}

/**
 * Experience for a battle: every enemy fighter taken down counts, a soldier of a higher rank
 * counts for more. A monster counts as rank one.
 */
export function battleXp(balance: Balance, enemy: readonly GroupOutcome[]): number {
  let xp = 0;
  for (const group of enemy) {
    const fallen = Math.max(0, group.before - group.after);
    const rank = (TROOP_IDS as readonly string[]).includes(group.key) ? balance.troops[group.key as (typeof TROOP_IDS)[number]].tier : 1;
    xp += fallen * rank;
  }
  return Math.floor(xp * balance.heroes.xpPerKill);
}

/**
 * The heroes at home who really led somebody in the defence: those whose troop type stood
 * in the garrison. Only they learn from it, and they share what there was to learn.
 */
export function defenceTeachers(balance: Balance, home: readonly BattleHero[], garrison: TroopBag): BattleHero[] {
  return home.filter((hero) => TROOP_IDS.some((id) => balance.troops[id].type === balance.heroes.list[hero.id].type && troopCount(garrison, id) > 0));
}

/** The hero at home who would help this army most: the one whose troop type has the most soldiers in it. */
export function suggestHero(city: CityState, balance: Balance, troops: TroopBag): HeroId | null {
  let best: HeroId | null = null;
  let bestCount = 0;
  for (const hero of heroesAtHome(city, balance)) {
    let count = 0;
    for (const id of TROOP_IDS) {
      if (balance.troops[id].type === balance.heroes.list[hero.id].type) count += troopCount(troops, id);
    }
    if (count > bestCount) {
      best = hero.id;
      bestCount = count;
    }
  }
  return best;
}
