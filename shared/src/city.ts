import { RESOURCE_IDS, isProductionBuilding } from './balance/types.ts';
import type {
  Balance,
  BuildingId,
  GearSlot,
  HeroId,
  ItemBag,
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
}

export type UpgradeBlock =
  | 'bad_plot'
  | 'plot_locked'
  | 'plot_taken'
  | 'queue_busy'
  | 'max_level'
  | 'locked'
  | 'castle_level'
  | 'requirements'
  | 'resources';

export type UpgradeCheck =
  | { ok: true; toLevel: number; cost: ResourceBag; timeSec: number; /** Production buildings: the plot the order goes to. */ plot?: number }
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

function finishBuild(city: CityState, balance: Balance, order: BuildOrder): CityState {
  let next: CityState;
  if (isProductionBuilding(order.building) && order.plot !== undefined) {
    const plots = [...plotsOf(city)];
    // A gap before the plot (hand-edited data) is filled with empty plots, never left as a hole.
    while (plots.length < order.plot) plots.push(null);
    plots[order.plot] = { building: order.building, level: order.toLevel };
    next = { ...city, plots, buildQueue: null };
  } else {
    next = { ...city, buildings: { ...city.buildings, [order.building]: order.toLevel }, buildQueue: null };
  }
  if (order.building === 'castle') {
    const reward = balance.castleRewards[String(order.toLevel)];
    if (reward) next = { ...next, resources: addBag(next.resources, reward) };
  }
  return next;
}

function finishResearch(city: CityState, order: ResearchOrder): CityState {
  return { ...city, research: { ...city.research, [order.research]: order.toLevel }, researchQueue: null };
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
  if (city.buildQueue) ends.push(city.buildQueue.finishAt);
  if (city.researchQueue) ends.push(city.researchQueue.finishAt);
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
  const build = before.buildQueue;
  if (build && !same(build, after.buildQueue)) done.push({ kind: 'build', at: build.finishAt, building: build.building, level: build.toLevel });
  const research = before.researchQueue;
  if (research && !same(research, after.researchQueue)) {
    done.push({ kind: 'research', at: research.finishAt, research: research.research, level: research.toLevel });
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
    const build = next.buildQueue && next.buildQueue.finishAt <= now ? next.buildQueue : null;
    const research = next.researchQueue && next.researchQueue.finishAt <= now ? next.researchQueue : null;
    const training = dueTraining(next, now);
    const healing = next.healing && next.healing.finishAt <= now ? next.healing : null;
    const buildAt = build?.finishAt ?? Infinity;
    const researchAt = research?.finishAt ?? Infinity;
    const trainingAt = training?.order.finishAt ?? Infinity;
    const healingAt = healing?.finishAt ?? Infinity;
    const first = Math.min(buildAt, researchAt, trainingAt, healingAt);
    if (first === Infinity) break;
    if (build && buildAt === first) {
      next = finishBuild(accrue(next, balance, buildAt), balance, build);
    } else if (research && researchAt === first) {
      next = finishResearch(accrue(next, balance, researchAt), research);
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
  if (city.buildQueue) return { ok: false, reason: 'queue_busy' };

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
  return { ok: true, toLevel, cost: level.cost, timeSec: buildTimeSec(city, balance, level.timeSec), ...(plot === undefined ? {} : { plot }) };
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
  return { ok: true, order, city: { ...current, resources, buildQueue: order, buildsStarted: (current.buildsStarted ?? 0) + 1 } };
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
  if (current.buildQueue?.plot === plot) return { ok: false, reason: 'plot_busy', city: current };
  if (!standing) return { ok: false, reason: 'plot_empty', city: current };
  plots[plot] = null;
  return { ok: true, removed: standing, city: { ...current, plots } };
}
