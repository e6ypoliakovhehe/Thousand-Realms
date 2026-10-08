import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { TRAINING_BUILDINGS } from './balance/types.ts';
import { validateBalance } from './balance/validate.ts';
import {
  finishedOrders,
  nextOrderEnd,
  advance,
  buildingLevel,
  castleLevel,
  checkUpgrade,
  createCity,
  missingCastleRequirements,
  productionPerHour,
  startUpgrade,
  storageCap,
} from './city.ts';
import type { CityState } from './city.ts';

const balance = loadBalance();
const HOUR = 3_600_000;

function cityWith(patch: Partial<CityState>): CityState {
  return { ...createCity(balance, 0), ...patch };
}

test('the balance file passes validation and broken tables are rejected', () => {
  assert.equal(balance.maxLevel, 30);
  const broken = structuredClone(balance) as any;
  broken.buildings.farm.levels[2].cost.food = -5;
  assert.throws(() => validateBalance(broken), /buildings\.farm\.levels\[2\]\.cost\.food/);
  const missing = structuredClone(balance) as any;
  delete missing.buildings.wall;
  assert.throws(() => validateBalance(missing), /buildings\.wall/);
  const unknown = structuredClone(balance) as any;
  unknown.castleRewards['3'].mana = 10;
  assert.throws(() => validateBalance(unknown), /castleRewards\.3\.mana/);
});

test('costs and times never go down with the level', () => {
  for (const [id, def] of Object.entries(balance.buildings)) {
    for (let i = 2; i < def.levels.length; i++) {
      const prev = def.levels[i - 1]!;
      const next = def.levels[i]!;
      assert.ok(next.timeSec >= prev.timeSec, `${id} time at level ${i + 1}`);
      assert.ok((next.cost.food ?? 0) >= (prev.cost.food ?? 0), `${id} food at level ${i + 1}`);
      if (def.produces) assert.ok(next.productionPerHour! > prev.productionPerHour!, `${id} production`);
    }
  }
});

test('every table goes up to the top castle level, so progress has no early ceiling', () => {
  const top = balance.maxLevel;
  for (let level = 2; level <= top; level++) {
    assert.ok(balance.castleRewards[String(level)], `a reward for castle ${level}`);
    if (level >= 3) assert.ok(balance.castleRequirements[String(level)], `requirements for castle ${level}`);
  }
  assert.equal(balance.heroes.xpByLevel.length, top, 'a hero can grow with the hall of heroes');
  const academy = Math.max(...Object.values(balance.research).flatMap((def) => def.levels.map((level) => level.academyLevel)));
  assert.equal(academy, top, 'the last academy level opens research');
  for (const building of TRAINING_BUILDINGS) {
    const tiers = Object.values(balance.troops).filter((def) => def.building === building);
    assert.ok(Math.max(...tiers.map((def) => def.buildingLevel)) > 10, `${building} opens troops past level 10`);
  }

  // A castle that stopped at the old ceiling goes on to 11 as it is saved: it needs a barracks, not a fix of the base.
  const rich = { food: 1e9, wood: 1e9, stone: 1e9, gold: 1e9 };
  const old = cityWith({ buildings: { castle: 10, wall: 10, warehouse: 10 }, resources: rich });
  assert.deepEqual(checkUpgrade(old, balance, 'castle'), { ok: false, reason: 'requirements', missing: { barracks: 10 } });
  const ready = cityWith({ buildings: { castle: 10, wall: 10, warehouse: 10, barracks: 10 }, resources: rich });
  const check = checkUpgrade(ready, balance, 'castle');
  assert.ok(check.ok && check.toLevel === 11);
});

test('no building asks for a resource the player cannot have yet', () => {
  for (const [id, def] of Object.entries(balance.buildings)) {
    def.levels.forEach((level, i) => {
      // A building at level n needs castle level n (or its unlock level, whichever is higher).
      const castleNeeded = id === 'castle' ? i : Math.max(i + 1, def.unlockCastleLevel);
      if ((level.cost.stone ?? 0) > 0) {
        assert.ok(castleNeeded >= balance.resources.stone.unlockCastleLevel, `${id} level ${i + 1} costs stone too early`);
      }
      if ((level.cost.gold ?? 0) > 0) {
        assert.ok(castleNeeded >= balance.resources.gold.unlockCastleLevel, `${id} level ${i + 1} costs gold too early`);
      }
    });
  }
});

