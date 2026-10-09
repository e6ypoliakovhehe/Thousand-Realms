import { RESOURCE_IDS, TROOP_IDS } from './balance/types.ts';
import type { Balance, ItemBag, MonsterDef, ResourceBag, TroopBag } from './balance/types.ts';
import { monsterGroups, resolveBattle, survivors } from './battle.ts';
import type { BattleGroup, BattleResult } from './battle.ts';
import { NO_BOOST, marchSpeedBonus } from './bonus.ts';
import type { ArmyBoost, TroopBoost } from './bonus.ts';
import type { CityState } from './city.ts';
import { armyGroups, battleXp, heroSkillBonus, sparedOf } from './heroes.ts';
import type { BattleHero } from './heroes.ts';
import { splitLosses } from './hospital.ts';
import { roadLength, travelMs, withVia } from './march.ts';
import type { Point } from './march.ts';
import type { March } from './march.ts';
import { addTroops, armySize, fighterPower, takeTroops, troopCount } from './troops.ts';

/**
 * Hunting: an army marches to a monster camp, fights on arrival and carries the loot home.
 * Pure rules; the server decides whether the camp is still there and stores the report.
 */

/**
 * The camp of a given level and kind (the subtype of its tile). Levels above the table use its
 * last row; an unknown kind is the first one. The level decides how strong the camp is and what it
 * gives; the kind decides which troops its fighters are and what they are called.
 */
export function monsterOf(balance: Balance, level: number, kind = 0): MonsterDef {
  const { levels, kinds, bandLevels } = balance.monsters;
  const at = Math.min(Math.max(level, 1), levels.length);
  const family = kinds[kind] ?? kinds[0]!;
  const name = family.names[Math.min(Math.floor((at - 1) / bandLevels), family.names.length - 1)]!;
  return { ...levels[at - 1]!, name, type: family.type };
}

export function monsterPower(balance: Balance, monster: MonsterDef): number {
  return Math.round(monster.count * fighterPower(balance, monster.attack, monster.defense, monster.health));
}

/** An army moves at the speed of its slowest soldier, tiles per minute. */
export function armySpeed(balance: Balance, troops: TroopBag): number {
  let slowest = Infinity;
  for (const id of TROOP_IDS) {
    if (troopCount(troops, id) > 0) slowest = Math.min(slowest, balance.troops[id].speed);
  }
  return Number.isFinite(slowest) ? slowest : balance.march.speedTilesPerMin;
}

/**
 * How much loot the army can carry; a hero with the load skill and the research of pack bags
 * (`researchLoad`, a fraction) make it carry more.
 */
export function armyLoad(balance: Balance, troops: TroopBag, hero?: BattleHero | null, researchLoad = 0): number {
  let load = 0;
  for (const id of TROOP_IDS) load += troopCount(troops, id) * balance.troops[id].load;
  const bonus = heroSkillBonus(balance, hero, 'load') + Math.max(0, researchLoad);
  return bonus > 0 ? Math.floor(load * (1 + bonus)) : load;
}

/** How long this army of this city travels the distance one way; a hero with the speed skill hurries it. */
export function armyTravelMs(balance: Balance, city: CityState, troops: TroopBag, distance: number, hero?: BattleHero | null): number {
  return travelMs(balance, distance, marchSpeedBonus(city, balance) + heroSkillBonus(balance, hero, 'speed'), armySpeed(balance, troops));
}

/** The reward as far as the survivors (led by this hero) can carry it: every resource is cut by the same share. */
export function lootFor(balance: Balance, monster: MonsterDef, troops: TroopBag, hero?: BattleHero | null, researchLoad = 0): ResourceBag {
  let total = 0;
  for (const res of RESOURCE_IDS) total += monster.reward[res] ?? 0;
  if (total <= 0) return {};
  const share = Math.min(1, armyLoad(balance, troops, hero, researchLoad) / total);
  const loot: ResourceBag = {};
  for (const res of RESOURCE_IDS) {
    const amount = Math.floor((monster.reward[res] ?? 0) * share);
    if (amount > 0) loot[res] = amount;
  }
  return loot;
}

/** A new army march leaving the castle at `now`. The id is assigned by the storage. */
export function planHunt(
  balance: Balance,
  input: {
    playerId: number;
    from: { x: number; y: number };
    to: { x: number; y: number };
    monsterLevel: number;
    troops: TroopBag;
    /** The hero who leads the army, if any. */
    hero?: BattleHero | null;
    /** The city the army leaves from: its research sets the speed. */
    city: CityState;
    now: number;
    /** The turning points of the road through the gates (Р-128). */
    via?: readonly Point[];
  },
): Omit<March, 'id'> {
  const distance = roadLength(input.from, input.to, input.via);
  const arriveAt = input.now + armyTravelMs(balance, input.city, input.troops, distance, input.hero);
  return {
    playerId: input.playerId,
    kind: 'hunt',
    state: 'going',
    fromX: input.from.x,
    fromY: input.from.y,
    toX: input.to.x,
    toY: input.to.y,
    resource: 'food',
    nodeLevel: input.monsterLevel,
    capacity: 0,
    amount: 0,
    troops: input.troops,
    loot: null,
    ...(input.hero ? { hero: input.hero } : {}),
    ...withVia(input.via),
    departAt: input.now,
    arriveAt,
    gatherUntil: null,
    returnAt: null,
    nextEventAt: arriveAt,
  };
}

