import { TROOP_IDS } from './balance/types.ts';
import type { Balance, TroopBag } from './balance/types.ts';
import { buildingLevel } from './city.ts';
import type { CityState } from './city.ts';
import { armyTravelMs } from './hunt.ts';
import { NEVER, roadLength, withVia } from './march.ts';
import type { Point } from './march.ts';
import type { March } from './march.ts';
import { troopCount } from './troops.ts';

/**
 * Reinforcements: an army that goes to stand in the castle of an ally. While it stands there it
 * fights for the castle like the soldiers of the host, behind his wall. It takes a march slot of
 * its owner all that time, and goes home when the owner calls it, when the host sends it away,
 * or when the two stop being allies. Pure rules; who is whose ally is kept by the server.
 */

/** How many soldiers of allies may stand in the castle of this city: its embassy decides. */
export function reinforceCapacity(balance: Balance, host: CityState): number {
  const level = buildingLevel(host, 'embassy');
  if (level < 1) return 0;
  const table = balance.alliance.reinforceCapacityByEmbassyLevel;
  return table[Math.min(level, table.length) - 1] ?? 0;
}

/** A new reinforcement leaving the castle at `now`. The id is assigned by the storage. */
export function planReinforce(
  balance: Balance,
  input: {
    playerId: number;
    from: { x: number; y: number };
    to: { x: number; y: number };
    /** Castle level of the host when the army leaves: shown to the owner, nothing depends on it. */
    targetLevel: number;
    troops: TroopBag;
    city: CityState;
    now: number;
    /** The turning points of the road through the gates (Р-128). */
    via?: readonly Point[];
  },
): Omit<March, 'id'> {
  const distance = roadLength(input.from, input.to, input.via);
  const arriveAt = input.now + armyTravelMs(balance, input.city, input.troops, distance);
  return {
    playerId: input.playerId,
    kind: 'reinforce',
    state: 'going',
    fromX: input.from.x,
    fromY: input.from.y,
    toX: input.to.x,
    toY: input.to.y,
    resource: 'food',
    nodeLevel: input.targetLevel,
    capacity: 0,
    amount: 0,
    troops: input.troops,
    loot: null,
    ...withVia(input.via),
    departAt: input.now,
    arriveAt,
    gatherUntil: null,
    returnAt: null,
    nextEventAt: arriveAt,
  };
}

/**
 * The reinforcement reaches the castle. Let in, it stays until somebody sends it home; turned
 * away at the gate (no castle, no alliance any more, no room), it walks back at once.
 */
export function arriveAsReinforcement(march: March, letIn: boolean): March {
  if (letIn) return { ...march, state: 'stationed', nextEventAt: NEVER };
  const travel = march.arriveAt - march.departAt;
  return { ...march, state: 'returning', returnAt: march.arriveAt + travel, nextEventAt: march.arriveAt + travel };
}

/** A reinforcement that stands in a castle leaves it at `now` and walks home as long as it walked there. Null for any other march. */
export function leaveCastle(march: March, now: number): March | null {
  if (march.kind !== 'reinforce' || march.state !== 'stationed') return null;
  const travel = march.arriveAt - march.departAt;
  return { ...march, state: 'returning', returnAt: now + travel, nextEventAt: now + travel };
}

/**
 * Who of the defenders is left after a battle the castle fought as one army. `parts` are the
 * soldiers each of them brought (the host first), `left` is what survived of the whole. Every
 * kind of soldier is shared by what each one brought; what does not divide evenly goes one by
 * one to those with the biggest remainders, earlier parts first. Nothing is lost, nothing made up.
 */
export function shareSurvivors(parts: readonly TroopBag[], left: TroopBag): TroopBag[] {
  const shares: TroopBag[] = parts.map(() => ({}));
  for (const id of TROOP_IDS) {
    let brought = 0;
    for (const part of parts) brought += troopCount(part, id);
    const alive = Math.min(troopCount(left, id), brought);
    if (brought <= 0 || alive <= 0) continue;
    const whole = parts.map((part) => Math.floor((troopCount(part, id) * alive) / brought));
    let spare = alive - whole.reduce((sum, n) => sum + n, 0);
    const order = parts
      .map((part, index) => ({ index, rest: (troopCount(part, id) * alive) % brought }))
      .sort((a, b) => b.rest - a.rest || a.index - b.index);
    for (const { index } of order) {
      if (spare <= 0) break;
      whole[index]! += 1;
      spare--;
    }
    whole.forEach((count, index) => {
      if (count > 0) shares[index]![id] = count;
    });
  }
  return shares;
}

/** What the owner of a reinforcement reads after it has fought for the castle it stood in. */
export interface ReinforceReport {
  kind: 'reinforce';
  /** The castle that was defended. */
  x: number;
  y: number;
  hostName: string;
  attackerName: string;
  /** As the host's report says: `broken` — the defence was wiped out. */
  outcome: 'held' | 'broken' | 'draw';
  /** The owner's soldiers who stood there before the battle. */
  troops: TroopBag;
  /** Those of them lost: dead and wounded together. */
  lost: TroopBag;
  /** Those of the lost who were carried to the owner's hospital. */
  wounded: TroopBag;
}
