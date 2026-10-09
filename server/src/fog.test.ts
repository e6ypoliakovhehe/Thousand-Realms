import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { decodeFog, sees } from '../../shared/src/fog.ts';
import { CHUNK_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { areaRoute, areaSquare, isOpenGround, routePoint, scoutRoute } from '../../shared/src/map/route.ts';
import { revealRidden, scoutSight, scoutTravelMs } from '../../shared/src/siege.ts';
import { marchPosition } from '../../shared/src/march.ts';
import { OBJECT, TERRAIN, tileObject, tileTerrain } from '../../shared/src/map/tiles.ts';
import { createFogCache } from './fogCache.ts';
import { createGame } from './game.ts';
import { createLive } from './live/hub.ts';
import { watchStore } from './live/watch.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const SEED = 4242;
const T0 = 1_000_000;

/** Anna at X:50 Y:50, Boris far away at X:300 Y:60, Vera at X:60 Y:300. Nobody in an alliance, no shields. */
const HOMES: Record<number, { x: number; y: number }> = { 1: { x: 50, y: 50 }, 2: { x: 300, y: 60 }, 3: { x: 60, y: 300 } };

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
}

function world(): World {
  const store = openStore(':memory:');
  const clock = { now: T0 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now });
  const names = ['', 'Анна', 'Борис', 'Вера'];
  for (const [id, home] of Object.entries(HOMES)) {
    const city: CityState = { ...createCity(balance, T0), buildings: { castle: 6, embassy: 1 }, troops: { inf1: 100 } };
    store.createPlayerWithCity(Number(id), names[Number(id)]!, city, home.x, home.y, T0);
  }
  return { game, store, clock };
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome as Extract<T, { ok: true }>;
}

const fogOf = (w: World, id: number) => decodeFog(w.game.fog(id).cells);
const chunkOf = (x: number, y: number): [number, number] => [Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)];
const castlesSeen = (w: World, viewer: number, at: { x: number; y: number }) =>
  w.game.mapState(...chunkOf(at.x, at.y), viewer).castles.filter((c) => c.x === at.x && c.y === at.y);

/** A resource node close to the tile, for a caravan. */
function nodeNear(at: { x: number; y: number }): { x: number; y: number } {
  for (let r = 1; r < 20; r++) {
    for (let y = at.y - r; y <= at.y + r; y++) {
      for (let x = at.x - r; x <= at.x + r; x++) {
        if (x >= 0 && y >= 0 && tileObject(tileAt(SEED, x, y)) === OBJECT.resource) return { x, y };
      }
    }
  }
  throw new Error('no node');
}

/** Sends a scout of `id` into the fog and lets him come home. */
function explore(w: World, id: number, to: { x: number; y: number }): void {
  const view = ok(w.game.sendExplore(id, to.x, to.y)).view;
  const march = view.marches.find((m) => m.kind === 'scout')!;
  w.clock.now = march.arriveAt;
  w.game.processDue();
  w.clock.now = march.returnAt ?? march.arriveAt * 2;
  w.game.processDue();
}

test('a new player sees the land around his castle and nothing else', () => {
  const w = world();
  const fog = fogOf(w, 1);
  assert.ok(sees(fog, 50, 50));
  assert.ok(sees(fog, 50 + balance.fog.homeRadius - 3, 50));
  assert.ok(!sees(fog, 300, 60), 'the castle of another player far away is under the fog');
  assert.deepEqual(w.game.fog(1).cell, 5);
  assert.deepEqual(w.game.fog(1).side, 200);
  // The neighbour's castle is not on the map he is given; his own is.
  assert.equal(castlesSeen(w, 1, HOMES[2]!).length, 0);
  assert.equal(castlesSeen(w, 1, HOMES[1]!).length, 1);
  // Nor is the march of a stranger who rides in the fog at both ends.
  assert.equal(castlesSeen(w, 2, HOMES[2]!).length, 1);
});

