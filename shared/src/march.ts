import type { Balance, ResourceBag, ResourceId, TroopBag } from './balance/types.ts';
import { caravanCapacityBonus, marchSpeedBonus } from './bonus.ts';
import { castleLevel } from './city.ts';
import type { CityState } from './city.ts';
import type { BattleHero } from './heroes.ts';
import { routePoint } from './map/route.ts';
import type { Route } from './map/route.ts';

/**
 * Marches on the world map as pure rules. A march crosses the ridges between the zones only through
 * their gates (Р-128): its road is a few straight rides between turning points (`via`), and inside
 * a zone it goes straight through any tile. Only a scout keeps to open ground (map/route.ts).
 * Eight kinds share the same stages: a caravan that gathers resources (this file), a caravan that
 * carries resources to an ally from the market (shipment.ts), an army that
 * gathers them the same way, only slower (forage.ts), an army that hunts monsters (hunt.ts), an army that attacks a castle and a scout who looks at one
 * (siege.ts), an army that goes to stand in an ally's castle (reinforce.ts), and the armies
 * of a rally that attack a castle together (rally.ts).
 *
 * Stages and the time of the event that ends each one:
 *   going      -> arriveAt:    a caravan reaches the node and starts loading (or finds it taken);
 *                              an army fights the monsters and turns home
 *   waiting    -> departAt:    a rally sets out from the castle of its caller (rallies only)
 *   gathering  -> gatherUntil: the caravan (or the gathering army) is loaded and turns home
 *   stationed  -> never:       a reinforcement stands in the ally's castle until somebody sends it home;
 *                              an ally's army waits in the castle of the rally's caller
 *   returning  -> returnAt:    the load, the loot and the soldiers are back in the city
 */

export type MarchState = 'going' | 'waiting' | 'gathering' | 'stationed' | 'returning';
export type MarchKind = 'gather' | 'forage' | 'hunt' | 'attack' | 'scout' | 'reinforce' | 'rally' | 'ship';

/** The time of an event that no clock brings: a stage that ends only when somebody ends it. */
export const NEVER = 8_640_000_000_000_000;

/** An army: a march of soldiers that takes an army slot. Caravans and scouts are not; an army that gathers is. */
export function isArmyMarch(march: { kind: MarchKind }): boolean {
  return march.kind === 'hunt' || march.kind === 'attack' || march.kind === 'reinforce' || march.kind === 'rally' || march.kind === 'forage';
}

/** A caravan: a march that takes a caravan slot. One that gathers, or one that carries a cargo to an ally (Р-150). */
export function isCaravanMarch(march: { kind: MarchKind }): boolean {
  return march.kind === 'gather' || march.kind === 'ship';
}

/** A march that loads at a resource node: a caravan or an army sent to gather (А-10). */
export function isGatherMarch(march: { kind: MarchKind }): boolean {
  return march.kind === 'gather' || march.kind === 'forage';
}

/**
 * Units per hour a march of this kind loads on a node of this level. Richer nodes load faster, so
 * bigger caravans of a grown castle bring more per hour, not only less often. An army loads a share
 * of the caravan's speed on the same node: caravans stay the better way.
 */
export function gatherRate(balance: Balance, kind: MarchKind, nodeLevel = 1): number {
  const caravan = (balance.caravan.gatherPerHour * byLevel(balance.nodes.gatherPctByLevel, nodeLevel)) / 100;
  return kind === 'forage' ? (caravan * balance.forage.gatherPct) / 100 : caravan;
}

