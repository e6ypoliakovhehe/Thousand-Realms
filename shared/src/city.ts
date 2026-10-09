import { RESOURCE_IDS, isProductionBuilding } from './balance/types.ts';
import type { SecretShopState } from './secretShop.ts';
import type {
  Balance,
  BuildingId,
  GearSlot,
  HeroId,
  ItemBag,
  QueueKind,
  ResearchId,
  ResourceBag,
  Resources,
  TrainingBuilding,
  TroopBag,
  TroopId,
} from './balance/types.ts';
import { buildSpeedBonus, productionBonus } from './bonus.ts';
import { defaultPlot, highestPlotLevel, plotCount, plotsOf, withPlots } from './plots.ts';
import type { Plot } from './plots.ts';
import type { DailyState } from './daily.ts';
import type { EventState } from './events.ts';
import { armyPower } from './troops.ts';
import { vipExtraQueues } from './vip.ts';

/**
 * City rules as pure functions: (state, balance, time) -> new state.
 * Time is always passed in (milliseconds); nothing here reads the clock.
 * The server, the client forecast and the economy simulation share this code.
 */

/** Help of the alliance with an order: how many allies have helped and how many may. */
export interface OrderHelp {
  count: number;
  max: number;
  /** The owner has left the alliance he asked: this order gets no more help, and cannot be asked about again. */
  closed?: true;
}

export interface BuildOrder {
  building: BuildingId;
  /** Production buildings only: the plot of the yard the building stands on. */
  plot?: number;
  toLevel: number;
  startedAt: number;
  finishAt: number;
  /** Present once the owner has asked his alliance for help with this order. */
  help?: OrderHelp;
}

export interface ResearchOrder {
  research: ResearchId;
  toLevel: number;
  startedAt: number;
  finishAt: number;
  /** Present once the owner has asked his alliance for help with this order. */
  help?: OrderHelp;
}

/** A batch of soldiers being trained in one building. They all join the army when the order ends. */
export interface TrainOrder {
  troop: TroopId;
  count: number;
  startedAt: number;
  finishAt: number;
}

/** Wounded soldiers being healed. They all rejoin the army when the order ends. */
export interface HealOrder {
  troops: TroopBag;
  startedAt: number;
  finishAt: number;
}

