import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { PRODUCTION_BUILDINGS } from './balance/types.ts';
import { validateBalance } from './balance/validate.ts';
import {
  advance,
  buildingLevel,
  checkUpgrade,
  createCity,
  demolishPlot,
  missingCastleRequirements,
  productionPerHour,
  startUpgrade,
} from './city.ts';
import type { CityState } from './city.ts';
import { countPlots, defaultPlot, maxPlotCount, plotCount, plotUnlockLevel, plotsOf, withPlots } from './plots.ts';
import { currentQuest, isQuestDone, questProgress } from './quests.ts';

const balance = loadBalance();
const HOUR = 3_600_000;
const RICH = { food: 500_000, wood: 500_000, stone: 500_000, gold: 500_000 };

function cityWith(patch: Partial<CityState>): CityState {
  return { ...createCity(balance, 0), ...patch };
}

/** Builds and finishes one order, returns the city right after the builders are done. */
function built(city: CityState, building: (typeof PRODUCTION_BUILDINGS)[number], plot: number | undefined, now: number): CityState {
  const result = startUpgrade(city, balance, building, now, plot);
  assert.ok(result.ok, `${building} on plot ${plot}: ${result.ok ? '' : result.reason}`);
  return advance(result.city, balance, result.order.finishAt);
}

test('the yard grows with the castle and never shrinks', () => {
  const table = balance.plots.countByCastleLevel;
  assert.equal(table.length, balance.maxLevel);
  assert.equal(plotCount(balance, 0), 0);
  assert.equal(plotCount(balance, 1), table[0]);
  assert.equal(plotCount(balance, 99), table[table.length - 1], 'a castle above the tables keeps the last count');
  for (let level = 2; level <= balance.maxLevel; level++) assert.ok(plotCount(balance, level) >= plotCount(balance, level - 1));
  assert.equal(maxPlotCount(balance), table[table.length - 1]);
  // Every plot is opened by exactly the first level whose count covers it.
  for (let i = 0; i < maxPlotCount(balance); i++) {
    const at = plotUnlockLevel(balance, i)!;
    assert.ok(plotCount(balance, at) > i);
    assert.ok(at === 1 || plotCount(balance, at - 1) <= i);
  }
  assert.equal(plotUnlockLevel(balance, maxPlotCount(balance)), null);
  // A newcomer can stand a farm and a sawmill side by side from the first minute.
  assert.ok(plotCount(balance, 1) >= 2);
  // All four kinds open at once (Р-134): the yard has room for every one of them before the castle is
  // halfway, and until then the player chooses what to stand on the few plots there are.
  for (const building of PRODUCTION_BUILDINGS) assert.equal(balance.buildings[building].unlockCastleLevel, 1, `${building} is open from the start`);
  assert.ok(plotCount(balance, 5) >= PRODUCTION_BUILDINGS.length);
});

test('a broken yard table is rejected', () => {
  const shrinking = structuredClone(balance) as any;
  shrinking.plots.countByCastleLevel[3] = shrinking.plots.countByCastleLevel[2] - 1;
  assert.throws(() => validateBalance(shrinking), /plots\.countByCastleLevel\[3\]/);
  const short = structuredClone(balance) as any;
  short.plots.countByCastleLevel.pop();
  assert.throws(() => validateBalance(short), /plots\.countByCastleLevel/);
  const startFarm = structuredClone(balance) as any;
  startFarm.start.buildings.farm = 1;
  assert.throws(() => validateBalance(startFarm), /start\.buildings\.farm/);
  const idleFarm = structuredClone(balance) as any;
  delete idleFarm.buildings.farm.produces;
  assert.throws(() => validateBalance(idleFarm), /buildings\.farm\.produces/);
  const busyWall = structuredClone(balance) as any;
  busyWall.buildings.wall.produces = 'stone';
  assert.throws(() => validateBalance(busyWall), /buildings\.wall\.produces/);
});

