import { GEAR_SLOTS, HERO_IDS, RESOURCE_IDS, TROOP_IDS } from './balance/types.ts';
import type { Balance, GearSlot, HeroId, HeroSkill, ResourceBag, TroopBag } from './balance/types.ts';
import type { BattleGroup, GroupOutcome } from './battle.ts';
import { troopGroups } from './battle.ts';
import type { TroopBoost } from './bonus.ts';
import { buildingLevel } from './city.ts';
import type { CityState } from './city.ts';
import { armySize, troopCount } from './troops.ts';

/**
 * Heroes. A hero joins the player when the hall of heroes reaches his level (some have to be
 * hired there), leads one march at a time, and makes the soldiers of his own type stronger: in
 * the march he leads and, while he is at home, in the defence of the castle. He grows with the
 * battles he takes part in; his gear is forged in the hall; from a certain level his second
 * skill helps the march he leads (speed, load or fewer losses).
 * Pure rules: the server decides when a battle happens and saves the result.
 */

/** Levels of the hero's gear. A slot with nothing forged is absent. */
export type HeroGear = Partial<Record<GearSlot, number>>;

/** What the city remembers about a hero. A hero the city has no record of has no experience yet. */
export interface HeroState {
  xp: number;
  /** He is leading a march right now. */
  away?: boolean;
  /** A hero for hire has been hired. */
  hired?: boolean;
  gear?: HeroGear;
}

/**
 * A hero as a battle needs him: who, how good and what he wears. A march carries this while he
 * leads it, as it was when the march left. Marches and reports from before gear have no `gear`.
 */
