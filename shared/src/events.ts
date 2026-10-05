import { EVENT_COUNTERS } from './balance/types.ts';
import type { Balance, EventCounter, EventDef, ItemBag } from './balance/types.ts';
import type { CityState } from './city.ts';
import { DAY_MS, productionReward } from './daily.ts';
import { addItems, mergeItems, packsFor } from './items.ts';
import { weekIndex, weekStart } from './weeks.ts';

/**
 * Events: a few days each week when everyone competes in one kind of deed. The events take turns
 * in the table's order, week after week, so the calendar is known ahead: Friday the Great Hunt,
 * the next Friday the Fair, then the Might of the Kingdom.
 *
 * Points count the city's own counters, as the day's tasks do (daily.ts): where they stood when
 * the event began is written down by the first save of the city during the event. Own points open
 * the goals of the event; the places are given out by the server when the event ends.
 * An event is known by the number of its week.
 */

export interface EventState {
  /** The week of the event. */
  id: number;
  /** The counters as the event began. */
  base: Partial<Record<EventCounter, number>>;
  /** Indexes of the goals taken. */
  goals?: number[];
}

export interface EventTime {
  id: number;
  kind: string;
  def: EventDef;
  startsAt: number;
  endsAt: number;
}

function mod(a: number, b: number): number {
  return ((a % b) + b) % b;
}

/** The event of the week `id`. */
export function eventOf(balance: Balance, id: number): EventTime {
  const kind = balance.events.order[mod(id, balance.events.order.length)]!;
  const startsAt = weekStart(id) + balance.events.startDay * DAY_MS;
  return { id, kind, def: balance.events.list[kind]!, startsAt, endsAt: startsAt + balance.events.days * DAY_MS };
}

/** The event that goes on at the moment, if any. */
export function activeEvent(balance: Balance, at: number): EventTime | null {
  const event = eventOf(balance, weekIndex(at));
  return at >= event.startsAt && at < event.endsAt ? event : null;
}

/** The last event that has begun by the moment: the one going on, or the one that ended last. */
export function lastEvent(balance: Balance, at: number): EventTime {
  const week = weekIndex(at);
  const event = eventOf(balance, week);
  return at >= event.startsAt ? event : eventOf(balance, week - 1);
}

/** The next event to begin after the moment. */
export function nextEvent(balance: Balance, at: number): EventTime {
  const week = weekIndex(at);
  const event = eventOf(balance, week);
  return at < event.startsAt ? event : eventOf(balance, week + 1);
}

function counters(city: CityState): Partial<Record<EventCounter, number>> {
  const out: Partial<Record<EventCounter, number>> = {};
  for (const key of EVENT_COUNTERS) out[key] = city[key] ?? 0;
  return out;
}

/**
 * The city about to be saved at `at`, with the starting counters of the event going on written
 * down if they are not yet. `before` is the city as stored before this change.
 */
export function rollEvent(before: CityState | null, next: CityState, balance: Balance, at: number): CityState {
  const event = activeEvent(balance, at);
  if (!event || (next.event && next.event.id >= event.id)) return next;
  return { ...next, event: { id: event.id, base: counters(before ?? next) } };
}

/** The city's points in the event `id`: 0 if it did nothing in it. */
export function eventPoints(city: CityState, balance: Balance, id: number): number {
  const state = city.event;
  if (!state || state.id !== id) return 0;
  const def = eventOf(balance, id).def;
  let points = 0;
  for (const key of EVENT_COUNTERS) {
    const weight = def.points[key];
    if (weight === undefined) continue;
    points += Math.max(0, (city[key] ?? 0) - (state.base[key] ?? 0)) * weight;
  }
  return Math.floor(points + 1e-9);
}

/** Goals of the last event the city may take now. */
export function takeableGoals(city: CityState, balance: Balance, at: number): number[] {
  const event = lastEvent(balance, at);
  const points = eventPoints(city, balance, event.id);
  const taken = city.event?.id === event.id ? (city.event.goals ?? []) : [];
  return event.def.goals.map((goal, i) => (points >= goal.points && !taken.includes(i) ? i : -1)).filter((i) => i >= 0);
}

export type GoalResult = { ok: true; city: CityState; items: ItemBag } | { ok: false; reason: 'bad_goal' | 'taken' | 'not_enough_points' };

/**
 * Takes goal `index` of the last event: while it goes on and after it, until the next one begins.
 * Call on a city advanced to now.
 */
export function takeGoal(city: CityState, balance: Balance, index: unknown, at: number): GoalResult {
  const event = lastEvent(balance, at);
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= event.def.goals.length) return { ok: false, reason: 'bad_goal' };
  const state = city.event;
  if (!state || state.id !== event.id) return { ok: false, reason: 'not_enough_points' };
  if ((state.goals ?? []).includes(index)) return { ok: false, reason: 'taken' };
  if (eventPoints(city, balance, event.id) < event.def.goals[index]!.points) return { ok: false, reason: 'not_enough_points' };
  const goal = event.def.goals[index]!;
  const items = mergeItems(packsFor(balance, productionReward(city, balance, goal.hours)), goal.items);
  return { ok: true, items, city: addItems({ ...city, event: { ...state, goals: [...(state.goals ?? []), index] } }, items) };
}

/** Hours of production the place earns when the event ends; 0 beyond the last rewarded place. */
export function placeHours(balance: Balance, place: number): number {
  for (const row of balance.events.places) if (place <= row.upTo) return row.hours;
  return 0;
}

/**
 * What the place earns when the event ends: its hours of the city's production as resource packs,
 * and its items. Nothing beyond the last rewarded place.
 */
export function placeReward(city: CityState, balance: Balance, place: number): ItemBag {
  const row = balance.events.places.find((r) => place <= r.upTo);
  if (!row) return {};
  return mergeItems(packsFor(balance, productionReward(city, balance, row.hours)), row.items);
}

/** How many places are rewarded. */
export function rewardedPlaces(balance: Balance): number {
  return balance.events.places[balance.events.places.length - 1]!.upTo;
}
