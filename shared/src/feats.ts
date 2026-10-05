import type { Balance, FeatDef, ResourceBag } from './balance/types.ts';
import { addBag } from './city.ts';
import type { CityState } from './city.ts';
import { productionReward } from './daily.ts';

/**
 * Feats: ladders on the city's own counters (camps destroyed, caravans, soldiers, scouts...),
 * all open at once, next to the newcomer's chain. Each step is paid once, in hours of the city's
 * production at the moment it is taken, so a step means as much to a small castle as to a great
 * one, and taking it late gives no more than the city makes in those hours. The hours of all the
 * steps together are what the whole table can ever pay: a few days of production over a year.
 */

export interface FeatProgress {
  feat: FeatDef;
  /** Steps already paid. */
  taken: number;
  /** The next step, or null when the ladder is climbed. */
  step: { need: number; hours: number } | null;
  have: number;
  done: boolean;
}

function taken(city: CityState, feat: FeatDef): number {
  const count = city.featsDone?.[feat.id] ?? 0;
  return Number.isInteger(count) && count > 0 ? Math.min(count, feat.steps.length) : 0;
}

export function featProgress(city: CityState, feat: FeatDef): FeatProgress {
  const paid = taken(city, feat);
  const step = feat.steps[paid] ?? null;
  const have = city[feat.counter] ?? 0;
  return { feat, taken: paid, step, have, done: step !== null && have >= step.need };
}

export function feats(city: CityState, balance: Balance): FeatProgress[] {
  return balance.feats.map((feat) => featProgress(city, feat));
}

/** Steps the city may take now: at most one per feat, the next one. */
export function featsReady(city: CityState, balance: Balance): number {
  return feats(city, balance).filter((progress) => progress.done).length;
}

export type FeatResult =
  | { ok: true; city: CityState; reward: ResourceBag }
  | { ok: false; reason: 'bad_feat' | 'climbed' | 'not_done' };

/** Pays the next step of the feat. Call on a city advanced to now. */
export function claimFeat(city: CityState, balance: Balance, id: unknown): FeatResult {
  const feat = typeof id === 'string' ? balance.feats.find((f) => f.id === id) : undefined;
  if (!feat) return { ok: false, reason: 'bad_feat' };
  const progress = featProgress(city, feat);
  if (!progress.step) return { ok: false, reason: 'climbed' };
  if (!progress.done) return { ok: false, reason: 'not_done' };
  const reward = productionReward(city, balance, progress.step.hours);
  return {
    ok: true,
    reward,
    city: { ...city, resources: addBag(city.resources, reward), featsDone: { ...city.featsDone, [feat.id]: progress.taken + 1 } },
  };
}
