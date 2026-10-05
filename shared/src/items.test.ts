import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { claimLogin, openChest } from './daily.ts';
import {
  addItems,
  itemCount,
  monsterDrop,
  openPacks,
  packItems,
  packsFor,
  packsWorth,
  speedupFits,
  speedupItems,
  speedupPlan,
  useSpeedups,
} from './items.ts';
import { validateBalance } from './balance/validate.ts';

const balance = loadBalance();
const MIN = 60_000;
const NOW = 10_000_000;

/** A city with a two-hour build, a research and a training running. */
function busy(items: Record<string, number> = {}): CityState {
  const city = createCity(balance, NOW);
  return {
    ...city,
    buildings: { ...city.buildings, academy: 1, barracks: 1 },
    buildQueue: { building: 'barracks', toLevel: 2, startedAt: NOW - MIN, finishAt: NOW + 120 * MIN },
    researchQueue: { research: 'farming', toLevel: 1, startedAt: NOW - MIN, finishAt: NOW + 30 * MIN },
    training: { barracks: { troop: 'inf1', count: 10, startedAt: NOW - MIN, finishAt: NOW + 10 * MIN } },
    items,
  };
}

test('the table: twenty speedups of four kinds and packs of every resource', () => {
  const speedups = speedupItems(balance);
  assert.equal(speedups.length, 20);
  for (const kind of ['any', 'build', 'research', 'train'] as const) {
    assert.deepEqual(speedups.filter((s) => s.speedup === kind).map((s) => s.minutes), [1, 5, 60, 480, 1440]);
  }
  for (const resource of ['food', 'wood', 'stone', 'gold'] as const) assert.ok(packItems(balance).some((p) => p.resource === resource));
});

test('the tables may name only items that exist', () => {
  const broken = structuredClone(balance) as unknown as { login: { itemsByDay: Record<string, number>[] } };
  broken.login.itemsByDay[0] = { speed_none: 1 };
  assert.throws(() => validateBalance(broken), /login\.itemsByDay\[0\]\.speed_none: unknown item/);
  const short = structuredClone(balance) as unknown as { login: { itemsByDay: unknown[] } };
  short.login.itemsByDay.pop();
  assert.throws(() => validateBalance(short), /itemsByDay/);
  const zero = structuredClone(balance) as unknown as { daily: { chests: { items?: Record<string, number> }[] } };
  zero.daily.chests[0]!.items = { speed_any_1m: 0 };
  assert.throws(() => validateBalance(zero), /daily\.chests\[0\]\.items\.speed_any_1m/);
});

test('which order a speedup fits', () => {
  assert.ok(speedupFits('any', 'heal'));
  assert.ok(speedupFits('build', 'build'));
  assert.ok(!speedupFits('build', 'research'));
  assert.ok(speedupFits('train', 'barracks'));
  assert.ok(speedupFits('train', 'stable'));
  assert.ok(!speedupFits('train', 'heal'), 'healing takes only universal speedups');
  assert.ok(!speedupFits('research', 'build'));
});

test('speedups take their minutes off the order and leave the inventory', () => {
  const city = busy({ speed_build_1h: 1, speed_any_5m: 3 });
  const used = useSpeedups(city, balance, 'build', [{ item: 'speed_build_1h', count: 1 }, { item: 'speed_any_5m', count: 2 }], NOW);
  assert.ok(used.ok);
  assert.equal(used.minutes, 70);
  assert.equal(used.finished, false);
  assert.equal(used.city.buildQueue?.finishAt, NOW + 50 * MIN);
  assert.equal(used.city.buildQueue?.startedAt, NOW - MIN, 'the order is still known by its start');
  assert.equal(itemCount(used.city, 'speed_build_1h'), 0);
  assert.equal(used.city.items?.speed_build_1h, undefined, 'a used-up item leaves no zero behind');
  assert.equal(itemCount(used.city, 'speed_any_5m'), 1);
  assert.deepEqual(city.items, { speed_build_1h: 1, speed_any_5m: 3 }, 'the input is not changed');
});

