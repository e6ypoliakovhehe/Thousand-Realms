import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { cityPower } from '../../shared/src/power.ts';
import { armyPower } from '../../shared/src/troops.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();
const NOW = Date.UTC(2026, 9, 7, 12);

function world() {
  const store = openStore(':memory:');
  const clock = { now: NOW };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  const setTroops = (id: number, troops: CityState['troops']): void => {
    const record = store.getCity(id)!;
    store.saveCity(id, { ...record.city, troops }, clock.now);
  };
  return { store, clock, game, setTroops };
}

test('the strongest players and alliances, the viewer\'s own place, no account ids', () => {
  const { store, clock, game, setTroops } = world();
  for (const [id, name] of [[1, 'Слабый'], [2, 'Сильный'], [3, 'Средний'], [4, 'Пустой']] as const) game.ensurePlayer(id, name);
  setTroops(1, { inf1: 10 });
  setTroops(2, { inf1: 100, cav2: 20 });
  setTroops(3, { inf1: 50 });
  // An army on the road counts for its owner.
  const { x, y } = store.getCity(1)!;
  store.insertMarch({
    playerId: 1, kind: 'hunt', state: 'going', fromX: x, fromY: y, toX: x + 1, toY: y, resource: 'food', nodeLevel: 1,
    capacity: 0, amount: 0, troops: { inf1: 30 }, loot: null, departAt: NOW, arriveAt: NOW + 3600_000, gatherUntil: null,
    returnAt: null, nextEventAt: NOW + 3600_000,
  });
  const small = store.alliances.create({ name: 'Малые', nameKey: 'малые', tag: 'MAL', tagKey: 'mal', open: true, now: NOW });
  const big = store.alliances.create({ name: 'Большие', nameKey: 'большие', tag: 'BIG', tagKey: 'big', open: true, now: NOW });
  store.alliances.addMember(small, 1, 5, NOW);
  store.alliances.addMember(small, 3, 1, NOW);
  store.alliances.addMember(big, 2, 5, NOW);

  const view = game.rankings(1);
  assert.deepEqual(view.players.map((p) => p.name), ['Сильный', 'Средний', 'Слабый', 'Пустой']);
  assert.deepEqual(view.players.map((p) => p.rank), [1, 2, 3, 4]);
  assert.equal(view.players[2]!.power, armyPower(balance, { inf1: 40 }));
  assert.equal(view.players[0]!.tag, 'BIG');
  assert.equal(view.players[3]!.tag, null);
  assert.deepEqual(view.me, { rank: 3, power: armyPower(balance, { inf1: 40 }) });
  const expectSmall = armyPower(balance, { inf1: 40 }) + armyPower(balance, { inf1: 50 });
  const expectBig = armyPower(balance, { inf1: 100, cav2: 20 });
  assert.deepEqual(
    view.alliances.map((a) => [a.tag, a.members, a.power]),
    expectBig > expectSmall ? [['BIG', 1, expectBig], ['MAL', 2, expectSmall]] : [['MAL', 2, expectSmall], ['BIG', 1, expectBig]],
  );
  assert.equal(view.myAlliance?.power, expectSmall);
  assert.equal(game.rankings(4).myAlliance, null);
  assert.ok(!JSON.stringify(view).includes('playerId'), 'account ids stay on the server');

  // The lists are counted every few minutes, not on every look.
  setTroops(4, { cav4: 1000 });
  assert.equal(game.rankings(4).me?.rank, 4);
  clock.now += 5 * 60_000;
  assert.deepEqual(game.rankings(4).me?.rank, 1);
  store.close();
});

test('equal power goes to the higher castle, then to the older account', () => {
  const { store, game, setTroops } = world();
  for (const id of [5, 6, 7]) game.ensurePlayer(id, `П${id}`);
  for (const id of [5, 6, 7]) setTroops(id, { inf1: 10 });
  const record = store.getCity(7)!;
  store.saveCity(7, { ...record.city, buildings: { ...record.city.buildings, castle: 3 } }, NOW);
  assert.deepEqual(game.rankings(5).players.map((p) => p.name), ['П7', 'П5', 'П6']);
  store.close();
});

test('power in the rankings is everything the player has, as the HUD counts it', () => {
  const { store, clock, game, setTroops } = world();
  game.ensurePlayer(8, 'Строитель');
  game.ensurePlayer(9, 'Воин');
  setTroops(9, { inf1: 10 });
  const record = store.getCity(8)!;
  const built = { ...record.city, buildings: { ...record.city.buildings, castle: 8 }, research: { farming: 1 }, vipPoints: balance.vip.levels[1]!.points };
  store.saveCity(8, built, clock.now);
  const view = game.rankings(8);
  assert.equal(view.me?.power, cityPower(balance, built).total);
  assert.ok(view.me!.power > armyPower(balance, { inf1: 10 }));
  assert.equal(view.players[0]!.name, 'Строитель');
  store.close();
});

test('a count of the rankings parses only the cities saved since the last count (С-4)', () => {
  const { store, clock, game, setTroops } = world();
  for (const id of [1, 2, 3]) game.ensurePlayer(id, `П${id}`);
  setTroops(2, { inf1: 10 });
  const getCity = store.getCity.bind(store);
  const parsed: number[] = [];
  store.getCity = (id) => {
    parsed.push(id);
    return getCity(id);
  };
  // The count comes after the saves: a city saved in the very millisecond of a count is read again next time.
  clock.now += 1;
  assert.equal(game.rankings(1).players[0]!.name, 'П2');
  assert.deepEqual(parsed.sort(), [1, 2, 3], 'the first count reads every city');
  parsed.length = 0;
  // Five minutes later one city has grown: it is the only one read again, and the order follows it.
  clock.now += 5 * 60_000;
  store.saveCity(3, { ...getCity(3)!.city, troops: { inf1: 20 } }, clock.now);
  assert.deepEqual(game.rankings(1).players.map((p) => p.name), ['П3', 'П2', 'П1']);
  assert.deepEqual(parsed, [3]);
  parsed.length = 0;
  // A player who left is forgotten; a clock that stepped back reads everything again.
  store.deletePlayer(1);
  clock.now -= 60_000;
  assert.deepEqual(game.rankings(2).players.map((p) => p.name), ['П3', 'П2']);
  assert.deepEqual(parsed.sort(), [2, 3]);
  store.close();
});
