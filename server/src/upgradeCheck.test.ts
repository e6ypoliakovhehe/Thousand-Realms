import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { MIGRATIONS } from './store/migrations.ts';
import { checkUpgrade } from './upgradeCheck.ts';

const balance = loadBalance();
const SEED = 777;
const NOW = 1_000_000;

function withDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A live world on disk: two players, one of them with a caravan on the road. */
function liveWorld(path: string): void {
  const store = openStore(path);
  const game = createGame({ store, balance, worldSeed: SEED, now: () => NOW });
  game.ensurePlayer(1, 'Анна', 'ru');
  game.ensurePlayer(2, 'Борис', 'en');
  assert.ok(game.upgrade(1, 'farm').ok);
  store.close();
}

const versionOf = (path: string): number => {
  const db = new DatabaseSync(path, { readOnly: true });
  const v = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  db.close();
  return v;
};

test('the rehearsal opens every city of a copy, and the live file stays as it was', () => {
  withDir((dir) => {
    const live = join(dir, 'live.db');
    liveWorld(live);
    const copy = join(dir, 'copy.db');
    const result = checkUpgrade(live, copy, balance, SEED, NOW + 3_600_000);
    assert.deepEqual(result, { ok: true, players: 2, marches: 0, fromVersion: MIGRATIONS.length, toVersion: MIGRATIONS.length, problems: [] });
    assert.ok(!existsSync(copy), 'the copy is gone');
    // The game's hour went by only in the copy: the farm is still being built in the live world.
    const store = openStore(live);
    assert.ok(store.getCity(1)!.city.buildQueue);
    store.close();
  });
});

test('a world of the previous version is brought up to date in the copy only', () => {
  withDir((dir) => {
    const live = join(dir, 'live.db');
    liveWorld(live);
    // An alliance of the old ranks: a leader and a member.
    const before = openStore(live);
    const allianceId = before.alliances.create({ name: 'Старые', nameKey: 'старые', tag: 'СТ', tagKey: 'ст', open: true, now: NOW });
    before.alliances.addMember(allianceId, 1, 5, NOW);
    before.alliances.addMember(allianceId, 2, 1, NOW);
    before.close();
    // The last nine migrations are undone: the world as it was before refunds counted VIP purchases, before roads
    // through the gates, before the army denomination (it changes data, not the schema), before private conversations,
    // before ranks R1–R5, before gifts in the mail, before avatars, before changes of identity and before the table
    // of the players' networks (С-7).
    const db = new DatabaseSync(live);
    db.exec(`
      DROP TABLE player_nets; DROP TABLE identity_changes; ALTER TABLE referrals DROP COLUMN severed_at; DROP TABLE gift_letters; DROP TABLE gifts;
      UPDATE alliance_members SET rank = CASE rank WHEN '5' THEN 'leader' ELSE 'member' END;
      DROP TABLE alliance_points_log; ALTER TABLE alliances DROP COLUMN points;
      ALTER TABLE crystal_ledger DROP COLUMN refund_claimed;
      DROP TRIGGER march_boxes_insert; DROP TRIGGER march_boxes_update; ALTER TABLE marches DROP COLUMN via;
      DROP TABLE dm_chats; DROP TABLE dm_blocks;
      DROP TABLE player_avatars; DROP TABLE avatar_images; DROP TABLE avatar_complaints;
      PRAGMA user_version = ${MIGRATIONS.length - 9};
    `);
    db.close();
    const result = checkUpgrade(live, join(dir, 'copy.db'), balance, SEED, NOW);
    assert.equal(result.ok, true, result.problems.join('; '));
    assert.equal(result.fromVersion, MIGRATIONS.length - 9);
    assert.equal(result.toVersion, MIGRATIONS.length);
    assert.equal(versionOf(live), MIGRATIONS.length - 9, 'the live world was not touched');
  });
});

test('a city the new code cannot read calls the update off', () => {
  withDir((dir) => {
    const live = join(dir, 'live.db');
    liveWorld(live);
    const db = new DatabaseSync(live);
    db.exec(`UPDATE cities SET state = '{"broken": true}' WHERE player_id = 2`);
    db.close();
    const result = checkUpgrade(live, join(dir, 'copy.db'), balance, SEED, NOW);
    assert.equal(result.ok, false);
    assert.equal(result.players, 2);
    assert.match(result.problems[0] ?? '', /^игрок 2:/);
  });
});

test('a player nobody can log into calls the update off; players of the days before accounts are fine', () => {
  withDir((dir) => {
    const live = join(dir, 'live.db');
    liveWorld(live);
    // An account made in the browser whose only way in is gone: nobody could ever come back to it.
    const store = openStore(live);
    const game = createGame({ store, balance, worldSeed: SEED, now: () => NOW });
    const guest = game.accounts.guest(undefined, 'ru')!;
    store.close();
    const db = new DatabaseSync(live);
    db.exec(`DELETE FROM logins WHERE player_id = ${guest.player.id}`);
    db.close();
    const result = checkUpgrade(live, join(dir, 'copy.db'), balance, SEED, NOW);
    assert.equal(result.ok, false);
    assert.deepEqual(result.problems, [`игрок ${guest.player.id}: у аккаунта нет ни одного способа входа`]);
  });
});

test('a database newer than the code calls the update off', () => {
  withDir((dir) => {
    const live = join(dir, 'live.db');
    liveWorld(live);
    const db = new DatabaseSync(live);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    db.close();
    const result = checkUpgrade(live, join(dir, 'copy.db'), balance, SEED, NOW);
    assert.equal(result.ok, false);
    assert.match(result.problems[0] ?? '', /^схема базы: .*newer/);
  });
});