test('a speedup longer than what is left finishes the order at once', () => {
  const city = busy({ speed_any_1h: 1 });
  const used = useSpeedups(city, balance, 'barracks', [{ item: 'speed_any_1h', count: 1 }], NOW);
  assert.ok(used.ok);
  assert.ok(used.finished);
  assert.equal(used.city.training?.barracks, undefined);
  assert.equal(used.city.troops?.inf1, 10);
});

test('speedups are refused for a wrong order, without the items, or when the request is not a list of items', () => {
  const city = busy({ speed_research_5m: 2 });
  assert.deepEqual(useSpeedups(city, balance, 'build', [{ item: 'speed_research_5m', count: 1 }], NOW), { ok: false, reason: 'wrong_order' });
  assert.deepEqual(useSpeedups(city, balance, 'research', [{ item: 'speed_research_5m', count: 3 }], NOW), { ok: false, reason: 'no_item' });
  // The same item twice counts together.
  assert.deepEqual(
    useSpeedups(city, balance, 'research', [{ item: 'speed_research_5m', count: 2 }, { item: 'speed_research_5m', count: 1 }], NOW),
    { ok: false, reason: 'no_item' },
  );
  assert.deepEqual(useSpeedups(city, balance, 'heal', [{ item: 'speed_research_5m', count: 1 }], NOW), { ok: false, reason: 'wrong_order' });
  assert.deepEqual(useSpeedups({ ...city, items: { speed_any_1m: 1 } }, balance, 'heal', [{ item: 'speed_any_1m', count: 1 }], NOW), { ok: false, reason: 'no_order' });
  for (const bad of [null, [], 'speed_research_5m', [{ item: 'speed_research_5m', count: 1.5 }], [{ item: 'speed_research_5m', count: 0 }], [{ item: 'pack_food_10', count: 1 }], [{ item: '__proto__', count: 1 }], [{ count: 1 }]]) {
    assert.deepEqual(useSpeedups(city, balance, 'research', bad, NOW), { ok: false, reason: 'bad_item' }, JSON.stringify(bad));
  }
});

test('the plan takes the biggest speedups that fit, then the smallest that covers the rest', () => {
  const city = busy({ speed_any_1h: 2, speed_build_1h: 1, speed_any_5m: 4, speed_any_1m: 10, speed_build_8h: 1 });
  // 120 minutes: two hours, the build one first; the 8-hour one is not wasted.
  assert.deepEqual(speedupPlan(city, balance, 'build', 120 * MIN), [
    { item: 'speed_build_1h', count: 1 },
    { item: 'speed_any_1h', count: 1 },
  ]);
  // 7.5 minutes: one five, two ones, and one more one for the half minute.
  assert.deepEqual(speedupPlan(city, balance, 'build', 7.5 * MIN), [
    { item: 'speed_any_5m', count: 1 },
    { item: 'speed_any_1m', count: 3 },
  ]);
  // The small ones run out short of the end: one hour alone wastes less than the small ones and an hour.
  assert.deepEqual(speedupPlan({ ...city, items: { speed_any_1h: 1, speed_any_5m: 4, speed_any_1m: 5 } }, balance, 'build', 40 * MIN), [
    { item: 'speed_any_1h', count: 1 },
  ]);
  // Nothing small enough: the smallest that covers it.
  assert.deepEqual(speedupPlan({ ...city, items: { speed_any_1h: 1, speed_build_8h: 1 } }, balance, 'build', 2 * MIN), [{ item: 'speed_any_1h', count: 1 }]);
  // Not enough of anything: all that fits.
  assert.deepEqual(speedupPlan({ ...city, items: { speed_any_1m: 2 } }, balance, 'build', 30 * MIN), [{ item: 'speed_any_1m', count: 2 }]);
  assert.deepEqual(speedupPlan(city, balance, 'research', 30 * MIN), [{ item: 'speed_any_5m', count: 4 }, { item: 'speed_any_1m', count: 10 }]);
  assert.deepEqual(speedupPlan({ ...city, items: {} }, balance, 'build', 30 * MIN), []);
  // Whatever the plan says, the rules take it.
  const plan = speedupPlan(city, balance, 'build', 120 * MIN);
  const used = useSpeedups(city, balance, 'build', plan, NOW);
  assert.ok(used.ok && used.finished);
});

