import { cellSeen, emptyFog, FOG_CELL, FOG_SIDE, revealCircle, revealRect } from './fog.ts';
import type { Fog } from './fog.ts';
import { RESOURCE_IDS, TROOP_IDS } from './balance/types.ts';
import type { Balance, ResourceBag, Resources, TroopBag } from './balance/types.ts';
import { resolveBattle, survivors, troopGroups } from './battle.ts';
import type { BattleGroup, BattleResult } from './battle.ts';
import { buildingLevel, castleLevel } from './city.ts';
import type { CityState } from './city.ts';
import { armyGroups, battleXp, defenceHeroes, defenceTeachers, grantHeroXp, sparedOf, withHeroes, withResearch } from './heroes.ts';
import type { BattleHero } from './heroes.ts';
import { admitWounded, hospitalFree, splitLosses } from './hospital.ts';
import { armyLoad, armyTravelMs, forecastBattle } from './hunt.ts';
import type { HuntForecast, ReportHero } from './hunt.ts';
import { armyBoost, scoutSpeedBonus } from './bonus.ts';
import type { ArmyBoost, TroopBoost } from './bonus.ts';
import { shareSurvivors } from './reinforce.ts';
import { roadLength, tileDistance, travelMs, withVia } from './march.ts';
import type { Point } from './march.ts';
import type { March } from './march.ts';
import { areaRoute, areaSquare, scoutRoute } from './map/route.ts';
import type { Route } from './map/route.ts';
import { addTroops, armySize, troopCount } from './troops.ts';

/**
 * Attacks on castles. An army marches to another player's castle and fights the soldiers who
 * are at home there, behind the wall. If the defence is wiped out, the survivors carry away
 * what the warehouse does not protect. Pure rules: the server brings both cities to the moment
 * of the battle, gives the seed and stores the result.
 */

// ---- Shields

/** Can the castle be attacked at `now`? Call on a city already advanced to now. */
export function isShielded(city: CityState, balance: Balance, now: number): boolean {
  if (city.shieldUntil === undefined || now >= city.shieldUntil) return false;
  // The newcomer's shield also ends when the castle has grown out of it.
  if (city.shieldNewbie && castleLevel(city) >= balance.pvp.newbieShieldMaxCastle) return false;
  return true;
}

/**
 * Do scouts see nothing of the castle at `now`? A shield against attacks hides it, and so does a
 * scout shield (Р-119), which leaves the castle open to attack.
 */
export function isHiddenFromScouts(city: CityState, balance: Balance, now: number): boolean {
  return isShielded(city, balance, now) || (typeof city.scoutShieldUntil === 'number' && now < city.scoutShieldUntil);
}

/** Milliseconds of shield left; zero when the castle is open to attack. */
export function shieldLeftMs(city: CityState, balance: Balance, now: number): number {
  return isShielded(city, balance, now) ? (city.shieldUntil ?? now) - now : 0;
}

/** The city without its shield: an attacker gives up his own protection. */
export function dropShield(city: CityState): CityState {
  if (city.shieldUntil === undefined) return city;
  const { shieldUntil: _until, shieldNewbie: _newbie, ...rest } = city;
  return rest;
}

// ---- Cooldown after a successful raid

const tileKey = (x: number, y: number): string => `${x}:${y}`;

/** Milliseconds until this city may attack the castle on the tile again. Zero if it may now. */
export function raidCooldownLeftMs(city: CityState, x: number, y: number, now: number): number {
  return Math.max(0, (city.raided?.[tileKey(x, y)] ?? 0) - now);
}

/** Notes that the city looted the castle on the tile at `at`. Cooldowns that have run out are dropped. */
export function noteRaid(city: CityState, balance: Balance, x: number, y: number, at: number): CityState {
  const span = balance.pvp.repeatAttackCooldownSec * 1000;
  const raided: Record<string, number> = {};
  for (const [key, until] of Object.entries(city.raided ?? {})) {
    if (until > at) raided[key] = until;
  }
  if (span > 0) raided[tileKey(x, y)] = at + span;
  return { ...city, raided };
}

