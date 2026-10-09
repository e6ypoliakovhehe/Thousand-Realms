import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCity } from '../../../shared/src/city.ts';
import { loadBalance } from '../loadBalance.ts';
import { MIGRATIONS } from './migrations.ts';
import { openStore } from './store.ts';

/**
 * Fingerprints of the migrations that have shipped. The owner's world has been built by them, so
 * none of them may ever change (decision Р-069): a change of the schema is a new entry at the end.
 * A new migration adds its fingerprint here, the one the failing test prints.
 */
const SHIPPED = [
  '34c8db983f7a4f4a',
  'd70721538880f3b6',
  'e801f50b5b7767fc',
  '494f9e63369d97a2',
  'e97a94079a59db3e',
  '318c15df87c274f1',
  'dc7cd037990ebf6a',
  '20966878fb849b8c',
  '2c6e73aa3695ab33',
  '25a2dd40d7deb1a6',
  '52e89d5d14a12e9d',
  '1c96a1816ab96820',
  '41b58ef2bcdee563',
  '1eda560a2a6cd5d5',
  '21b57fc26678b42a',
  '13343100d157f54d',
  '5725ac3469acfa21',
  '3472f1de2e4f53d6',
  '5528dd8ed50e74c6',
  'e1291173a7fde51d',
  '0f510759cb53fef4',
  '7d6b72096ef3b8e1',
  'da3a346b56f2889e',
  '1cc6af75d00ec83b',
  '9c05629562e5e8c0',
  '334187433d3f118a',
  '94800c300e23ed48',
  'ee737fdf92e5f5a8',
  'e37b09eb46f4e245',
  'ee522d2835889a4d',
  'afaf6abaeb37ec9f',
  '03664695075b2a3a',
  '14ef159722ad293c',
  '42ad69ebb671cff4',
  'c737a2af4fbad5e0',
  '8802e7080216b577',
  '45ac83cca07e218a',
  'c7c37d0daaeb6890',
  '663e9c9edd4ec504',
  '6e795a99503a8147',
  '4779f2bb6bb76a38',
  '8fd7708f9eb84f5d',
  '3891aacd39aec7e5',
];

const fingerprint = (sql: string): string => createHash('sha256').update(sql).digest('hex').slice(0, 16);

test('a migration that has shipped is never changed, removed or moved', () => {
  assert.ok(MIGRATIONS.length >= SHIPPED.length, 'a shipped migration was removed');
  SHIPPED.forEach((expected, i) => {
    assert.equal(fingerprint(MIGRATIONS[i]!), expected, `migration ${i + 1} was edited: change the schema with a new migration at the end instead`);
  });
});

test('every migration has its fingerprint written down', () => {
  const missing = MIGRATIONS.slice(SHIPPED.length).map(fingerprint);
  assert.deepEqual(missing, [], `add these fingerprints to SHIPPED in migrations.test.ts: ${missing.map((f) => `'${f}'`).join(', ')}`);
});

test('a migration that fails leaves the file as it was and lets it go', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-'));
  try {
    const path = join(dir, 'game.db');
    openStore(path).close();
    // Pretend no step ran: the first one fails over the tables it made before.
    const raw = new DatabaseSync(path);
    raw.exec('PRAGMA user_version = 0');
    raw.close();
    assert.throws(() => openStore(path));
    const after = new DatabaseSync(path);
    assert.equal(Number((after.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), 0);
    assert.ok(after.prepare("SELECT 1 FROM sqlite_master WHERE name = 'players'").get(), 'nothing was dropped');
    // The failed attempt holds no lock: another writer gets the file at once.
    after.exec('PRAGMA busy_timeout = 0; CREATE TABLE probe (x)');
    after.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the boxes of the marches follow every write of the marches: made, moved, deleted', () => {
  const store = openStore(':memory:');
  store.createPlayerWithCity(1, 'Анна', createCity(loadBalance(), 0), 100, 100, 0);
  const base = {
    playerId: 1, kind: 'hunt' as const, state: 'going' as const, fromX: 100, fromY: 100, toX: 140, toY: 90,
    resource: 'food' as const, nodeLevel: 1, capacity: 0, amount: 0, troops: { inf1: 5 }, loot: null,
    departAt: 0, arriveAt: 1000, gatherUntil: null, returnAt: null, nextEventAt: 1000,
  };
  const a = store.insertMarch(base);
  const b = store.insertMarch({ ...base, toX: 300, toY: 300 });
  const near = (x0: number, y0: number, x1: number, y1: number): number[] => store.marchesNear(2, x0, y0, x1, y1, 10).map((m) => m.id).sort();
  assert.deepEqual(near(120, 95, 125, 105), [a.id, b.id].sort());
  assert.deepEqual(near(250, 250, 260, 260), [b.id]);
  store.updateMarch({ ...a, toX: 500, toY: 500 });
  assert.deepEqual(near(450, 450, 460, 460), [a.id]);
  store.deleteMarch(b.id);
  assert.deepEqual(near(250, 250, 260, 260), [a.id], 'the deleted march is gone, the moved one is there');
  assert.deepEqual(near(0, 0, 50, 50), []);
  store.close();
});

test('the box of a march takes in the turning points of its road (Р-128)', () => {
  const store = openStore(':memory:');
  store.createPlayerWithCity(1, 'Анна', createCity(loadBalance(), 0), 100, 100, 0);
  const base = {
    playerId: 1, kind: 'hunt' as const, state: 'going' as const, fromX: 100, fromY: 100, toX: 140, toY: 90,
    resource: 'food' as const, nodeLevel: 1, capacity: 0, amount: 0, troops: { inf1: 5 }, loot: null,
    departAt: 0, arriveAt: 1000, gatherUntil: null, returnAt: null, nextEventAt: 1000,
  };
  const a = store.insertMarch({ ...base, via: [{ x: 120, y: 200 }] });
  const near = (x0: number, y0: number, x1: number, y1: number): number[] => store.marchesNear(2, x0, y0, x1, y1, 10).map((m) => m.id);
  assert.deepEqual(near(115, 190, 125, 210), [a.id], 'the bend of the road is in the box');
  assert.deepEqual(store.getMarch(a.id)?.via, [{ x: 120, y: 200 }]);
  const { via: _via, ...straight } = store.getMarch(a.id)!;
  store.updateMarch(straight);
  assert.deepEqual(near(115, 190, 125, 210), [], 'a straight road again: the box shrinks');
  assert.equal(store.getMarch(a.id)?.via, undefined);
  store.close();
});
