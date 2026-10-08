import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CityState } from '../../shared/src/city.ts';
import { DAY_MS } from '../../shared/src/daily.ts';
import { eventOf } from '../../shared/src/events.ts';
import { packsWorth } from '../../shared/src/items.ts';
import { weekIndex } from '../../shared/src/weeks.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();
const RICH = { food: 1e6, wood: 1e6, stone: 1e6, gold: 1e6 };

/** The next Great Hunt from early October 2026. */
const HUNT = (() => {
  for (let w = weekIndex(Date.UTC(2026, 9, 5)); ; w++) if (eventOf(balance, w).kind === 'hunt') return eventOf(balance, w);
})();

function world(at: number) {
  const store = openStore(':memory:');
  const clock = { now: at };
  const told: { playerId: number; event: NotifyEvent }[] = [];
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now, notify: (playerId, event) => told.push({ playerId, event }) });
  return { store, clock, game, told };
}

function setCity(store: ReturnType<typeof openStore>, playerId: number, change: (city: CityState) => CityState, at: number): void {
  const record = store.getCity(playerId)!;
  store.saveCity(playerId, change(record.city), at);
}

/** The player destroyed camps worth `levels` and did something, so the city was saved. */
function hunted(w: ReturnType<typeof world>, playerId: number, levels: number): void {
  const { store, clock, game } = w;
  setCity(store, playerId, (city) => ({ ...city, monsterLevels: (city.monsterLevels ?? 0) + levels, buildQueue: null }), clock.now);
  assert.ok(game.upgrade(playerId, 'farm').ok);
}

test('the table of the event, the goals, and the places given out once when it ends', () => {
  const w = world(HUNT.startsAt - DAY_MS);
  const { store, clock, game, told } = w;
  for (const [id, name] of [[1, 'Охотник'], [2, 'Ловчий'], [3, 'Соня']] as const) {
    game.ensurePlayer(id, name);
    setCity(store, id, (city) => ({ ...city, resources: RICH, buildings: { ...city.buildings, castle: 4 }, monsterLevels: 50 }), clock.now);
  }
  // Before the event nothing counts.
  hunted(w, 1, 5);
  assert.deepEqual(game.eventTable(1).top, []);

  clock.now = HUNT.startsAt + 3600_000;
  // The first save in the event writes down where the counters stood: the camps before do not count.
  assert.ok(game.claimLogin(1).ok);
  assert.ok(game.claimLogin(2).ok);
  hunted(w, 1, 12);
  clock.now += 60_000;
  hunted(w, 2, 12);
  clock.now += 60_000;
  hunted(w, 2, 3);

  const table = game.eventTable(1);
  assert.equal(table.id, HUNT.id);
  assert.deepEqual(table.top, [
    { place: 1, name: 'Ловчий', tag: null, points: 1500 },
    { place: 2, name: 'Охотник', tag: null, points: 1200 },
  ]);
  assert.deepEqual(table.me, { place: 2, name: 'Охотник', tag: null, points: 1200 });
  assert.equal(game.eventTable(3).me, null, 'nothing done, no place');
  assert.ok(!JSON.stringify(table).includes('playerId'));

  // Goals.
  assert.deepEqual(game.takeEventGoal(3, 0), { ok: false, reason: 'not_enough_points' });
  // A goal taken by a member brings points to his alliance's treasury (Р-143).
  const allianceId = store.alliances.create({ name: 'Ловцы', nameKey: 'ловцы', tag: 'ЛВ', tagKey: 'лв', open: true, now: clock.now });
  store.alliances.addMember(allianceId, 1, 5, clock.now);
  const goal = game.takeEventGoal(1, 0);
  assert.ok(goal.ok);
  assert.equal(store.alliances.byId(allianceId)!.points, balance.alliance.points.eventGoals[0]);
  assert.deepEqual(store.alliances.pointsLog(allianceId).map((l) => [l.kind, l.name]), [['event', 'Охотник']]);
  assert.deepEqual(game.takeEventGoal(1, 0), { ok: false, reason: 'taken' });

  // The end: the places are given out at the moment it ended, however late the server looks,
  // as resource packs and items in the inventory.
  const food = (id: number) => packsWorth(balance, store.getCity(id)!.city.items ?? {}).food ?? 0;
  clock.now = HUNT.endsAt + 10 * 60_000;
  const [before1, before2] = [food(1), food(2)];
  game.processDue();
  const report = game.reports(2).find((r) => r.report.kind === 'event')!;
  assert.equal(report.at, HUNT.endsAt);
  assert.equal(report.report.kind === 'event' && report.report.place, 1);
  assert.ok(report.report.kind === 'event' && (packsWorth(balance, report.report.items ?? {}).food ?? 0) >= balance.daily.minPerHour * 24);
  assert.ok(food(2) - before2 >= balance.daily.minPerHour * 24);
  assert.equal(store.getCity(2)!.city.items?.speed_any_8h, balance.events.places[0]!.items?.speed_any_8h);
  assert.ok(food(1) > before1);
  assert.equal(game.reports(3).length, 0);
  assert.deepEqual(
    told.filter((m) => m.event.kind === 'event_place').map((m) => [m.playerId, m.event]),
    [
      [2, { kind: 'event_place', event: 'Великая охота', place: 1 }],
      [1, { kind: 'event_place', event: 'Великая охота', place: 2 }],
    ],
  );
  assert.equal(store.lastEndedEvent(), HUNT.id);

  // Done once; what is done after the end changes nothing.
  hunted(w, 1, 30);
  game.processDue();
  assert.equal(game.reports(2).filter((r) => r.report.kind === 'event').length, 1);
  assert.equal(game.eventTable(1).me?.points, 1200);
  // The goals stay to be taken after the end.
  assert.ok(game.takeEventGoal(2, 0).ok);
  store.close();
});

test('an account deleted leaves the table', () => {
  const w = world(HUNT.startsAt + 3600_000);
  const { store, game } = w;
  game.ensurePlayer(1, 'Ушедший');
  setCity(store, 1, (city) => ({ ...city, resources: RICH, buildings: { ...city.buildings, castle: 4 } }), w.clock.now);
  assert.ok(game.claimLogin(1).ok);
  hunted(w, 1, 4);
  assert.equal(store.eventTop(HUNT.id, 10).length, 1);
  store.deletePlayer(1);
  assert.equal(store.eventTop(HUNT.id, 10).length, 0);
  store.close();
});
