import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTIONS_KEPT_MS } from './anticheatStore.ts';
import { MIGRATIONS } from './migrations.ts';
import { openStore } from './store.ts';

const T0 = Date.UTC(2026, 9, 9, 12);
const action = (playerId: number, at: number, net: string | null) => ({ playerId, at, action: 'city', status: 200, reason: null, net });

test('transfers come summed per kind and pair, battles one by one (С-7)', () => {
  const store = openStore(':memory:');
  const a = store.anticheat;
  for (let i = 0; i < 5; i++) a.logTransfer({ at: T0 + i, kind: 'help', fromId: 2, toId: 1, amount: 1 });
  a.logTransfer({ at: T0, kind: 'help', fromId: 1, toId: 2, amount: 1 });
  a.logTransfer({ at: T0, kind: 'ship', fromId: 2, toId: 1, amount: 300 });
  a.logTransfer({ at: T0 + 1, kind: 'ship', fromId: 2, toId: 1, amount: 200 });
  a.logTransfer({ at: T0 - 1, kind: 'ship', fromId: 2, toId: 1, amount: 999 });
  a.logTransfer({ at: T0, kind: 'battle', fromId: 1, toId: 2, amount: 5000, fromLost: 0, toLost: 10, army: 100 });
  assert.deepEqual(a.transferSums(T0), [
    { kind: 'help', fromId: 1, toId: 2, count: 1, amount: 1 },
    { kind: 'help', fromId: 2, toId: 1, count: 5, amount: 5 },
    { kind: 'ship', fromId: 2, toId: 1, count: 2, amount: 500 },
  ]);
  assert.deepEqual(a.battlesSince(T0), [{ at: T0, kind: 'battle', fromId: 1, toId: 2, amount: 5000, fromLost: 0, toLost: 10, army: 100 }]);
  store.close();
});

test('the networks of a player are kept one row per pair and forgotten with the journal', () => {
  const store = openStore(':memory:');
  const a = store.anticheat;
  a.logAction(action(1, T0, 'n1'));
  a.logAction(action(1, T0 + 1, 'n1'));
  a.logAction(action(1, T0 + 2, 'n2'));
  a.logAction(action(2, T0 - ACTIONS_KEPT_MS - 1, 'n1'));
  a.logAction(action(3, T0, null));
  assert.deepEqual(a.netsSince(T0 - ACTIONS_KEPT_MS), [{ playerId: 1, net: 'n1' }, { playerId: 1, net: 'n2' }]);
  assert.deepEqual(a.netsSince(0).map((r) => r.playerId), [1, 1, 2]);
  a.prune(T0);
  assert.deepEqual(a.netsSince(0).map((r) => r.playerId), [1, 1], 'the old pair went with the old actions');
  store.deletePlayer(1);
  assert.deepEqual(a.netsSince(0), [], 'a deleted account leaves no network behind');
  store.close();
});

test('the table of networks is filled from the journal of the old world once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-nets-'));
  try {
    const path = join(dir, 'game.db');
    const store = openStore(path);
    store.anticheat.logAction(action(1, T0, 'n1'));
    store.anticheat.logAction(action(1, T0 + 5, 'n1'));
    store.anticheat.logAction(action(2, T0, 'n2'));
    store.close();
    // The world as the code before the table left it: the journal only.
    const db = new DatabaseSync(path);
    const version = MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE player_nets'));
    assert.ok(version > 0);
    db.exec(`DROP TABLE player_nets; PRAGMA user_version = ${version}`);
    db.close();
    const upgraded = openStore(path);
    assert.deepEqual(upgraded.anticheat.netsSince(T0 + 5), [{ playerId: 1, net: 'n1' }]);
    assert.deepEqual(upgraded.anticheat.netsSince(0), [{ playerId: 1, net: 'n1' }, { playerId: 2, net: 'n2' }]);
    upgraded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
