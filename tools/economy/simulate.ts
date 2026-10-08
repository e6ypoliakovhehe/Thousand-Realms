import { addBag, advance, castleLevel, castleOrder, checkUpgrade, createCity, extraQueueUntil, freeBuildSlot, freeResearchSlot, startUpgrade, storageCap } from '../../shared/src/city.ts';
import { claimLogin, productionReward } from '../../shared/src/daily.ts';
import { addItems, boostItems, itemCount, speedupPlan, useBoost, useSpeedups } from '../../shared/src/items.ts';
import { addVipPoints } from '../../shared/src/vip.ts';
import type { CityState } from '../../shared/src/city.ts';
import { PRODUCTION_BUILDINGS, RESEARCH_IDS, RESOURCE_IDS, isProductionBuilding } from '../../shared/src/balance/types.ts';
import type { Balance, BuildingId, ProductionBuilding, ResearchId, ResourceId } from '../../shared/src/balance/types.ts';
import { caravanSlots, cityCaravanCapacity, cityTravelMs, gatherMs, nodeCapacity } from '../../shared/src/march.ts';
import { countPlots, plotCount, plotsOf } from '../../shared/src/plots.ts';
import { checkResearch, startResearch } from '../../shared/src/research.ts';
import { currentQuest } from '../../shared/src/quests.ts';
import { claimFeat } from '../../shared/src/feats.ts';

/**
 * Economy simulation: one free player who visits the game a few times a day
 * and always builds the most useful thing they can afford.
 * It answers one question: how long does the road to castle level N take?
 */

export interface SimOptions {
  /** Hours of the day at which the player opens the game. Day 0 starts at the first one. */
  sessionHours: number[];
  /** Length of the very first session, minutes. */
  firstSessionMin: number;
  /** Length of every later session, minutes. */
  sessionMin: number;
  /** Stop after this many days. */
  maxDays: number;
  /** Stop when the castle reaches this level. */
  targetCastleLevel: number;
  /** The player sends every free caravan for food or wood at each visit. */
  caravans: boolean;
  /** The player keeps the academy busy. */
  research: boolean;
  /** How far the resource nodes the player uses are from the castle, tiles. */
  nodeDistance: number;
  /** Level of those nodes: the Outskirts hold food and wood of levels 1–3. */
  nodeLevel: number;
  /**
   * The player takes the reward for coming once a day (resources and VIP points) and opens the
   * daily chests his day earned: points for the builds, research and caravans he really started.
   */
  dailyRewards: boolean;
  /** VIP points the player has from the start: a paying player. Login points come on top. */
  vipPoints: number;
  /**
   * The player spends the speedups of his rewards (the reward for coming and the day's chests) on
   * the castle's own build and on the research, when they would not end during the visit. Monsters,
   * events and bosses are not modelled.
   */
  useItems: boolean;
  /**
   * With `useItems`, the player also opens the second build or research queue his items give when the
   * first one is busy (Р-119), and keeps half the price of the next castle level when he fills it.
   */
  extraQueues: boolean;
  /**
   * The player takes the rewards of the newcomer's chain and of the feats at his first visit of the day.
   * The model builds no army, hospital or hall of heroes, so every quest but the castle ones counts as
   * done the moment the chain reaches it: the chain pays as fast as it ever could. Feats are taken for
   * the counters the model has (builds, research, caravans).
   */
  quests: boolean;
}

export const DEFAULT_SIM_OPTIONS: SimOptions = {
  sessionHours: [8, 12, 16, 20, 23],
  firstSessionMin: 15,
  sessionMin: 5,
  maxDays: 600,
  targetCastleLevel: 30,
  caravans: true,
  research: true,
  nodeDistance: 12,
  nodeLevel: 2,
  dailyRewards: true,
  vipPoints: 0,
  useItems: true,
  extraQueues: true,
  quests: true,
};

export interface SimMilestone {
  castleLevel: number;
  /** Milliseconds since the first login. */
  atMs: number;
}

export interface SimResult {
  milestones: SimMilestone[];
  /** Every build order in the order it was started. Production buildings come with their plot. */
  orders: { building: BuildingId; plot?: number; toLevel: number; startedAtMs: number }[];
  finalCity: CityState;
  reachedTarget: boolean;
  /** Everything caravans brought home. */
  gathered: Record<ResourceId, number>;
  caravansSent: number;
  /** Research orders in the order they were started. */
  researchOrders: { research: ResearchId; toLevel: number; startedAtMs: number }[];
  /** Everything the newcomer's chain and the feats paid. */
  questRewards: Record<ResourceId, number>;
}