export interface CityState {
  /** Amounts as of resourcesAt. Fractions are kept; the UI shows the floor. */
  resources: Resources;
  resourcesAt: number;
  /** Levels of the buildings that have a place of their own. Production buildings stand on plots. */
  buildings: Partial<Record<BuildingId, number>>;
  /**
   * The yard: plots[i] is what stands on plot i, null for an empty one (see plots.ts).
   * Absent in cities saved while there was one production building of each kind; read it with `plotsOf`.
   */
  plots?: (Plot | null)[];
  buildQueue: BuildOrder | null;
  /** Finished research levels. Absent in cities saved before research existed. */
  research?: Partial<Record<ResearchId, number>>;
  /** The second queue: one research at a time. */
  researchQueue?: ResearchOrder | null;
  /**
   * The extra build and research queues items open for some hours (Р-119): each item one more, so a
   * second and a third. An order put in one while it was open finishes even after that; absent or
   * null when nothing is in it.
   */
  buildQueue2?: BuildOrder | null;
  buildQueue3?: BuildOrder | null;
  researchQueue2?: ResearchOrder | null;
  researchQueue3?: ResearchOrder | null;
  /** Until when each extra queue of a kind is open: [second, third]. */
  extraQueues?: Partial<Record<QueueKind, number[]>>;
  /** Soldiers standing in the castle. Those on a march are in the march, not here. */
  troops?: TroopBag;
  /** One training order per training building. */
  training?: Partial<Record<TrainingBuilding, TrainOrder>>;
  /** Wounded soldiers waiting in the hospital. */
  wounded?: TroopBag;
  /** The hospital heals one group at a time. */
  healing?: HealOrder | null;
  /** The castle cannot be attacked until this moment (see siege.ts). */
  shieldUntil?: number;
  /** The shield is the newcomer's one: it also ends at a castle level and when the owner attacks someone. */
  shieldNewbie?: boolean;
  /** Scouts see nothing of the castle until this moment, though armies may still attack it (Р-119). */
  scoutShieldUntil?: number;
  /**
   * Castles this city looted lately: "x:y" -> the moment it may attack that castle again.
   * Kept on the attacker's side, so no city ever stores who attacked it.
   */
  raided?: Record<string, number>;
  /** Action points as of a moment; they grow back with time (see stamina.ts). Absent = full. */
  stamina?: { value: number; at: number };
  /** Ids of the quests whose reward was paid. The current quest is the first one not in the list. */
  questsDone?: string[];
  /** Old saves only: the number of quests claimed, from the time the chain was counted by position. */
  questIndex?: number;
  /**
   * Heroes of the player: their experience, whether they lead a march right now, whether a hero
   * for hire has been hired, and the levels of their gear (see heroes.ts).
   */
  heroes?: Partial<Record<HeroId, { xp: number; away?: boolean; hired?: boolean; gear?: Partial<Record<GearSlot, number>> }>>;
  /** Soldiers trained since the city was founded. */
  troopsTrained?: number;
  /**
   * Production bonus, in percent, from the forts the player's alliance holds (Р-088). The server sets it
   * whenever the alliance takes or loses a fort and when the player joins or leaves; absent means none.
   */
  fortPct?: number;
  /** Monster camps destroyed since the city was founded. */
  monstersKilled?: number;
  /** Caravans that reached a resource node and started loading, since the city was founded. */
  caravansSent?: number;
  /** Build orders started since this counter appeared. */
  buildsStarted?: number;
  /** Research orders started since this counter appeared. */
  researchStarted?: number;
  /** Times the player helped an ally with an order, since this counter appeared. */
  helpsGiven?: number;
  /** Scouts that reached the tile or area they were sent to, since this counter appeared. */
  scoutsSent?: number;
  /** Armies that started loading on a resource node, since this counter appeared. */
  foragesSent?: number;
  /** Healing orders started in the hospital, since this counter appeared. */
  healsStarted?: number;
  /** Feats: how many steps of each ladder were paid, by feat id (see feats.ts). */
  featsDone?: Record<string, number>;
  /** The day's tasks: where the counters stood when the day began, and the chests opened (see daily.ts). */
  daily?: DailyState;
  /** The reward for coming to the game: how many days it was taken, and the last of them (see daily.ts). */
  login?: { count: number; lastDay: number };
  /** Sum of the levels of the monster camps destroyed, since this counter appeared. */
  monsterLevels?: number;
  /** Resources the caravans brought home, since this counter appeared. */
  resourcesGathered?: number;
  /** Power of the soldiers trained, since this counter appeared. */
  powerTrained?: number;
  /** The inventory: item id -> how many (see items.ts). Absent in cities that never got an item. */
  items?: ItemBag;
  /** The event: where its counters stood when it began, and the goals taken (see events.ts). */
  event?: EventState;
  /** VIP points: they only grow, the level follows from them (see vip.ts). */
  vipPoints?: number;
  /**
   * The market on this UTC day: how much the player gave in trades (market.ts) and, kept apart, how much
   * he sent to allies (`sent`, shipment.ts; absent in cities saved before Р-150).
   */
  market?: { day: number; given: number; sent?: number };
  /** The secret shop's assortment as it was rolled (see secretShop.ts). */
  secretShop?: SecretShopState;
  /** When the player last changed his identity (Р-148): the next change waits for its cooldown. */
  identityChangedAt?: number;
  /** Alliance points of the player (Р-143): the leader gives them, the alliance shop takes them. They stay when he leaves. */
  allyPoints?: number;
  /** What the alliance shop sold him on this UTC day: lot id → how many (see allianceShop.ts). */
  allyShop?: { day: number; bought: Record<string, number> };
  /** The same for the lots sold so many a week (Р-153): the UTC week from Monday, lot id → how many. */
  allyShopWeek?: { week: number; bought: Record<string, number> };
  /** Alliance points the player earned by helping allies on this UTC day (see allianceShop.ts). */
  allyHelp?: { day: number; points: number };
}

