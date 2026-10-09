import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { CHUNK_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, isBuildable, tileObject } from '../../shared/src/map/tiles.ts';
import { flagLimit, landTravelMs, roadLandShare, territoryOf } from '../../shared/src/territory.ts';
import { scoutRoute } from '../../shared/src/map/route.ts';
import { scoutTravelMs } from '../../shared/src/siege.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import type { Store } from './store/store.ts';
import type { NotifyEvent } from './notify/messages.ts';

const balance = loadBalance();
const SEED = 777;
const R = balance.territory.flagRadius;
const BUILD_MS = balance.territory.flagBuildSec * 1000;
const RICH = { food: 500_000, wood: 500_000, stone: 500_000, gold: 500_000 };

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
  at: (id: number) => { x: number; y: number };
}

/** Players 1..n with an embassy, rich enough for banners. */
function world(players = 3): World {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now });
  for (let id = 1; id <= players; id++) {
    game.ensurePlayer(id, `Игрок ${id}`);
    equip(store, clock, id, { buildings: { castle: 10, embassy: 1 }, resources: RICH });
  }
  return { game, store, clock, at: (id) => game.getCity(id).position };
}

function equip(store: Store, clock: { now: number }, id: number, patch: Partial<CityState>): void {
  const record = store.getCity(id)!;
  store.saveCity(id, { ...record.city, ...patch }, clock.now);
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome as Extract<T, { ok: true }>;
}

/** A free plain tile near (x, y), at least `min` tiles away on some axis. */
function freeNear(store: Store, x: number, y: number, min = 2): { x: number; y: number } {
  for (let d = min; d < 40; d++) {
    for (const [dx, dy] of [[d, 0], [0, d], [-d, 0], [0, -d], [d, d], [-d, -d]] as const) {
      const tx = x + dx;
      const ty = y + dy;
      if (tx < 0 || ty < 0 || tx >= 1000 || ty >= 1000) continue;
      if (isBuildable(tileAt(SEED, tx, ty)) && !store.isOccupied(tx, ty)) return { x: tx, y: ty };
    }
  }
  throw new Error('no free tile');
}

function allianceOf(game: Game, leader: number, members: number[]): number {
  const id = ok(game.alliance.create(leader, 'Знаменосцы', 'ЗН', true)).view.alliance!.id;
  for (const member of members) ok(game.alliance.join(member, id));
  return id;
}

test('a leader puts up a banner and pays for it; a member may not', () => {
  const { game, store, at } = world();
  allianceOf(game, 1, [2]);
  const spot = freeNear(store, at(1).x, at(1).y);
  const before = game.getCity(1).city.resources;

  assert.deepEqual(game.alliance.placeFlag(2, spot.x, spot.y), { ok: false, reason: 'no_rights' });
  assert.deepEqual(game.alliance.placeFlag(3, spot.x, spot.y), { ok: false, reason: 'not_in_alliance' });
  assert.deepEqual(game.alliance.placeFlag(1, 'x', spot.y), { ok: false, reason: 'bad_tile' });
  assert.deepEqual(game.alliance.placeFlag(1, 5000, spot.y), { ok: false, reason: 'bad_tile' });
  assert.deepEqual(game.alliance.placeFlag(1, at(2).x, at(2).y), { ok: false, reason: 'occupied' });

  const view = ok(game.alliance.placeFlag(1, spot.x, spot.y)).view;
  assert.equal(view.alliance!.flags.length, 1);
  assert.equal(view.alliance!.flags[0]!.readyAt, game.getCity(1).now + BUILD_MS);
  assert.equal(view.alliance!.flagLimit, flagLimit(balance, 2));
  const after = game.getCity(1).city.resources;
  assert.equal(Math.round(before.wood - after.wood), balance.territory.flagCost.wood);
  assert.equal(Math.round(before.stone - after.stone), balance.territory.flagCost.stone);
  assert.equal(store.isOccupied(spot.x, spot.y), true, 'no castle goes onto a banner');
  assert.deepEqual(game.alliance.placeFlag(1, spot.x, spot.y), { ok: false, reason: 'occupied' });

  ok(game.alliance.removeFlag(1, view.alliance!.flags[0]!.id));
  equip(store, { now: game.getCity(1).now }, 1, { resources: { food: 0, wood: 0, stone: 0, gold: 0 } });
  assert.deepEqual(game.alliance.placeFlag(1, spot.x, spot.y), { ok: false, reason: 'not_enough_resources' });
});

