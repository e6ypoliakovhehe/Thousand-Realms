import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import type { ResourceBag } from './balance/types.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { cityPower, levelPower } from './power.ts';
import { armyPower } from './troops.ts';
import { addVipPoints } from './vip.ts';

const balance = loadBalance();
const per = balance.power.resourcesPerPoint;
const sum = (bag: ResourceBag): number => Object.values(bag).reduce((a, b) => a + (b ?? 0), 0);
// A level counts its own power when the table gives one (Р-103), else what it cost.
const points = (levels: readonly { cost: ResourceBag; power?: number }[], level: number): number =>
  levels.slice(0, level).reduce((a, l) => a + (l.power ?? sum(l.cost) / per), 0);
const whole = (n: number): number => Math.floor(n + 1e-9);

test('a new castle has the power of what it was given, no more', () => {
  const city = createCity(balance, 0);
  const power = cityPower(balance, city);
  assert.equal(power.buildings, whole(points(balance.buildings.castle.levels, 1)));
  assert.deepEqual([power.research, power.troops, power.heroes, power.vip], [0, 0, 0, 0]);
  assert.equal(power.total, power.buildings);
});

test('power counts everything: buildings and the yard, research, soldiers at home and away, heroes, VIP', () => {
  const city: CityState = {
    ...createCity(balance, 0),
    buildings: { castle: 5, heroHall: 2, barracks: 3 },
    plots: [{ building: 'farm', level: 4 }, null, { building: 'farm', level: 2 }],
    research: { farming: 2, roads: 1 },
    troops: { inf1: 100 },
    wounded: { inf1: 1000 },
    heroes: { warlord: { xp: balance.heroes.xpByLevel[5]! }, huntress: { xp: 0 }, rider: { xp: 1e9 } },
  };
  const vip = addVipPoints(city, balance.vip.levels[3]!.points);
  const away = [{ cav1: 10 }, undefined];
  const power = cityPower(balance, vip, away);
  const b = balance.buildings;
  const built = points(b.castle.levels, 5) + points(b.heroHall.levels, 2) + points(b.barracks.levels, 3) + points(b.farm.levels, 4) + points(b.farm.levels, 2);
  assert.equal(power.buildings, whole(built));
  assert.equal(power.research, whole(points(balance.research.farming.levels, 2) + points(balance.research.roads.levels, 1)));
  assert.equal(power.troops, armyPower(balance, { inf1: 100 }) + armyPower(balance, { cav1: 10 }), 'the wounded do not count');
  // Heroes count by the level the hall lets them have; the rider has not joined yet.
  assert.equal(power.heroes, (2 + 1) * balance.power.heroPerLevel);
  assert.equal(power.vip, balance.vip.levels[3]!.power);
  assert.equal(power.total, power.buildings + power.research + power.troops + power.heroes + power.vip);
  assert.ok(cityPower(balance, city, away).total < power.total, 'VIP adds power');
});

test('a production building saved before the yard counts once', () => {
  const legacy = { ...createCity(balance, 0), plots: undefined, buildings: { castle: 1, farm: 3 } } as CityState;
  assert.equal(cityPower(balance, legacy).buildings, whole(points(balance.buildings.castle.levels, 1) + points(balance.buildings.farm.levels, 3)));
});

test('power keeps its numbers through the denomination: every level carries its own (Р-103)', () => {
  for (const [id, def] of Object.entries(balance.buildings)) {
    def.levels.forEach((level, i) => assert.ok(typeof level.power === 'number' && level.power >= 0, `${id} ${i + 1}`));
  }
  for (const [id, def] of Object.entries(balance.research)) {
    def.levels.forEach((level, i) => assert.ok(typeof level.power === 'number' && level.power >= 0, `${id} ${i + 1}`));
  }
});

test('a level of a building adds its own power, or its cost by the rate', () => {
  const balance = loadBalance();
  const row = balance.buildings.castle.levels[1]!;
  const cost = Object.values(row.cost).reduce((sum, value) => sum + (value ?? 0), 0);
  assert.equal(levelPower(balance, row), row.power ?? cost / balance.power.resourcesPerPoint);
  assert.equal(levelPower(balance, { cost: { food: 10 }, power: 7 }), 7);
});
