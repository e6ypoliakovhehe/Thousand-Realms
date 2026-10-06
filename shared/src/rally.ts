import { RESOURCE_IDS, TROOP_IDS } from './balance/types.ts';
import type { Balance, ResourceBag, TroopBag } from './balance/types.ts';
import { buildingLevel } from './city.ts';
import type { CityState } from './city.ts';
import type { BattleHero } from './heroes.ts';
import { splitLosses } from './hospital.ts';
import { armyLoad, armyTravelMs } from './hunt.ts';
import { NEVER, roadLength, withVia } from './march.ts';
import type { Point } from './march.ts';
import type { March } from './march.ts';
import { shareSurvivors } from './reinforce.ts';
import { addTroops, troopCount } from './troops.ts';

/**
 * Rallies: allies put their armies together and attack a castle as one. Pure rules; who is
 * whose ally, and the battle itself, are the server's and siege.ts's.
 *
 * The caller's march waits at home until the moment he picked (`departAt`). Every ally who joins
 * sends his own march to the caller's castle (`rallyId` names the caller's march), where it stands
 * until the rally sets out. Then they all ride together: the caller's march carries the event, the
 * others ride along with no event of their own (`NEVER`). After the battle every march walks home
 * on its own, with its share of the survivors and of the loot.
 */

/** How many soldiers the caller's embassy can gather for one rally, his own included. Zero without one. */
export function rallyCapacity(balance: Balance, city: CityState): number {
  const level = buildingLevel(city, 'embassy');
  if (level < 1) return 0;
  const table = balance.alliance.rallyCapacityByEmbassyLevel;
  return table[Math.min(level, table.length) - 1] ?? 0;
}

/** Is this one of the waiting times the caller may pick, in minutes? */
export function isRallyWait(balance: Balance, minutes: unknown): minutes is number {
  return typeof minutes === 'number' && balance.alliance.rallyWaitMinutes.includes(minutes);
}

/** The caller's march: it waits at home until `now + waitMs`. The id is assigned by the storage. */
export function planRally(
  balance: Balance,
  input: {
    playerId: number;
    from: { x: number; y: number };
    to: { x: number; y: number };
    /** Castle level of the target when the rally is called: shown to the allies, nothing depends on it. */
    targetLevel: number;
    troops: TroopBag;
    hero?: BattleHero | null;
    city: CityState;
    now: number;
    waitMs: number;
    /** The turning points of the road through the gates (Р-128). */
    via?: readonly Point[];
  },
): Omit<March, 'id'> {
  const departAt = input.now + input.waitMs;
  const distance = roadLength(input.from, input.to, input.via);
  return {
    playerId: input.playerId,
    kind: 'rally',
    state: 'waiting',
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
    departAt,
    // As if the caller went alone: the real arrival is known when the rally sets out.
    arriveAt: departAt + armyTravelMs(balance, input.city, input.troops, distance, input.hero),
    gatherUntil: null,
    returnAt: null,
    nextEventAt: departAt,
  };
}

/** An ally's army on its way to the caller's castle to join the rally. */
export function planJoin(
  balance: Balance,
  input: {
    playerId: number;
    from: { x: number; y: number };
    /** The caller's march. */
    rally: March;
    troops: TroopBag;
    city: CityState;
    now: number;
    /** The turning points of the road to the caller's castle (Р-128). */
    via?: readonly Point[];
  },
): Omit<March, 'id'> {
  const distance = roadLength(input.from, { x: input.rally.fromX, y: input.rally.fromY }, input.via);
  const arriveAt = input.now + armyTravelMs(balance, input.city, input.troops, distance);
  return {
    playerId: input.playerId,
    kind: 'rally',
    state: 'going',
    fromX: input.from.x,
    fromY: input.from.y,
    toX: input.rally.fromX,
    toY: input.rally.fromY,
    resource: 'food',
    nodeLevel: input.rally.nodeLevel,
    capacity: 0,
    amount: 0,
    troops: input.troops,
    loot: null,
    rallyId: input.rally.id,
    ...withVia(input.via),
    departAt: input.now,
    arriveAt,
    gatherUntil: null,
    returnAt: null,
    nextEventAt: arriveAt,
  };
}

/** Is this the march of an ally riding with a rally that has set out? It has no event of its own. */
export function ridesWithRally(march: March): boolean {
  return march.kind === 'rally' && march.rallyId !== undefined && march.state === 'going' && march.nextEventAt === NEVER;
}

/**
 * An ally's army reaches the caller's castle. Taken in, it waits there for the rally to set out;
 * turned away (the rally is off or has left), it walks back at once.
 */
export function arriveAtRally(march: March, takenIn: boolean): March {
  if (takenIn) return { ...march, state: 'stationed', nextEventAt: NEVER };
  const travel = march.arriveAt - march.departAt;
  return { ...march, state: 'returning', returnAt: march.arriveAt + travel, nextEventAt: march.arriveAt + travel };
}