test('nothing is sent into the fog but a scout; what he saw stays open', () => {
  const w = world();
  const node = nodeNear(HOMES[2]!);
  assert.deepEqual(w.game.sendAttack(1, HOMES[2]!.x, HOMES[2]!.y), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendScout(1, HOMES[2]!.x, HOMES[2]!.y), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendGather(1, node.x, node.y), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendHunt(1, node.x, node.y), { ok: false, reason: 'fogged' });
  // An empty tile in the fog is refused the same way as a castle: the answer tells nothing of what is there.
  assert.deepEqual(w.game.sendAttack(1, 200, 200), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendExplore(1, 1000, 5), { ok: false, reason: 'bad_tile' });
  assert.deepEqual(w.game.sendExplore(1, 1.5, 5), { ok: false, reason: 'bad_tile' });

  const view = ok(w.game.sendExplore(1, HOMES[2]!.x, HOMES[2]!.y)).view;
  const scout = view.marches.find((m) => m.kind === 'scout')!;
  assert.equal(scout.state, 'going');
  assert.deepEqual(w.game.sendExplore(1, 10, 10), { ok: false, reason: 'no_free_scout' }, 'one scout at a time, as for castles');
  // On the way he has seen his road, not yet the land around the place.
  const route = scoutRoute(SEED, HOMES[1]!.x, HOMES[1]!.y, HOMES[2]!.x, HOMES[2]!.y);
  const on = (k: number) => {
    const at = routePoint(route, k);
    return [Math.round(at.x), Math.round(at.y)] as const;
  };
  w.clock.now = scout.arriveAt - 1;
  w.game.processDue();
  assert.ok(sees(fogOf(w, 1), ...on(0.6)), 'on the road');
  assert.ok(!sees(fogOf(w, 1), HOMES[2]!.x + 10, HOMES[2]!.y));

  w.clock.now = scout.arriveAt;
  w.game.processDue();
  const fog = fogOf(w, 1);
  assert.ok(sees(fog, HOMES[2]!.x, HOMES[2]!.y), 'the tile he rode to');
  assert.ok(sees(fog, ...on(0.5)), 'his road');
  assert.ok(!sees(fog, on(0.5)[0], on(0.5)[1] + 60), 'not far off his road');
  assert.equal(castlesSeen(w, 1, HOMES[2]!).length, 1, 'the castle shows on the map now');
  // He looked at no castle: only the letter of his trip into the fog, and he turns home.
  assert.deepEqual(w.game.reports(1).map((r) => r.report.kind), ['explore']);
  assert.equal(w.game.getCity(1).marches[0]!.state, 'returning');
  w.clock.now = scout.arriveAt * 2;
  w.game.processDue();
  assert.equal(w.game.getCity(1).marches.length, 0);
  // What was seen stays seen, and the targets there can be reached.
  assert.ok(sees(fogOf(w, 1), HOMES[2]!.x, HOMES[2]!.y));
  assert.notEqual((w.game.sendGather(1, node.x, node.y) as { reason?: string }).reason, 'fogged');
  assert.notEqual((w.game.sendScout(1, HOMES[2]!.x, HOMES[2]!.y) as { reason?: string }).reason, 'fogged');
  // Boris has seen nothing of Anna for all that.
  assert.ok(!sees(fogOf(w, 2), HOMES[1]!.x, HOMES[1]!.y));
});

test('a scout sent at a castle opens the land on his way too', () => {
  const w = world();
  explore(w, 1, { x: 296, y: 60 });
  ok(w.game.sendScout(1, HOMES[2]!.x, HOMES[2]!.y));
  const scout = w.game.getCity(1).marches[0]!;
  assert.equal(w.game.getCity(1).city.scoutsSent, 1, 'the explorer counted; this scout counts only once he gets there');
  w.clock.now = scout.arriveAt;
  w.game.processDue();
  assert.equal(w.game.reports(1)[0]?.report.kind, 'scout');
  assert.equal(w.game.getCity(1).city.scoutsSent, 2);
  assert.ok(sees(fogOf(w, 1), HOMES[2]!.x + balance.fog.scoutRadius - 3, HOMES[2]!.y));
});

