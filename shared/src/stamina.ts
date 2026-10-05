import type { Balance } from './balance/types.ts';
import type { CityState } from './city.ts';

/**
 * Action points. A city has up to `max`; spending is immediate, and the points grow back at a
 * steady rate. Like resources, they are stored as "value at a moment" and computed when needed.
 */

/** Points the city has at `now`, with fractions. A city saved before action points existed is full. */
export function staminaAt(city: CityState, balance: Balance, now: number): number {
  const { max, regenPerHour } = balance.stamina;
  if (!city.stamina) return max;
  const hours = Math.max(0, now - city.stamina.at) / 3_600_000;
  return Math.min(max, city.stamina.value + regenPerHour * hours);
}

/** Milliseconds until the city has `amount` points. Zero if it has them already. */
export function staminaWaitMs(city: CityState, balance: Balance, amount: number, now: number): number {
  const missing = amount - staminaAt(city, balance, now);
  if (missing <= 0) return 0;
  return Math.ceil((missing / balance.stamina.regenPerHour) * 3_600_000);
}

/** Takes the points away at `now`. Null if the city does not have that many. */
export function spendStamina(city: CityState, balance: Balance, amount: number, now: number): CityState | null {
  const have = staminaAt(city, balance, now);
  // A hair of tolerance: the points are a float that grows with time.
  if (have + 1e-9 < amount) return null;
  // The stored moment never goes back: otherwise a clock that stepped back would count the same hours twice.
  return { ...city, stamina: { value: Math.max(0, have - amount), at: Math.max(now, city.stamina?.at ?? now) } };
}
