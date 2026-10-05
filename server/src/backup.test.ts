import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { backupName, backupTime, listBackups, makeBackup } from './backup.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();

test('a backup is a whole database that opens and holds what the game held at that moment', () => {
  const dir = mkdtempSync(join(tmpdir(), "thegame-b'k-"));
  try {
    const store = openStore(join(dir, 'live.db'));
    const clock = { now: Date.UTC(2026, 9, 4, 15, 30, 0) };
    const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
    game.ensurePlayer(1, 'Первый');
    assert.ok(game.upgrade(1, 'farm').ok);
    const before = game.getCity(1);

    const backups = join(dir, 'copies');
    const first = makeBackup(store, backups, clock.now, 3);
    assert.equal(backupName(clock.now), 'thegame-20261004-153000.db');
    assert.ok(first.path.endsWith('thegame-20261004-153000.db'));
    assert.ok(first.bytes > 0);
    assert.deepEqual(first.removed, []);

    // The game goes on; the copy stays as it was.
    game.ensurePlayer(2, 'Второй');
    const copy = openStore(first.path);
    assert.equal(copy.totalCastles(), 1);
    assert.deepEqual(copy.getCity(1)!.city, store.getCity(1)!.city);
    assert.equal(copy.nextCityNotice(before.city.buildQueue!.finishAt), 1, 'the columns beside the city came along');
    copy.close();

    // The same second again replaces the copy; later copies push the oldest out.
    makeBackup(store, backups, clock.now, 3);
    assert.equal(listBackups(backups).length, 1);
    writeFileSync(join(backups, 'notes.txt'), 'the owner keeps other files here');
    writeFileSync(join(backups, 'thegame-manual.db'), 'a copy the owner made by hand');
    const removed: string[] = [];
    for (let hour = 1; hour <= 4; hour++) removed.push(...makeBackup(store, backups, clock.now + hour * 3_600_000, 3).removed);
    assert.deepEqual(listBackups(backups), ['thegame-20261004-173000.db', 'thegame-20261004-183000.db', 'thegame-20261004-193000.db']);
    assert.deepEqual(removed, ['thegame-20261004-153000.db', 'thegame-20261004-163000.db']);
    assert.deepEqual(readdirSync(backups).filter((n) => !n.startsWith('thegame-2')).sort(), ['notes.txt', 'thegame-manual.db'], 'other files are not touched');
    const latest = openStore(join(backups, 'thegame-20261004-193000.db'));
    assert.equal(latest.totalCastles(), 2);
    latest.close();
    store.close();
    assert.deepEqual(listBackups(join(dir, 'nowhere')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a copy that fails half-way leaves nothing behind and pushes no good copy out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-bk-'));
  try {
    const store = openStore(join(dir, 'live.db'));
    const t0 = Date.UTC(2026, 9, 4, 10, 0, 0);
    for (let hour = 0; hour < 3; hour++) makeBackup(store, dir, t0 + hour * 3_600_000, 3);
    const good = listBackups(dir);
    assert.equal(good.length, 3);

    const backupTo = store.backupTo.bind(store);
    store.backupTo = (path) => {
      // The disk fills up after the file has been created.
      writeFileSync(path, '');
      throw new Error('disk I/O error');
    };
    for (let hour = 3; hour < 6; hour++) assert.throws(() => makeBackup(store, dir, t0 + hour * 3_600_000, 3), /disk I\/O error/);
    assert.deepEqual(listBackups(dir), good, 'the good copies are all there');
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.partial')), []);

    store.backupTo = backupTo;
    // A folder that happens to be named like a copy is no copy; a clock that stepped back does not cost the new copy.
    mkdirSync(join(dir, 'thegame-20200101-000000.db'));
    const early = makeBackup(store, dir, t0 - 24 * 3_600_000, 3);
    assert.ok(early.bytes > 0);
    assert.ok(listBackups(dir).includes(backupName(t0 - 24 * 3_600_000)), 'the copy just made is kept');
    assert.equal(listBackups(dir).length, 3);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the time of a copy is read back from its name', () => {
  const at = Date.UTC(2026, 9, 4, 15, 30, 7);
  assert.equal(backupTime(backupName(at)), at);
  for (const bad of ['thegame-manual.db', 'thegame-20261004-153007.db.partial', 'notes.txt', '']) assert.equal(backupTime(bad), null);
});