export type UpgradeBlock =
  | 'bad_plot'
  | 'plot_locked'
  | 'plot_taken'
  | 'queue_busy'
  | 'already_building'
  | 'max_level'
  | 'locked'
  | 'castle_level'
  | 'requirements'
  | 'resources';

export type UpgradeCheck =
  | {
      ok: true;
      toLevel: number;
      cost: ResourceBag;
      timeSec: number;
      /** Production buildings: the plot the order goes to. */
      plot?: number;
      /** The queue the order goes to: the main one, or the extra one while an item keeps it open. */
      slot: BuildSlot;
    }
  | { ok: false; reason: UpgradeBlock; missing?: Partial<Record<BuildingId, number>> };

const MS_PER_HOUR = 3_600_000;

export function createCity(balance: Balance, now: number): CityState {
  return {
    resources: { ...balance.start.resources },
    resourcesAt: now,
    buildings: { ...balance.start.buildings },
    plots: [],
    buildQueue: null,
    research: {},
    researchQueue: null,
    troops: {},
    training: {},
    shieldUntil: now + balance.pvp.newbieShieldSec * 1000,
    shieldNewbie: true,
    questsDone: [],
    caravansSent: 0,
  };
}

/**
 * Level of a building. Of the production buildings there may be several in the yard:
 * for them it is the level of the best one, 0 when there is none.
 */
export function buildingLevel(city: CityState, building: BuildingId): number {
  if (isProductionBuilding(building)) return highestPlotLevel(city, building);
  return city.buildings[building] ?? 0;
}

export function castleLevel(city: CityState): number {
  return buildingLevel(city, 'castle');
}

/** Production per hour for every resource: the sum over the buildings of the yard. */
export function productionPerHour(city: CityState, balance: Balance): Resources {
  const rates: Resources = { food: 0, wood: 0, stone: 0, gold: 0 };
  for (const plot of plotsOf(city)) {
    if (!plot || plot.level < 1) continue;
    const def = balance.buildings[plot.building];
    if (!def?.produces) continue;
    rates[def.produces] += def.levels[Math.min(plot.level, def.levels.length) - 1]?.productionPerHour ?? 0;
  }
  for (const id of RESOURCE_IDS) {
    if (rates[id] > 0) rates[id] *= 1 + productionBonus(city, balance, id);
  }
  return rates;
}

/** Storage cap per resource: production stops at the cap, rewards and loot may exceed it. */
export function storageCap(city: CityState, balance: Balance): number {
  const level = buildingLevel(city, 'warehouse');
  if (level < 1) return balance.baseStorage;
  return balance.buildings.warehouse.levels[level - 1]?.capacity ?? balance.baseStorage;
}

function accrue(city: CityState, balance: Balance, until: number): CityState {
  if (until <= city.resourcesAt) return city;
  const hours = (until - city.resourcesAt) / MS_PER_HOUR;
  const rates = productionPerHour(city, balance);
  const cap = storageCap(city, balance);
  const resources = { ...city.resources };
  for (const id of RESOURCE_IDS) {
    const current = resources[id];
    if (current < cap) resources[id] = Math.min(cap, current + rates[id] * hours);
  }
  return { ...city, resources, resourcesAt: until };
}

export function addBag(resources: Resources, bag: ResourceBag): Resources {
  const next = { ...resources };
  for (const id of RESOURCE_IDS) next[id] += bag[id] ?? 0;
  return next;
}

/** The field of the city a build order stands in. */
export type BuildSlot = 'buildQueue' | 'buildQueue2' | 'buildQueue3';
/** The field of the city a research order stands in. */
export type ResearchSlot = 'researchQueue' | 'researchQueue2' | 'researchQueue3';
/** The main queue first, then the extra ones items open: `extraQueues[kind][i]` is for slot i + 1. */
export const BUILD_SLOTS: readonly BuildSlot[] = ['buildQueue', 'buildQueue2', 'buildQueue3'];
export const RESEARCH_SLOTS: readonly ResearchSlot[] = ['researchQueue', 'researchQueue2', 'researchQueue3'];
/** How many extra queues of a kind items may open at once. */
export const EXTRA_QUEUES = BUILD_SLOTS.length - 1;