test('allies share what they see; who leaves takes his part with him', () => {
  const w = world();
  explore(w, 1, HOMES[2]!);
  const allianceId = ok(w.game.alliance.create(1, 'Стража', 'СТ', true)).view.alliance!.id;
  assert.ok(!sees(fogOf(w, 3), HOMES[2]!.x, HOMES[2]!.y));
  ok(w.game.alliance.join(3, allianceId));
  // Vera sees what Anna's scout saw and the land around Anna's castle; Anna sees around Vera's.
  assert.ok(sees(fogOf(w, 3), HOMES[2]!.x, HOMES[2]!.y));
  assert.ok(sees(fogOf(w, 3), HOMES[1]!.x, HOMES[1]!.y));
  assert.ok(sees(fogOf(w, 1), HOMES[3]!.x, HOMES[3]!.y));
  assert.equal(castlesSeen(w, 3, HOMES[2]!).length, 1);
  ok(w.game.alliance.leave(3));
  assert.ok(!sees(fogOf(w, 3), HOMES[2]!.x, HOMES[2]!.y));
  assert.ok(!sees(fogOf(w, 1), HOMES[3]!.x, HOMES[3]!.y));
});

test('marches of others show where one of their ends is seen', () => {
  const w = world();
  const node = nodeNear(HOMES[2]!);
  const caravan = ok(w.game.sendGather(2, node.x, node.y)).view.marches[0]!;
  assert.equal(w.game.mapMarches(1, 0, 0, 999, 999).length, 0, 'both ends in the fog');
  explore(w, 1, HOMES[2]!);
  // The caravan is loading at the node by now: called back, it is on the road again.
  ok(w.game.recallMarch(2, caravan.id));
  const seen = w.game.mapMarches(1, 0, 0, 999, 999);
  assert.equal(seen.length, 1);
  // Nothing of a march lies in the fog: an end out of sight would be sent where the road leaves the seen land.
  for (const m of seen) {
    assert.ok(sees(fogOf(w, 1), Math.round(m.fromX), Math.round(m.fromY)) && sees(fogOf(w, 1), Math.round(m.toX), Math.round(m.toY)));
  }
  assert.equal(w.game.mapMarches(3, 0, 0, 999, 999).length, 0, 'Vera has seen neither end');
});

test('a deleted account takes what its scouts saw with it', () => {
  const w = world();
  explore(w, 1, HOMES[2]!);
  assert.ok(w.store.fogRows([1]).length > 0);
  w.store.deletePlayer(1);
  assert.deepEqual(w.store.fogRows([1]), []);
});

test('the fog clears behind the scout as he rides, not only where he arrives', () => {
  const w = world();
  const to = { x: 450, y: 50 };
  const scout = ok(w.game.sendExplore(1, to.x, to.y)).view.marches[0]!;
  const route = scoutRoute(SEED, 50, 50, to.x, to.y);
  const along = (k: number) => {
    const at = routePoint(route, k);
    return [Math.round(at.x), Math.round(at.y)] as const;
  };
  w.clock.now = scout.departAt + (scout.arriveAt - scout.departAt) / 2;
  const half = fogOf(w, 1);
  assert.ok(sees(half, ...along(0.3)) && sees(half, ...along(0.45)), 'the road behind him');
  assert.ok(!sees(half, ...along(0.6)) && !sees(half, ...along(0.9)), 'not the road ahead');
  // What he has passed is open to the server's rules too: a march may go there already.
  assert.notDeepEqual(w.game.sendAttack(1, ...along(0.4)), { ok: false, reason: 'fogged' });
  assert.deepEqual(w.game.sendAttack(1, ...along(0.8)), { ok: false, reason: 'fogged' });
  // Nothing has been written down yet: the ride is counted from the clock.
  assert.deepEqual(w.store.fogRows([1]), []);
});

/** The first tile of the terrain, scanning the map's outskirts from (x0, y0). */
function terrainNear(terrain: number, x0: number, y0: number): { x: number; y: number } {
  for (let y = y0; y < y0 + 200; y++) for (let x = x0; x < x0 + 200; x++) if (tileTerrain(tileAt(SEED, x, y)) === terrain) return { x, y };
  throw new Error('no such terrain');
}

