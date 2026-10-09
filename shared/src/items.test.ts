import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { FOREVER, advance, createCity, demolishPlot, finishedOrders, nextOrderEnd, startUpgrade } from './city.ts';
import { startResearch } from './research.ts';
import { isHiddenFromScouts, isShielded } from './siege.ts';
import type { CityState } from './city.ts';
import { claimLogin, openChest } from './daily.ts';
import {
  addItems,
  boostItems,
  extraQueuesUntil,
  useBoost,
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

test('the table: twenty-five speedups of five kinds, packs of every resource, shields and second queues', () => {
  const speedups = speedupItems(balance);
  assert.equal(speedups.length, 25);
  for (const kind of ['any', 'build', 'research', 'train', 'heal'] as const) {
    assert.deepEqual(speedups.filter((s) => s.speedup === kind).map((s) => s.minutes), [1, 5, 60, 480, 1440]);
  }
  for (const resource of ['food', 'wood', 'stone', 'gold'] as const) assert.ok(packItems(balance).some((p) => p.resource === resource));
  const boosts = boostItems(balance).map(({ id, ...def }) => [id, def]);
  assert.deepEqual(Object.fromEntries(boosts), {
    shield_attack_24h: { shield: 'attack', hours: 24 },
    shield_attack_7d: { shield: 'attack', hours: 168 },
    shield_scout_24h: { shield: 'scout', hours: 24 },
    shield_scout_7d: { shield: 'scout', hours: 168 },
    queue_build_24h: { queue: 'build', hours: 24 },
    queue_build_7d: { queue: 'build', hours: 168 },
    queue_research_24h: { queue: 'research', hours: 24 },
    queue_research_7d: { queue: 'research', hours: 168 },
  });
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

test('no reward of the tables gives crystals: they come only for money (Р-152)', () => {
  type Bags = { login: { itemsByDay: Record<string, number>[] }; events: { places: { items?: Record<string, number> }[]; list: Record<string, { goals: { items?: Record<string, number> }[] }> }; bosses: { levels: { items?: Record<string, number> }[] }; quests: { items?: Record<string, number> }[]; monsters: { drops: { items?: Record<string, number> }[] } };
  const login = structuredClone(balance) as unknown as Bags;
  login.login.itemsByDay[6] = { ...login.login.itemsByDay[6], crystals_10: 1 };
  assert.throws(() => validateBalance(login), /login\.itemsByDay\[6\]\.crystals_10: crystals are not a reward/);
  const place = structuredClone(balance) as unknown as Bags;
  place.events.places[0]!.items = { ...place.events.places[0]!.items, crystals_100: 1 };
  assert.throws(() => validateBalance(place), /events\.places\[0\]\.items\.crystals_100/);
  const boss = structuredClone(balance) as unknown as Bags;
  boss.bosses.levels[0]!.items = { crystals_1000: 1 };
  assert.throws(() => validateBalance(boss), /bosses\.levels\[0\]\.items\.crystals_1000/);
  const drop = structuredClone(balance) as unknown as Bags;
  drop.monsters.drops[0]!.items = { crystals_10: 1 };
  assert.throws(() => validateBalance(drop), /monsters\.drops\[0\]\.items\.crystals_10/);
  const quest = structuredClone(balance) as unknown as Bags;
  quest.quests[0]!.items = { crystals_10: 1 };
  assert.throws(() => validateBalance(quest), /quests\[0\]\.items\.crystals_10/);
  const goal = structuredClone(balance) as unknown as Bags;
  const eventId = Object.keys(goal.events.list)[0]!;
  goal.events.list[eventId]!.goals[0]!.items = { crystals_10: 1 };
  assert.throws(() => validateBalance(goal), new RegExp(`events\\.list\\.${eventId}\\.goals\\[0\\]\\.items\\.crystals_10`));
});

test('the alliance shop sells hours of production, not packs, and each lot a day or a week (Р-153)', () => {
  type Shop = { alliance: { shop: Record<string, unknown>[] } };
  const pack = structuredClone(balance) as unknown as Shop;
  pack.alliance.shop.push({ item: 'pack_food_1000', price: 15, daily: 5 });
  assert.throws(() => validateBalance(pack), /alliance\.shop\[\d+\]\.item: the alliance shop sells resources as hours of production/);
  const both = structuredClone(balance) as unknown as Shop;
  both.alliance.shop.push({ item: 'speed_any_1h', resource: 'food', hours: 2, price: 15, daily: 5 });
  assert.throws(() => validateBalance(both), /an item or a resource, not both/);
  const resource = structuredClone(balance) as unknown as Shop;
  resource.alliance.shop.push({ resource: 'mana', hours: 2, price: 15, daily: 5 });
  assert.throws(() => validateBalance(resource), /\.resource: unknown resource/);
  const hours = structuredClone(balance) as unknown as Shop;
  hours.alliance.shop.push({ resource: 'food', hours: 0, price: 15, daily: 5 });
  assert.throws(() => validateBalance(hours), /\.hours: expected a positive number/);
  const twice = structuredClone(balance) as unknown as Shop;
  twice.alliance.shop.push({ resource: 'food', hours: 2, price: 15, daily: 5 });
  assert.throws(() => validateBalance(twice), /food_2h is sold twice/);
  const neither = structuredClone(balance) as unknown as Shop;
  neither.alliance.shop.push({ resource: 'food', hours: 3, price: 15 });
  assert.throws(() => validateBalance(neither), /a daily or a weekly limit, one of the two/);
  const bothLimits = structuredClone(balance) as unknown as Shop;
  bothLimits.alliance.shop.push({ resource: 'food', hours: 3, price: 15, daily: 1, weekly: 1 });
  assert.throws(() => validateBalance(bothLimits), /a daily or a weekly limit, one of the two/);
  const weekly = structuredClone(balance) as unknown as Shop;
  weekly.alliance.shop.push({ resource: 'food', hours: 3, price: 15, weekly: 0 });
  assert.throws(() => validateBalance(weekly), /\.weekly/);
});

test('which order a speedup fits', () => {
  assert.ok(speedupFits('any', 'heal'));
  assert.ok(speedupFits('build', 'build'));
  assert.ok(!speedupFits('build', 'research'));
  assert.ok(speedupFits('train', 'barracks'));
  assert.ok(speedupFits('train', 'stable'));
  assert.ok(!speedupFits('train', 'heal'), 'training speedups do not heal');
  assert.ok(speedupFits('heal', 'heal'));
  assert.ok(!speedupFits('heal', 'build'));
  assert.ok(!speedupFits('heal', 'barracks'));
  assert.ok(speedupFits('build', 'build2'));
  assert.ok(speedupFits('research', 'research2'));
  assert.ok(!speedupFits('build', 'research2'));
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

const HOUR = 3_600_000;

/** Why a rule refused, or 'ok'. */
const why = (result: { ok: true } | { ok: false; reason: string }): string => (result.ok ? 'ok' : result.reason);

test('an attack shield goes up for its hours, adds to what is left and stops being the newcomer\'s', () => {
  const city = { ...createCity(balance, NOW), items: { shield_attack_24h: 2, shield_attack_7d: 1 } };
  assert.ok(city.shieldNewbie, 'a new city has the newcomer shield');
  const used = useBoost(city, balance, 'shield_attack_24h', NOW);
  assert.ok(used.ok);
  assert.equal(used.until, city.shieldUntil! + 24 * HOUR, 'added to the newcomer shield that was left');
  assert.equal(used.city.shieldUntil, used.until);
  assert.equal(used.city.shieldNewbie, undefined, 'it no longer ends when the castle grows');
  assert.equal(itemCount(used.city, 'shield_attack_24h'), 1);
  // On an open castle the shield counts from now.
  const open = { ...city, shieldUntil: NOW - 1, shieldNewbie: undefined };
  const week = useBoost(open, balance, 'shield_attack_7d', NOW);
  assert.ok(week.ok);
  assert.equal(week.city.shieldUntil, NOW + 168 * HOUR);
  assert.equal(itemCount(week.city, 'shield_attack_7d'), 0);
  assert.equal(isShielded(week.city, balance, NOW + 167 * HOUR), true);
  assert.equal(isShielded(week.city, balance, NOW + 168 * HOUR), false);
});

test('a scout shield hides the castle from scouts, not from armies, and adds up', () => {
  const city = { ...createCity(balance, NOW), shieldUntil: undefined, shieldNewbie: undefined, items: { shield_scout_24h: 2 } };
  const once = useBoost(city, balance, 'shield_scout_24h', NOW);
  assert.ok(once.ok);
  const twice = useBoost(once.city, balance, 'shield_scout_24h', NOW + HOUR);
  assert.ok(twice.ok);
  assert.equal(twice.city.scoutShieldUntil, NOW + 48 * HOUR);
  assert.equal(isHiddenFromScouts(twice.city, balance, NOW + 47 * HOUR), true);
  assert.equal(isShielded(twice.city, balance, NOW + HOUR), false, 'armies may still attack');
  assert.equal(isHiddenFromScouts(twice.city, balance, NOW + 48 * HOUR), false);
});

test('shields and queues are refused without the item or for an item of another kind', () => {
  const city = createCity(balance, NOW);
  assert.deepEqual(useBoost(city, balance, 'shield_attack_24h', NOW), { ok: false, reason: 'no_item' });
  for (const bad of ['speed_any_1m', 'pack_food_10', 'nothing', '__proto__', 7, null]) {
    assert.deepEqual(useBoost({ ...city, items: { speed_any_1m: 1, pack_food_10: 1 } }, balance, bad, NOW), { ok: false, reason: 'bad_item' }, String(bad));
  }
});

/** A city with a castle that can build, an academy and plenty of resources. */
function builder(): CityState {
  const city = createCity(balance, NOW);
  const rich = { food: 1e9, wood: 1e9, stone: 1e9, gold: 1e9 };
  return {
    ...city,
    resources: rich,
    resourcesAt: NOW,
    buildings: { ...city.buildings, castle: 10, academy: 10, barracks: 5, wall: 5, warehouse: 5 },
  };
}

test('a second build queue: two builds at once while it is open, never one building twice', () => {
  let city = builder();
  const first = startUpgrade(city, balance, 'barracks', NOW);
  assert.ok(first.ok);
  city = first.city;
  assert.equal(why(startUpgrade(city, balance, 'wall', NOW)), 'queue_busy', 'one queue only without the item');
  const opened = useBoost({ ...city, items: { queue_build_24h: 1 } }, balance, 'queue_build_24h', NOW);
  assert.ok(opened.ok);
  city = opened.city;
  assert.deepEqual(extraQueuesUntil(city, balance, 'build', NOW), [NOW + 24 * HOUR, null]);
  assert.equal(why(startUpgrade(city, balance, 'barracks', NOW)), 'already_building');
  const second = startUpgrade(city, balance, 'wall', NOW);
  assert.ok(second.ok);
  city = second.city;
  assert.equal(city.buildQueue?.building, 'barracks');
  assert.equal(city.buildQueue2?.building, 'wall');
  assert.equal(why(startUpgrade(city, balance, 'warehouse', NOW)), 'queue_busy', 'both queues are busy');
  // Both finish, each at its own time; the order in the second queue finishes even after the queue has closed.
  const late = Math.max(city.buildQueue!.finishAt, city.buildQueue2!.finishAt, NOW + 25 * HOUR);
  const done = advance(city, balance, late);
  assert.equal(done.buildings.barracks, 6);
  assert.equal(done.buildings.wall, 6);
  assert.equal(done.buildQueue2, null);
  assert.deepEqual(finishedOrders(city, done).map((o) => o.kind === 'build' && o.building).sort(), ['barracks', 'wall']);
  // Closed: back to one queue.
  const busy = startUpgrade(done, balance, 'barracks', late);
  assert.ok(busy.ok);
  assert.equal(why(startUpgrade(busy.city, balance, 'wall', late)), 'queue_busy');
});

test('two production buildings may rise on two plots at once, never on one', () => {
  let city: CityState = { ...builder(), extraQueues: { build: [NOW + HOUR] } };
  const first = startUpgrade(city, balance, 'farm', NOW, 0);
  assert.ok(first.ok);
  city = first.city;
  assert.equal(why(startUpgrade(city, balance, 'farm', NOW, 0)), 'already_building');
  const second = startUpgrade(city, balance, 'farm', NOW);
  assert.ok(second.ok, 'the default plot skips the one the builders are on');
  assert.equal(second.order.plot, 1);
  assert.equal(why(demolishPlot(second.city, balance, 1, NOW)), 'plot_busy');
});

test('a second research queue, and items speed up the orders of the second queues', () => {
  let city: CityState = { ...builder(), extraQueues: { research: [NOW + HOUR] } };
  const first = startResearch(city, balance, 'farming', NOW);
  assert.ok(first.ok);
  assert.equal(why(startResearch(first.city, balance, 'farming', NOW)), 'already_researching');
  const second = startResearch(first.city, balance, 'forestry', NOW);
  assert.ok(second.ok, why(second));
  city = second.city;
  assert.equal(city.researchQueue2?.research, 'forestry');
  assert.equal(nextOrderEnd(city), Math.min(city.researchQueue!.finishAt, city.researchQueue2!.finishAt));
  const used = useSpeedups({ ...city, items: { speed_research_24h: 1 } }, balance, 'research2', [{ item: 'speed_research_24h', count: 1 }], NOW);
  assert.ok(used.ok && used.finished);
  assert.equal(used.city.research?.forestry, 1);
  assert.equal(used.city.researchQueue?.research, 'farming', 'the main queue is left alone');
});

test('healing speedups speed up the healing only', () => {
  const city = {
    ...busy({ speed_heal_5m: 2 }),
    wounded: {},
    healing: { troops: { inf1: 5 }, startedAt: NOW - MIN, finishAt: NOW + 8 * MIN },
  };
  assert.deepEqual(useSpeedups(city, balance, 'build', [{ item: 'speed_heal_5m', count: 1 }], NOW), { ok: false, reason: 'wrong_order' });
  assert.deepEqual(speedupPlan(city, balance, 'heal', 8 * MIN), [{ item: 'speed_heal_5m', count: 2 }]);
  const used = useSpeedups(city, balance, 'heal', [{ item: 'speed_heal_5m', count: 2 }], NOW);
  assert.ok(used.ok && used.finished);
  assert.equal(used.city.troops?.inf1, 5);
});

test('each queue item opens one more queue: a second, then a third; with both open it lengthens the one closing first', () => {
  let city: CityState = { ...builder(), items: { queue_build_24h: 2, queue_build_7d: 1 } };
  const one = useBoost(city, balance, 'queue_build_24h', NOW);
  assert.ok(one.ok);
  const two = useBoost(one.city, balance, 'queue_build_7d', NOW + HOUR);
  assert.ok(two.ok);
  assert.deepEqual(extraQueuesUntil(two.city, balance, 'build', NOW + HOUR), [NOW + 24 * HOUR, NOW + HOUR + 168 * HOUR]);
  // Three builds at once.
  city = two.city;
  for (const building of ['barracks', 'wall', 'warehouse'] as const) {
    const started = startUpgrade(city, balance, building, NOW + HOUR);
    assert.ok(started.ok, `${building}: ${why(started)}`);
    city = started.city;
  }
  assert.deepEqual([city.buildQueue?.building, city.buildQueue2?.building, city.buildQueue3?.building], ['barracks', 'wall', 'warehouse']);
  assert.equal(why(startUpgrade(city, balance, 'academy', NOW + HOUR)), 'queue_busy');
  // A third item adds its hours to the queue that closes first.
  const three = useBoost(city, balance, 'queue_build_24h', NOW + 2 * HOUR);
  assert.ok(three.ok);
  assert.deepEqual(extraQueuesUntil(three.city, balance, 'build', NOW + 2 * HOUR), [NOW + 48 * HOUR, NOW + HOUR + 168 * HOUR]);
  // When the second has closed, the next item opens it again rather than lengthening the third.
  const later = NOW + 30 * HOUR;
  const again = useBoost({ ...advance(city, balance, later), items: { queue_build_24h: 1 } }, balance, 'queue_build_24h', later);
  assert.ok(again.ok);
  assert.deepEqual(extraQueuesUntil(again.city, balance, 'build', later), [later + 24 * HOUR, NOW + HOUR + 168 * HOUR]);
});

test('VIP 2 keeps a second build queue and VIP 3 a second research queue open for good; a queue item then opens the third (Р-121)', () => {
  const levels = balance.vip.levels;
  const vip1 = { ...builder(), vipPoints: levels[0]!.points };
  const vip2 = { ...builder(), vipPoints: levels[1]!.points };
  const vip3 = { ...builder(), vipPoints: levels[2]!.points };
  assert.deepEqual(extraQueuesUntil(vip1, balance, 'build', NOW), [null, null], 'VIP 1 gives no queue');
  assert.deepEqual(extraQueuesUntil(vip2, balance, 'build', NOW), [FOREVER, null]);
  assert.deepEqual(extraQueuesUntil(vip2, balance, 'research', NOW), [null, null], 'the research queue comes with VIP 3');
  assert.deepEqual(extraQueuesUntil(vip3, balance, 'research', NOW), [FOREVER, null]);

  // Two builds at once with no item, a year later too.
  let city: CityState = vip2;
  for (const building of ['barracks', 'wall'] as const) {
    const started = startUpgrade(city, balance, building, NOW);
    assert.ok(started.ok, `${building}: ${why(started)}`);
    city = started.city;
  }
  assert.equal(why(startUpgrade(city, balance, 'warehouse', NOW)), 'queue_busy');
  // The item opens the third.
  const opened = useBoost({ ...city, items: { queue_build_24h: 1 } }, balance, 'queue_build_24h', NOW);
  assert.ok(opened.ok);
  assert.deepEqual(extraQueuesUntil(opened.city, balance, 'build', NOW), [FOREVER, NOW + 24 * HOUR]);
  const third = startUpgrade(opened.city, balance, 'warehouse', NOW);
  assert.ok(third.ok, why(third));
  assert.equal(third.city.buildQueue3?.building, 'warehouse');

  // Two research queues at VIP 3.
  const one = startResearch(vip3, balance, 'farming', NOW);
  assert.ok(one.ok);
  const two = startResearch(one.city, balance, 'forestry', NOW);
  assert.ok(two.ok, why(two));
  assert.equal(two.city.researchQueue2?.research, 'forestry');

  // Timers bought before VIP are not lost: both item queues now keep the third one open, the longer wins.
  const before: CityState = { ...vip2, extraQueues: { build: [NOW + HOUR, NOW + 48 * HOUR] } };
  assert.deepEqual(extraQueuesUntil(before, balance, 'build', NOW), [FOREVER, NOW + 48 * HOUR]);
});