test('the warehouse can always hold the price of the next castle level', () => {
  for (let target = 3; target <= balance.maxLevel; target++) {
    const cost = balance.buildings.castle.levels[target - 1]!.cost;
    const warehouseLevel = balance.castleRequirements[String(target)]?.warehouse ?? 0;
    const cap = warehouseLevel > 0 ? balance.buildings.warehouse.levels[warehouseLevel - 1]!.capacity! : balance.baseStorage;
    for (const amount of Object.values(cost)) assert.ok(amount <= cap, `castle ${target} costs more than storage holds`);
  }
});

test('a new city starts with the configured resources and a level 1 castle', () => {
  const city = createCity(balance, 1000);
  assert.deepEqual(city.resources, balance.start.resources);
  assert.equal(castleLevel(city), 1);
  assert.equal(city.buildQueue, null);
  assert.equal(storageCap(city, balance), balance.baseStorage);
  assert.deepEqual(productionPerHour(city, balance), { food: 0, wood: 0, stone: 0, gold: 0 });
});

test('resources accrue lazily and stop at the storage cap', () => {
  const city = cityWith({ buildings: { castle: 1, farm: 1 }, resources: { food: 0, wood: 0, stone: 0, gold: 0 } });
  const rate = balance.buildings.farm.levels[0]!.productionPerHour!;
  const half = advance(city, balance, HOUR / 2);
  assert.equal(half.resources.food, rate / 2);
  assert.equal(half.resources.wood, 0);
  const capped = advance(city, balance, 1000 * HOUR);
  assert.equal(capped.resources.food, balance.baseStorage);
  // Going back in time or standing still changes nothing.
  assert.deepEqual(advance(half, balance, HOUR / 2), half);
  assert.deepEqual(advance(half, balance, 0), half);
});

test('amounts above the cap are kept but do not grow', () => {
  const city = cityWith({ buildings: { castle: 1, farm: 1 }, resources: { food: 50_000, wood: 0, stone: 0, gold: 0 } });
  assert.equal(advance(city, balance, 10 * HOUR).resources.food, 50_000);
});

test('advancing in one step equals advancing in many steps', () => {
  const start = cityWith({ buildings: { castle: 3, farm: 2, sawmill: 1 }, resources: { food: 500, wood: 500, stone: 0, gold: 0 } });
  const once = advance(start, balance, 7777_000);
  let stepped = start;
  for (let t = 0; t <= 7777_000; t += 1111_000) stepped = advance(stepped, balance, t);
  assert.ok(Math.abs(once.resources.food - stepped.resources.food) < 1e-6);
  assert.ok(Math.abs(once.resources.wood - stepped.resources.wood) < 1e-6);
});

test('starting an upgrade pays the price and fills the queue', () => {
  const city = createCity(balance, 0);
  const result = startUpgrade(city, balance, 'farm', 0);
  assert.ok(result.ok);
  const cost = balance.buildings.farm.levels[0]!.cost;
  assert.equal(result.city.resources.food, balance.start.resources.food - (cost.food ?? 0));
  assert.equal(result.order.toLevel, 1);
  assert.equal(result.order.finishAt, balance.buildings.farm.levels[0]!.timeSec * 1000);
  const second = startUpgrade(result.city, balance, 'sawmill', 0);
  assert.ok(!second.ok);
  assert.equal(second.reason, 'queue_busy');
});

test('a finished farm changes production from its finish time, not earlier', () => {
  let city = createCity(balance, 0);
  const started = startUpgrade(city, balance, 'farm', 0);
  assert.ok(started.ok);
  city = started.city;
  const foodAfterPaying = city.resources.food;
  const finishAt = started.order.finishAt;
  const later = advance(city, balance, finishAt + HOUR);
  assert.equal(buildingLevel(later, 'farm'), 1);
  assert.equal(later.buildQueue, null);
  const rate = balance.buildings.farm.levels[0]!.productionPerHour!;
  assert.ok(Math.abs(later.resources.food - (foodAfterPaying + rate)) < 1e-6);
  // Before the finish time nothing is built and nothing is produced.
  const before = advance(city, balance, finishAt - 1);
  assert.equal(buildingLevel(before, 'farm'), 0);
  assert.equal(before.resources.food, foodAfterPaying);
});