test('the player decides what stands on each plot: two farms give twice the food', () => {
  let city = cityWith({ buildings: { castle: 3 }, resources: { ...RICH } });
  assert.deepEqual(plotsOf(city), []);
  city = built(city, 'farm', 0, 0);
  city = built(city, 'farm', 1, city.resourcesAt);
  city = built(city, 'sawmill', 3, city.resourcesAt);
  assert.deepEqual(city.plots, [{ building: 'farm', level: 1 }, { building: 'farm', level: 1 }, null, { building: 'sawmill', level: 1 }]);
  assert.equal(countPlots(city, 'farm'), 2);
  const farm1 = balance.buildings.farm.levels[0]!.productionPerHour!;
  const rates = productionPerHour(city, balance);
  assert.equal(rates.food, 2 * farm1);
  assert.equal(rates.wood, balance.buildings.sawmill.levels[0]!.productionPerHour);
  assert.equal(rates.stone, 0);
  // Each building has a level of its own.
  city = built(city, 'farm', 1, city.resourcesAt);
  assert.deepEqual(city.plots![1], { building: 'farm', level: 2 });
  assert.deepEqual(city.plots![0], { building: 'farm', level: 1 });
  assert.equal(productionPerHour(city, balance).food, farm1 + balance.buildings.farm.levels[1]!.productionPerHour!);
  // The yard keeps nothing in the list of the buildings that have a place of their own.
  for (const building of PRODUCTION_BUILDINGS) assert.equal(city.buildings[building], undefined);
});

test('the builders are paid and wait as for any other building, and the plot is in the order', () => {
  const city = cityWith({ buildings: { castle: 2 }, resources: { food: 1000, wood: 1000, stone: 0, gold: 0 } });
  const result = startUpgrade(city, balance, 'sawmill', 5000, 1);
  assert.ok(result.ok);
  const level = balance.buildings.sawmill.levels[0]!;
  assert.deepEqual(result.order, { building: 'sawmill', plot: 1, toLevel: 1, startedAt: 5000, finishAt: 5000 + level.timeSec * 1000 });
  assert.equal(result.city.resources.food, 1000 - (level.cost.food ?? 0));
  // Nothing stands on the plot until the builders are done.
  assert.equal(buildingLevel(advance(result.city, balance, result.order.finishAt - 1), 'sawmill'), 0);
  assert.equal(productionPerHour(advance(result.city, balance, result.order.finishAt - 1), balance).wood, 0);
  assert.equal(buildingLevel(advance(result.city, balance, result.order.finishAt), 'sawmill'), 1);
});

test('plot refusals: locked, taken, not a plot, busy queue, castle level', () => {
  const city = cityWith({ buildings: { castle: 2 }, resources: { ...RICH }, plots: [{ building: 'farm', level: 2 }] });
  const count = plotCount(balance, 2);
  assert.deepEqual(checkUpgrade(city, balance, 'farm', count), { ok: false, reason: 'plot_locked' });
  assert.equal(checkUpgrade(city, balance, 'farm', count - 1).ok, true);
  assert.deepEqual(checkUpgrade(city, balance, 'sawmill', 0), { ok: false, reason: 'plot_taken' });
  for (const bad of [-1, 0.5, Number.NaN, Infinity]) {
    assert.deepEqual(checkUpgrade(city, balance, 'farm', bad), { ok: false, reason: 'bad_plot' }, String(bad));
  }
  // Only the yard has plots.
  assert.deepEqual(checkUpgrade(city, balance, 'wall', 0), { ok: false, reason: 'bad_plot' });
  // The farm on plot 0 is as high as the castle lets it be; a new one elsewhere starts from level 1.
  assert.deepEqual(checkUpgrade(city, balance, 'farm', 0), { ok: false, reason: 'castle_level' });
  const fresh = checkUpgrade(city, balance, 'farm', 1);
  assert.ok(fresh.ok);
  assert.equal(fresh.toLevel, 1);
  assert.equal(fresh.plot, 1);
  // A building that the castle has not opened yet cannot be put on any plot. Every production building
  // opens at castle 1 now (Р-134), so the test locks the quarry in a copy of the tables.
  const lockedQuarry = { ...balance, buildings: { ...balance.buildings, quarry: { ...balance.buildings.quarry, unlockCastleLevel: 5 } } };
  assert.deepEqual(checkUpgrade(city, lockedQuarry, 'quarry', 1), { ok: false, reason: 'locked' });
  // One queue for the whole city: a plot does not bring builders of its own.
  const busy = startUpgrade(city, balance, 'farm', 0, 1);
  assert.ok(busy.ok);
  assert.deepEqual(checkUpgrade(busy.city, balance, 'sawmill', 2), { ok: false, reason: 'queue_busy' });
});

