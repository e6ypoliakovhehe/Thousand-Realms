import type { Balance, BossDef, ItemBag, ResourceBag, TroopBag } from './balance/types.ts';
import { monsterGroups, resolveBattle, survivors } from './battle.ts';
import type { BattleResult } from './battle.ts';
import { armyGroups, battleXp } from './heroes.ts';
import type { BattleHero } from './heroes.ts';
import type { TroopBoost } from './bonus.ts';
import { lootFor } from './hunt.ts';
import type { ReportHero } from './hunt.ts';

/**
 * Bosses: lairs on the map that only a rally of an alliance attacks (rally.ts brings the armies).
 * The damage stays: a rally that loses leaves the boss wounded for the next one, until it has been
 * left alone long enough to heal. The rally that kills it carries its loot home, and its alliance
 * gets the trophies the alliance centre is built with. Pure rules; the server keeps the wounds.
 */

/** The boss of a given level. Levels above the table use its last row. */
export function bossOf(balance: Balance, level: number): BossDef {
  const levels = balance.bosses.levels;
  return levels[Math.min(Math.max(level, 1), levels.length) - 1]!;
}

/** What the server keeps about a boss that has been fought. A boss nobody has touched has no record. */
export interface BossRecord {
  /** Its fighters left after the last battle. */
  left: number;
  /** When it was last fought. */
  hitAt: number;
  /** When it was last killed, or null. */
  killedAt: number | null;
}

export interface BossNow {
  alive: boolean;
  /** Fighters it has: all of them when whole, 0 while it is dead. */
  left: number;
  /** All the fighters it has when whole. */
  count: number;
  /** While it is dead: when it comes back. */
  backAt: number | null;
}

/** The boss at `at`: dead until it comes back, wounded until it heals, whole otherwise. */
export function bossNow(balance: Balance, level: number, record: BossRecord | null, at: number): BossNow {
  const count = bossOf(balance, level).count;
  if (record?.killedAt != null) {
    const backAt = record.killedAt + balance.bosses.respawnSec * 1000;
    if (at < backAt) return { alive: false, left: 0, count, backAt };
    // A boss that has come back is whole: wounds from before its death do not count.
    if (record.hitAt <= record.killedAt) return { alive: true, left: count, count, backAt: null };
  }
  if (!record || at >= record.hitAt + balance.bosses.healSec * 1000) return { alive: true, left: count, count, backAt: null };
  return { alive: true, left: Math.min(count, Math.max(0, record.left)), count, backAt: null };
}

export interface BossFight {
  battle: BattleResult;
  /** What is left of the army. */
  left: TroopBag;
  /** The boss fell (with the last soldier of the rally, too, in a draw). */
  killed: boolean;
  /** Its fighters after the battle: 0 when killed. */
  bossLeft: number;
  /** What the survivors carry away: only from a killed boss, and only as much as they can carry. */
  loot: ResourceBag;
  /** Trophies for the alliance of the rally: only from a killed boss. */
  trophies: number;
  /** Experience of the hero who led the rally. */
  xp: number;
}

/** The rally's armies, all together and led by the caller's hero, fight what is left of the boss. */
export function fightBoss(
  balance: Balance,
  level: number,
  bossLeft: number,
  troops: TroopBag,
  hero: BattleHero | null | undefined,
  seed: number,
  boost?: TroopBoost,
): BossFight {
  const boss = bossOf(balance, level);
  const battle = resolveBattle(balance.battle, armyGroups(balance, troops, hero, boost), monsterGroups({ ...boss, count: bossLeft }), seed);
  const left = survivors(battle.attacker);
  const remaining = battle.defender.reduce((sum, group) => sum + group.after, 0);
  const killed = remaining === 0;
  return {
    battle,
    left,
    killed,
    bossLeft: remaining,
    loot: killed ? lootFor(balance, boss, left) : {},
    trophies: killed ? boss.trophies : 0,
    xp: battleXp(balance, battle.defender),
  };
}

export type BossOutcome = 'won' | 'lost' | 'draw' | 'gone';

/** What every member of a rally on a boss reads: the battle, and his own share of it. */
export interface BossReport {
  kind: 'boss';
  x: number;
  y: number;
  bossLevel: number;
  bossName: string;
  /**
   * `won`: the boss is killed; `draw`: it is killed with the last soldier of the rally; `lost`: it
   * lives on, wounded; `gone`: somebody else killed it before the rally came.
   */
  outcome: BossOutcome;
  battle: BattleResult | null;
  /** The boss's fighters before and after the battle, and all of them when whole. */
  bossBefore: number;
  bossAfter: number;
  bossCount: number;
  /** This member's share of the loot. */
  loot: ResourceBag;
  /** Trophies that went to the alliance. */
  trophies: number;
  /** This member's soldiers who did not come back: the dead and the wounded together. */
  lost: TroopBag;
  wounded: TroopBag;
  rally: { leaderName: string; members: number; soldiers: number };
  /** The hero who led the rally. */
  hero?: ReportHero;
  /** Items each member got for the kill, into the inventory at once (Р-113). */
  items?: ItemBag;
}