test('a scout sent to a mountain or to water stops beside it and looks', () => {
  for (const terrain of [TERRAIN.mountain, TERRAIN.water]) {
    const w = world();
    const to = terrainNear(terrain, 120, 120);
    assert.ok(!sees(fogOf(w, 1), to.x, to.y));
    const scout = ok(w.game.sendExplore(1, to.x, to.y)).view.marches[0]!;
    w.clock.now = scout.arriveAt;
    w.game.processDue();
    assert.ok(sees(fogOf(w, 1), to.x, to.y), `terrain ${terrain}`);
    assert.ok(sees(fogOf(w, 1), Math.min(999, to.x + balance.fog.scoutRadius - 3), to.y));
    assert.equal(w.game.getCity(1).marches[0]!.state, 'returning');
  }
});

test('a scout goes round mountains and water: his ride takes the road, and only open ground clears on the way', () => {
  const w = world();
  // From X:50 Y:50 a mountain range stands between him and X:45 Y:90: he rides round its east end,
  // longer than the line (once he took the long way round its west end, near three times as long).
  const to = { x: 45, y: 90 };
  const route = scoutRoute(SEED, 50, 50, to.x, to.y);
  assert.ok(route.reached && route.length > Math.hypot(5, 40) + 5 && route.length < 1.5 * Math.hypot(5, 40), `road ${route.length}`);
  const scout = ok(w.game.sendExplore(1, to.x, to.y)).view.marches[0]!;
  assert.equal(scout.arriveAt - scout.departAt, scoutTravelMs(balance, w.game.getCity(1).city, route.length));
  for (let k = 0; k <= 1; k += 0.05) {
    const at = routePoint(route, k);
    assert.ok(isOpenGround(SEED, Math.round(at.x), Math.round(at.y)), `on open ground at ${k}`);
  }
  w.clock.now = scout.arriveAt;
  w.game.processDue();
  assert.ok(sees(fogOf(w, 1), to.x, to.y));
});

test('a target no road leads to: the scout looks around from the nearest place he reached', () => {
  const w = world();
  // X:13 Y:0 is water at the top edge of the map, closed off by more water.
  const to = { x: 13, y: 0 };
  const route = scoutRoute(SEED, 50, 50, to.x, to.y);
  assert.equal(route.reached, false);
  const end = route.points.slice(-2) as [number, number];
  assert.ok(isOpenGround(SEED, ...end));
  const scout = ok(w.game.sendExplore(1, to.x, to.y)).view.marches[0]!;
  w.clock.now = scout.arriveAt;
  w.game.processDue();
  const fog = fogOf(w, 1);
  assert.ok(sees(fog, ...end) && sees(fog, Math.min(999, end[0] + balance.fog.scoutRadius - 3), end[1]), 'around the end of his road');
  assert.equal(w.game.getCity(1).marches[0]!.state, 'returning');
  // Home along the same road.
  const back = w.game.getCity(1).marches[0]!;
  assert.deepEqual(marchPosition(back, back.returnAt!, route), { x: 50, y: 50 });
});

test('a castle in a ring of mountains cannot be scouted: no road leads to it', () => {
  const w = world();
  // On this map X:598 Y:773 lies in a crater; X:593 Y:768 is just outside it.
  for (const [id, x, y] of [[4, 593, 768], [5, 598, 773]] as const) {
    w.store.createPlayerWithCity(id, `P${id}`, { ...createCity(balance, T0), buildings: { castle: 6 } }, x, y, T0);
  }
  assert.ok(sees(fogOf(w, 4), 598, 773), 'the crater is in sight of the castle beside it');
  assert.deepEqual(w.game.sendScout(4, 598, 773), { ok: false, reason: 'unreachable' });
  // Sent to look, he rides as near as he can and looks from there.
  const scout = ok(w.game.sendExplore(4, 598, 773)).view.marches[0]!;
  assert.ok(scout.arriveAt > scout.departAt);
});

