import type { Balance, ResourceId, TroopBag } from './balance/types.ts';
import type { CityState } from './city.ts';
import type { BattleHero } from './heroes.ts';
import { armyLoadBonus } from './bonus.ts';
import { armyLoad, armyTravelMs } from './hunt.ts';
import { cityCaravanCapacity, cityTravelMs, gatherMs, roadLength, withVia } from './march.ts';
import type { Point } from './march.ts';
import type { March } from './march.ts';

/**
 * Gathering by troops (А-10, decision Р-099): a second way to bring resources from the map, next
 * to caravans. An army walks to a resource node at the speed of its slowest soldier, loads what
 * its soldiers carry and walks home. On the node it follows the caravan's rules (march.ts: one
 * march per node, recall leaves the rest in the node), but it loads slower, so a caravan stays the
 * better way per hour; the army is for a player whose caravans are all out. It takes an army slot,
 * and soldiers away do not defend the castle.
 *
 * What changes the load: the soldiers' load, a hero with the load skill and the military research of
 * pack bags (Р-108). The research of wagons and the VIP bonus to the load stay with caravans. What changes the speed: research,
 * VIP, a hero with the speed skill and the land of one's alliance, as for every army.
 */

/** How much this army can bring from a node. */
export function forageCapacity(balance: Balance, troops: TroopBag, hero?: BattleHero | null, researchLoad = 0): number {
  return armyLoad(balance, troops, hero, researchLoad);
}

/** A new army leaving the castle at `now` to gather at a node. The id is assigned by the storage. */
export function planForage(
  balance: Balance,
  input: {
    playerId: number;
    from: { x: number; y: number };
    to: { x: number; y: number };
    resource: ResourceId;
    nodeLevel: number;
    troops: TroopBag;
    hero?: BattleHero | null;
    /** The city the army leaves from: its research and VIP set the speed. */
    city: CityState;
    now: number;
    /** The turning points of the road through the gates (Р-128). */
    via?: readonly Point[];
  },
): Omit<March, 'id'> {
  const distance = roadLength(input.from, input.to, input.via);
  const arriveAt = input.now + armyTravelMs(balance, input.city, input.troops, distance, input.hero);
  return {
    playerId: input.playerId,
    kind: 'forage',
    state: 'going',
    fromX: input.from.x,
    fromY: input.from.y,
    toX: input.to.x,
    toY: input.to.y,
    resource: input.resource,
    nodeLevel: input.nodeLevel,
    capacity: forageCapacity(balance, input.troops, input.hero, armyLoadBonus(input.city, balance)),
    amount: 0,
    troops: input.troops,
    loot: null,
    ...(input.hero ? { hero: input.hero } : {}),
    ...withVia(input.via),
    departAt: input.now,
    arriveAt,
    gatherUntil: null,
    returnAt: null,
    nextEventAt: arriveAt,
  };
}

/** Resources per hour of a whole trip: there, loading and back. What the two ways are compared by. */
export function perHourOfTrip(load: number, travelOneWayMs: number, loadingMs: number): number {
  const hours = (2 * travelOneWayMs + loadingMs) / 3_600_000;
  return hours > 0 ? load / hours : 0;
}

/** What a caravan of this city brings per hour of a trip to a node this far with this much in it. */
export function caravanPerHour(balance: Balance, city: CityState, distance: number, nodeLevel = 1, remaining = Infinity): number {
  const load = Math.min(cityCaravanCapacity(balance, city), remaining);
  return perHourOfTrip(load, cityTravelMs(balance, city, distance), gatherMs(balance, load, 'gather', nodeLevel));
}

/** What this army brings per hour of a trip to a node this far with this much in it. */
export function foragePerHour(
  balance: Balance,
  city: CityState,
  troops: TroopBag,
  distance: number,
  hero?: BattleHero | null,
  nodeLevel = 1,
  remaining = Infinity,
): number {
  const load = Math.min(forageCapacity(balance, troops, hero, armyLoadBonus(city, balance)), remaining);
  return perHourOfTrip(load, armyTravelMs(balance, city, troops, distance, hero), gatherMs(balance, load, 'forage', nodeLevel));
}