test('upgrade rules: locks, castle level, requirements, resources, max level', () => {
  const fresh = createCity(balance, 0);
  assert.deepEqual(checkUpgrade(fresh, balance, 'stable'), { ok: false, reason: 'locked' });

  const rich = { food: 1e9, wood: 1e9, stone: 1e9, gold: 1e9 };
  const farmAtCastle = cityWith({ buildings: { castle: 2, farm: 2 }, resources: rich });
  assert.deepEqual(checkUpgrade(farmAtCastle, balance, 'farm'), { ok: false, reason: 'castle_level' });

  const noWall = cityWith({ buildings: { castle: 2 }, resources: rich });
  const blocked = checkUpgrade(noWall, balance, 'castle');
  assert.ok(!blocked.ok);
  assert.equal(blocked.reason, 'requirements');
  assert.deepEqual(blocked.missing, { wall: 2 });
  assert.deepEqual(missingCastleRequirements(noWall, balance, 3), { wall: 2 });

  const poor = cityWith({ buildings: { castle: 2, wall: 2 }, resources: { food: 1, wood: 1, stone: 0, gold: 0 } });
  assert.deepEqual(checkUpgrade(poor, balance, 'castle'), { ok: false, reason: 'resources' });

  const top = balance.maxLevel;
  const maxed = cityWith({ buildings: { castle: top, wall: top }, resources: rich });
  assert.deepEqual(checkUpgrade(maxed, balance, 'castle'), { ok: false, reason: 'max_level' });
  assert.deepEqual(checkUpgrade(maxed, balance, 'wall'), { ok: false, reason: 'max_level' });
});

test('a new castle level pays its reward once, at the finish time', () => {
  const city = createCity(balance, 0);
  const started = startUpgrade(city, balance, 'castle', 0);
  assert.ok(started.ok);
  const paid = started.city.resources.food;
  const reward = balance.castleRewards['2']!;
  const done = advance(started.city, balance, started.order.finishAt);
  assert.equal(castleLevel(done), 2);
  assert.equal(done.resources.food, paid + (reward.food ?? 0));
  const again = advance(done, balance, started.order.finishAt + 5000);
  assert.equal(again.resources.food, done.resources.food);
});

test('a timestamp from the past cannot shorten a build', () => {
  const city = advance(createCity(balance, 0), balance, 1_000_000);
  const result = startUpgrade(city, balance, 'farm', 0);
  assert.ok(result.ok);
  const timeMs = balance.buildings.farm.levels[0]!.timeSec * 1000;
  assert.equal(result.order.startedAt, 1_000_000);
  assert.equal(result.order.finishAt, 1_000_000 + timeMs);
  assert.equal(buildingLevel(advance(result.city, balance, 1_000_000), 'farm'), 0);
});

test('city functions never mutate their input', () => {
  const city = createCity(balance, 0);
  const snapshot = structuredClone(city);
  startUpgrade(city, balance, 'farm', 0);
  advance(city, balance, HOUR);
  assert.deepEqual(city, snapshot);
});

test('the city knows when its first order ends, and which orders have ended between two saves', () => {
  const idle = cityWith({});
  assert.equal(nextOrderEnd(idle), null);
  assert.deepEqual(finishedOrders(idle, idle), []);

  const busy = cityWith({
    buildings: { castle: 3, farm: 1, barracks: 1, range: 1, academy: 1, hospital: 1 },
    buildQueue: { building: 'farm', toLevel: 2, startedAt: 0, finishAt: 9000 },
    researchQueue: { research: 'farming', toLevel: 1, startedAt: 0, finishAt: 7000 },
    training: {
      barracks: { troop: 'inf1', count: 5, startedAt: 0, finishAt: 4000 },
      range: { troop: 'arc1', count: 3, startedAt: 0, finishAt: 8000 },
    },
    healing: { troops: { inf1: 2, arc1: 1 }, startedAt: 0, finishAt: 6000 },
  });
  assert.equal(nextOrderEnd(busy), 4000);
  // A city saved before these queues existed has none of the fields.
  const { researchQueue: _r, training: _t, healing: _h, ...legacy } = busy;
  assert.equal(nextOrderEnd(legacy), 9000);
  assert.equal(nextOrderEnd({ ...legacy, buildQueue: null }), null);

  assert.deepEqual(finishedOrders(busy, advance(busy, balance, 3999)), []);
  assert.deepEqual(finishedOrders(busy, advance(busy, balance, 6500)), [
    { kind: 'training', at: 4000, troop: 'inf1', count: 5 },
    { kind: 'healing', at: 6000, count: 3 },
  ]);
  const done = advance(busy, balance, 10_000);
  assert.deepEqual(finishedOrders(busy, done).map((o) => o.kind), ['training', 'healing', 'research', 'training', 'build']);
  assert.equal(nextOrderEnd(done), null);
  assert.deepEqual(finishedOrders(done, done), []);

  // A new order in a queue that was busy means the old one has ended.
  const again = { ...done, buildQueue: { building: 'farm' as const, toLevel: 3, startedAt: 10_000, finishAt: 20_000 } };
  assert.deepEqual(finishedOrders(busy, again).filter((o) => o.kind === 'build'), [{ kind: 'build', at: 9000, building: 'farm', level: 2 }]);
  assert.deepEqual(finishedOrders(again, again), []);
});