/** The build orders under way, the main queue first. */
export function buildOrders(city: CityState): BuildOrder[] {
  return BUILD_SLOTS.flatMap((slot) => city[slot] ?? []);
}

/** The research orders under way, the main queue first. */
export function researchOrders(city: CityState): ResearchOrder[] {
  return RESEARCH_SLOTS.flatMap((slot) => city[slot] ?? []);
}

/** A queue VIP keeps open: it never closes. */
export const FOREVER = Number.POSITIVE_INFINITY;

/**
 * Extra queues of a kind items may open on top of the VIP ones. Item queue `j` is extra queue
 * `vip + j`: with VIP 2 the second build queue is VIP's and an item opens the third (Р-121).
 */
export function itemQueueCount(city: CityState, balance: Balance, kind: QueueKind): number {
  return Math.max(0, EXTRA_QUEUES - Math.min(EXTRA_QUEUES, vipExtraQueues(city, balance, kind)));
}

/**
 * Until when item queue `j` of this kind is open, or null when closed at `now`. Stored timers past
 * the queues items may open now (VIP took their place) count towards the last one: none is lost.
 */
export function itemQueueUntil(city: CityState, balance: Balance, kind: QueueKind, j: number, now: number): number | null {
  const count = itemQueueCount(city, balance, kind);
  if (j >= count) return null;
  const list = city.extraQueues?.[kind] ?? [];
  const timers = j === count - 1 ? list.slice(j) : [list[j]];
  const until = Math.max(0, ...timers.map((t) => (typeof t === 'number' && Number.isFinite(t) ? t : 0)));
  return now < until ? until : null;
}

/**
 * Until when extra queue `index` (0 for the second) of this kind is open, or null when it is closed
 * at `now`. The first ones are VIP's (`FOREVER`), then those items open.
 */
export function extraQueueUntil(city: CityState, balance: Balance, kind: QueueKind, index: number, now: number): number | null {
  const vip = EXTRA_QUEUES - itemQueueCount(city, balance, kind);
  return index < vip ? FOREVER : itemQueueUntil(city, balance, kind, index - vip, now);
}

/** The first queue of a list that is free and open at `now`: the main one, else an extra one VIP or an item keeps open. */
function freeSlot<S extends BuildSlot | ResearchSlot>(city: CityState, balance: Balance, kind: QueueKind, slots: readonly S[], now: number): S | null {
  return slots.find((slot, i) => !city[slot] && (i === 0 || extraQueueUntil(city, balance, kind, i - 1, now) !== null)) ?? null;
}

/** The castle upgrade under way, in whichever queue it is. */
export function castleOrder(city: CityState): BuildOrder | null {
  return buildOrders(city).find((order) => order.building === 'castle') ?? null;
}

function finishBuild(city: CityState, balance: Balance, order: BuildOrder, slot: BuildSlot): CityState {
  let next: CityState;
  if (isProductionBuilding(order.building) && order.plot !== undefined) {
    const plots = [...plotsOf(city)];
    // A gap before the plot (hand-edited data) is filled with empty plots, never left as a hole.
    while (plots.length < order.plot) plots.push(null);
    plots[order.plot] = { building: order.building, level: order.toLevel };
    next = { ...city, plots, [slot]: null };
  } else {
    next = { ...city, buildings: { ...city.buildings, [order.building]: order.toLevel }, [slot]: null };
  }
  if (order.building === 'castle') {
    const reward = balance.castleRewards[String(order.toLevel)];
    if (reward) next = { ...next, resources: addBag(next.resources, reward) };
  }
  return next;
}

function finishResearch(city: CityState, order: ResearchOrder, slot: ResearchSlot): CityState {
  return { ...city, research: { ...city.research, [order.research]: order.toLevel }, [slot]: null };
}

