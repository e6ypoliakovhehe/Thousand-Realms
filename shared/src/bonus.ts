import type { Balance, ResearchEffect, ResearchId, ResourceId } from './balance/types.ts';
import type { CityState } from './city.ts';

/**
 * Bonuses a city has earned. Today they all come from research; later sources
 * (heroes, VIP, alliance) add here, and every rule keeps asking this one place.
 * A bonus is a fraction: 0.15 means +15 %.
 */

export function researchLevel(city: CityState, id: ResearchId): number {
  return city.research?.[id] ?? 0;
}

function sumBonus(city: CityState, balance: Balance, matches: (effect: ResearchEffect) => boolean): number {
  let pct = 0;
  for (const [id, level] of Object.entries(city.research ?? {}) as [ResearchId, number][]) {
    const def = balance.research[id];
    if (!def || level < 1 || !matches(def.effect)) continue;
    pct += def.levels[Math.min(level, def.levels.length) - 1]?.bonusPct ?? 0;
  }
  return pct / 100;
}

export function productionBonus(city: CityState, balance: Balance, resource: ResourceId): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'production' && effect.resource === resource);
}

export function buildSpeedBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'buildSpeed');
}

export function caravanCapacityBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'caravanCapacity');
}

export function marchSpeedBonus(city: CityState, balance: Balance): number {
  return sumBonus(city, balance, (effect) => effect.kind === 'marchSpeed');
}