export interface March {
  id: number;
  playerId: number;
  kind: MarchKind;
  state: MarchState;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** Caravans and gathering armies: what the node gives. Unused by other armies. */
  resource: ResourceId;
  /** Level of the target: the resource node or the monster camp. */
  nodeLevel: number;
  /** How much the caravan (or the gathering army) can carry. Fixed when it leaves. Zero for other armies. */
  capacity: number;
  /** How much the caravan actually carries: known from the moment it starts loading. */
  amount: number;
  /** Armies: the soldiers on the march. After a battle, the survivors. Null for caravans. */
  troops: TroopBag | null;
  /** Armies: what they carry home after a won battle. */
  loot: ResourceBag | null;
  /** Armies: the hero who leads the march, with the level he had when it left. Absent without a hero. */
  hero?: BattleHero;
  /**
   * Rallies: the id of the caller's march for the army of an ally who joined it. Absent for the
   * caller's own march and for every other kind.
   */
  rallyId?: number;
  /**
   * The turning points of the road from `from` to `to` (Р-128): round the ridges and through the
   * middles of the gates, laid when the march set out and kept to its end; the way back is the same
   * road. Absent when the road is straight, and on marches older than the gates.
   */
  via?: Point[];
  departAt: number;
  arriveAt: number;
  gatherUntil: number | null;
  returnAt: number | null;
  /** Time of the event that ends the current stage. */
  nextEventAt: number;
}

/**
 * What the player reads when a caravan or a gathering army is home with its load. Written only when it
 * brings something: a march recalled before it loaded has nothing to tell.
 */
export interface GatherReport {
  kind: 'gather';
  /** A caravan, or an army sent to gather (А-10). */
  by: 'caravan' | 'army';
  /** The node it gathered at. */
  x: number;
  y: number;
  nodeLevel: number;
  resource: ResourceId;
  /** What it brought home. */
  amount: number;
  /** What it could carry: a smaller amount means the node ran dry or the march was recalled. */
  capacity: number;
  /** An army: how many soldiers came home. */
  soldiers?: number;
}

/** The report of a gathering march that came home, or null when it brings nothing. */
export function gatherReport(march: March, soldiers = 0): GatherReport | null {
  if (march.amount <= 0 || (march.kind !== 'gather' && march.kind !== 'forage')) return null;
  const report: GatherReport = {
    kind: 'gather',
    by: march.kind === 'gather' ? 'caravan' : 'army',
    x: march.toX,
    y: march.toY,
    nodeLevel: march.nodeLevel,
    resource: march.resource,
    amount: march.amount,
    capacity: march.capacity,
  };
  return march.kind === 'forage' ? { ...report, soldiers } : report;
}

/** The changing part of a resource node. A node nobody touched has no stored state. */
export interface NodeState {
  remaining: number;
  /** Id of the march that is loading here, if any. One caravan per node at a time. */
  busyBy: number | null;
  /** When the node ran dry. It comes back full after the respawn time. */
  depletedAt: number | null;
}

export type NodeAvailability = 'free' | 'busy' | 'depleted';

export interface Point {
  x: number;
  y: number;
}