/** An ally's army that waits in the caller's castle goes home at `now`, as long as it walked there. */
export function leaveRally(march: March, now: number): March | null {
  if (march.kind !== 'rally' || march.rallyId === undefined || march.state !== 'stationed') return null;
  const travel = march.arriveAt - march.departAt;
  return { ...march, state: 'returning', returnAt: now + travel, nextEventAt: now + travel };
}

/** Everybody's soldiers together: the caller's first. */
export function rallyTroops(rally: March, members: readonly March[]): TroopBag {
  let all: TroopBag = { ...(rally.troops ?? {}) };
  for (const member of members) all = addTroops(all, member.troops ?? {});
  return all;
}

/**
 * The rally sets out from the caller's castle. It moves at the pace of its slowest soldier,
 * with the march speed of the caller's city. The allies' marches ride with it.
 */
export function setOut(
  balance: Balance,
  rally: March,
  members: readonly March[],
  callerCity: CityState,
): { rally: March; members: March[] } {
  const at = rally.departAt;
  const distance = roadLength({ x: rally.fromX, y: rally.fromY }, { x: rally.toX, y: rally.toY }, rally.via);
  const arriveAt = at + armyTravelMs(balance, callerCity, rallyTroops(rally, members), distance, rally.hero);
  return {
    rally: { ...rally, state: 'going', arriveAt, nextEventAt: arriveAt },
    members: members.map(({ via: _own, ...member }) => ({
      ...member,
      ...withVia(rally.via),
      state: 'going' as const,
      fromX: rally.fromX,
      fromY: rally.fromY,
      toX: rally.toX,
      toY: rally.toY,
      departAt: at,
      arriveAt,
      nextEventAt: NEVER,
    })),
  };
}

/**
 * After the battle a march walks from the target to its own castle at `home`, at the pace of its
 * own survivors. Its trip is written so that it seems to have come straight from home: the way
 * back is as long as that one. `via`: the turning points of the road from home to the target (Р-128).
 */
export function walkHome(
  balance: Balance,
  march: March,
  home: { x: number; y: number },
  city: CityState | null,
  troops: TroopBag,
  loot: ResourceBag | null,
  at: number,
  via?: readonly Point[],
): March {
  const distance = roadLength(home, { x: march.toX, y: march.toY }, via);
  const travel = city ? armyTravelMs(balance, city, troops, distance, march.hero) : 0;
  const { via: _old, ...rest } = march;
  return {
    ...rest,
    ...withVia(via),
    state: 'returning',
    fromX: home.x,
    fromY: home.y,
    troops,
    loot,
    departAt: at - travel,
    arriveAt: at,
    returnAt: at + travel,
    nextEventAt: at + travel,
  };
}

/**
 * Shares a whole number among claimants by their weights: what does not divide evenly goes one
 * by one to the biggest remainders, earlier claimants first. The parts always add up to `total`
 * (when nobody has a weight, it goes to the first one).
 */
function shareBy(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (weights.length === 0) return [];
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const whole = weights.map((w) => Math.floor((total * w) / sum));
  let spare = total - whole.reduce((s, n) => s + n, 0);
  const order = weights.map((w, index) => ({ index, rest: (total * w) % sum })).sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of order) {
    if (spare <= 0) break;
    whole[index]! += 1;
    spare--;
  }
  return whole;
}

/** What the battle left to one of the rally. */
export interface RallyShare {
  left: TroopBag;
  lost: TroopBag;
  /** Those of the lost who go to the hospital of the owner. */
  wounded: TroopBag;
  loot: ResourceBag;
}

/**
 * Shares the outcome of a rally's battle among those who came. `parts` are the soldiers each one
 * brought (the caller first) and the free beds of his hospital; `left` is what survived of the
 * whole army, `loot` what it carries away. Survivors are shared as in a castle's defence; the loot
 * by how much each one's survivors can carry. Nothing is lost, nothing made up.
 */
export function shareRally(
  balance: Balance,
  parts: readonly { troops: TroopBag; beds: number }[],
  left: TroopBag,
  loot: ResourceBag,
): RallyShare[] {
  const alive = shareSurvivors(
    parts.map((part) => part.troops),
    left,
  );
  const loads = alive.map((troops) => armyLoad(balance, troops));
  const lootShares = parts.map((): ResourceBag => ({}));
  for (const res of RESOURCE_IDS) {
    const total = loot[res] ?? 0;
    if (total <= 0) continue;
    shareBy(total, loads).forEach((amount, i) => {
      if (amount > 0) lootShares[i]![res] = amount;
    });
  }
  return parts.map((part, i) => {
    const lost: TroopBag = {};
    for (const id of TROOP_IDS) {
      const gone = troopCount(part.troops, id) - troopCount(alive[i], id);
      if (gone > 0) lost[id] = gone;
    }
    return { left: alive[i]!, lost, wounded: splitLosses(balance, lost, part.beds).wounded, loot: lootShares[i]! };
  });
}
