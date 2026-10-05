import { TROOP_IDS } from './balance/types.ts';
import type { Balance, MonsterDef, TroopBag, TroopType } from './balance/types.ts';
import { createRng } from './rng.ts';

/**
 * Battle as a pure function: two sides, a seed, the same result every time.
 * The server runs it when a march arrives and stores the seed in the report,
 * so any battle can be replayed and checked.
 *
 * A side is a list of groups of identical fighters. Each round every group strikes at once:
 * its damage is spread over the enemy groups by their share of the enemy's remaining health,
 * raised against the type it is strong against and cut against the type it is weak to.
 * Losses are applied after both sides have struck. The battle ends when a side is wiped out
 * or the rounds run out; an attacker who has not wiped out the defender by then has lost.
 * If the last fighters of both sides fall in the same round, nobody wins.
 */

export interface BattleGroup {
  /** Troop id or any other label that is unique within the side. */
  key: string;
  name: string;
  type: TroopType;
  count: number;
  attack: number;
  defense: number;
  health: number;
}

export interface GroupOutcome {
  key: string;
  name: string;
  type: TroopType;
  before: number;
  after: number;
}

export interface BattleResult {
  /** The seed the random swings came from. With the same sides it gives the same battle. */
  seed: number;
  /** `none`: the last fighters of both sides fell in the same round. */
  winner: 'attacker' | 'defender' | 'none';
  /** Fighters left on each side after every round. */
  rounds: { attacker: number; defender: number }[];
  attacker: GroupOutcome[];
  defender: GroupOutcome[];
}

interface Fighting {
  group: BattleGroup;
  count: number;
  /** Health left in the whole group. */
  pool: number;
}

function alive(side: Fighting[]): number {
  let total = 0;
  for (const f of side) total += f.count;
  return total;
}

function typeFactor(rules: Balance['battle'], from: TroopType, to: TroopType): number {
  if (rules.strongAgainst[from] === to) return 1 + rules.strongPct / 100;
  if (rules.strongAgainst[to] === from) return 1 - rules.weakPct / 100;
  return 1;
}

/** Damage every group of `from` deals to every group of `to` this round, as a list aligned with `to`. */
function strike(rules: Balance['battle'], from: Fighting[], to: Fighting[], roll: () => number): number[] {
  const damage = to.map(() => 0);
  let enemyHealth = 0;
  for (const target of to) enemyHealth += target.pool;
  for (const striker of from) {
    if (striker.count <= 0) continue;
    // One roll per group per round, always drawn, so the sequence does not depend on who is alive.
    const swing = 1 + ((roll() * 2 - 1) * rules.randomPct) / 100;
    if (enemyHealth <= 0) continue;
    const raw = striker.count * striker.group.attack * swing * rules.damageScale;
    to.forEach((target, i) => {
      if (target.count <= 0) return;
      const share = target.pool / enemyHealth;
      const armor = striker.group.attack / (striker.group.attack + target.group.defense);
      damage[i]! += raw * share * armor * typeFactor(rules, striker.group.type, target.group.type);
    });
  }
  return damage;
}

function apply(side: Fighting[], damage: number[]): void {
  side.forEach((f, i) => {
    if (f.count <= 0) return;
    f.pool = Math.max(0, f.pool - damage[i]!);
    // A soldier fights until his health is gone: 0.3 of a soldier left is still one soldier.
    f.count = f.pool <= 1e-9 ? 0 : Math.min(f.count, Math.ceil(f.pool / f.group.health - 1e-9));
    if (f.count === 0) f.pool = 0;
  });
}

export function resolveBattle(
  rules: Balance['battle'],
  attacker: BattleGroup[],
  defender: BattleGroup[],
  seed: number,
): BattleResult {
  const start = (groups: BattleGroup[]): Fighting[] =>
    groups.filter((g) => g.count > 0).map((group) => ({ group, count: group.count, pool: group.count * group.health }));
  const a = start(attacker);
  const d = start(defender);
  const roll = createRng(seed);
  const rounds: BattleResult['rounds'] = [];

  for (let round = 0; round < rules.maxRounds; round++) {
    if (alive(a) === 0 || alive(d) === 0) break;
    const toDefender = strike(rules, a, d, roll);
    const toAttacker = strike(rules, d, a, roll);
    apply(d, toDefender);
    apply(a, toAttacker);
    rounds.push({ attacker: alive(a), defender: alive(d) });
  }

  const outcome = (side: Fighting[]): GroupOutcome[] =>
    side.map((f) => ({ key: f.group.key, name: f.group.name, type: f.group.type, before: f.group.count, after: f.count }));
  return {
    seed,
    // Nobody came, or the defender still stands: the defender holds. Both wiped out: nobody wins.
    winner: alive(d) > 0 || (d.length === 0 && a.length === 0) ? 'defender' : alive(a) > 0 ? 'attacker' : 'none',
    rounds,
    attacker: outcome(a),
    defender: outcome(d),
  };
}

/** The battle groups of an army, in the fixed order of the troop table. */
export function troopGroups(balance: Balance, troops: TroopBag): BattleGroup[] {
  const groups: BattleGroup[] = [];
  for (const id of TROOP_IDS) {
    const count = troops[id] ?? 0;
    if (count <= 0) continue;
    const def = balance.troops[id];
    groups.push({ key: id, name: def.name, type: def.type, count, attack: def.attack, defense: def.defense, health: def.health });
  }
  return groups;
}

export function monsterGroups(monster: MonsterDef): BattleGroup[] {
  return [
    {
      key: 'monster',
      name: monster.name,
      type: monster.type,
      count: monster.count,
      attack: monster.attack,
      defense: monster.defense,
      health: monster.health,
    },
  ];
}

/** What is left of an army after the battle, as a troop bag. */
export function survivors(outcome: GroupOutcome[]): TroopBag {
  const bag: TroopBag = {};
  for (const group of outcome) {
    if (group.after > 0 && (TROOP_IDS as readonly string[]).includes(group.key)) {
      bag[group.key as (typeof TROOP_IDS)[number]] = group.after;
    }
  }
  return bag;
}