/** Straight-line distance between the centers of two tiles. */
export function tileDistance(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

/** Length of the road from `from` through the turning points `via` to `to`. */
export function roadLength(from: Point, to: Point, via?: readonly Point[]): number {
  let length = 0;
  let at = from;
  for (const next of [...(via ?? []), to]) {
    length += tileDistance(at.x, at.y, next.x, next.y);
    at = next;
  }
  return length;
}

/** The road of a march with turning points, as a route to draw and to walk; undefined when it is straight. */
export function viaRoute(march: Pick<March, 'fromX' | 'fromY' | 'toX' | 'toY' | 'via'>): Route | undefined {
  if (!march.via || march.via.length === 0) return undefined;
  const points = [march.fromX, march.fromY];
  for (const p of march.via) points.push(p.x, p.y);
  points.push(march.toX, march.toY);
  return { points, length: roadLength({ x: march.fromX, y: march.fromY }, { x: march.toX, y: march.toY }, march.via), reached: true };
}

/** The turning points to store on a march: none when the road is straight. */
export function withVia(via: readonly Point[] | undefined): { via?: Point[] } {
  return via && via.length > 0 ? { via: via.map((p) => ({ x: p.x, y: p.y })) } : {};
}

/**
 * Travel time one way. `speedBonus` is a fraction: 0.2 makes the march 20 % faster.
 * `tilesPerMin` is the speed of the march; caravans use the speed of the balance table.
 */
export function travelMs(
  balance: Balance,
  distance: number,
  speedBonus = 0,
  tilesPerMin: number = balance.march.speedTilesPerMin,
): number {
  const ms = Math.ceil((distance / (tilesPerMin * (1 + speedBonus))) * 60_000);
  return Math.max(balance.march.minTravelSec * 1000, ms);
}

function byLevel(table: number[], level: number): number {
  const index = Math.min(Math.max(level, 1), table.length) - 1;
  return table[index] ?? 0;
}

export function caravanSlots(balance: Balance, castleLevel: number): number {
  return byLevel(balance.caravan.slotsByCastleLevel, castleLevel);
}

/** Load of one caravan. `capacityBonus` is a fraction: 0.1 adds 10 %. */
export function caravanCapacity(balance: Balance, castleLevel: number, capacityBonus = 0): number {
  // Whole hundredths of a percent, so 420 with +40 % is exactly 588 and not one less.
  const parts = 10_000 + Math.round(capacityBonus * 10_000);
  return Math.floor((byLevel(balance.caravan.capacityByCastleLevel, castleLevel) * parts) / 10_000);
}

/** What a caravan of this city carries, with its research. */
export function cityCaravanCapacity(balance: Balance, city: CityState): number {
  return caravanCapacity(balance, castleLevel(city), caravanCapacityBonus(city, balance));
}

/** How long a caravan of this city travels the distance one way, with its research. */
export function cityTravelMs(balance: Balance, city: CityState, distance: number): number {
  return travelMs(balance, distance, marchSpeedBonus(city, balance));
}

export function nodeCapacity(balance: Balance, nodeLevel: number): number {
  return byLevel(balance.nodes.capacityByLevel, nodeLevel);
}

/** How long loading this amount takes on a node of this level; caravans by default, an army that gathers is slower. */
export function gatherMs(balance: Balance, amount: number, kind: MarchKind = 'gather', nodeLevel = 1): number {
  return Math.ceil((amount / gatherRate(balance, kind, nodeLevel)) * 3_600_000);
}

/** The node as it is at `now`: untouched nodes are full, depleted nodes come back after the respawn time. */
export function currentNode(balance: Balance, nodeLevel: number, stored: NodeState | null, now: number): NodeState {
  const fresh: NodeState = { remaining: nodeCapacity(balance, nodeLevel), busyBy: null, depletedAt: null };
  if (!stored) return fresh;
  const respawned =
    stored.depletedAt !== null && stored.busyBy === null && now >= stored.depletedAt + balance.nodes.respawnSec * 1000;
  return respawned ? fresh : stored;
}

export function nodeAvailability(node: NodeState): NodeAvailability {
  if (node.busyBy !== null) return 'busy';
  if (node.remaining <= 0) return 'depleted';
  return 'free';
}

export interface MarchStep {
  march: March;
  node: NodeState;
}

/**
 * The caravan reaches the node. A free node is loaded from at once: the load is taken out of the
 * node right away, so nobody else can count on it. A busy or empty node sends the caravan home empty.
 */
export function arrive(balance: Balance, march: March, node: NodeState): MarchStep {
  const at = march.arriveAt;
  const travel = march.arriveAt - march.departAt;
  if (nodeAvailability(node) !== 'free') {
    return {
      node,
      march: { ...march, state: 'returning', amount: 0, returnAt: at + travel, nextEventAt: at + travel },
    };
  }
  const amount = Math.min(march.capacity, node.remaining);
  const gatherUntil = at + gatherMs(balance, amount, march.kind, march.nodeLevel);
  return {
    node: { remaining: node.remaining - amount, busyBy: march.id, depletedAt: null },
    march: { ...march, state: 'gathering', amount, gatherUntil, nextEventAt: gatherUntil },
  };
}

/** The caravan is loaded: it leaves the node and heads home. An emptied node starts its respawn timer. */
export function finishGathering(march: March, node: NodeState): MarchStep {
  const at = march.gatherUntil ?? march.nextEventAt;
  const travel = march.arriveAt - march.departAt;
  return {
    node: { remaining: node.remaining, busyBy: null, depletedAt: node.remaining <= 0 ? at : null },
    march: { ...march, state: 'returning', returnAt: at + travel, nextEventAt: at + travel },
  };
}

/** How much a loading caravan has on board at `now`: it fills at the gathering speed up to its load. */
export function loadedAt(
  balance: Balance,
  march: Pick<March, 'state' | 'amount' | 'arriveAt'> & { kind?: MarchKind; nodeLevel?: number },
  now: number,
): number {
  if (march.state === 'going') return 0;
  if (march.state === 'returning') return march.amount;
  const hours = Math.max(now - march.arriveAt, 0) / 3_600_000;
  return Math.min(march.amount, Math.floor(gatherRate(balance, march.kind ?? 'gather', march.nodeLevel ?? 1) * hours));
}

/**
 * The player calls the caravan home at `now`. On the road it turns around where it is and needs as
 * long to get back as it has travelled. On the node it leaves with what is already loaded, and the
 * rest of the load it had reserved goes back into the node. A caravan already heading home cannot
 * be recalled: null. `node` is the stored state of the target node; it matters only while loading.
 * The returned node is null when the node is left as it was.
 */
export function recall(
  balance: Balance,
  march: March,
  node: NodeState | null,
  now: number,
): { march: March; node: NodeState | null } | null {
  const travel = march.arriveAt - march.departAt;
  if (march.state === 'going') {
    // Turning around is not instant: a march called back at once still needs the shortest travel time.
    const travelled = Math.max(Math.min(Math.max(now - march.departAt, 0), travel), balance.march.minTravelSec * 1000);
    return {
      // The caravan never reached the node: nothing changes there.
      node: null,
      march: { ...march, state: 'returning', amount: 0, returnAt: now + travelled, nextEventAt: now + travelled },
    };
  }
  if (march.state === 'gathering') {
    const loaded = loadedAt(balance, march, now);
    const remaining = (node?.remaining ?? 0) + (march.amount - loaded);
    return {
      node: { remaining, busyBy: null, depletedAt: remaining <= 0 ? now : null },
      march: { ...march, state: 'returning', amount: loaded, gatherUntil: now, returnAt: now + travel, nextEventAt: now + travel },
    };
  }
  return null;
}

/** A new caravan leaving the castle at `now`. The id is assigned by the storage. */
export function planGather(
  balance: Balance,
  input: {
    playerId: number;
    from: { x: number; y: number };
    to: { x: number; y: number };
    resource: ResourceId;
    nodeLevel: number;
    /** The city the caravan leaves from: its castle level and research set the load and the speed. */
    city: CityState;
    now: number;
    /** The turning points of the road through the gates (Р-128). */
    via?: readonly Point[];
  },
): Omit<March, 'id'> {
  const distance = roadLength(input.from, input.to, input.via);
  const arriveAt = input.now + cityTravelMs(balance, input.city, distance);
  return {
    playerId: input.playerId,
    kind: 'gather',
    state: 'going',
    fromX: input.from.x,
    fromY: input.from.y,
    toX: input.to.x,
    toY: input.to.y,
    resource: input.resource,
    nodeLevel: input.nodeLevel,
    capacity: cityCaravanCapacity(balance, input.city),
    amount: 0,
    troops: null,
    loot: null,
    ...withVia(input.via),
    departAt: input.now,
    arriveAt,
    gatherUntil: null,
    returnAt: null,
    nextEventAt: arriveAt,
  };
}

/** Where the caravan is at `now`, as tile coordinates with fractions. For drawing only. */
export function marchPosition(
  march: Pick<March, 'state' | 'fromX' | 'fromY' | 'toX' | 'toY' | 'departAt' | 'arriveAt' | 'returnAt'> & { via?: Point[] },
  now: number,
  given?: Route,
): { x: number; y: number } {
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * Math.min(1, Math.max(0, t));
  // A scout keeps to his road (Р-106); every other march rides straight from turning point to turning point.
  const route = given ?? viaRoute(march);
  const along = (t: number): { x: number; y: number } =>
    route ? routePoint(route, t) : { x: lerp(march.fromX, march.toX, t), y: lerp(march.fromY, march.toY, t) };
  if (march.state === 'going') return along((now - march.departAt) / Math.max(1, march.arriveAt - march.departAt));
  if (march.state === 'waiting') return { x: march.fromX, y: march.fromY };
  if (march.state === 'gathering' || march.state === 'stationed' || march.returnAt === null) return along(1);
  const travel = Math.max(1, march.arriveAt - march.departAt);
  return along(1 - (now - (march.returnAt - travel)) / travel);
}