test('what cleared behind a riding scout never closes again as he rides on', () => {
  const routes = [scoutRoute(SEED, 50, 50, 45, 90), scoutRoute(SEED, 50, 50, 300, 200)];
  for (const route of routes) {
    const march = { kind: 'scout' as const, state: 'going' as const, fromX: 50, fromY: 50, toX: route.points.at(-2)!, toY: route.points.at(-1)!, departAt: 0, arriveAt: 100_000, returnAt: null };
    let before = new Uint8Array(0);
    for (let t = 0; t <= 100_000; t += 250) {
      const fog = new Uint8Array(decodeFog('').length);
      revealRidden(fog, balance, march, t, route);
      for (let i = 0; i < before.length; i++) assert.equal(before[i]! & ~fog[i]!, 0, `cells closed again at ${t}`);
      before = fog;
    }
    // When he arrives, all he saw on the way stays open, and the land around the end opens too.
    const arrived = scoutSight(balance, { ...march, id: 1, playerId: 1, resource: 'food', nodeLevel: 0, capacity: 0, amount: 0, troops: null, loot: null, gatherUntil: null, nextEventAt: 0 }, route);
    for (let i = 0; i < before.length; i++) assert.equal(before[i]! & ~arrived[i]!, 0);
  }
});

test('a scout sent over an area combs the square around the tile, clearing it as he goes, and comes home', () => {
  const w = world();
  const { areaSide, areaLaneGap } = balance.fog;
  const target = { x: 200, y: 200 };
  const route = areaRoute(SEED, 50, 50, target.x, target.y, areaSide, areaLaneGap);
  const scout = ok(w.game.sendExplore(1, target.x, target.y, true)).view.marches[0]!;
  assert.equal(scout.arriveAt - scout.departAt, scoutTravelMs(balance, w.game.getCity(1).city, route.length));
  const square = areaSquare(target.x, target.y, areaSide);
  const share = (fog: ReturnType<typeof fogOf>) => {
    let seen = 0;
    let all = 0;
    for (let y = square.y0; y <= square.y1; y += 5) for (let x = square.x0; x <= square.x1; x += 5, all++) if (sees(fog, x, y)) seen++;
    return seen / all;
  };
  assert.equal(share(fogOf(w, 1)), 0);
  // Half way through the sweep, part of the square is open and stays open.
  w.clock.now = scout.departAt + ((scout.arriveAt - scout.departAt) * (route.sweep!.from + route.sweep!.to)) / 2 / route.length;
  const half = share(fogOf(w, 1));
  assert.ok(half > 0.2 && half < 0.8, `half way: ${half}`);
  // The last lane done, the whole square clears at once, before he is home.
  w.clock.now = scout.departAt + Math.ceil(((scout.arriveAt - scout.departAt) * route.sweep!.to) / route.length) + 1000;
  assert.equal(share(fogOf(w, 1)), 1, 'right after the sweep');
  // Home again: the whole square is open, and he is not on the road any more.
  w.clock.now = scout.arriveAt;
  w.game.processDue();
  assert.equal(share(fogOf(w, 1)), 1, 'the whole square, even behind water and mountains');
  assert.deepEqual(w.game.getCity(1).marches, []);
  // A letter says the square is done and how much of the map is open.
  const letter = w.game.reports(1)[0]!.report;
  assert.ok(letter.kind === 'explore');
  assert.deepEqual([letter.area, letter.outcome, letter.squareOpen, letter.square], [true, 'done', 1, square]);
  assert.equal(letter.squares, 100);
  assert.ok(letter.squaresOpen >= 1 && letter.mapOpen > 0.01 && letter.mapOpen < 0.05, `${letter.squaresOpen} ${letter.mapOpen}`);
  assert.deepEqual(w.game.sendExplore(1, 10, 10).ok, true, 'the scout is free again');
});

test('a scout called back keeps what he saw on the road so far', () => {
  const w = world();
  const scout = ok(w.game.sendExplore(1, 150, 50, true)).view.marches[0]!;
  w.clock.now = scout.departAt + (scout.arriveAt - scout.departAt) / 2;
  const before = fogOf(w, 1);
  ok(w.game.recallMarch(1, scout.id));
  const after = fogOf(w, 1);
  for (let i = 0; i < before.length; i++) assert.equal(before[i]! & ~after[i]!, 0);
  // The letter says he was called back and how much of the square he opened.
  const letter = w.game.reports(1)[0]!.report;
  assert.ok(letter.kind === 'explore' && letter.outcome === 'recalled' && letter.area);
  assert.ok(letter.squareOpen! > 0 && letter.squareOpen! < 1, `${letter.squareOpen}`);
  // Home again, no second letter.
  w.clock.now = w.game.getCity(1).marches[0]!.returnAt!;
  w.game.processDue();
  assert.equal(w.game.reports(1).filter((r) => r.report.kind === 'explore').length, 1);
});