function finishTraining(city: CityState, balance: Balance, building: TrainingBuilding, order: TrainOrder): CityState {
  const { [building]: _done, ...training } = city.training ?? {};
  const troops = { ...city.troops, [order.troop]: (city.troops?.[order.troop] ?? 0) + order.count };
  const power = armyPower(balance, { [order.troop]: order.count });
  return { ...city, troops, training, troopsTrained: (city.troopsTrained ?? 0) + order.count, powerTrained: (city.powerTrained ?? 0) + power };
}

function finishHealing(city: CityState, order: HealOrder): CityState {
  const troops: TroopBag = { ...city.troops };
  for (const [id, count] of Object.entries(order.troops) as [TroopId, number][]) {
    troops[id] = (troops[id] ?? 0) + count;
  }
  return { ...city, troops, healing: null };
}

/** The training order that ends first among those due at `now`. */
function dueTraining(city: CityState, now: number): { building: TrainingBuilding; order: TrainOrder } | null {
  let first: { building: TrainingBuilding; order: TrainOrder } | null = null;
  for (const [building, order] of Object.entries(city.training ?? {}) as [TrainingBuilding, TrainOrder][]) {
    if (order.finishAt <= now && (!first || order.finishAt < first.order.finishAt)) first = { building, order };
  }
  return first;
}

/** The moment the first unfinished order of the city ends, or null when nothing is in progress. */
export function nextOrderEnd(city: CityState): number | null {
  const ends: number[] = [];
  for (const order of [...buildOrders(city), ...researchOrders(city)]) ends.push(order.finishAt);
  if (city.healing) ends.push(city.healing.finishAt);
  for (const order of Object.values(city.training ?? {})) if (order) ends.push(order.finishAt);
  const real = ends.filter((at) => Number.isFinite(at));
  return real.length > 0 ? Math.min(...real) : null;
}

/** An order of the city that has come to its end, and when. */
export type FinishedOrder = { at: number } & (
  | { kind: 'build'; building: BuildingId; level: number }
  | { kind: 'research'; research: ResearchId; level: number }
  | { kind: 'training'; troop: TroopId; count: number }
  | { kind: 'healing'; count: number }
);

/**
 * What ended between two states of one city: the orders `before` had and `after` has no more.
 * Orders are never cancelled, so an order that is gone is an order that was finished.
 * An order is told from another by the moment it started: its end may move (allies help).
 * The earliest comes first.
 */
export function finishedOrders(before: CityState, after: CityState): FinishedOrder[] {
  const done: FinishedOrder[] = [];
  const same = (a: { startedAt: number }, b: { startedAt: number } | null | undefined): boolean => !!b && a.startedAt === b.startedAt;
  for (const slot of BUILD_SLOTS) {
    const build = before[slot];
    if (build && !same(build, after[slot])) done.push({ kind: 'build', at: build.finishAt, building: build.building, level: build.toLevel });
  }
  for (const slot of RESEARCH_SLOTS) {
    const research = before[slot];
    if (research && !same(research, after[slot])) {
      done.push({ kind: 'research', at: research.finishAt, research: research.research, level: research.toLevel });
    }
  }
  for (const [building, order] of Object.entries(before.training ?? {}) as [TrainingBuilding, TrainOrder][]) {
    if (!same(order, after.training?.[building])) done.push({ kind: 'training', at: order.finishAt, troop: order.troop, count: order.count });
  }
  const healing = before.healing;
  if (healing && !same(healing, after.healing)) {
    let count = 0;
    for (const n of Object.values(healing.troops)) count += n ?? 0;
    done.push({ kind: 'healing', at: healing.finishAt, count });
  }
  return done.sort((a, b) => a.at - b.at);
}

/**
 * Brings the city to the moment `now`: finishes the build, research, training and healing orders
 * that are due, in the order they end, and accrues resources lazily. Production is split at every finish
 * time, because a finished farm or research changes the rate from that moment on.
 */
