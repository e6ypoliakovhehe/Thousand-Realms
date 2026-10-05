import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { advance, createCity } from './city.ts';
import type { CityState } from './city.ts';
import { packsWorth } from './items.ts';
import { DAY_MS } from './daily.ts';
import { activeEvent, eventOf, eventPoints, lastEvent, nextEvent, placeHours, rewardedPlaces, rollEvent, takeGoal, takeableGoals } from './events.ts';
import { armyPower } from './troops.ts';
import { weekIndex, weekStart } from './weeks.ts';

const balance = loadBalance();
const MONDAY = Date.UTC(2026, 9, 5);
const WEEK = weekIndex(MONDAY);
const FRIDAY = MONDAY + 4 * DAY_MS;

test('an event goes from Friday to the end of Sunday, and the events take turns', () => {
  const event = eventOf(balance, WEEK);
  assert.equal(event.startsAt, FRIDAY);
  assert.equal(event.endsAt, weekStart(WEEK + 1));
  assert.equal(activeEvent(balance, FRIDAY - 1), null);
  assert.equal(activeEvent(balance, FRIDAY)?.id, WEEK);
  assert.equal(activeEvent(balance, event.endsAt - 1)?.id, WEEK);
  assert.equal(activeEvent(balance, event.endsAt), null);
  assert.equal(lastEvent(balance, FRIDAY - 1).id, WEEK - 1);
  assert.equal(lastEvent(balance, event.endsAt + DAY_MS).id, WEEK);
  assert.equal(nextEvent(balance, FRIDAY - 1).id, WEEK);
  assert.equal(nextEvent(balance, FRIDAY).id, WEEK + 1);
  const kinds = [0, 1, 2, 3].map((i) => eventOf(balance, WEEK + i).kind);
  assert.deepEqual(new Set(kinds.slice(0, 3)), new Set(balance.events.order));
  assert.equal(kinds[3], kinds[0]);
  assert.equal(eventOf(balance, -5).kind, balance.events.order[((-5 % 3) + 3) % 3]);
});

/** A week whose event is of the kind asked for. */
function weekOf(kind: string): number {
  for (let w = WEEK; ; w++) if (eventOf(balance, w).kind === kind) return w;
}

test('points count what was done since the event began, by the weights of the event', () => {
  const week = weekOf('fair');
  const at = eventOf(balance, week).startsAt + 3600_000;
  const before: CityState = { ...createCity(balance, 0), resourcesGathered: 5000, monsterLevels: 40 };
  // Outside the event nothing is written down.
  assert.equal(rollEvent(before, before, balance, at - 2 * 3600_000), before);
  // The first save in the event writes down the counters as they stood before the change.
  const done = rollEvent(before, { ...before, resourcesGathered: 5000 + 1234 }, balance, at);
  assert.deepEqual(done.event, { id: week, base: { monsterLevels: 40, resourcesGathered: 5000, powerTrained: 0 } });
  assert.equal(eventPoints(done, balance, week), 12_340, 'ten points for every resource');
  // Camps do not count at the fair.
  assert.equal(eventPoints({ ...done, monsterLevels: 90 }, balance, week), 12_340);
  // A later save does not write the start again.
  const later = rollEvent(done, { ...done, resourcesGathered: 9000 }, balance, at + 3600_000);
  assert.equal(later.event, done.event);
  assert.equal(eventPoints(later, balance, week), 40_000);
  assert.equal(eventPoints(later, balance, week + 1), 0, 'points belong to their event');
});

test('soldiers count for the might of the kingdom by the power they add', () => {
  const city: CityState = {
    ...createCity(balance, 0),
    buildings: { castle: 5, barracks: 5 },
    training: { barracks: { troop: 'inf2', count: 10, startedAt: 0, finishAt: 1000 } },
  };
  const after = advance(city, balance, 2000);
  assert.equal(after.powerTrained, armyPower(balance, { inf2: 10 }));
});

test('goals of the event: taken once each, while it goes on and after it, until the next one', () => {
  const week = weekOf('hunt');
  const event = eventOf(balance, week);
  const start: CityState = { ...createCity(balance, 0), resources: { food: 0, wood: 0, stone: 0, gold: 0 } };
  const city = { ...rollEvent(start, start, balance, event.startsAt), monsterLevels: 12 };
  assert.equal(eventPoints(city, balance, week), 1200);
  const at = event.startsAt + DAY_MS;
  assert.deepEqual(takeableGoals(city, balance, at), [0]);
  assert.deepEqual(takeGoal(city, balance, 1, at), { ok: false, reason: 'not_enough_points' });
  assert.deepEqual(takeGoal(city, balance, 9, at), { ok: false, reason: 'bad_goal' });
  assert.deepEqual(takeGoal(city, balance, '0', at), { ok: false, reason: 'bad_goal' });
  const taken = takeGoal(city, balance, 0, at);
  assert.ok(taken.ok);
  // Hours of production come as resource packs, the goal's items besides.
  assert.ok((packsWorth(balance, taken.items).food ?? 0) >= balance.daily.minPerHour * event.def.goals[0]!.hours);
  assert.equal(taken.city.resources.food, 0);
  for (const [id, count] of Object.entries(event.def.goals[0]!.items ?? {})) assert.ok((taken.city.items?.[id] ?? 0) >= count);
  assert.deepEqual(taken.city.event?.goals, [0]);
  assert.deepEqual(takeGoal(taken.city, balance, 0, at), { ok: false, reason: 'taken' });

  // After the end the goal can still be taken, until the next event begins.
  const more = { ...city, monsterLevels: 30 };
  assert.ok(takeGoal(more, balance, 1, event.endsAt + DAY_MS).ok);
  assert.deepEqual(takeGoal(more, balance, 1, eventOf(balance, week + 1).startsAt), { ok: false, reason: 'not_enough_points' });
});

test('places: the table rewards the first places, more for the higher ones', () => {
  assert.equal(placeHours(balance, 1), 24);
  assert.ok(placeHours(balance, 2) < placeHours(balance, 1));
  assert.equal(placeHours(balance, rewardedPlaces(balance)), balance.events.places.at(-1)!.hours);
  assert.equal(placeHours(balance, rewardedPlaces(balance) + 1), 0);
});