test('a building named without a plot is the best of its kind, or the first empty plot', () => {
  let city = cityWith({ buildings: { castle: 4 }, resources: { ...RICH } });
  assert.equal(defaultPlot(city, 'farm'), 0);
  city = built(city, 'farm', undefined, 0);
  assert.deepEqual(city.plots, [{ building: 'farm', level: 1 }]);
  // No sawmill yet: it takes the first empty plot, not the farm's.
  city = built(city, 'sawmill', undefined, city.resourcesAt);
  assert.deepEqual(city.plots, [{ building: 'farm', level: 1 }, { building: 'sawmill', level: 1 }]);
  // A second farm, raised above the first: it is the one meant from now on.
  city = built(city, 'farm', 3, city.resourcesAt);
  city = built(city, 'farm', 3, city.resourcesAt);
  assert.equal(defaultPlot(city, 'farm'), 3);
  city = built(city, 'farm', undefined, city.resourcesAt);
  assert.deepEqual(city.plots![3], { building: 'farm', level: 3 });
  assert.deepEqual(city.plots![0], { building: 'farm', level: 1 });
  assert.equal(buildingLevel(city, 'farm'), 3, 'the level of a kind is the level of its best building');
  // The hole left between them is the first empty plot.
  assert.equal(defaultPlot(city, 'quarry'), 2);
});

test('a full yard takes no more buildings', () => {
  const count = plotCount(balance, 1);
  const plots = Array.from({ length: count }, () => ({ building: 'farm' as const, level: 1 }));
  const city = cityWith({ buildings: { castle: 1 }, resources: { ...RICH }, plots });
  assert.deepEqual(checkUpgrade(city, balance, 'sawmill'), { ok: false, reason: 'plot_locked' });
  // The next castle level opens room.
  const bigger = { ...city, buildings: { castle: balance.plots.countByCastleLevel.findIndex((n) => n > count) + 1 } };
  assert.equal(checkUpgrade(bigger, balance, 'sawmill').ok, true);
});

test('demolishing frees the plot at once and pays nothing back', () => {
  const start = cityWith({
    buildings: { castle: 3 },
    resources: { food: 100, wood: 100, stone: 0, gold: 0 },
    plots: [{ building: 'farm', level: 3 }, { building: 'sawmill', level: 1 }],
  });
  const farm3 = balance.buildings.farm.levels[2]!.productionPerHour!;
  const result = demolishPlot(start, balance, 0, HOUR);
  assert.ok(result.ok);
  assert.deepEqual(result.removed, { building: 'farm', level: 3 });
  assert.deepEqual(result.city.plots, [null, { building: 'sawmill', level: 1 }]);
  // The farm gave its food up to the very moment it was pulled down, and not a grain after.
  assert.equal(result.city.resources.food, 100 + farm3);
  assert.equal(result.city.resourcesAt, HOUR);
  assert.equal(advance(result.city, balance, 3 * HOUR).resources.food, 100 + farm3);
  assert.equal(result.city.resources.wood, advance(start, balance, HOUR).resources.wood, 'nothing is paid back');
  assert.equal(productionPerHour(result.city, balance).food, 0);
  assert.equal(buildingLevel(result.city, 'farm'), 0);
  // The input city is untouched.
  assert.deepEqual(start.plots![0], { building: 'farm', level: 3 });
  // Something else can stand there now, from the first level.
  const rebuilt = startUpgrade({ ...result.city, resources: { ...RICH } }, balance, 'sawmill', HOUR, 0);
  assert.ok(rebuilt.ok);
  assert.equal(rebuilt.order.toLevel, 1);
});

test('demolish refusals: no such plot, nothing there, builders at work', () => {
  const city = cityWith({ buildings: { castle: 3 }, resources: { ...RICH }, plots: [{ building: 'farm', level: 1 }, null] });
  for (const bad of [-1, 1.5, Number.NaN]) assert.equal((demolishPlot(city, balance, bad, 0) as { reason: string }).reason, 'bad_plot');
  assert.equal((demolishPlot(city, balance, 1, 0) as { reason: string }).reason, 'plot_empty');
  assert.equal((demolishPlot(city, balance, 7, 0) as { reason: string }).reason, 'plot_empty');
  // An upgrade under way: the order would end on a building that is no more.
  const upgrading = startUpgrade(city, balance, 'farm', 0, 0);
  assert.ok(upgrading.ok);
  assert.equal((demolishPlot(upgrading.city, balance, 0, 1) as { reason: string }).reason, 'plot_busy');
  // A first level under way on an empty plot: the same.
  const raising = startUpgrade(city, balance, 'sawmill', 0, 1);
  assert.ok(raising.ok);
  assert.equal((demolishPlot(raising.city, balance, 1, 1) as { reason: string }).reason, 'plot_busy');
  // Another plot is free to go while the builders work elsewhere.
  assert.equal(demolishPlot(raising.city, balance, 0, 1).ok, true);
  // Once the builders are done the building can be pulled down like any other.
  assert.equal(demolishPlot(upgrading.city, balance, 0, upgrading.order.finishAt).ok, true);
});