export function advance(city: CityState, balance: Balance, now: number): CityState {
  // A city saved before the yard had plots is moved onto them first.
  let next = withPlots(city);
  for (;;) {
    // The build and research due first, of either queue; the main queue wins a tie.
    let build: { order: BuildOrder; slot: BuildSlot } | null = null;
    for (const slot of BUILD_SLOTS) {
      const order = next[slot];
      if (order && order.finishAt <= now && (!build || order.finishAt < build.order.finishAt)) build = { order, slot };
    }
    let research: { order: ResearchOrder; slot: ResearchSlot } | null = null;
    for (const slot of RESEARCH_SLOTS) {
      const order = next[slot];
      if (order && order.finishAt <= now && (!research || order.finishAt < research.order.finishAt)) research = { order, slot };
    }
    const training = dueTraining(next, now);
    const healing = next.healing && next.healing.finishAt <= now ? next.healing : null;
    const buildAt = build?.order.finishAt ?? Infinity;
    const researchAt = research?.order.finishAt ?? Infinity;
    const trainingAt = training?.order.finishAt ?? Infinity;
    const healingAt = healing?.finishAt ?? Infinity;
    const first = Math.min(buildAt, researchAt, trainingAt, healingAt);
    if (first === Infinity) break;
    if (build && buildAt === first) {
      next = finishBuild(accrue(next, balance, buildAt), balance, build.order, build.slot);
    } else if (research && researchAt === first) {
      next = finishResearch(accrue(next, balance, researchAt), research.order, research.slot);
    } else if (training && trainingAt === first) {
      next = finishTraining(accrue(next, balance, trainingAt), balance, training.building, training.order);
    } else if (healing && healingAt === first) {
      next = finishHealing(accrue(next, balance, healingAt), healing);
    } else {
      // An order with a broken time (hand-edited data) is left alone rather than spun on for ever.
      break;
    }
  }
  return accrue(next, balance, now);
}

/** Build time of a table row for this city, in seconds: research makes construction faster. */
export function buildTimeSec(city: CityState, balance: Balance, tableSec: number): number {
  return Math.ceil(tableSec / (1 + buildSpeedBonus(city, balance)));
}

/** Buildings that still block the castle upgrade to `toLevel`, with the levels they need. */
export function missingCastleRequirements(
  city: CityState,
  balance: Balance,
  toLevel: number,
): Partial<Record<BuildingId, number>> {
  const required = balance.castleRequirements[String(toLevel)] ?? {};
  const missing: Partial<Record<BuildingId, number>> = {};
  for (const [id, level] of Object.entries(required) as [BuildingId, number][]) {
    if (buildingLevel(city, id) < level) missing[id] = level;
  }
  return missing;
}

/**
 * Can the building be upgraded right now? Call on a city already advanced to now.
 * A production building goes to a plot of the yard: an empty plot gets the first level, a plot
 * with this very building gets the next one. Named without a plot, it means the best building
 * of its kind, or the first empty plot when there is none yet. Other buildings take no plot.
 */
export function checkUpgrade(city: CityState, balance: Balance, building: BuildingId, plot?: number): UpgradeCheck {
  const castle = castleLevel(city);
  let standing: Plot | null = null;
  if (isProductionBuilding(building)) {
    plot ??= defaultPlot(city, building);
    if (!Number.isInteger(plot) || plot < 0) return { ok: false, reason: 'bad_plot' };
    standing = plotsOf(city)[plot] ?? null;
    // What already stands is never taken away, even on a plot the tables no longer open.
    if (!standing && plot >= plotCount(balance, castle)) return { ok: false, reason: 'plot_locked' };
    if (standing && standing.building !== building) return { ok: false, reason: 'plot_taken' };
  } else if (plot !== undefined) {
    return { ok: false, reason: 'bad_plot' };
  }
  const slot = freeBuildSlot(city, balance);
  if (!slot) return { ok: false, reason: 'queue_busy' };
  // Two queues never raise one building: the second order would count from the level the first one is lifting.
  const orders = buildOrders(city);
  if (isProductionBuilding(building) ? orders.some((o) => o.plot === plot) : orders.some((o) => o.building === building)) {
    return { ok: false, reason: 'already_building' };
  }

  const def = balance.buildings[building];
  const toLevel = (isProductionBuilding(building) ? (standing?.level ?? 0) : buildingLevel(city, building)) + 1;
  if (toLevel > balance.maxLevel) return { ok: false, reason: 'max_level' };

  if (building === 'castle') {
    const missing = missingCastleRequirements(city, balance, toLevel);
    if (Object.keys(missing).length > 0) return { ok: false, reason: 'requirements', missing };
  } else {
    if (def.unlockCastleLevel > castle) return { ok: false, reason: 'locked' };
    if (toLevel > castle) return { ok: false, reason: 'castle_level' };
  }

  const level = def.levels[toLevel - 1]!;
  for (const id of RESOURCE_IDS) {
    if (city.resources[id] < (level.cost[id] ?? 0)) return { ok: false, reason: 'resources' };
  }
  return { ok: true, toLevel, cost: level.cost, timeSec: buildTimeSec(city, balance, level.timeSec), slot, ...(plot === undefined ? {} : { plot }) };
}