/** The hero of a march in its report: who led, and what the battle taught him. */
export interface ReportHero extends BattleHero {
  /** Experience gained in this battle. */
  xp: number;
}

export type HuntOutcome = 'won' | 'lost' | 'draw' | 'gone';

/** What the player reads after a hunt. */
export interface HuntReport {
  kind: 'hunt';
  x: number;
  y: number;
  monsterLevel: number;
  monsterName: string;
  /**
   * `gone`: the camp had been destroyed by someone else before the army arrived.
   * `draw`: the camp is destroyed, but no soldier lived to carry the loot home.
   */
  outcome: HuntOutcome;
  battle: BattleResult | null;
  loot: ResourceBag;
  /** Soldiers who did not come back with the march: the dead and the wounded together. */
  lost: TroopBag;
  /** Those of the lost who were carried to the hospital. Absent in reports written before the hospital existed. */
  wounded?: TroopBag;
  /** The fallen whom the hero's skill brought back: they came home with the march, not counted in `lost`. */
  spared?: TroopBag;
  /** The hero who led the army. Absent when it went without one. */
  hero?: ReportHero;
  /** Items the destroyed camp gave: they are in the inventory at once, not carried (Р-113). */
  items?: ItemBag;
}

export interface HuntStep {
  /** The march on its way home, or null when nobody survived. */
  march: March | null;
  report: HuntReport;
}

function turnHome(march: March, troops: TroopBag, loot: ResourceBag | null): March {
  const travel = march.arriveAt - march.departAt;
  return { ...march, state: 'returning', troops, loot, returnAt: march.arriveAt + travel, nextEventAt: march.arriveAt + travel };
}

/**
 * The army arrives. With the camp alive it fights; a camp that is gone sends it home with nothing.
 * `freeBeds` is the room in the player's hospital at this moment: it decides how many of the
 * lost soldiers are wounded rather than dead. `kind` is the kind of the camp, the subtype of its tile.
 */
export function arriveAtMonster(
  balance: Balance,
  march: March,
  campAlive: boolean,
  seed: number,
  freeBeds = 0,
  kind = 0,
  boost: ArmyBoost = NO_BOOST,
): HuntStep {
  const monster = monsterOf(balance, march.nodeLevel, kind);
  const troops = march.troops ?? {};
  const base = { kind: 'hunt' as const, x: march.toX, y: march.toY, monsterLevel: march.nodeLevel, monsterName: monster.name };
  if (!campAlive) {
    return {
      march: turnHome(march, troops, null),
      report: { ...base, outcome: 'gone', battle: null, loot: {}, lost: {}, wounded: {} },
    };
  }

  const battle = resolveBattle(balance.battle, armyGroups(balance, troops, march.hero, boost.troops), monsterGroups(monster), seed);
  const left = survivors(battle.attacker);
  const fallen: TroopBag = {};
  for (const id of TROOP_IDS) {
    const dead = troopCount(troops, id) - troopCount(left, id);
    if (dead > 0) fallen[id] = dead;
  }
  // The hero's skill brings some of the fallen back: they walk home, but carry nothing.
  const spared = sparedOf(balance, march.hero, fallen);
  const lost = takeTroops(fallen, spared) ?? fallen;
  const home = addTroops(left, spared);
  const won = battle.winner === 'attacker';
  const loot = won ? lootFor(balance, monster, left, march.hero, boost.load) : {};
  return {
    march: armySize(home) > 0 ? turnHome(march, home, won ? loot : null) : null,
    report: {
      ...base,
      outcome: won ? 'won' : battle.winner === 'none' ? 'draw' : 'lost',
      battle,
      loot,
      lost,
      wounded: splitLosses(balance, lost, freeBeds).wounded,
      ...(armySize(spared) > 0 ? { spared } : {}),
      ...(march.hero ? { hero: { ...march.hero, xp: battleXp(balance, battle.defender) } } : {}),
    },
  };
}

export interface HuntForecast {
  /** `win`: every sampled battle is won; `loss`: none is; `risky`: it depends on luck. */
  verdict: 'win' | 'risky' | 'loss';
  /** Soldiers lost on average in the sampled battles. */
  losses: number;
}

const FORECAST_SEEDS = [11, 23, 37, 41, 59, 67, 73, 89, 97];

/**
 * What the player can expect from sending this army at this camp. The real battle uses a seed
 * nobody knows in advance, so the forecast runs the same rules over a handful of other seeds.
 */
export function forecastHunt(balance: Balance, troops: TroopBag, monster: MonsterDef, hero?: BattleHero | null, boost?: TroopBoost): HuntForecast {
  return forecastBattle(balance, troops, monsterGroups(monster), hero, boost);
}

/** The forecast of this army, led by this hero, against any defenders, by the real battle rules. */
export function forecastBattle(
  balance: Balance,
  troops: TroopBag,
  defenders: BattleGroup[],
  hero?: BattleHero | null,
  boost?: TroopBoost,
): HuntForecast {
  const army = armyGroups(balance, troops, hero, boost);
  const size = armySize(troops);
  let wins = 0;
  let lost = 0;
  for (const seed of FORECAST_SEEDS) {
    const battle = resolveBattle(balance.battle, army, defenders, seed);
    if (battle.winner === 'attacker') wins++;
    lost += size - armySize(survivors(battle.attacker));
  }
  return {
    verdict: wins === FORECAST_SEEDS.length ? 'win' : wins === 0 ? 'loss' : 'risky',
    losses: Math.round(lost / FORECAST_SEEDS.length),
  };
}
