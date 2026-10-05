import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { bossNow, bossOf, fightBoss } from './boss.ts';
import { armySize } from './troops.ts';

const balance = loadBalance();
const HEAL = balance.bosses.healSec * 1000;
const RESPAWN = balance.bosses.respawnSec * 1000;

test('a boss is whole until fought, wounded until it heals, dead until it comes back, and whole after that', () => {
  const count = bossOf(balance, 2).count;
  assert.deepEqual(bossNow(balance, 2, null, 0), { alive: true, left: count, count, backAt: null });
  const wounded = { left: 100, hitAt: 10_000, killedAt: null };
  assert.deepEqual(bossNow(balance, 2, wounded, 10_000 + HEAL - 1), { alive: true, left: 100, count, backAt: null });
  assert.deepEqual(bossNow(balance, 2, wounded, 10_000 + HEAL), { alive: true, left: count, count, backAt: null });
  const killed = { left: 0, hitAt: 10_000, killedAt: 10_000 };
  assert.deepEqual(bossNow(balance, 2, killed, 10_000 + RESPAWN - 1), { alive: false, left: 0, count, backAt: 10_000 + RESPAWN });
  assert.deepEqual(bossNow(balance, 2, killed, 10_000 + RESPAWN), { alive: true, left: count, count, backAt: null });
  // A record never shows more fighters than the boss has: a table that shrank does not make it stronger.
  assert.equal(bossNow(balance, 2, { left: count * 3, hitAt: 0, killedAt: null }, 1).left, count);
  // Levels past the table are its last row.
  assert.deepEqual(bossOf(balance, 99), bossOf(balance, balance.bosses.levels.length));
});

test('only a killed boss gives loot and trophies, and the loot is what the survivors carry', () => {
  const boss = bossOf(balance, 1);
  const weak = fightBoss(balance, 1, boss.count, { inf1: 100 }, null, 3);
  assert.equal(weak.killed, false);
  assert.deepEqual([weak.loot, weak.trophies], [{}, 0]);
  assert.ok(weak.bossLeft > 0 && weak.bossLeft <= boss.count);
  assert.ok(weak.xp > 0, 'the fallen of the boss teach the hero');
  // The same rally against a boss with only a few fighters left finishes it.
  const finish = fightBoss(balance, 1, 3, { inf4: 300, arc4: 300 }, null, 3);
  assert.equal(finish.killed, true);
  assert.equal(finish.bossLeft, 0);
  assert.equal(finish.trophies, boss.trophies);
  assert.ok(armySize(finish.left) > 0);
  for (const [res, amount] of Object.entries(finish.loot)) assert.ok(amount! <= (boss.reward as Record<string, number>)[res]!);
  // The same seed gives the same battle.
  assert.deepEqual(fightBoss(balance, 1, boss.count, { inf1: 100 }, null, 3), weak);
});

test('every boss level is stronger and richer than the one below', () => {
  for (let level = 2; level <= balance.bosses.levels.length; level++) {
    const lower = bossOf(balance, level - 1);
    const upper = bossOf(balance, level);
    assert.ok(upper.count * upper.health * upper.attack > lower.count * lower.health * lower.attack, `level ${level}`);
    assert.ok(upper.trophies > lower.trophies, `level ${level}`);
    assert.ok((upper.reward.food ?? 0) > (lower.reward.food ?? 0), `level ${level}`);
  }
});