// ---- Wall and warehouse

/** Bonus to the defence of soldiers fighting at home, as a fraction. Zero without a wall. */
export function wallDefenseBonus(city: CityState, balance: Balance): number {
  return wallBonusAt(balance, buildingLevel(city, 'wall'));
}

/** The same for a wall of a known level: a scout brings the level, not the city. */
export function wallBonusAt(balance: Balance, level: number): number {
  if (!(level >= 1)) return 0;
  const table = balance.pvp.wallDefensePctByLevel;
  return (table[Math.min(Math.floor(level), table.length) - 1] ?? 0) / 100;
}

/**
 * The soldiers at home as they fight: as the research of the castle makes them, behind a wall of
 * the given level, led by the heroes who are in the castle.
 */
export function garrisonGroups(
  balance: Balance,
  garrison: TroopBag,
  wallLevel: number,
  heroes: readonly BattleHero[] = [],
  boost?: TroopBoost,
): BattleGroup[] {
  const wall = 1 + wallBonusAt(balance, wallLevel);
  const walled = withResearch(troopGroups(balance, garrison), boost).map((group) => ({ ...group, defense: group.defense * wall }));
  return withHeroes(balance, walled, heroes);
}

/**
 * What the attacker can expect if the castle is still as a scout saw it. The garrison may have
 * changed since, so this is a forecast of the scouted castle, not of the battle.
 */
export function forecastSiege(
  balance: Balance,
  troops: TroopBag,
  garrison: TroopBag,
  wallLevel: number,
  hero?: BattleHero | null,
  defenders: readonly BattleHero[] = [],
  boost?: TroopBoost,
): HuntForecast {
  return forecastBattle(balance, troops, garrisonGroups(balance, garrison, wallLevel, defenders), hero, boost);
}

/** Amount of each resource an attacker cannot take. */
export function protectedAmount(city: CityState, balance: Balance): number {
  const level = buildingLevel(city, 'warehouse');
  if (level < 1) return balance.pvp.protectedWithoutWarehouse;
  return balance.buildings.warehouse.levels[level - 1]?.protectedAmount ?? balance.pvp.protectedWithoutWarehouse;
}

/**
 * What an army that can carry `load` takes from the city: everything above the protected amount,
 * or, if that is more than it can carry, the same share of every resource.
 */
export function plunder(balance: Balance, city: CityState, load: number): ResourceBag {
  const safe = protectedAmount(city, balance);
  const open: Record<string, number> = {};
  let total = 0;
  for (const res of RESOURCE_IDS) {
    open[res] = Math.max(0, Math.floor(city.resources[res]) - safe);
    total += open[res]!;
  }
  if (total <= 0 || load <= 0) return {};
  const share = Math.min(1, load / total);
  const loot: ResourceBag = {};
  for (const res of RESOURCE_IDS) {
    const amount = Math.floor(open[res]! * share);
    if (amount > 0) loot[res] = amount;
  }
  return loot;
}

// ---- The march