export interface BattleHero {
  id: HeroId;
  level: number;
  gear?: HeroGear;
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

/** Is this hero with the player: the hall of heroes has grown enough, and a hero for hire has been hired? */
export function heroUnlocked(city: CityState, balance: Balance, id: HeroId): boolean {
  const def = balance.heroes.list[id];
  if (buildingLevel(city, 'heroHall') < def.hallLevel) return false;
  return def.hireCost === undefined || city.heroes?.[id]?.hired === true;
}

/** The level of a piece of the hero's gear: a whole number within the table, 0 when nothing is forged. */
export function gearLevel(balance: Balance, gear: HeroGear | undefined, slot: GearSlot): number {
  const level = gear?.[slot];
  if (typeof level !== 'number' || !Number.isFinite(level)) return 0;
  return Math.min(balance.heroes.gear.levels.length, Math.max(0, Math.floor(level)));
}

/** The hero's gear as the city remembers it, cleaned; absent when nothing is forged. */
export function gearOf(city: CityState, balance: Balance, id: HeroId): HeroGear | undefined {
  const gear: HeroGear = {};
  for (const slot of GEAR_SLOTS) {
    const level = gearLevel(balance, city.heroes?.[id]?.gear, slot);
    if (level > 0) gear[slot] = level;
  }
  return Object.keys(gear).length > 0 ? gear : undefined;
}

/** What a piece of gear gives at its level, as a fraction: to attack for the weapon, to defence for armour. */
export function gearBonus(balance: Balance, gear: HeroGear | undefined, slot: GearSlot): number {
  const level = gearLevel(balance, gear, slot);
  return level > 0 ? balance.heroes.gear.levels[level - 1]!.pct / 100 : 0;
}

/** The level of a hero, cut to the table: a broken number never gives more than the top level. */
function cleanLevel(balance: Balance, level: number): number {
  const top = balance.heroes.xpByLevel.length;
  return Number.isFinite(level) ? Math.min(top, Math.max(1, Math.floor(level))) : 1;
}

/**
 * How much the hero's march skill gives, as a fraction, if it is this skill: 0.1 = 10 % faster,
 * 10 % more load, or 10 % of the fallen back home. Nothing below the level where it opens.
 */
export function heroSkillBonus(balance: Balance, hero: BattleHero | null | undefined, skill: HeroSkill): number {
  if (!hero) return 0;
  const def = balance.heroes.list[hero.id];
  if (!def || def.skill !== skill) return 0;
  const level = cleanLevel(balance, hero.level);
  if (level < balance.heroes.skillFromLevel) return 0;
  return (level * def.skillPctPerLevel) / 100;
}

/**
 * The soldiers the hero's skill brings back of those who fell: a share of each troop, rounded
 * down. They come home with the march; the rest of the lost are wounded or dead as before.
 */
export function sparedOf(balance: Balance, hero: BattleHero | null | undefined, lost: TroopBag): TroopBag {
  const share = heroSkillBonus(balance, hero, 'losses');
  const spared: TroopBag = {};
  if (share <= 0) return spared;
  for (const id of TROOP_IDS) {
    const count = Math.floor(troopCount(lost, id) * Math.min(1, share));
    if (count > 0) spared[id] = count;
  }
  return spared;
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
  /** The levels of his gear. */
  gear: Record<GearSlot, number>;
  /** His march skill and what it gives now, as a fraction (0 below the level where it opens). */
  skill: HeroSkill;
  skillBonus: number;
  /** What hiring him costs, while he is waiting to be hired; null for a hero who comes by himself or is hired. */
  hireCost: ResourceBag | null;
}

export function heroCard(city: CityState, balance: Balance, id: HeroId): HeroCard {
  const xp = heroXp(city, id);
  const earned = heroLevel(balance, xp);
  const level = Math.min(earned, Math.max(1, buildingLevel(city, 'heroHall')));
  const def = balance.heroes.list[id];
  const stored = city.heroes?.[id]?.gear;
  const hired = def.hireCost === undefined || city.heroes?.[id]?.hired === true;
  return {
    id,
    unlocked: heroUnlocked(city, balance, id),
    away: city.heroes?.[id]?.away === true,
    level,
    xp,
    nextLevelXp: balance.heroes.xpByLevel[level] ?? null,
    heldBack: earned > level,
    bonus: heroBonus(balance, { id, level }),
    gear: { weapon: gearLevel(balance, stored, 'weapon'), armor: gearLevel(balance, stored, 'armor') },
    skill: def.skill,
    skillBonus: heroSkillBonus(balance, { id, level }, def.skill),
    hireCost: hired ? null : (def.hireCost ?? null),
  };
}

/** How much stronger the hero's level makes his troops, as a fraction: 0.04 = +4 %. Gear comes on top. */
export function heroBonus(balance: Balance, hero: BattleHero): number {
  return (cleanLevel(balance, hero.level) * balance.heroes.list[hero.id].bonusPctPerLevel) / 100;
}

/** The whole bonus of the hero to the attack and to the defence of his troops: his level and his gear. */
export function heroPower(balance: Balance, hero: BattleHero): { attack: number; defense: number } {
  const level = heroBonus(balance, hero);
  return { attack: level + gearBonus(balance, hero.gear, 'weapon'), defense: level + gearBonus(balance, hero.gear, 'armor') };
}

/** The groups as they fight under these heroes: attack and defence of each hero's troop type are raised. */
export function withHeroes(balance: Balance, groups: BattleGroup[], heroes: readonly BattleHero[]): BattleGroup[] {
  if (heroes.length === 0) return groups;
  return groups.map((group) => {
    let attack = 0;
    let defense = 0;
    for (const hero of heroes) {
      if (balance.heroes.list[hero.id]?.type !== group.type) continue;
      const power = heroPower(balance, hero);
      attack += power.attack;
      defense += power.defense;
    }
    return attack > 0 || defense > 0 ? { ...group, attack: group.attack * (1 + attack), defense: group.defense * (1 + defense) } : group;
  });
}

/** The groups as the research of their city makes them fight (Р-108). Heroes come on top of it. */
export function withResearch(groups: BattleGroup[], boost: TroopBoost | undefined): BattleGroup[] {
  if (!boost) return groups;
  return groups.map((group) => {
    const own = boost[group.type];
    if (!own || (own.attack <= 0 && own.defense <= 0 && own.health <= 0)) return group;
    return {
      ...group,
      attack: group.attack * (1 + Math.max(0, own.attack)),
      defense: group.defense * (1 + Math.max(0, own.defense)),
      health: group.health * (1 + Math.max(0, own.health)),
    };
  });
}

/**
 * An army on the march as it fights: its soldiers as the research of its owner makes them, led by
 * its hero if it has one.
 */
export function armyGroups(balance: Balance, troops: TroopBag, hero: BattleHero | null | undefined, boost?: TroopBoost): BattleGroup[] {
  return withHeroes(balance, withResearch(troopGroups(balance, troops), boost), hero ? [hero] : []);
}

/** The hero as a battle sees him right now: his level and his gear. */
function battleHero(city: CityState, balance: Balance, id: HeroId, level: number): BattleHero {
  const gear = gearOf(city, balance, id);
  return gear ? { id, level, gear } : { id, level };
}

/** The heroes who are in the castle: any of them may lead a march. */
export function heroesAtHome(city: CityState, balance: Balance): BattleHero[] {
  const home: BattleHero[] = [];
  for (const id of HERO_IDS) {
    const card = heroCard(city, balance, id);
    if (card.unlocked && !card.away) home.push(battleHero(city, balance, id, card.level));
  }
  return home;
}

/**
 * The heroes who lead the defence of the castle: of those at home, the strongest of each troop
 * type. Two heroes of one type do not add up: hiring one more must not double the wall.
 */
export function defenceHeroes(city: CityState, balance: Balance): BattleHero[] {
  const best = new Map<string, { hero: BattleHero; power: number }>();
  for (const hero of heroesAtHome(city, balance)) {
    const type = balance.heroes.list[hero.id].type;
    const power = heroPower(balance, hero);
    const total = power.attack + power.defense;
    const was = best.get(type);
    if (!was || total > was.power) best.set(type, { hero, power: total });
  }
  // In the order of the hero table, as before.
  return HERO_IDS.flatMap((id) => [...best.values()].filter((entry) => entry.hero.id === id).map((entry) => entry.hero));
}

export type HeroBlock = 'unknown_hero' | 'hero_locked' | 'hero_away';

/** May this hero lead a march that leaves right now? */
export function checkHero(city: CityState, balance: Balance, id: unknown): { ok: true; hero: BattleHero } | { ok: false; reason: HeroBlock } {
  if (!isHeroId(id)) return { ok: false, reason: 'unknown_hero' };
  const card = heroCard(city, balance, id);
  if (!card.unlocked) return { ok: false, reason: 'hero_locked' };
  if (card.away) return { ok: false, reason: 'hero_away' };
  return { ok: true, hero: battleHero(city, balance, id, card.level) };
}

/** The hero leaves with a march. */
export function sendHero(city: CityState, id: HeroId): CityState {
  return { ...city, heroes: { ...city.heroes, [id]: { ...city.heroes?.[id], xp: heroXp(city, id), away: true } } };
}

/** The hero is back in the castle: his march came home, or nobody of it lived. */
export function heroComesHome(city: CityState, id: HeroId): CityState {
  const state = city.heroes?.[id];
  if (state?.away !== true) return city;
  const { away: _away, ...rest } = state;
  return { ...city, heroes: { ...city.heroes, [id]: { ...rest, xp: heroXp(city, id) } } };
}

export type HireBlock = 'unknown_hero' | 'not_for_hire' | 'hero_hired' | 'hall_level' | 'resources';

/** Hires a hero for hire, for resources. Call on a city advanced to now. */
export function hireHero(city: CityState, balance: Balance, id: unknown): { ok: true; city: CityState } | { ok: false; reason: HireBlock } {
  if (!isHeroId(id)) return { ok: false, reason: 'unknown_hero' };
  const def = balance.heroes.list[id];
  if (def.hireCost === undefined) return { ok: false, reason: 'not_for_hire' };
  if (city.heroes?.[id]?.hired === true) return { ok: false, reason: 'hero_hired' };
  if (buildingLevel(city, 'heroHall') < def.hallLevel) return { ok: false, reason: 'hall_level' };
  const paid = pay(city, def.hireCost);
  if (!paid) return { ok: false, reason: 'resources' };
  return { ok: true, city: { ...paid, heroes: { ...city.heroes, [id]: { ...city.heroes?.[id], xp: heroXp(city, id), hired: true } } } };
}

export type ForgeBlock = 'unknown_hero' | 'bad_slot' | 'hero_locked' | 'gear_max' | 'hall_level' | 'resources';

export function isGearSlot(value: unknown): value is GearSlot {
  return typeof value === 'string' && (GEAR_SLOTS as readonly string[]).includes(value);
}

/** The next level of a piece of gear: what it costs and what hall it needs; null at the top. */
export function nextGear(balance: Balance, gear: HeroGear | undefined, slot: GearSlot): { level: number; cost: ResourceBag; hallLevel: number; pct: number } | null {
  const level = gearLevel(balance, gear, slot) + 1;
  const row = balance.heroes.gear.levels[level - 1];
  return row ? { level, ...row } : null;
}

/**
 * Forges the next level of a piece of the hero's gear, for resources, at once. A hero on a march
 * may get it too: the march goes on with what he wore when it left. Call on a city advanced to now.
 */
export function forgeGear(city: CityState, balance: Balance, id: unknown, slot: unknown): { ok: true; city: CityState } | { ok: false; reason: ForgeBlock } {
  if (!isHeroId(id)) return { ok: false, reason: 'unknown_hero' };
  if (!isGearSlot(slot)) return { ok: false, reason: 'bad_slot' };
  if (!heroUnlocked(city, balance, id)) return { ok: false, reason: 'hero_locked' };
  const state = city.heroes?.[id];
  const next = nextGear(balance, state?.gear, slot);
  if (!next) return { ok: false, reason: 'gear_max' };
  if (buildingLevel(city, 'heroHall') < next.hallLevel) return { ok: false, reason: 'hall_level' };
  const paid = pay(city, next.cost);
  if (!paid) return { ok: false, reason: 'resources' };
  const gear = { ...state?.gear, [slot]: next.level };
  return { ok: true, city: { ...paid, heroes: { ...city.heroes, [id]: { ...state, xp: heroXp(city, id), gear } } } };
}

/** The city with the price taken from its stock, or null when it has not got enough. */
function pay(city: CityState, cost: ResourceBag): CityState | null {
  const resources = { ...city.resources };
  for (const res of RESOURCE_IDS) {
    const price = cost[res] ?? 0;
    if (resources[res] < price) return null;
    resources[res] -= price;
  }
  return { ...city, resources };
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

/**
 * The hero at home who would help this army most: the one whose troop type has the most soldiers
 * in it; of two such heroes, the stronger one.
 */
export function suggestHero(city: CityState, balance: Balance, troops: TroopBag): HeroId | null {
  let best: HeroId | null = null;
  let bestCount = 0;
  let bestPower = 0;
  if (armySize(troops) === 0) return null;
  for (const hero of heroesAtHome(city, balance)) {
    let count = 0;
    for (const id of TROOP_IDS) {
      if (balance.troops[id].type === balance.heroes.list[hero.id].type) count += troopCount(troops, id);
    }
    const power = heroPower(balance, hero);
    const total = power.attack + power.defense;
    if (count > bestCount || (count === bestCount && count > 0 && total > bestPower)) {
      best = hero.id;
      bestCount = count;
      bestPower = total;
    }
  }
  return best;
}
