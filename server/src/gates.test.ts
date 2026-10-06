import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TroopBag } from '../../shared/src/balance/types.ts';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { FORT_SITES, isGateType } from '../../shared/src/forts.ts';
import { roadLength, tileDistance } from '../../shared/src/march.ts';
import type { Point } from '../../shared/src/march.ts';
import { GATE_SITES } from '../../shared/src/map/borders.ts';
import { CHUNK_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, tileObject } from '../../shared/src/map/tiles.ts';
import { zoneAt } from '../../shared/src/map/zones.ts';
import type { MarchView } from '../../shared/src/protocol.ts';
import { armyTravelMs } from '../../shared/src/hunt.ts';
import { clearSky } from './clearSky.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const SEED = 777;
/** A gate of the Midlands, and the ground straight before it and behind it. */
const GATE = GATE_SITES.find((g) => g.zone === 'midlands')!;
const OUT = GATE_SITES.filter((g) => g.zone === 'midlands');
const away = (distance: number): Point => {
  const dx = GATE.x - 499.5;
  const dy = GATE.y - 499.5;
  const length = Math.hypot(dx, dy);
  return { x: Math.round(GATE.x + (dx / length) * distance), y: Math.round(GATE.y + (dy / length) * distance) };
};
const OUTSIDE = away(40);
const INSIDE = away(-40);
const STRONG: TroopBag = { inf6: 800, arc6: 800, cav6: 800 };

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
  ours: number;
}

/**
 * Players 1..4 outside the gate, player 6 inside it. Players 1..3 are one alliance with a banner
 * before the gate; player 4 is in none.
 */
function world(): World {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: SEED, now: () => clock.now, battleSeed: () => 5 });
  for (let id = 1; id <= 4; id++) {
    store.createPlayerWithCity(id, `Игрок ${id}`, createCity(balance, clock.now), OUTSIDE.x + 2 * id, OUTSIDE.y, clock.now);
    equip(store, id, clock.now, { buildings: { castle: 25, embassy: 20, hospital: 10 }, troops: { inf6: 3000, arc6: 3000, cav6: 3000, inf1: 500 } });
  }
  store.createPlayerWithCity(6, 'Игрок 6', createCity(balance, clock.now), INSIDE.x, INSIDE.y, clock.now);
  equip(store, 6, clock.now, { buildings: { castle: 25 } });
  const ours = ok(game.alliance.create(1, 'Стражи', 'СТ', true)).view.alliance!.id;
  for (let id = 2; id <= 3; id++) ok(game.alliance.join(id, ours));
  const before = away(12);
  store.alliances.addFlag({ allianceId: ours, x: before.x, y: before.y, placedBy: 1, placedAt: clock.now, readyAt: clock.now });
  return { game, store, clock, ours };
}

function equip(store: Store, id: number, at: number, patch: Partial<CityState>): void {
  store.saveCity(id, { ...store.getCity(id)!.city, ...patch }, at);
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome as Extract<T, { ok: true }>;
}

const attackOf = (view: { marches: MarchView[] }): MarchView => view.marches.find((m) => m.kind === 'attack')!;
const passes = (march: { via?: Point[] }, gate: Point): boolean => (march.via ?? []).some((p) => p.x === gate.x && p.y === gate.y);

/** A resource node in the Midlands near the point. */
function nodeNear(at: Point): Point {
  for (let r = 1; r < 40; r++) {
    for (let y = at.y - r; y <= at.y + r; y++) {
      for (let x = at.x - r; x <= at.x + r; x++) {
        if ((x !== at.x || y !== at.y) && zoneAt(x, y) === 'midlands' && tileObject(tileAt(SEED, x, y)) === OBJECT.resource) return { x, y };
      }
    }
  }
  throw new Error('no node');
}

function to(w: World, time: number): void {
  w.clock.now = Math.max(w.clock.now, time);
  w.game.processDue();
}

test('the gates are places to take, of the ring they open', () => {
  assert.equal(zoneAt(OUTSIDE.x, OUTSIDE.y), 'outskirts');
  assert.equal(zoneAt(INSIDE.x, INSIDE.y), 'midlands');
  const gates = FORT_SITES.filter((site) => isGateType(site.type));
  assert.equal(gates.length, GATE_SITES.length);
  assert.deepEqual(
    gates.map((site) => site.type).sort(),
    GATE_SITES.map((g) => ({ midlands: 'outerGate', heart: 'innerGate', throne: 'throneGate' })[g.zone]).sort(),
  );
});