test('everybody sees banners on the map, also in the chunk next to them; the land is foreign to others', () => {
  const { game, store, clock, at } = world();
  allianceOf(game, 1, []);
  ok(game.alliance.create(2, 'Чужие', 'ЧЖ', true));
  const spot = freeNear(store, at(1).x, at(1).y);
  ok(game.alliance.placeFlag(1, spot.x, spot.y));

  const cx = Math.floor(spot.x / CHUNK_SIZE);
  const cy = Math.floor(spot.y / CHUNK_SIZE);
  const seen = game.mapState(cx, cy, 2).flags;
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.tag, 'ЗН');
  assert.equal(seen[0]!.ours, false);
  assert.equal(game.mapState(cx, cy, 1).flags[0]!.ours, true);
  // A chunk whose border is within the reach of the square gets the banner too.
  const lx = spot.x % CHUNK_SIZE;
  if (lx + R >= CHUNK_SIZE) assert.equal(game.mapState(cx + 1, cy, 2).flags.length, 1);
  if (lx - R < 0) assert.equal(game.mapState(cx - 1, cy, 2).flags.length, 1);

  // While it is being built the land is nobody's; then it is the first alliance's.
  const near = freeNear(store, spot.x, spot.y, 1);
  assert.deepEqual(game.alliance.placeFlag(2, near.x, near.y).ok, true, 'a banner being built paints nothing yet');
  ok(game.alliance.removeFlag(2, game.alliance.view(2).alliance!.flags[0]!.id));
  clock.now += BUILD_MS;
  assert.deepEqual(game.alliance.placeFlag(2, near.x, near.y), { ok: false, reason: 'foreign_land' });
});

test('banners grow the land piece by piece and no more than the limit', () => {
  const { game, store, at } = world();
  allianceOf(game, 1, []);
  const first = freeNear(store, at(1).x, at(1).y);
  ok(game.alliance.placeFlag(1, first.x, first.y));
  const far = freeNear(store, first.x, first.y, 2 * R + 2);
  // One member: one banner.
  assert.deepEqual(game.alliance.placeFlag(1, far.x, far.y), { ok: false, reason: 'too_many' });
  for (let id = 2; id <= 1 + balance.territory.membersPerFlag; id++) {
    game.ensurePlayer(id, `Игрок ${id}`);
    ok(game.alliance.join(id, game.alliance.view(1).alliance!.id));
  }
  assert.deepEqual(game.alliance.placeFlag(1, far.x, far.y), { ok: false, reason: 'too_far' });
  const close = freeNear(store, first.x, first.y, 2 * R);
  ok(game.alliance.placeFlag(1, close.x, close.y));
});

test('an officer pulls a banner down; a disbanded alliance loses its banners', () => {
  const { game, store, at } = world();
  const id = allianceOf(game, 1, [2]);
  const spot = freeNear(store, at(1).x, at(1).y);
  const flagId = ok(game.alliance.placeFlag(1, spot.x, spot.y)).view.alliance!.flags[0]!.id;
  assert.deepEqual(game.alliance.removeFlag(2, flagId), { ok: false, reason: 'no_rights' });
  assert.deepEqual(game.alliance.removeFlag(1, 'one'), { ok: false, reason: 'no_such_flag' });
  assert.deepEqual(game.alliance.removeFlag(1, flagId + 1), { ok: false, reason: 'no_such_flag' });
  assert.equal(ok(game.alliance.removeFlag(1, flagId)).view.alliance!.flags.length, 0);
  assert.equal(store.isOccupied(spot.x, spot.y), false);

  ok(game.alliance.placeFlag(1, spot.x, spot.y));
  ok(game.alliance.leave(2));
  ok(game.alliance.leave(1));
  assert.deepEqual(store.alliances.flagsOf(id), []);
  assert.equal(store.isOccupied(spot.x, spot.y), false);
});

