import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, openStore } from './store.ts';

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
  '42ad69ebb671cff4',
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