test('an army crosses the ridge through a gate: its road bends there, and the way takes as long as the road', () => {
  const w = world();
  const { game, store } = w;
  const march = attackOf(ok(game.sendAttack(4, INSIDE.x, INSIDE.y, { inf6: 100 })).view);
  assert.ok(passes(march, GATE), JSON.stringify(march.via));
  const from = { x: march.fromX, y: march.fromY };
  const road = roadLength(from, INSIDE, march.via);
  assert.ok(road > tileDistance(from.x, from.y, INSIDE.x, INSIDE.y));
  // The way takes as long as the road, not as the straight line.
  const city = game.getCity(4).city;
  assert.equal(march.arriveAt - march.departAt, armyTravelMs(balance, city, march.troops!, road, march.hero));
  assert.ok(armyTravelMs(balance, city, march.troops!, tileDistance(from.x, from.y, INSIDE.x, INSIDE.y), march.hero) < march.arriveAt - march.departAt);
  // The defender sees the road the army comes by, and so does the map.
  assert.deepEqual(game.getCity(6).incoming[0]!.via, march.via);
  const seen = game.mapMarches(1, INSIDE.x - 50, INSIDE.y - 50, INSIDE.x + 50, INSIDE.y + 50);
  assert.ok(seen.some((m) => m.kind === 'attack' && passes(m, GATE)));
  // The march stored keeps its road to the end.
  to(w, march.arriveAt);
  store.close();
});

test('an alliance takes a gate with a rally and shuts it: others go round by another gate, and with every gate shut, nowhere', () => {
  const w = world();
  const { game, store, clock } = w;
  const rally = ok(game.callRally(1, GATE.x, GATE.y, STRONG, undefined, 5)).view.marches.find((m) => m.kind === 'rally')!;
  assert.deepEqual([rally.targetName, rally.targetFort], ['Ворота Срединных земель', true]);
  for (const id of [2, 3]) ok(game.joinRally(id, rally.id, STRONG));
  to(w, rally.departAt);
  to(w, game.getCity(1).marches.find((m) => m.kind === 'rally')!.arriveAt);
  assert.equal(store.fortRecord(GATE.x, GATE.y)?.allianceId, w.ours, 'the gate is the alliance\'s');
  const shown = (game.mapState(Math.floor(GATE.x / CHUNK_SIZE), Math.floor(GATE.y / CHUNK_SIZE), 4).forts ?? []).find((f) => f.x === GATE.x && f.y === GATE.y)!;
  assert.deepEqual([shown.tag, shown.type], ['СТ', 'outerGate']);
  assert.equal(game.getCity(1).city.fortPct ?? 0, 0, 'a gate gives no production');

  // Shut to player 4: he is told so, and his army goes round by another gate.
  assert.deepEqual(game.getCity(4).shutGates, [{ x: GATE.x, y: GATE.y }]);
  assert.deepEqual(game.getCity(2).shutGates, []);
  const round = attackOf(ok(game.sendAttack(4, INSIDE.x, INSIDE.y, { inf6: 100 })).view);
  assert.ok(!passes(round, GATE), 'not through the shut gate');
  assert.ok((round.via ?? []).some((p) => OUT.some((g) => g.x === p.x && g.y === p.y)), 'through another gate');
  // A member of the holder passes his own gate.
  assert.ok(passes(attackOf(ok(game.sendAttack(2, INSIDE.x, INSIDE.y, { inf6: 100 })).view), GATE));

  // Every gate of the Midlands held: nobody else gets in, by any road; the gate itself can still be reached.
  for (const gate of OUT) store.saveFort(gate.x, gate.y, { allianceId: w.ours, takenAt: clock.now, guards: null });
  assert.deepEqual(game.sendAttack(4, INSIDE.x, INSIDE.y, { inf6: 100 }), { ok: false, reason: 'gates_shut' });
  const node = nodeNear(INSIDE);
  assert.deepEqual(game.sendGather(4, node.x, node.y), { ok: false, reason: 'gates_shut' }, 'nor a caravan');
  ok(game.sendGather(2, node.x, node.y));
  ok(game.sendAttack(3, INSIDE.x, INSIDE.y, { inf6: 100 }));
  store.close();
});

test('a march on its way when the gate shuts keeps its road; one that set out before the gates rides straight and arrives', () => {
  const w = world();
  const { game, store, clock } = w;
  const march = attackOf(ok(game.sendAttack(4, INSIDE.x, INSIDE.y, { inf6: 100 })).view);
  store.saveFort(GATE.x, GATE.y, { allianceId: w.ours, takenAt: clock.now, guards: null });
  const later = store.getMarch(march.id)!;
  assert.deepEqual([later.via, later.arriveAt], [march.via, march.arriveAt]);
  // A march of the old release crosses the ridge in a straight line, with no road stored.
  const old = store.insertMarch({
    playerId: 1, kind: 'reinforce', state: 'going', fromX: OUTSIDE.x + 2, fromY: OUTSIDE.y, toX: INSIDE.x, toY: INSIDE.y,
    resource: 'food', nodeLevel: 1, capacity: 0, amount: 0, troops: { inf1: 10 }, loot: null,
    departAt: clock.now, arriveAt: clock.now + 60_000, gatherUntil: null, returnAt: null, nextEventAt: clock.now + 60_000,
  });
  assert.equal(store.getMarch(old.id)!.via, undefined);
  const before = game.getCity(1).city.troops?.inf1 ?? 0;
  to(w, clock.now + 24 * 3_600_000);
  assert.equal(store.getMarch(old.id), null, 'it came home');
  assert.equal(game.getCity(1).city.troops?.inf1, before + 10, 'with every soldier: not an ally, it was turned away at the gate of the castle');
  store.close();
});