test('a scout sent to a tile writes a letter when he gets there; every letter stays', () => {
  const w = world();
  // To a place no road leads to: the letter names where he looked from.
  const route = scoutRoute(SEED, 50, 50, 13, 0);
  let scout = ok(w.game.sendExplore(1, 13, 0)).view.marches[0]!;
  w.clock.now = scout.arriveAt;
  w.game.processDue();
  const letter = w.game.reports(1)[0]!.report;
  assert.ok(letter.kind === 'explore');
  assert.deepEqual([letter.area, letter.outcome, letter.x, letter.y, letter.near], [false, 'done', 13, 0, { x: route.points.at(-2), y: route.points.at(-1) }]);
  // Home: no letter for the way back.
  w.clock.now = w.game.getCity(1).marches[0]!.returnAt!;
  w.game.processDue();
  assert.equal(w.game.reports(1).length, 1);
  // Many trips: every letter stays until the player deletes it.
  for (let i = 0; i < 7; i++) {
    scout = ok(w.game.sendExplore(1, 60 + i * 5, 90)).view.marches[0]!;
    w.clock.now = scout.arriveAt;
    w.game.processDue();
    w.clock.now = w.game.getCity(1).marches[0]!.returnAt!;
    w.game.processDue();
  }
  const letters = w.game.reports(1).map((r) => r.report);
  assert.equal(letters.length, 8);
  assert.deepEqual(letters.map((r) => (r.kind === 'explore' ? r.x : -1)), [90, 85, 80, 75, 70, 65, 60, 13]);
  assert.ok(letters.every((r) => r.kind === 'explore' && !r.area && r.outcome === 'done'));
});

test('the scout camp sends more scouts at once, faster, and they see farther round the place (Р-137)', () => {
  const plain = world();
  const camp = world();
  const level = 15;
  const row = balance.buildings.scoutCamp.levels[level - 1]!;
  const record = camp.store.getCity(1)!;
  camp.store.saveCity(1, { ...record.city, buildings: { ...record.city.buildings, scoutCamp: level } }, T0);

  // Without a camp one scout at a time, as before; with it as many as its level says.
  ok(plain.game.sendExplore(1, HOMES[2]!.x, HOMES[2]!.y));
  assert.deepEqual(plain.game.sendExplore(1, 10, 10), { ok: false, reason: 'no_free_scout' });
  const first = ok(camp.game.sendExplore(1, HOMES[2]!.x, HOMES[2]!.y)).view.marches.find((m) => m.kind === 'scout')!;
  for (let i = 1; i < row.scouts!; i++) ok(camp.game.sendExplore(1, 10 + i, 10));
  assert.deepEqual(camp.game.sendExplore(1, 5, 5), { ok: false, reason: 'no_free_scout' });

  // He rides faster by the camp's share.
  const slow = plain.game.getCity(1).marches[0]!;
  const ride = (m: { arriveAt: number; departAt: number }) => m.arriveAt - m.departAt;
  assert.ok(Math.abs(ride(slow) / ride(first) - (1 + row.scoutSpeedPct! / 100)) < 0.01, `${ride(slow)} vs ${ride(first)}`);

  // And sees farther round the tile he rode to (the fog opens by cells of 5, so a little inside the edge).
  const edge = { x: HOMES[2]!.x, y: HOMES[2]!.y + balance.fog.scoutRadius + row.scoutSight! - 3 };
  for (const w of [plain, camp]) {
    w.clock.now = (w === plain ? slow : first).arriveAt;
    w.game.processDue();
  }
  assert.ok(sees(fogOf(camp, 1), edge.x, edge.y), 'the camp scout sees the far edge');
  assert.ok(!sees(fogOf(plain, 1), edge.x, edge.y), 'a plain scout does not');
});