const HOUR = 3_600_000;
const MIN = 60_000;

/** What the simulated player builds next: a building, and for the yard the plot it goes to. */
interface Pick {
  building: BuildingId;
  plot?: number;
}

/**
 * What the player would put on an empty plot: the kind that falls furthest behind what the next
 * castle level asks for. Each resource of the price wants plots in proportion to the amount, per
 * hour of a first-level building; so stone gets fewer plots than food, and gold comes last.
 * Null when no plot is empty.
 */
function nextOnEmptyPlot(city: CityState, balance: Balance): { building: ProductionBuilding; plot: number } | null {
  const plots = plotsOf(city);
  const castle = castleLevel(city);
  const open = plotCount(balance, castle);
  let plot = -1;
  for (let i = 0; i < open; i++) {
    if (!plots[i]) {
      plot = i;
      break;
    }
  }
  if (plot < 0) return null;
  const price = balance.buildings.castle.levels[Math.min(castle, balance.maxLevel - 1)]!.cost;
  let building: ProductionBuilding | null = null;
  let behind = Infinity;
  for (const id of PRODUCTION_BUILDINGS) {
    const def = balance.buildings[id];
    if (def.unlockCastleLevel > castle || !def.produces) continue;
    const want = (price[def.produces] ?? 0) / (def.levels[0]!.productionPerHour ?? 1);
    if (want <= 0) continue;
    const share = countPlots(city, id) / want;
    if (share < behind) {
      building = id;
      behind = share;
    }
  }
  return building ? { building, plot } : null;
}

function chooseUpgrade(city: CityState, balance: Balance, withAcademy: boolean): Pick | null {
  const castle = checkUpgrade(city, balance, 'castle');
  if (castle.ok) return { building: 'castle' };

  if (castle.reason === 'requirements' && castle.missing) {
    for (const id of Object.keys(castle.missing) as BuildingId[]) {
      // A production building the castle asks for goes to the first empty plot.
      const check = checkUpgrade(city, balance, id);
      if (check.ok) return { building: id, ...(check.plot === undefined ? {} : { plot: check.plot }) };
    }
  }

  // A warehouse too small to hold the price of the next castle level blocks progress.
  const nextCastle = balance.buildings.castle.levels[castleLevel(city)];
  if (nextCastle) {
    const cap = storageCap(city, balance);
    const tooSmall = RESOURCE_IDS.some((id) => (nextCastle.cost[id] ?? 0) > cap);
    if (tooSmall && checkUpgrade(city, balance, 'warehouse').ok) return { building: 'warehouse' };
  }

  // The yard is kept close to the castle level: empty plots are built on, then the lowest building is raised.
  const candidates: (Pick & { level: number })[] = [];
  const empty = nextOnEmptyPlot(city, balance);
  if (empty) candidates.push({ ...empty, level: 0 });
  plotsOf(city).forEach((standing, plot) => {
    if (standing) candidates.push({ building: standing.building, plot, level: standing.level });
  });
  // A player who researches keeps the academy level with the production buildings.
  if (withAcademy) candidates.push({ building: 'academy', level: city.buildings.academy ?? 0 });

  let best: Pick | null = null;
  let bestLevel = Infinity;
  for (const { level, ...pick } of candidates) {
    if (level < bestLevel && checkUpgrade(city, balance, pick.building, pick.plot).ok) {
      best = pick;
      bestLevel = level;
    }
  }
  return best;
}

/** The research the simulated player starts next: economy first, in a fixed order. */
const RESEARCH_PRIORITY: ResearchId[] = ['farming', 'forestry', 'wagons', 'architecture', 'scholarship', 'masonry', 'roads', 'mining'];

interface SimCaravan {
  returnAt: number;
  resource: ResourceId;
  amount: number;
}

