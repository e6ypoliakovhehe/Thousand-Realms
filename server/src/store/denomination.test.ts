import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createCity } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import type { March } from '../../../shared/src/march.ts';
import { loadBalance } from '../loadBalance.ts';
import { MIGRATIONS, openStore } from './store.ts';

/**
 * The denomination (Р-103) is a migration of data: what a player holds is divided by the divisor of
 * his castle level, as the tables were. A world saved before it opens with the new numbers.
 */
const balance = loadBalance();

function march(playerId: number, extra: Partial<March>): Omit<March, 'id'> {
  return {
    playerId, kind: 'gather', state: 'gathering', fromX: 1, fromY: 1, toX: 2, toY: 2, resource: 'food', nodeLevel: 1,
    capacity: 0, amount: 0, troops: null, loot: null, departAt: 0, arriveAt: 10, gatherUntil: 20, returnAt: null, nextEventAt: 20,
    ...extra,
  };
}

test('a world saved before the denomination holds the same worth in the new numbers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-'));
  try {
    const path = join(dir, 'world.db');
    let store = openStore(path);
    const young: CityState = { ...createCity(balance, 0), resources: { food: 12_000, wood: 9_000, stone: 0, gold: 0 }, resourcesGathered: 5_000 };
    const old: CityState = {
      ...createCity(balance, 0),
      buildings: { castle: 30 },
      resources: { food: 50_000_000, wood: 1_000_000, stone: 300_000, gold: 7_000 },
      event: { id: 3, base: { resourcesGathered: 40_000 } },
    };
    store.createPlayerWithCity(1, 'Анна', young, 1, 1, 0);
    store.createPlayerWithCity(2, 'Борис', old, 5, 5, 0);
    const caravan = store.insertMarch(march(1, { capacity: 900, amount: 900 }));
    const army = store.insertMarch(march(2, { kind: 'hunt', state: 'returning', troops: { inf1: 10 }, loot: { food: 5_000, gold: 300 } }));
    store.saveNode(2, 2, { remaining: 2_100, busyBy: caravan.id, depletedAt: null });
    store.close();

    // The world as the release before the denomination left it.
    const db = new DatabaseSync(path);
    // Migrations after it are undone too: they add tables, and the denomination is found by its place.
    db.exec(`DROP TRIGGER march_boxes_insert; DROP TRIGGER march_boxes_update; ALTER TABLE marches DROP COLUMN via; ALTER TABLE activity DROP COLUMN sessions; ALTER TABLE activity DROP COLUMN seconds; ALTER TABLE crystal_ledger DROP COLUMN refund_claimed; DROP TABLE feedback; DROP TABLE fog; DROP TABLE forts; PRAGMA user_version = ${MIGRATIONS.findIndex((sql) => sql.includes('Denomination (Р-103)'))}`);
    db.close();

    store = openStore(path);
    const a = store.getCity(1)!.city;
    assert.deepEqual(a.resources, { food: 1_200, wood: 900, stone: 0, gold: 0 });
    assert.equal(a.resourcesGathered, 50);
    const b = store.getCity(2)!.city;
    assert.deepEqual(b.resources, { food: 500_000, wood: 10_000, stone: 3_000, gold: 70 });
    assert.deepEqual(b.event?.base, { resourcesGathered: 400 });
    const c = store.getMarch(caravan.id)!;
    assert.deepEqual([c.capacity, c.amount], [90, 90]);
    const h = store.getMarch(army.id)!;
    assert.equal(h.capacity, 0, 'an army that carries nothing stays so');
    assert.deepEqual(h.loot, { food: 50, gold: 3 });
    assert.deepEqual(h.troops, { inf1: 10 }, 'soldiers are not money');
    assert.equal(store.getNode(2, 2)!.remaining, 21);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