/**
 * The queue a new build order would go to: the main one when it is free, else an extra one while an
 * item keeps it open. Call on a city advanced to now: its clock is the moment asked about.
 */
export function freeBuildSlot(city: CityState, balance: Balance): BuildSlot | null {
  return freeSlot(city, balance, 'build', BUILD_SLOTS, city.resourcesAt);
}

/** The queue a new research would go to, as `freeBuildSlot`. Call on a city advanced to now. */
export function freeResearchSlot(city: CityState, balance: Balance): ResearchSlot | null {
  return freeSlot(city, balance, 'research', RESEARCH_SLOTS, city.resourcesAt);
}

export type StartUpgradeResult =
  | { ok: true; city: CityState; order: BuildOrder }
  | { ok: false; reason: UpgradeBlock; city: CityState };

/** Advances the city to `now`, then pays for the upgrade and puts it in the queue. */
export function startUpgrade(
  city: CityState,
  balance: Balance,
  building: BuildingId,
  now: number,
  plot?: number,
): StartUpgradeResult {
  const current = advance(city, balance, now);
  const check = checkUpgrade(current, balance, building, plot);
  if (!check.ok) return { ok: false, reason: check.reason, city: current };

  // A timestamp older than the city's own clock must not shorten the build.
  const startedAt = Math.max(now, current.resourcesAt);
  const resources = { ...current.resources };
  for (const id of RESOURCE_IDS) resources[id] -= check.cost[id] ?? 0;
  const order: BuildOrder = {
    building,
    ...(check.plot === undefined ? {} : { plot: check.plot }),
    toLevel: check.toLevel,
    startedAt,
    finishAt: startedAt + check.timeSec * 1000,
  };
  return { ok: true, order, city: { ...current, resources, [check.slot]: order, buildsStarted: (current.buildsStarted ?? 0) + 1 } };
}

export type DemolishBlock = 'bad_plot' | 'plot_empty' | 'plot_busy';

export type DemolishResult =
  | { ok: true; city: CityState; removed: Plot }
  | { ok: false; reason: DemolishBlock; city: CityState };

/**
 * Pulls down the production building on a plot, at once and for nothing: the plot is free
 * for another building, what was spent on the old one is gone. The city is advanced to `now`
 * first, so the building gives its last share up to this very moment.
 */
export function demolishPlot(city: CityState, balance: Balance, plot: number, now: number): DemolishResult {
  const current = advance(city, balance, now);
  if (!Number.isInteger(plot) || plot < 0) return { ok: false, reason: 'bad_plot', city: current };
  const plots = [...plotsOf(current)];
  const standing = plots[plot] ?? null;
  // The builders are at work on this very plot: the order would end on a building that is no more.
  if (buildOrders(current).some((order) => order.plot === plot)) return { ok: false, reason: 'plot_busy', city: current };
  if (!standing) return { ok: false, reason: 'plot_empty', city: current };
  plots[plot] = null;
  return { ok: true, removed: standing, city: { ...current, plots } };
}