test('a caravan over the land of its alliance goes faster, once the banner is built', () => {
  const { game, store, clock, at } = world(1);
  allianceOf(game, 1, []);
  const home = at(1);
  // The nearest resource node within the square of a banner put up right next to the castle.
  let node: { x: number; y: number } | null = null;
  for (let d = 2; d <= R && !node; d++) {
    for (const [dx, dy] of [[d, 0], [0, d], [-d, 0], [0, -d]] as const) {
      const tile = tileAt(SEED, home.x + dx, home.y + dy);
      if (tileObject(tile) === OBJECT.resource) {
        node = { x: home.x + dx, y: home.y + dy };
        break;
      }
    }
  }
  assert.ok(node, 'the world of this seed has a resource node right next to the castle');
  const spot = freeNear(store, home.x, home.y, 1);
  ok(game.alliance.placeFlag(1, spot.x, spot.y));

  const trip = (): number => {
    const march = ok(game.sendGather(1, node!.x, node!.y)).view.marches.at(-1)!;
    ok(game.recallMarch(1, march.id));
    clock.now += 3_600_000;
    game.processDue();
    return march.arriveAt - march.departAt;
  };
  const slow = trip();
  clock.now += BUILD_MS;
  const fast = trip();
  assert.ok(fast < slow, `${fast} < ${slow}`);
});

test('the target of a rally is told the time it really comes, its faster road over the callers\' land included', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const sent: { to: number; event: NotifyEvent }[] = [];
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, notify: (to, event) => sent.push({ to, event }) });
  for (const id of [1, 2]) {
    game.ensurePlayer(id, `Игрок ${id}`);
    const { shieldUntil: _u, shieldNewbie: _n, ...open } = store.getCity(id)!.city;
    store.saveCity(id, { ...open, buildings: { castle: 10, embassy: 3 }, resources: RICH, troops: { inf1: 100 } }, clock.now);
  }
  allianceOf(game, 1, []);
  const home = game.getCity(1).position;
  const target = game.getCity(2).position;
  const spot = freeNear(store, home.x, home.y, 1);
  ok(game.alliance.placeFlag(1, spot.x, spot.y));
  clock.now += BUILD_MS;
  const rally = ok(game.callRally(1, target.x, target.y, { inf1: 50 }, undefined, 10)).view.marches.find((m) => m.kind === 'rally')!;
  sent.length = 0;
  clock.now = rally.departAt;
  game.processDue();
  const out = game.getCity(1).marches.find((m) => m.kind === 'rally')!;
  assert.equal(out.state, 'going');
  const alarm = sent.find((s) => s.to === 2 && s.event.kind === 'incoming')?.event as Extract<NotifyEvent, { kind: 'incoming' }>;
  assert.equal(alarm.arriveAt, out.arriveAt);
  store.close();
});

test('a scout over the land of his alliance goes faster along his road round the mountains, not along the straight line', () => {
  const { game, store, clock, at } = world(1);
  const id = allianceOf(game, 1, []);
  const home = at(1);
  const spot = freeNear(store, home.x, home.y, 1);
  ok(game.alliance.placeFlag(1, spot.x, spot.y));
  clock.now += BUILD_MS;
  const to = { x: home.x + (home.x + 2 * R < 1000 ? 2 * R : -2 * R), y: home.y };
  const march = ok(game.sendExplore(1, to.x, to.y)).view.marches.at(-1)!;
  // The share is counted along the corners of the scout's road (Р-106), not between the march's ends.
  const route = scoutRoute(SEED, home.x, home.y, to.x, to.y);
  const stops: { x: number; y: number }[] = [];
  for (let i = 0; i + 1 < route.points.length; i += 2) stops.push({ x: route.points[i]!, y: route.points[i + 1]! });
  const land = territoryOf(balance, store.alliances.flagsOf(id), clock.now);
  const share = roadLandShare(land, id, stops[0]!, stops[stops.length - 1]!, stops.slice(1, -1));
  assert.ok(share > 0 && share < 1, `the road starts on own land and leaves it: ${share}`);
  const straight = scoutTravelMs(balance, game.getCity(1).city, route.length);
  assert.equal(march.arriveAt - march.departAt, landTravelMs(balance, straight, share));
  assert.ok(march.arriveAt - march.departAt < straight);
});
