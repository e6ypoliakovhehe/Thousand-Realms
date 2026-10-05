import { RESOURCE_IDS } from './balance/types.ts';
import type { Balance, ResearchId, ResourceBag } from './balance/types.ts';
import { researchLevel } from './bonus.ts';
import { advance, buildingLevel } from './city.ts';
import type { CityState, ResearchOrder } from './city.ts';

/**
 * Research: the second queue of the city. One research at a time, started in the academy.
 * A finished level is applied by `advance` in city.ts, in time order with the build queue.
 */

export type ResearchBlock = 'no_academy' | 'queue_busy' | 'max_level' | 'academy_level' | 'resources';

export type ResearchCheck =
  | { ok: true; toLevel: number; cost: ResourceBag; timeSec: number }
  | { ok: false; reason: ResearchBlock; needAcademy?: number };

/** Can the research be started right now? Call on a city already advanced to now. */
export function checkResearch(city: CityState, balance: Balance, id: ResearchId): ResearchCheck {
  const academy = buildingLevel(city, 'academy');
  if (academy < 1) return { ok: false, reason: 'no_academy' };
  if (city.researchQueue) return { ok: false, reason: 'queue_busy' };

  const def = balance.research[id];
  const toLevel = researchLevel(city, id) + 1;
  const level = def.levels[toLevel - 1];
  if (!level) return { ok: false, reason: 'max_level' };
  if (academy < level.academyLevel) return { ok: false, reason: 'academy_level', needAcademy: level.academyLevel };
  for (const res of RESOURCE_IDS) {
    if (city.resources[res] < (level.cost[res] ?? 0)) return { ok: false, reason: 'resources' };
  }
  return { ok: true, toLevel, cost: level.cost, timeSec: level.timeSec };
}

export type StartResearchResult =
  | { ok: true; city: CityState; order: ResearchOrder }
  | { ok: false; reason: ResearchBlock; city: CityState };

/** Advances the city to `now`, then pays for the research and puts it in the research queue. */
export function startResearch(city: CityState, balance: Balance, id: ResearchId, now: number): StartResearchResult {
  const current = advance(city, balance, now);
  const check = checkResearch(current, balance, id);
  if (!check.ok) return { ok: false, reason: check.reason, city: current };

  // A timestamp older than the city's own clock must not shorten the research.
  const startedAt = Math.max(now, current.resourcesAt);
  const resources = { ...current.resources };
  for (const res of RESOURCE_IDS) resources[res] -= check.cost[res] ?? 0;
  const order: ResearchOrder = {
    research: id,
    toLevel: check.toLevel,
    startedAt,
    finishAt: startedAt + check.timeSec * 1000,
  };
  return { ok: true, order, city: { ...current, resources, researchQueue: order, researchStarted: (current.researchStarted ?? 0) + 1 } };
}