test('the fog is kept between looks and counted anew when what it is made of changes (fogCache.ts)', () => {
  const raw = openStore(':memory:');
  let counted = 0;
  const fogRows = raw.fogRows.bind(raw);
  raw.fogRows = (ids) => {
    counted++;
    return fogRows(ids);
  };
  const clock = { now: T0 };
  const fogs = createFogCache();
  const live = createLive({ now: () => clock.now, membersOf: (id) => raw.alliances.members(id).map((m) => m.playerId), schedule: () => undefined });
  const store = watchStore(raw, live, balance, fogs);
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, fogCache: fogs });
  const rich = { food: 500_000, wood: 500_000, stone: 500_000, gold: 500_000 };
  for (const [id, home] of Object.entries(HOMES)) {
    const city: CityState = { ...createCity(balance, T0), buildings: { castle: 6, embassy: 1 }, troops: { inf1: 100 }, resources: rich };
    store.createPlayerWithCity(Number(id), `Игрок ${id}`, city, home.x, home.y, T0);
  }
  const w: World = { game, store, clock };
  fogOf(w, 1);
  fogOf(w, 1);
  assert.equal(counted, 1, 'the second look is served from what was kept');

  // A scout on his way opens the band behind him with the clock: the fog kept lives a little, then is counted again.
  const march = ok(game.sendExplore(1, HOMES[2]!.x, HOMES[2]!.y)).view.marches.find((m) => m.kind === 'scout')!;
  counted = 0;
  fogOf(w, 1);
  fogOf(w, 1);
  assert.equal(counted, 1, 'the march sent dropped the fog kept; the next look is kept again');
  clock.now += 2001;
  fogOf(w, 1);
  assert.equal(counted, 2, 'while the scout rides the fog ages out');
  clock.now = march.arriveAt;
  game.processDue();
  assert.ok(sees(fogOf(w, 1), HOMES[2]!.x, HOMES[2]!.y), 'what the scout saw is seen as soon as he arrives');

  // An ally's land is seen as soon as she joins; the castle moved opens the land where it stands now.
  const id = ok(game.alliance.create(1, 'Туман', 'ТМ', true)).view.alliance!.id;
  assert.equal(sees(fogOf(w, 1), HOMES[3]!.x, HOMES[3]!.y), false);
  ok(game.alliance.join(3, id));
  assert.equal(sees(fogOf(w, 1), HOMES[3]!.x, HOMES[3]!.y), true);
  assert.equal(sees(fogOf(w, 3), HOMES[1]!.x, HOMES[1]!.y), true, 'the new member sees the land of the alliance');
  store.moveCastle(3, HOMES[3]!.x + 60, HOMES[3]!.y);
  assert.equal(sees(fogOf(w, 1), HOMES[3]!.x + 60, HOMES[3]!.y), true);
  assert.ok(fogs.size() >= 1);
  raw.close();
});

test('the limit of marches on the map counts the ones in sight: what the fog hides does not push them out', () => {
  const w = world();
  const far = HOMES[2]!;
  const base = {
    playerId: 2, kind: 'hunt' as const, state: 'going' as const, resource: 'food' as const, nodeLevel: 1, capacity: 0, amount: 0,
    troops: { inf1: 1 }, loot: null, departAt: T0, arriveAt: T0 + 3_600_000, gatherUntil: null, returnAt: null, nextEventAt: T0 + 3_600_000,
  };
  // The oldest march of Boris ends next to Anna's castle; hundreds of younger ones ride under her fog.
  w.store.insertMarch({ ...base, fromX: far.x, fromY: far.y, toX: HOMES[1]!.x + 2, toY: HOMES[1]!.y });
  for (let i = 0; i < 250; i++) w.store.insertMarch({ ...base, fromX: far.x, fromY: far.y, toX: far.x + 1 + (i % 20), toY: far.y + 1 + Math.floor(i / 20) });
  const seen = w.game.mapMarches(1, 0, 0, 400, 100);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.toX, HOMES[1]!.x + 2);
});