test('packs: opened into the stores, past the storage cap, one kind at a time', () => {
  const city = addItems(busy(), { pack_food_1000: 3, pack_gold_10: 1 });
  const opened = openPacks(city, balance, 'pack_food_1000', 2);
  assert.ok(opened.ok);
  assert.deepEqual(opened.got, { food: 2000 });
  assert.equal(opened.city.resources.food, city.resources.food + 2000);
  assert.equal(itemCount(opened.city, 'pack_food_1000'), 1);
  assert.deepEqual(openPacks(city, balance, 'pack_food_1000', 4), { ok: false, reason: 'no_item' });
  assert.deepEqual(openPacks(city, balance, 'speed_any_1m', 1), { ok: false, reason: 'bad_item' });
  assert.deepEqual(openPacks(city, balance, 'pack_food_1000', '1'), { ok: false, reason: 'bad_item' });
  assert.deepEqual(openPacks(city, balance, 'toString', 1), { ok: false, reason: 'bad_item' });
});

test('resources as packs keep their worth, rounded to the smallest pack', () => {
  assert.deepEqual(packsFor(balance, { food: 12_345, stone: 4, gold: 6 }), {
    pack_food_10000: 1,
    pack_food_1000: 2,
    pack_food_100: 3,
    pack_food_10: 5,
    pack_gold_10: 1,
  });
  const worth = packsWorth(balance, packsFor(balance, { food: 12_345, wood: 99 }));
  assert.deepEqual(worth, { food: 12_350, wood: 100 });
});

test('the reward for coming and the day chests give their items; a monster camp gives its drop', () => {
  const city = createCity(balance, NOW);
  const login = claimLogin(city, balance, 1);
  assert.ok(login.ok);
  assert.deepEqual(login.items, balance.login.itemsByDay[0]);
  for (const [id, count] of Object.entries(login.items)) assert.equal(itemCount(login.city, id), count);

  const done = { buildsStarted: 100, researchStarted: 100, troopsTrained: 1000, monstersKilled: 100, caravansSent: 100, helpsGiven: 100 };
  const chest = openChest({ ...city, ...done, daily: { day: 1, base: Object.fromEntries(Object.keys(done).map((k) => [k, 0])) } }, balance, 0, 1);
  assert.ok(chest.ok, JSON.stringify(chest));
  assert.deepEqual(chest.items, balance.daily.chests[0]!.items ?? {});
  for (const [id, count] of Object.entries(chest.items)) assert.equal(itemCount(chest.city, id), count);

  assert.deepEqual(monsterDrop(balance, 1), balance.monsters.drops[0]!.items);
  assert.deepEqual(monsterDrop(balance, 30), balance.monsters.drops[balance.monsters.drops.length - 1]!.items);
});

test('a broken count in an old or hand-edited city is none', () => {
  const city = { ...busy(), items: { speed_any_1m: -3, speed_any_5m: 1.5 } };
  assert.equal(itemCount(city, 'speed_any_1m'), 0);
  assert.equal(itemCount(addItems(city, { speed_any_1m: 2 }), 'speed_any_1m'), 2);
  assert.deepEqual(useSpeedups(city, balance, 'build', [{ item: 'speed_any_5m', count: 1 }], NOW), { ok: false, reason: 'no_item' });
});
