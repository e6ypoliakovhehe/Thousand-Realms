import { RESOURCE_IDS } from './balance/types.ts';
import type { Balance, DailyCounter, DailyTaskDef, ItemBag, ResourceBag } from './balance/types.ts';
import { addBag, castleLevel, productionPerHour } from './city.ts';
import type { CityState } from './city.ts';
import { addItems } from './items.ts';

/**
 * A reason to come every day: the day's tasks with their chests, and the reward for coming.
 *
 * A day is a UTC day. Each task counts one of the city's own counters (orders started,
 * soldiers trained, camps destroyed...); its progress is how far the counter has gone since the
 * day began. Where the counters stood is written down by the first save of the city on a new day,
 * and every save of a city passes through the game's `saveCity`, so nothing done after midnight is
 * lost. A done task gives its points; points open chests. Rewards are hours of the city's own
 * production, so they mean as much to a small castle as to a great one. The game prints no crystals.
 */

export const DAY_MS = 24 * 3600_000;

export interface DailyState {
  day: number;
  /** The counters as the day began. */
  base: Partial<Record<DailyCounter, number>>;
  /** Indexes of the chests opened this day. */
  chests?: number[];
}

export function utcDay(at: number): number {
  return Math.floor(at / DAY_MS);
}

/** The UTC week of the moment: weeks begin on Monday (day 0 of UTC time was a Thursday). */
export function utcWeek(at: number): number {
  return Math.floor((utcDay(at) + 3) / 7);
}

function counter(city: CityState, key: DailyCounter): number {
  return city[key] ?? 0;
}

function counters(city: CityState, balance: Balance): Partial<Record<DailyCounter, number>> {
  const out: Partial<Record<DailyCounter, number>> = {};
  for (const task of balance.daily.tasks) out[task.counter] = counter(city, task.counter);
  return out;
}

/** The day's state of the city: a fresh one if the stored one is of another day. */
export function dailyOf(city: CityState, balance: Balance, day: number): DailyState {
  return city.daily?.day === day ? city.daily : { day, base: counters(city, balance) };
}

/**
 * The city about to be saved on `day`, with the day's starting counters written down if they are
 * not yet. `before` is the city as stored before this change: the new day began before the change.
 */
export function rollDaily(before: CityState | null, next: CityState, balance: Balance, day: number): CityState {
  // An event of an earlier day settled late never takes today's record back.
  if (next.daily && next.daily.day >= day) return next;
  return { ...next, daily: { day, base: counters(before ?? next, balance) } };
}

export interface TaskProgress {
  task: DailyTaskDef;
  have: number;
  done: boolean;
}

export function dailyTasks(city: CityState, balance: Balance, day: number): TaskProgress[] {
  const state = dailyOf(city, balance, day);
  return balance.daily.tasks.map((task) => {
    const have = Math.max(0, counter(city, task.counter) - (state.base[task.counter] ?? counter(city, task.counter)));
    return { task, have: Math.min(have, task.need), done: have >= task.need };
  });
}

export function dailyPoints(city: CityState, balance: Balance, day: number): number {
  return dailyTasks(city, balance, day).reduce((sum, p) => sum + (p.done ? p.task.points : 0), 0);
}

/** Resources worth `hours` of the city's production, never less than the table's floor per hour. */
export function productionReward(city: CityState, balance: Balance, hours: number): ResourceBag {
  const rates = productionPerHour(city, balance);
  const castle = castleLevel(city);
  const reward: ResourceBag = {};
  for (const id of RESOURCE_IDS) {
    if (castle < balance.resources[id].unlockCastleLevel) continue;
    const amount = Math.floor(Math.max(rates[id], balance.daily.minPerHour) * hours);
    if (amount > 0) reward[id] = amount;
  }
  return reward;
}

/** Chests the city may open now. */
export function openableChests(city: CityState, balance: Balance, day: number): number[] {
  const points = dailyPoints(city, balance, day);
  const opened = dailyOf(city, balance, day).chests ?? [];
  return balance.daily.chests.map((chest, i) => (points >= chest.points && !opened.includes(i) ? i : -1)).filter((i) => i >= 0);
}

export type ChestResult = { ok: true; city: CityState; reward: ResourceBag; items: ItemBag } | { ok: false; reason: 'bad_chest' | 'opened' | 'not_enough_points' };

/** Opens the day's chest `index`. Call on a city advanced to now. */
export function openChest(city: CityState, balance: Balance, index: unknown, day: number): ChestResult {
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= balance.daily.chests.length) return { ok: false, reason: 'bad_chest' };
  const state = dailyOf(city, balance, day);
  if ((state.chests ?? []).includes(index)) return { ok: false, reason: 'opened' };
  const chest = balance.daily.chests[index]!;
  if (dailyPoints(city, balance, day) < chest.points) return { ok: false, reason: 'not_enough_points' };
  const reward = productionReward(city, balance, chest.hours);
  const next = { ...city, resources: addBag(city.resources, reward), daily: { ...state, chests: [...(state.chests ?? []), index] } };
  return { ok: true, reward, items: chest.items ?? {}, city: addItems(next, chest.items) };
}

/** Which day of the login calendar the next reward is, from 0. The calendar goes round. */
export function loginStep(city: CityState, balance: Balance): number {
  return (city.login?.count ?? 0) % balance.login.hoursByDay.length;
}

export function canClaimLogin(city: CityState, day: number): boolean {
  return city.login?.lastDay !== day;
}

export type LoginResult = { ok: true; city: CityState; reward: ResourceBag; items: ItemBag } | { ok: false; reason: 'claimed' };

/** Takes the day's reward for coming: resources and items (VIP points are only bought, Р-118). One a UTC day; days need not follow each other. */
export function claimLogin(city: CityState, balance: Balance, day: number): LoginResult {
  if (!canClaimLogin(city, day)) return { ok: false, reason: 'claimed' };
  const step = loginStep(city, balance);
  const reward = productionReward(city, balance, balance.login.hoursByDay[step]!);
  const items = balance.login.itemsByDay[step] ?? {};
  const next = { ...city, resources: addBag(city.resources, reward), login: { count: (city.login?.count ?? 0) + 1, lastDay: day } };
  return { ok: true, reward, items, city: addItems(next, items) };
}