/** A new attack leaving the castle at `now`. The id is assigned by the storage. */
export function planAttack(
  balance: Balance,
  input: {
    playerId: number;
    from: { x: number; y: number };
    to: { x: number; y: number };
    /** Castle level of the target when the army leaves: shown to the attacker, nothing depends on it. */
    targetLevel: number;
    troops: TroopBag;
    /** The hero who leads the army, if any. */
    hero?: BattleHero | null;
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
    kind: 'attack',
    state: 'going',
    fromX: input.from.x,
    fromY: input.from.y,
    toX: input.to.x,
    toY: input.to.y,
    resource: 'food',
    nodeLevel: input.targetLevel,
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

// ---- The battle at the castle

/** What the attacker reads. */
export interface AttackReport {
  kind: 'attack';
  x: number;
  y: number;
  defenderName: string;
  defenderLevel: number;
  /**
   * `shielded`: the castle was under a shield when the army arrived, there was no battle.
   * `gone`: there was no castle on the tile any more.
   * `allied`: the owner had become an ally by the time the army arrived, there was no battle.
   * `cooldown`: the attacker had looted the castle meanwhile (another of his armies came first), there was no battle.
   * `draw`: both sides fell to the last soldier.
   */
  outcome: 'won' | 'lost' | 'draw' | 'shielded' | 'gone' | 'allied' | 'cooldown';
  battle: BattleResult | null;
  loot: ResourceBag;
  /** The attacker's soldiers who did not come back with the march: dead and wounded together. */
  lost: TroopBag;
  wounded: TroopBag;
  /**
   * The fallen whom the hero's skill brought back: they came home, not counted in `lost`.
   * In a rally, the whole rally's (its survivors, these among them, are shared out).
   */
  spared?: TroopBag;
  /** The hero who led the army. Absent when it went without one. */
  hero?: ReportHero;
  /** The heroes who were in the castle and led its defence. Absent in reports written before heroes existed. */
  defenderHeroes?: BattleHero[];
  /**
   * The army was a rally: who called it, how many came and how many soldiers they brought together.
   * Then `lost`, `wounded` and `loot` are the reader's own share; the battle is the whole rally's.
   */
  rally?: { leaderName: string; members: number; soldiers: number };
}

/** What the defender reads. */
export interface DefenseReport {
  kind: 'defense';
  attackerName: string;
  /** Where the attacker's castle stands. */
  fromX: number;
  fromY: number;
  /** `broken`: the defence was wiped out and the castle was looted. */
  outcome: 'held' | 'broken' | 'draw';
  battle: BattleResult;
  /** What was carried away. */
  loot: ResourceBag;
  /** The defender's soldiers lost: dead and wounded together. */
  lost: TroopBag;
  wounded: TroopBag;
  /** The hero who led the attackers, if any. */
  attackerHero?: BattleHero;
  /** The defender's heroes who were at home, with the experience each gained. */
  heroes?: ReportHero[];
  /** Soldiers of allies who stood in the castle and fought with the garrison, and how many of them were lost. Absent when there were none. */
  allies?: { soldiers: number; lost: number };
  /** The attackers came as a rally: `attackerName` called it, this many players brought their armies. */
  rally?: { members: number };
}

/** A reinforcement standing in the castle when the attackers arrive. */
export interface GuestInput {
  /** Id of its march. */
  id: number;
  troops: TroopBag;
  /** Room in the hospital of its owner at that moment. */
  beds: number;
  /** Soldiers of the host himself who stand apart from his garrison (a rally of his waiting at home): not counted as allies. */
  own?: boolean;
}

/** What the battle left of a reinforcement. */
export interface GuestOutcome {
  id: number;
  /** The soldiers it had before the battle. */
  troops: TroopBag;
  /** Those still standing. Empty when the whole reinforcement fell. */
  left: TroopBag;
  lost: TroopBag;
  /** Those of the lost who go to the hospital of the owner. */
  wounded: TroopBag;
}

export interface SiegeStep {
  /** The attacking march on its way home, or null when nobody survived. */
  march: March | null;
  attackerReport: AttackReport;
  /** The attacker's soldiers to put into his hospital. */
  attackerWounded: TroopBag;
  /** True when the castle was looted: the attacker may not come back for a while (see noteRaid). */
  looted: boolean;
  /** The defender's city after the battle, or null when nothing in it changed. */
  defender: CityState | null;
  defenderReport: DefenseReport | null;
  /** The reinforcements that fought, in the order they were given. Empty when there was no battle. */
  guests: GuestOutcome[];
}

function turnHome(march: March, troops: TroopBag, loot: ResourceBag | null): March {
  const travel = march.arriveAt - march.departAt;
  return { ...march, state: 'returning', troops, loot, returnAt: march.arriveAt + travel, nextEventAt: march.arriveAt + travel };
}

function lostOf(before: TroopBag, after: TroopBag): TroopBag {
  const lost: TroopBag = {};
  for (const id of TROOP_IDS) {
    const gone = troopCount(before, id) - troopCount(after, id);
    if (gone > 0) lost[id] = gone;
  }
  return lost;
}

/**
 * The army arrives at the castle.
 * `defender` is the city on the target tile brought to the moment of arrival, or null if there
 * is no castle there. `attackerBeds` is the room in the attacker's hospital at that moment.
 */
export function arriveAtCastle(
  balance: Balance,
  march: March,
  defender: CityState | null,
  seed: number,
  info: {
    attackerName: string;
    defenderName: string;
    attackerBeds: number;
    allied?: boolean;
    /** The attacker may not loot this castle again yet: the army turns back without a fight. */
    cooldown?: boolean;
    /** Reinforcements standing in the castle: they fight together with the garrison. */
    guests?: readonly GuestInput[];
    /** The research of the attacker (of the caller, for a rally). The garrison and its guests fight with the host's. */
    attackerBoost?: ArmyBoost;
  },
): SiegeStep {
  const at = march.arriveAt;
  const troops = march.troops ?? {};
  const base = {
    kind: 'attack' as const,
    x: march.toX,
    y: march.toY,
    defenderName: info.defenderName,
    defenderLevel: defender ? castleLevel(defender) : march.nodeLevel,
  };
  const noBattle = (outcome: 'shielded' | 'gone' | 'allied' | 'cooldown'): SiegeStep => ({
    march: turnHome(march, troops, null),
    attackerReport: { ...base, outcome, battle: null, loot: {}, lost: {}, wounded: {} },
    attackerWounded: {},
    looted: false,
    defender: null,
    defenderReport: null,
    guests: [],
  });
  if (!defender) return noBattle('gone');
  if (info.allied) return noBattle('allied');
  if (info.cooldown) return noBattle('cooldown');
  if (isShielded(defender, balance, at)) return noBattle('shielded');

  // The soldiers at home fight behind the wall, and with them the allies who stand in the castle:
  // one army, led by the heroes of the host.
  const garrison = defender.troops ?? {};
  const guestsIn = info.guests ?? [];
  let everybody = garrison;
  for (const guest of guestsIn) everybody = addTroops(everybody, guest.troops);
  const homeHeroes = defenceHeroes(defender, balance);
  const defenders = garrisonGroups(balance, everybody, buildingLevel(defender, 'wall'), homeHeroes, armyBoost(defender, balance).troops);
  const battle = resolveBattle(balance.battle, armyGroups(balance, troops, march.hero, info.attackerBoost?.troops), defenders, seed);

  const attackersLeft = survivors(battle.attacker);
  // The hero's skill brings some of the fallen attackers back: they walk home, but carry nothing.
  const spared = sparedOf(balance, march.hero, lostOf(troops, attackersLeft));
  const attackersHome = addTroops(attackersLeft, spared);
  // The survivors are shared between the host and his guests by what each one brought.
  const shares = shareSurvivors([garrison, ...guestsIn.map((guest) => guest.troops)], survivors(battle.defender));
  const defendersLeft = shares[0]!;
  const guests: GuestOutcome[] = guestsIn.map((guest, i) => {
    const left = shares[i + 1]!;
    const lost = lostOf(guest.troops, left);
    return { id: guest.id, troops: guest.troops, left, lost, wounded: splitLosses(balance, lost, guest.beds, balance.pvp.defenderWoundedPct).wounded };
  });
  const attackerLost = lostOf(troops, attackersHome);
  const defenderLost = lostOf(garrison, defendersLeft);
  const attackerWounded = splitLosses(balance, attackerLost, info.attackerBeds).wounded;
  const defenderWounded = splitLosses(balance, defenderLost, hospitalFree(defender, balance), balance.pvp.defenderWoundedPct).wounded;

  const won = battle.winner === 'attacker';
  const loot = won ? plunder(balance, defender, armyLoad(balance, attackersLeft, march.hero, info.attackerBoost?.load)) : {};

  let city: CityState = admitWounded({ ...defender, troops: defendersLeft }, defenderWounded);
  // The heroes who led somebody on the wall share what the fight taught. Shared, not multiplied:
  // otherwise feeding one's own second castle with cheap soldiers would raise three heroes at once.
  const learners = defenceTeachers(balance, homeHeroes, garrison);
  const defenceXp = learners.length > 0 ? Math.floor(battleXp(balance, battle.attacker) / learners.length) : 0;
  for (const hero of learners) city = grantHeroXp(city, hero.id, defenceXp);
  const attackHero: ReportHero | null = march.hero ? { ...march.hero, xp: battleXp(balance, battle.defender) } : null;
  if (won) {
    const resources = { ...city.resources };
    for (const res of RESOURCE_IDS) resources[res] -= loot[res] ?? 0;
    city = { ...city, resources };
  }

  const outcome = won ? 'won' : battle.winner === 'none' ? 'draw' : 'lost';
  return {
    march: armySize(attackersHome) > 0 ? turnHome(march, attackersHome, won ? loot : null) : null,
    attackerReport: {
      ...base,
      outcome,
      battle,
      loot,
      lost: attackerLost,
      wounded: attackerWounded,
      ...(armySize(spared) > 0 ? { spared } : {}),
      ...(attackHero ? { hero: attackHero } : {}),
      defenderHeroes: homeHeroes,
    },
    attackerWounded,
    looted: won,
    defender: city,
    defenderReport: {
      kind: 'defense',
      attackerName: info.attackerName,
      fromX: march.fromX,
      fromY: march.fromY,
      outcome: won ? 'broken' : battle.winner === 'none' ? 'draw' : 'held',
      battle,
      loot,
      lost: defenderLost,
      wounded: defenderWounded,
      ...(march.hero ? { attackerHero: march.hero } : {}),
      heroes: homeHeroes.map((hero) => ({ ...hero, xp: learners.includes(hero) ? defenceXp : 0 })),
      ...(guestsIn.some((guest) => !guest.own)
        ? {
            allies: {
              soldiers: guests.reduce((sum, guest, i) => sum + (guestsIn[i]!.own ? 0 : armySize(guest.troops)), 0),
              lost: guests.reduce((sum, guest, i) => sum + (guestsIn[i]!.own ? 0 : armySize(guest.lost)), 0),
            },
          }
        : {}),
    },
    guests,
  };
}

// ---- Scouting

/** How long a scout rides `distance` tiles from the city. */
export function scoutTravelMs(balance: Balance, city: CityState, distance: number): number {
  return travelMs(balance, distance, scoutSpeedBonus(city, balance), balance.pvp.scoutSpeedTilesPerMin);
}

/** A scout leaving the castle at `now`. He carries nothing and fights nobody. */
export function planScout(
  balance: Balance,
  input: {
    playerId: number;
    from: { x: number; y: number };
    to: { x: number; y: number };
    targetLevel: number;
    city: CityState;
    now: number;
    /** The road round mountains and water (`scoutRoute`); without it he rides straight. */
    route?: Route;
  },
): Omit<March, 'id'> {
  const distance = input.route?.length ?? tileDistance(input.from.x, input.from.y, input.to.x, input.to.y);
  const travel = scoutTravelMs(balance, input.city, distance);
  return {
    playerId: input.playerId,
    kind: 'scout',
    state: 'going',
    fromX: input.from.x,
    fromY: input.from.y,
    toX: input.to.x,
    toY: input.to.y,
    resource: 'food',
    nodeLevel: input.targetLevel,
    capacity: 0,
    amount: 0,
    troops: null,
    loot: null,
    departAt: input.now,
    arriveAt: input.now + travel,
    gatherUntil: null,
    returnAt: null,
    nextEventAt: input.now + travel,
  };
}

/**
 * A scout sent into the fog of war (Р-106): he rides to any tile, looks around and comes back.
 * His march is a scout's with no target level (0): no castle is looked at when he arrives.
 */
export function planExplore(
  balance: Balance,
  input: { playerId: number; from: { x: number; y: number }; to: { x: number; y: number }; city: CityState; now: number; route?: Route },
): Omit<March, 'id'> {
  return planScout(balance, { ...input, targetLevel: 0 });
}

/** Target level of a scout who combs an area: no castle has it. */
const AREA_LEVEL = -1;

/**
 * A scout sent to comb a square of the fog around a tile (Р-106). His road (`areaRoute`) leads
 * there, through the square lane by lane and home again, all of it one ride: he is home when it
 * ends. His march is a scout's with the target level -1.
 */
export function planExploreArea(
  balance: Balance,
  input: { playerId: number; from: { x: number; y: number }; to: { x: number; y: number }; city: CityState; now: number; route: Route },
): Omit<March, 'id'> {
  return planScout(balance, { ...input, targetLevel: AREA_LEVEL });
}

/** Was the scout sent into the fog, not at a castle? */
export function isExplorer(march: Pick<March, 'kind' | 'nodeLevel'>): boolean {
  return march.kind === 'scout' && march.nodeLevel <= 0;
}

/** Is the scout combing an area, coming home at the end of his road? */
export function isAreaExplorer(march: Pick<March, 'kind' | 'nodeLevel'>): boolean {
  return march.kind === 'scout' && march.nodeLevel === AREA_LEVEL;
}

/** The road of a scout: round mountains and water to his target, or through the square he combs. */
export function scoutRoad(seed: number, balance: Balance, march: Pick<March, 'kind' | 'nodeLevel' | 'fromX' | 'fromY' | 'toX' | 'toY'>): Route {
  return isAreaExplorer(march)
    ? areaRoute(seed, march.fromX, march.fromY, march.toX, march.toY, balance.fog.areaSide, balance.fog.areaLaneGap)
    : scoutRoute(seed, march.fromX, march.fromY, march.toX, march.toY);
}

/** The scout sent into the fog has arrived: he turns home with nothing. */
export function arriveExploring(march: March): March {
  return { ...turnHome(march, {}, null), troops: null };
}

/**
 * What a scout saw on his way: the band along his road and the land around the place where it
 * ended. That is the target, or the nearest place to it he could reach (Р-106). A scout who combed
 * an area saw the wide band along his lanes and is home at the end of his road. `farther`: the tiles
 * the scout camp of his city adds to what he sees round the end (Р-137).
 */
export function scoutSight(balance: Balance, march: March, route?: Route, farther = 0): Fog {
  const fog = emptyFog();
  const road = route ?? { points: [march.fromX, march.fromY, march.toX, march.toY] };
  revealRoad(fog, road, balance);
  if (!isAreaExplorer(march)) revealCircle(fog, road.points[road.points.length - 2]!, road.points[road.points.length - 1]!, balance.fog.scoutRadius + farther);
  return fog;
}

/** Tiles between the places along a road where a scout looks around: half a cell misses none. */
const LOOK_STEP = 2.5;

/**
 * Opens the band along the road up to `upTo` tiles from its start: `pathRadius` on each side, and
 * `areaSightRadius` along the part where he combs a square. The scout looks around at fixed places
 * along the road, counted from its start, so a longer part of the road opens all a shorter part
 * did: what cleared behind him never closes again as he rides on.
 */
function revealRoad(fog: Fog, road: Pick<Route, 'points' | 'sweep'>, balance: Balance, upTo = Infinity): void {
  const { points, sweep } = road;
  const radius = (at: number): number =>
    sweep && at >= sweep.from - 1e-9 && at <= sweep.to + 1e-9 ? balance.fog.areaSightRadius : balance.fog.pathRadius;
  let next = 0;
  let walked = 0;
  revealCircle(fog, points[0]!, points[1]!, radius(0));
  for (let j = 2; j < points.length; j += 2) {
    const ax = points[j - 2]!;
    const ay = points[j - 1]!;
    const seg = Math.hypot(points[j]! - ax, points[j + 1]! - ay);
    while (next <= walked + seg && next <= upTo) {
      const k = seg > 0 ? (next - walked) / seg : 0;
      revealCircle(fog, Math.round(ax + (points[j]! - ax) * k), Math.round(ay + (points[j + 1]! - ay) * k), radius(next));
      next += LOOK_STEP;
    }
    walked += seg;
  }
  // The square is combed: what is left in it, behind water and mountains, clears all the same.
  if (sweep && upTo >= sweep.to - 1e-9) revealRect(fog, sweep.square.x0, sweep.square.y0, sweep.square.x1, sweep.square.y1);
  if (upTo >= walked) revealCircle(fog, Math.round(points[points.length - 2]!), Math.round(points[points.length - 1]!), radius(walked));
}

/**
 * What a scout on his way has seen by `now`: the band along the part of his road behind him
 * (Р-106). The fog clears as he rides, not only when he arrives, and what cleared stays clear.
 * Nothing for a scout riding home: he comes back by the road he has seen already.
 */
export function revealRidden(
  fog: Fog,
  balance: Balance,
  march: Pick<March, 'kind' | 'state' | 'fromX' | 'fromY' | 'toX' | 'toY' | 'departAt' | 'arriveAt' | 'returnAt'>,
  now: number,
  route?: Route,
): void {
  if (march.kind !== 'scout' || march.state !== 'going') return;
  const road = route ?? { points: [march.fromX, march.fromY, march.toX, march.toY] };
  const length = route?.length ?? tileDistance(march.fromX, march.fromY, march.toX, march.toY);
  const share = Math.min(1, Math.max(0, (now - march.departAt) / Math.max(1, march.arriveAt - march.departAt)));
  revealRoad(fog, road, balance, share * length);
}

/** The letter of a scout sent into the fog: where he went, what is open now (Р-106). */
export interface ExploreReport {
  kind: 'explore';
  /** He combed a square rather than rode to a tile. */
  area: boolean;
  /** `done`: he finished his road. `recalled`: he was called home on the way. */
  outcome: 'done' | 'recalled';
  /** The tile he was sent to. */
  x: number;
  y: number;
  /** The square he combed. */
  square?: { x0: number; y0: number; x1: number; y1: number };
  /** Where his road ended, when the tile itself could not be reached. */
  near?: { x: number; y: number };
  /** The share of the square open now, from 0 to 1. */
  squareOpen?: number;
  /** The share of the map the player sees now, from 0 to 1. */
  mapOpen: number;
  /** Squares of the grid open to the last cell, and how many there are. */
  squaresOpen: number;
  squares: number;
}

/** The share of the cells of a rectangle of tiles that are seen. */
function openShare(fog: Fog, x0: number, y0: number, x1: number, y1: number): number {
  let seen = 0;
  let all = 0;
  for (let cy = Math.floor(y0 / FOG_CELL); cy <= Math.floor(y1 / FOG_CELL); cy++) {
    for (let cx = Math.floor(x0 / FOG_CELL); cx <= Math.floor(x1 / FOG_CELL); cx++) {
      all++;
      if (cellSeen(fog, cx, cy)) seen++;
    }
  }
  return all > 0 ? seen / all : 0;
}

/**
 * The letter about a scout in the fog, written with `fog`, what the player sees once the scout's
 * look is counted: the square he combed, the place he got to, and how much of the map is open.
 */
export function exploreReport(balance: Balance, march: Pick<March, 'kind' | 'nodeLevel' | 'toX' | 'toY'>, outcome: ExploreReport['outcome'], fog: Fog, route?: Route): ExploreReport {
  const side = balance.fog.areaSide;
  const cells = FOG_SIDE * FOG_SIDE;
  let open = 0;
  for (let cy = 0; cy < FOG_SIDE; cy++) for (let cx = 0; cx < FOG_SIDE; cx++) if (cellSeen(fog, cx, cy)) open++;
  let squares = 0;
  let squaresOpen = 0;
  for (let y0 = 0; y0 < FOG_SIDE * FOG_CELL; y0 += side) {
    for (let x0 = 0; x0 < FOG_SIDE * FOG_CELL; x0 += side) {
      const box = areaSquare(x0, y0, side);
      squares++;
      if (openShare(fog, box.x0, box.y0, box.x1, box.y1) === 1) squaresOpen++;
    }
  }
  const report: ExploreReport = { kind: 'explore', area: isAreaExplorer(march), outcome, x: march.toX, y: march.toY, mapOpen: open / cells, squaresOpen, squares };
  if (report.area) {
    const box = areaSquare(march.toX, march.toY, side);
    report.square = box;
    report.squareOpen = openShare(fog, box.x0, box.y0, box.x1, box.y1);
  } else if (outcome === 'done' && route && !route.reached) {
    report.near = { x: route.points[route.points.length - 2]!, y: route.points[route.points.length - 1]! };
  }
  return report;
}

/** What the scout brings back. */
export interface ScoutReport {
  kind: 'scout';
  x: number;
  y: number;
  defenderName: string;
  defenderLevel: number;
  /**
   * `shielded`: the castle was under a shield, the scout saw nothing. `gone`: no castle on the tile.
   * `allied`: the owner had become an ally, the scout turned back at the gate.
   */
  outcome: 'done' | 'shielded' | 'gone' | 'allied';
  /** Whole units of every resource in the stores. Null when the scout saw nothing. */
  resources: Resources | null;
  /** What an army with enough hands would carry away. */
  lootable: ResourceBag;
  wallLevel: number;
  /** The soldiers in the castle at that moment, the allies who stand there included. Those on a march are not seen. */
  troops: TroopBag;
  /** The heroes at home at that moment. Absent in reports written before heroes existed. */
  heroes?: BattleHero[];
}

/** What the scouted player reads, if his watchtower noticed the scout. */
export interface ScoutedReport {
  kind: 'scouted';
  attackerName: string;
  fromX: number;
  fromY: number;
}

export interface ScoutStep {
  march: March;
  report: ScoutReport;
  /** Null when the defender has no watchtower: he never learns he was looked at. */
  defenderReport: ScoutedReport | null;
}

/** Can the city see scouts coming and going? */
export function noticesScouts(city: CityState): boolean {
  return buildingLevel(city, 'watchtower') >= 1;
}

/** The scout reaches the castle, looks and turns home. `defender` as in arriveAtCastle. */
export function arriveAsScout(
  balance: Balance,
  march: March,
  defender: CityState | null,
  info: { attackerName: string; defenderName: string; allied?: boolean; /** Reinforcements standing in the castle. */ guests?: readonly TroopBag[] },
): ScoutStep {
  const home = turnHome(march, {}, null);
  const back: March = { ...home, troops: null };
  const base = {
    kind: 'scout' as const,
    x: march.toX,
    y: march.toY,
    defenderName: info.defenderName,
    defenderLevel: defender ? castleLevel(defender) : march.nodeLevel,
  };
  const blind = (outcome: 'shielded' | 'gone' | 'allied'): ScoutStep => ({
    march: back,
    report: { ...base, outcome, resources: null, lootable: {}, wallLevel: 0, troops: {}, heroes: [] },
    defenderReport: null,
  });
  if (!defender) return blind('gone');
  if (info.allied) return blind('allied');
  if (isHiddenFromScouts(defender, balance, march.arriveAt)) return blind('shielded');

  const resources = { ...defender.resources };
  for (const res of RESOURCE_IDS) resources[res] = Math.floor(resources[res]);
  return {
    march: back,
    report: {
      ...base,
      outcome: 'done',
      resources,
      lootable: plunder(balance, defender, Number.POSITIVE_INFINITY),
      wallLevel: buildingLevel(defender, 'wall'),
      // A scout counts heads: whose soldiers they are, he cannot tell.
      troops: (info.guests ?? []).reduce((all, guest) => addTroops(all, guest), { ...defender.troops }),
      heroes: defenceHeroes(defender, balance),
    },
    defenderReport: noticesScouts(defender)
      ? { kind: 'scouted', attackerName: info.attackerName, fromX: march.fromX, fromY: march.fromY }
      : null,
  };
}