test('a city saved with one building of each kind opens on plots and loses nothing', () => {
  const { plots: _none, ...fresh } = createCity(balance, 0);
  const old: CityState = {
    ...fresh,
    buildings: { castle: 6, farm: 5, sawmill: 4, quarry: 1, warehouse: 5, wall: 5 },
    resources: { food: 0, wood: 0, stone: 0, gold: 0 },
  };
  // Read as it is, before anything is saved again: the same buildings, the same production.
  assert.deepEqual(plotsOf(old), [
    { building: 'farm', level: 5 },
    { building: 'sawmill', level: 4 },
    { building: 'quarry', level: 1 },
  ]);
  assert.equal(buildingLevel(old, 'farm'), 5);
  assert.equal(productionPerHour(old, balance).food, balance.buildings.farm.levels[4]!.productionPerHour);
  assert.deepEqual(missingCastleRequirements(old, balance, 6), {}, 'the quarry still counts for the castle');

  const moved = advance(old, balance, HOUR);
  assert.deepEqual(moved.plots, plotsOf(old));
  assert.deepEqual(moved.buildings, { castle: 6, warehouse: 5, wall: 5 });
  assert.equal(moved.resources.food, balance.buildings.farm.levels[4]!.productionPerHour);
  assert.equal(withPlots(moved), moved, 'a city already on plots is left as it is');
  assert.deepEqual(old.buildings.farm, 5, 'the input city is untouched');
});

test('an upgrade that was under way when the yard got plots ends on the right plot', () => {
  const { plots: _none, ...fresh } = createCity(balance, 0);
  // The farm was going from 2 to 3.
  const upgrading: CityState = {
    ...fresh,
    buildings: { castle: 3, farm: 2, sawmill: 2 },
    buildQueue: { building: 'farm', toLevel: 3, startedAt: 0, finishAt: 60_000 },
  };
  const before = advance(upgrading, balance, 30_000);
  assert.deepEqual(before.buildQueue, { building: 'farm', plot: 0, toLevel: 3, startedAt: 0, finishAt: 60_000 });
  const after = advance(upgrading, balance, 60_000);
  assert.deepEqual(after.plots, [{ building: 'farm', level: 3 }, { building: 'sawmill', level: 2 }]);
  assert.equal(after.buildQueue, null);

  // The very first sawmill was being built: it gets a plot of its own, after the farm.
  const raising: CityState = {
    ...fresh,
    buildings: { castle: 1, farm: 1 },
    buildQueue: { building: 'sawmill', toLevel: 1, startedAt: 0, finishAt: 3000 },
  };
  assert.equal(advance(raising, balance, 1000).buildQueue?.plot, 1);
  assert.deepEqual(advance(raising, balance, 3000).plots, [{ building: 'farm', level: 1 }, { building: 'sawmill', level: 1 }]);
  // Moving in two steps or in one gives the same yard.
  assert.deepEqual(advance(advance(raising, balance, 1000), balance, 3000).plots, advance(raising, balance, 3000).plots);
});

test('production levels written by hand into `buildings` are moved to the yard, after the plots already there', () => {
  const city = cityWith({ buildings: { castle: 5, farm: 3 }, plots: [{ building: 'sawmill', level: 2 }] });
  assert.deepEqual(plotsOf(city), [{ building: 'sawmill', level: 2 }, { building: 'farm', level: 3 }]);
  const moved = advance(city, balance, 0);
  assert.deepEqual(moved.plots, [{ building: 'sawmill', level: 2 }, { building: 'farm', level: 3 }]);
  assert.deepEqual(moved.buildings, { castle: 5 });
});

test('quests and castle requirements count the best building of a kind, wherever it stands', () => {
  const farm2 = balance.quests.find((quest) => quest.id === 'farm2')!;
  const city = cityWith({
    buildings: { castle: 2 },
    plots: [{ building: 'farm', level: 1 }, null, { building: 'farm', level: 2 }],
  });
  assert.deepEqual(questProgress(city, farm2, balance), { have: 2, need: 2 });
  assert.equal(isQuestDone(city, farm2, balance), true);
  // The first quest of a newcomer is done by a farm on any plot.
  const newcomer = cityWith({ plots: [null, { building: 'farm', level: 1 }] });
  assert.equal(isQuestDone(newcomer, currentQuest(newcomer, balance)!, balance), true);
  // Castle 6 wants a quarry: one on the last plot will do, none will not.
  const level = Number(Object.keys(balance.castleRequirements).find((key) => balance.castleRequirements[key]!.quarry));
  const without = cityWith({ buildings: { castle: level - 1, wall: 10, warehouse: 10 } });
  assert.deepEqual(missingCastleRequirements(without, balance, level), { quarry: 1 });
  const withQuarry = { ...without, plots: [null, null, null, { building: 'quarry' as const, level: 1 }] };
  assert.deepEqual(missingCastleRequirements(withQuarry, balance, level), {});
});

