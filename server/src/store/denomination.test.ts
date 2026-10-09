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
import { MIGRATIONS } from './migrations.ts';
import { openStore } from './store.ts';
import { FORT_SITES } from '../../../shared/src/forts.ts';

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
    db.exec(`DROP TABLE player_nets; DROP TABLE identity_changes; ALTER TABLE referrals DROP COLUMN severed_at; DROP TABLE gift_letters; DROP TABLE gifts; DROP TABLE alliance_points_log; ALTER TABLE alliances DROP COLUMN points; DROP TRIGGER march_boxes_insert; DROP TRIGGER march_boxes_update; ALTER TABLE marches DROP COLUMN via; ALTER TABLE activity DROP COLUMN sessions; ALTER TABLE activity DROP COLUMN seconds; ALTER TABLE crystal_ledger DROP COLUMN refund_claimed; DROP TABLE feedback; DROP TABLE fog; DROP TABLE forts; PRAGMA user_version = ${MIGRATIONS.findIndex((sql) => sql.includes('Denomination (Р-103)'))}`);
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
    assert.deepEqual(h.troops, { inf1: 1 }, 'soldiers are not money: the army denomination (Р-141) counts them');
    assert.equal(store.getNode(2, 2)!.remaining, 21);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The army denomination (Р-141): one soldier of the new tables is ten of the old. Every soldier a
 * world saved before it holds is divided by ten and rounded up, wherever he stands, so nobody who
 * had soldiers is left with none; the counters of the trained are divided the same way.
 */
test('a world saved before the army denomination holds every soldier as a whole number of the new ones', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-'));
  try {
    const path = join(dir, 'world.db');
    let store = openStore(path);
    const city: CityState = {
      ...createCity(balance, 0),
      troops: { inf1: 125, arc1: 1, cav2: 10 },
      wounded: { inf1: 9 },
      training: { barracks: { troop: 'inf1', count: 100, startedAt: 0, finishAt: 10 }, range: { troop: 'arc1', count: 1, startedAt: 0, finishAt: 10 } },
      healing: { troops: { inf1: 31, arc1: 20 }, startedAt: 0, finishAt: 10 },
      troopsTrained: 2_345,
      daily: { day: 1, base: { troopsTrained: 2_000 } },
    };
    const empty: CityState = { ...createCity(balance, 0), troops: {}, training: {} };
    store.createPlayerWithCity(1, 'Анна', city, 1, 1, 0);
    store.createPlayerWithCity(2, 'Борис', empty, 5, 5, 0);
    const army = store.insertMarch(march(1, { kind: 'hunt', state: 'going', troops: { inf1: 55, cav2: 1 } }));
    const caravan = store.insertMarch(march(1, { capacity: 90, amount: 90 }));
    const site = FORT_SITES[0]!;
    store.saveFort(site.x, site.y, { allianceId: null, takenAt: null, guards: { inf3: 1_234, arc3: 5 } });
    store.saveBoss(7, 7, { left: 391, hitAt: 1, killedAt: null });
    store.anticheat.logTransfer({ at: 1, kind: 'reinforce', fromId: 1, toId: 2, amount: 33 });
    store.anticheat.logTransfer({ at: 1, kind: 'battle', fromId: 2, toId: 1, amount: 500, fromLost: 10, toLost: 20, army: 300 });
    store.close();

    const db = new DatabaseSync(path);
    db.exec(`DROP TABLE player_nets; DROP TABLE identity_changes; ALTER TABLE referrals DROP COLUMN severed_at; DROP TABLE gift_letters; DROP TABLE gifts; DROP TABLE alliance_points_log; ALTER TABLE alliances DROP COLUMN points; PRAGMA user_version = ${MIGRATIONS.findIndex((sql) => sql.includes('army denomination (Р-141)'))}`);
    db.close();

    store = openStore(path);
    const a = store.getCity(1)!.city;
    assert.deepEqual(a.troops, { inf1: 13, arc1: 1, cav2: 1 });
    assert.deepEqual(a.wounded, { inf1: 1 });
    assert.deepEqual(a.training, { barracks: { troop: 'inf1', count: 10, startedAt: 0, finishAt: 10 }, range: { troop: 'arc1', count: 1, startedAt: 0, finishAt: 10 } });
    assert.deepEqual(a.healing, { troops: { inf1: 4, arc1: 2 }, startedAt: 0, finishAt: 10 });
    assert.equal(a.troopsTrained, 234);
    assert.deepEqual(a.daily, { day: 1, base: { troopsTrained: 200 } });
    const b = store.getCity(2)!.city;
    assert.deepEqual([b.troops, b.training, b.wounded, b.healing], [{}, {}, undefined, undefined], 'an empty city stays empty');
    assert.deepEqual(store.getMarch(army.id)!.troops, { inf1: 6, cav2: 1 });
    const c = store.getMarch(caravan.id)!;
    assert.deepEqual([c.troops, c.capacity, c.amount], [null, 90, 90], 'a caravan carries no soldiers');
    assert.deepEqual(store.fortRecord(site.x, site.y)!.guards, { inf3: 124, arc3: 1 });
    assert.equal(store.bossRecord(7, 7)!.left, 40);
    const transfers = store.anticheat.transfersSince(0).map((t) => [t.kind, t.amount] as const).sort((p, q) => p[0].localeCompare(q[0]));
    assert.deepEqual(transfers, [['battle', 500], ['reinforce', 4]], 'a reinforcement is soldiers, a battle is loot: only the soldiers are counted anew');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