export function simulateEconomy(balance: Balance, options: Partial<SimOptions> = {}): SimResult {
  const opts = { ...DEFAULT_SIM_OPTIONS, ...options };
  const firstHour = opts.sessionHours[0] ?? 0;
  let city = addVipPoints(createCity(balance, 0), opts.vipPoints);
  /** What the player did today, by the counters of the daily tasks. */
  let today: Record<string, number> = {};
  const count = (counter: string, n = 1): void => {
    today[counter] = (today[counter] ?? 0) + n;
  };
  const milestones: SimMilestone[] = [{ castleLevel: castleLevel(city), atMs: 0 }];
  const orders: SimResult['orders'] = [];
  const researchOrders: SimResult['researchOrders'] = [];
  const gathered: Record<ResourceId, number> = { food: 0, wood: 0, stone: 0, gold: 0 };
  let caravans: SimCaravan[] = [];
  let caravansSent = 0;

  const advanceTo = (to: number): void => {
    const order = castleOrder(city);
    const before = castleLevel(city);
    city = advance(city, balance, to);
    if (order && castleLevel(city) > before) {
      milestones.push({ castleLevel: castleLevel(city), atMs: order.finishAt });
    }
  };

  /** Brings the city to `to`, unloading the caravans that came home on the way, in time order. */
  const step = (to: number): void => {
    const home = caravans.filter((c) => c.returnAt <= to).sort((a, b) => a.returnAt - b.returnAt);
    caravans = caravans.filter((c) => c.returnAt > to);
    for (const caravan of home) {
      advanceTo(caravan.returnAt);
      city = {
        ...city,
        resources: { ...city.resources, [caravan.resource]: city.resources[caravan.resource] + caravan.amount },
      };
      gathered[caravan.resource] += caravan.amount;
    }
    advanceTo(to);
  };

  /** Sends every free caravan for whichever of food and wood the city has less of. */
  const sendCaravans = (t: number): void => {
    if (!opts.caravans) return;
    const load = Math.min(cityCaravanCapacity(balance, city), nodeCapacity(balance, opts.nodeLevel));
    const travel = cityTravelMs(balance, city, opts.nodeDistance);
    while (caravans.length < caravanSlots(balance, castleLevel(city))) {
      const onTheWay = (id: ResourceId): number =>
        caravans.filter((c) => c.resource === id).reduce((sum, c) => sum + c.amount, 0);
      const food = city.resources.food + onTheWay('food');
      const wood = city.resources.wood + onTheWay('wood');
      caravans.push({ returnAt: t + 2 * travel + gatherMs(balance, load), resource: food <= wood ? 'food' : 'wood', amount: load });
      caravansSent++;
      count('caravansSent');
      city = { ...city, caravansSent: (city.caravansSent ?? 0) + 1 };
    }
  };

  /** True when the city keeps at least half of every resource the next castle level costs. */
  const leavesCastlePriceAfter = (next: CityState): boolean => {
    const castle = balance.buildings.castle.levels[castleLevel(next)];
    return !castle || RESOURCE_IDS.every((r) => next.resources[r] >= (castle.cost[r] ?? 0) / 2);
  };

  /** True when the research leaves at least half of every resource the next castle level costs. */
  const leavesCastlePrice = (id: ResearchId): boolean => {
    const level = balance.research[id].levels[city.research?.[id] ?? 0];
    const castle = balance.buildings.castle.levels[castleLevel(city)];
    if (!level || !castle) return true;
    return RESOURCE_IDS.every((r) => city.resources[r] - (level.cost[r] ?? 0) >= (castle.cost[r] ?? 0) / 2);
  };

  /** Keeps the academy busy, but never eats into the price of the next castle level. */
  const startResearchIfFree = (t: number): void => {
    if (!opts.research) return;
    if (city.researchQueue) openSecondQueue('research', t);
    if (!freeResearchSlot(city, balance)) return;
    const pick = RESEARCH_PRIORITY.find((id) => checkResearch(city, balance, id).ok && leavesCastlePrice(id));
    if (!pick) return;
    const result = startResearch(city, balance, pick, t);
    if (!result.ok) return;
    city = result.city;
    count('researchStarted');
    researchOrders.push({ research: pick, toLevel: result.order.toLevel, startedAtMs: t });
  };

  /** Opens an extra queue of this kind with an item, the shortest first, if none is open. */
  const openSecondQueue = (kind: 'build' | 'research', t: number): void => {
    if (!opts.useItems || !opts.extraQueues || extraQueueUntil(city, balance, kind, 0, t) !== null || extraQueueUntil(city, balance, kind, 1, t) !== null) return;
    const item = boostItems(balance)
      .filter((def) => 'queue' in def && def.queue === kind && itemCount(city, def.id) > 0)
      .sort((a, b) => a.hours - b.hours)[0];
    if (!item) return;
    const used = useBoost(city, balance, item.id, t);
    if (used.ok) city = used.city;
  };

  /** With the main build queue busy, a second order in the extra queue, if an item opens it. */
  const startSecondBuild = (t: number): void => {
    openSecondQueue('build', t);
    const slot = freeBuildSlot(city, balance);
    if (!slot || slot === 'buildQueue') return;
    const pick = chooseUpgrade(city, balance, opts.research);
    if (!pick) return;
    // Like the academy, the second builders never eat into the price of the next castle level.
    const result = startUpgrade(city, balance, pick.building, t, pick.plot);
    if (!result.ok || !leavesCastlePriceAfter(result.city)) return;
    city = result.city;
    count('buildsStarted');
    orders.push({ ...pick, toLevel: result.order.toLevel, startedAtMs: t });
  };

  /** The day's chests, opened at the last visit: rewards follow the production of that moment. */
  const openChests = (): void => {
    const points = balance.daily.tasks.reduce((sum, task) => sum + ((today[task.counter] ?? 0) >= task.need ? task.points : 0), 0);
    for (const chest of balance.daily.chests) {
      if (chest.points <= points) city = addItems({ ...city, resources: addBag(city.resources, productionReward(city, balance, chest.hours)) }, chest.items);
    }
  };

  /** Spends the speedups that fit the castle's build or the research, if it would not end before the visit does. */
  const speedUp = (t: number, end: number): void => {
    if (!opts.useItems) return;
    for (const target of ['build', 'build2', 'research'] as const) {
      const order = target === 'build' ? city.buildQueue : target === 'build2' ? city.buildQueue2 : city.researchQueue;
      if (!order || order.finishAt <= end || ('building' in order && order.building !== 'castle')) continue;
      const plan = speedupPlan(city, balance, target, order.finishAt - t);
      if (plan.length === 0) continue;
      const used = useSpeedups(city, balance, target, plan, t);
      if (used.ok) city = used.city;
    }
  };

  const questRewards: Record<ResourceId, number> = { food: 0, wood: 0, stone: 0, gold: 0 };
  const paid = (before: CityState): void => {
    for (const id of RESOURCE_IDS) questRewards[id] += city.resources[id] - before.resources[id];
  };
  /** Takes every quest the chain has reached and every feat step the counters have earned. */
  const claimRewards = (): void => {
    for (let quest = currentQuest(city, balance); quest; quest = currentQuest(city, balance)) {
      const goal = quest.goal;
      if ('building' in goal && goal.building === 'castle' && castleLevel(city) < goal.level) break;
      const before = city;
      city = { ...city, resources: addBag(city.resources, quest.reward), questsDone: [...(city.questsDone ?? []), quest.id] };
      paid(before);
    }
    for (const feat of balance.feats) {
      for (;;) {
        const result = claimFeat(city, balance, feat.id);
        if (!result.ok) break;
        const before = city;
        city = result.city;
        paid(before);
      }
    }
  };

  let first = true;
  outer: for (let day = 0; day < opts.maxDays; day++) {
    today = {};
    for (const [visit, hour] of opts.sessionHours.entries()) {
      const start = (day * 24 + hour - firstHour) * HOUR;
      const end = start + (first ? opts.firstSessionMin : opts.sessionMin) * MIN;
      first = false;
      let t = start;
      for (;;) {
        step(t);
        if (castleLevel(city) >= opts.targetCastleLevel) break outer;
        if (opts.dailyRewards && visit === 0 && t === start) {
          const login = claimLogin(city, balance, day);
          if (login.ok) city = login.city;
        }
        sendCaravans(t);
        const before = castleLevel(city);
        speedUp(t, end);
        if (castleLevel(city) > before) milestones.push({ castleLevel: castleLevel(city), atMs: t });
        const order = city.buildQueue;
        if (order) {
          // The build queue is busy: the extra queue and the academy may take what is left.
          startSecondBuild(t);
          startResearchIfFree(t);
          if (order.finishAt > end) break;
          t = order.finishAt;
          continue;
        }
        const pick = chooseUpgrade(city, balance, opts.research);
        if (!pick) {
          startResearchIfFree(t);
          break;
        }
        const result = startUpgrade(city, balance, pick.building, t, pick.plot);
        if (!result.ok) break;
        city = result.city;
        count('buildsStarted');
        orders.push({ ...pick, toLevel: result.order.toLevel, startedAtMs: t });
      }
      if (opts.dailyRewards && visit === opts.sessionHours.length - 1) openChests();
      if (opts.quests && visit === 0) claimRewards();
    }
  }

  return {
    milestones,
    orders,
    finalCity: city,
    reachedTarget: castleLevel(city) >= opts.targetCastleLevel,
    gathered,
    caravansSent,
    researchOrders,
    questRewards,
  };
}