test('the plot the builders are on is not offered as empty, even past the end of the list', () => {
  const city = cityWith({ buildings: { castle: 3 }, resources: { ...RICH }, plots: [{ building: 'farm', level: 1 }] });
  const raising = startUpgrade(city, balance, 'farm', 0, 1);
  assert.ok(raising.ok);
  // Plot 1 is being built on, though the list of plots has not grown yet.
  assert.deepEqual(raising.city.plots, [{ building: 'farm', level: 1 }]);
  assert.equal(defaultPlot(raising.city, 'sawmill'), 2);
  const inside = startUpgrade(cityWith({ buildings: { castle: 3 }, resources: { ...RICH }, plots: [null, null] }), balance, 'farm', 0, 0);
  assert.ok(inside.ok);
  assert.equal(defaultPlot(inside.city, 'sawmill'), 1);
});

test('an order that names no plot is tied to the building it raises, never to a better one', () => {
  // A city put together by hand: plots and an old-style order at once.
  const loose = cityWith({
    buildings: { castle: 6 },
    plots: [{ building: 'farm', level: 5 }, { building: 'farm', level: 1 }, { building: 'sawmill', level: 1 }],
    buildQueue: { building: 'farm', toLevel: 2, startedAt: 0, finishAt: 1000 },
  });
  assert.equal(advance(loose, balance, 500).buildQueue?.plot, 1);
  assert.deepEqual(advance(loose, balance, 1000).plots, [{ building: 'farm', level: 5 }, { building: 'farm', level: 2 }, { building: 'sawmill', level: 1 }]);
  // The same with the old form beside the plots: the level-5 farm is not lowered.
  const both = cityWith({
    buildings: { castle: 6, farm: 1 },
    plots: [{ building: 'farm', level: 5 }],
    buildQueue: { building: 'farm', toLevel: 2, startedAt: 0, finishAt: 1000 },
  });
  assert.deepEqual(advance(both, balance, 1000).plots, [{ building: 'farm', level: 5 }, { building: 'farm', level: 2 }]);
  // A first level with no plot named takes an empty plot and adds no building beyond it.
  const first = cityWith({
    buildings: { castle: 1 },
    plots: [{ building: 'farm', level: 1 }, null],
    buildQueue: { building: 'sawmill', toLevel: 1, startedAt: 0, finishAt: 1000 },
  });
  assert.deepEqual(advance(first, balance, 1000).plots, [{ building: 'farm', level: 1 }, { building: 'sawmill', level: 1 }]);
});

test('the yard is the same whether the city is brought to now in one step or in many', () => {
  // A random walk of builds and demolitions, replayed lazily and second by second.
  let seed = 12345;
  const rand = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  let lazy = cityWith({ buildings: { castle: 5, warehouse: 5 }, resources: { ...RICH } });
  let eager = lazy;
  let now = 0;
  for (let step = 0; step < 200; step++) {
    const until = now + 1000 * (1 + rand(120));
    for (let t = now + 1000; t <= until; t += 1000) eager = advance(eager, balance, t);
    now = until;
    const building = PRODUCTION_BUILDINGS[rand(3)]!;
    const plot = rand(plotCount(balance, 5) + 1);
    if (rand(5) === 0) {
      const a = demolishPlot(lazy, balance, plot, now);
      const b = demolishPlot(eager, balance, plot, now);
      assert.equal(a.ok, b.ok);
      lazy = a.city;
      eager = b.city;
    } else {
      const a = startUpgrade(lazy, balance, building, now, plot);
      const b = startUpgrade(eager, balance, building, now, plot);
      assert.equal(a.ok, b.ok, `step ${step}`);
      lazy = a.city;
      eager = b.city;
    }
    assert.deepEqual(lazy.plots, eager.plots, `step ${step}`);
    assert.deepEqual(lazy.buildQueue, eager.buildQueue, `step ${step}`);
    // The yard never holds more than the castle has opened, and nothing above the castle level.
    assert.ok(lazy.plots!.filter(Boolean).length <= plotCount(balance, 5));
    assert.ok(lazy.plots!.length <= plotCount(balance, 5));
    for (const standing of lazy.plots!) assert.ok(!standing || standing.level <= 5);
  }
  assert.ok(lazy.plots!.some(Boolean), 'something was built on the way');
});

