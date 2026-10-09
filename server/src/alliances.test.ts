import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allianceNameKey, cleanAllianceName, cleanAllianceTag, cleanText, helpCutMs } from '../../shared/src/alliance.ts';
import { advance } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import type { AllianceView } from '../../shared/src/protocol.ts';
import { createGame } from './game.ts';
import type { Game } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const NAMES = ['Анна', 'Борис', 'Вера', 'Глеб', 'Дина', 'Егор'];

interface World {
  game: Game;
  store: Store;
  clock: { now: number };
  sent: { to: number; event: NotifyEvent }[];
  at: (id: number) => { x: number; y: number };
}

/** Players 1..n, each with an embassy and no newcomer's shield. */
function world(players = 4): World {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const sent: { to: number; event: NotifyEvent }[] = [];
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now, notify: (to, event) => sent.push({ to, event }) });
  for (let id = 1; id <= players; id++) {
    game.ensurePlayer(id, NAMES[id - 1]!);
    equip(store, clock, id, { buildings: { castle: 4, embassy: 1, academy: 1 }, resources: { food: 50_000, wood: 50_000, stone: 0, gold: 0 } });
  }
  return { game, store, clock, sent, at: (id) => game.getCity(id).position };
}

function equip(store: Store, clock: { now: number }, id: number, patch: Partial<CityState>): void {
  const record = store.getCity(id)!;
  const { shieldUntil: _u, shieldNewbie: _n, ...open } = record.city;
  store.saveCity(id, { ...open, ...patch }, clock.now);
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome as Extract<T, { ok: true }>;
}

const roster = (view: AllianceView): string[] => view.alliance!.roster.map((m) => `${m.name}:${m.rank}`);

test('founding an alliance: an embassy, a free name and tag, and the founder is its leader', () => {
  const { game, store, clock } = world();
  const a = game.alliance;
  assert.deepEqual(a.view(1), { now: clock.now, alliance: null, applied: [], canFound: true });

  equip(store, clock, 4, { buildings: { castle: 2 } });
  assert.deepEqual(a.create(4, 'Без посольства', 'БП', true), { ok: false, reason: 'no_embassy' });
  assert.equal(a.view(4).canFound, false);
  assert.deepEqual(a.create(1, 'ab', 'ВК', true), { ok: false, reason: 'bad_name' });
  assert.deepEqual(a.create(1, 'Северные волки', 'слишком', true), { ok: false, reason: 'bad_tag' });
  assert.deepEqual(a.create(1, { name: 'x' }, 'ВК', true), { ok: false, reason: 'bad_name' });

  const founded = ok(a.create(1, '  Северные   волки ', 'вк', true)).view;
  assert.equal(founded.alliance!.name, 'Северные волки');
  assert.equal(founded.alliance!.tag, 'ВК');
  assert.equal(founded.alliance!.rank, 5);
  assert.equal(founded.alliance!.open, true);
  assert.equal(founded.alliance!.members, 1);
  assert.equal(founded.alliance!.maxMembers, balance.alliance.maxMembers);
  assert.equal(founded.alliance!.leaderName, 'Анна');
  assert.deepEqual(roster(founded), ['Анна:5']);
  assert.equal(founded.alliance!.roster[0]!.me, true);
  assert.deepEqual(game.getCity(1).alliance, { id: founded.alliance!.id, name: 'Северные волки', tag: 'ВК', rank: 5, toHelp: 0, waiting: 0, lastMessageId: 0, centerLevel: 0 });
  assert.equal(game.getCity(2).alliance, null);

  assert.deepEqual(a.create(1, 'Вторые', 'ВТ', true), { ok: false, reason: 'in_alliance' });
  assert.deepEqual(a.create(2, 'северные ВОЛКИ', 'СВ', true), { ok: false, reason: 'name_taken' });
  assert.deepEqual(a.create(2, 'Южные волки', 'Вк', true), { ok: false, reason: 'tag_taken' });
  assert.equal(ok(a.create(2, 'Южные волки', 'ЮВ', false)).view.alliance!.open, false);

  // The list: everybody sees it, the search is plain text.
  const all = a.list(3, '');
  assert.deepEqual(all.map((x) => `${x.tag}:${x.members}:${x.open}:${x.leaderName}`), ['ВК:1:true:Анна', 'ЮВ:1:false:Борис']);
  assert.deepEqual(a.list(3, 'южн').map((x) => x.tag), ['ЮВ']);
  assert.deepEqual(a.list(3, 'вк').map((x) => x.tag), ['ВК']);
  assert.deepEqual(a.list(3, '%'), []);
  assert.deepEqual(a.list(3, '_').length, 0);
  assert.equal(a.list(3, 42).length, 2, 'a query that is not text is no query');
  assert.ok(!JSON.stringify([all, founded]).includes('playerId'));
  store.close();
});

test('joining: an open alliance at once, a closed one through a request an officer answers', () => {
  const { game, store, at } = world(6);
  const a = game.alliance;
  const open = ok(a.create(1, 'Открытые', 'ОТ', true)).view.alliance!.id;
  const closed = ok(a.create(2, 'Закрытые', 'ЗК', false)).view.alliance!.id;

  assert.deepEqual(a.join(3, 999), { ok: false, reason: 'no_alliance' });
  for (const bad of ['1', null, undefined, 1.5, -1, {}, Number.NaN]) assert.deepEqual(a.join(3, bad), { ok: false, reason: 'no_alliance' }, String(bad));
  assert.deepEqual(roster(ok(a.join(3, open)).view), ['Анна:5', 'Вера:1']);
  assert.deepEqual(a.join(3, closed), { ok: false, reason: 'in_alliance' });

  // A request: the applicant is not a member yet, and sees where he has applied.
  const applied = ok(a.join(4, closed)).view;
  assert.equal(applied.alliance, null);
  assert.deepEqual(applied.applied, [closed]);
  assert.deepEqual(a.join(4, closed), { ok: false, reason: 'already_applied' });
  assert.equal(game.getCity(4).alliance, null);
  ok(a.join(5, closed));

  // The leader sees the requests; a plain member would not.
  const waiting = a.view(2).alliance!.requests;
  assert.deepEqual(waiting.map((r) => r.name), ['Глеб', 'Дина']);
  assert.deepEqual({ x: waiting[0]!.x, y: waiting[0]!.y }, at(4));
  assert.deepEqual(a.view(3).alliance!.requests, []);

  // Only those with the right may answer, and only a real request.
  assert.deepEqual(a.accept(3, at(4).x, at(4).y), { ok: false, reason: 'no_rights' });
  assert.deepEqual(a.accept(1, at(4).x, at(4).y), { ok: false, reason: 'no_request' }, 'another alliance');
  assert.deepEqual(a.accept(2, at(6).x, at(6).y), { ok: false, reason: 'no_request' });
  assert.deepEqual(a.accept(2, '5', 5), { ok: false, reason: 'no_request' });
  assert.deepEqual(roster(ok(a.accept(2, at(4).x, at(4).y)).view), ['Борис:5', 'Глеб:1']);
  assert.deepEqual(a.view(4).applied, []);
  assert.equal(game.getCity(4).alliance!.tag, 'ЗК');
  assert.deepEqual(ok(a.decline(2, at(5).x, at(5).y)).view.alliance!.requests, []);
  assert.deepEqual(a.view(5).applied, []);

  // An applicant who found another alliance meanwhile is waited for no more.
  ok(a.join(5, closed));
  ok(a.join(5, open));
  assert.deepEqual(a.view(2).alliance!.requests, []);
  assert.deepEqual(a.accept(2, at(5).x, at(5).y), { ok: false, reason: 'no_request' });
  // A request can be taken back.
  ok(a.join(6, closed));
  assert.deepEqual(ok(a.withdraw(6, closed)).view.applied, []);
  assert.deepEqual(a.withdraw(6, closed), { ok: false, reason: 'no_request' });
  store.close();
});

test('an alliance holds no more than its limit, however the players come', () => {
  const small = { ...balance, alliance: { ...balance.alliance, maxMembers: 2 } };
  const store = clearSky(openStore(':memory:'));
  const game = createGame({ store, balance: small, worldSeed: 777, now: () => 1_000_000 });
  for (let id = 1; id <= 4; id++) {
    game.ensurePlayer(id, NAMES[id - 1]!);
    store.saveCity(id, { ...store.getCity(id)!.city, buildings: { castle: 4, embassy: 1 } }, 1_000_000);
  }
  const a = game.alliance;
  const id = ok(a.create(1, 'Двое', 'ДВ', false)).view.alliance!.id;
  ok(a.join(2, id));
  ok(a.join(3, id));
  const p2 = game.getCity(2).position;
  const p3 = game.getCity(3).position;
  ok(a.accept(1, p2.x, p2.y));
  assert.deepEqual(a.accept(1, p3.x, p3.y), { ok: false, reason: 'full' });
  assert.deepEqual(a.join(4, id), { ok: false, reason: 'full' });
  ok(a.settings(1, true, undefined));
  assert.deepEqual(a.join(4, id), { ok: false, reason: 'full' });
  assert.equal(a.list(4, '')[0]!.maxMembers, 2);
  store.close();
});

test('ranks: the leader appoints, removes and hands over; nobody removes his equal', () => {
  const { game, store, at } = world(5);
  const a = game.alliance;
  const id = ok(a.create(1, 'Дружина', 'ДР', true)).view.alliance!.id;
  for (const p of [2, 3, 4]) ok(a.join(p, id));
  const pos = (p: number): [number, number] => [at(p).x, at(p).y];

  assert.deepEqual(a.setRank(2, ...pos(3), 4), { ok: false, reason: 'no_rights' });
  assert.deepEqual(a.setRank(1, ...pos(2), 5), { ok: false, reason: 'bad_rank' });
  assert.deepEqual(a.setRank(1, ...pos(2), 'king'), { ok: false, reason: 'bad_rank' });
  assert.deepEqual(a.setRank(1, ...pos(5), 4), { ok: false, reason: 'no_member' }, 'not in this alliance');
  assert.deepEqual(a.setRank(1, ...pos(1), 1), { ok: false, reason: 'no_member' }, 'not oneself');
  assert.deepEqual(roster(ok(a.setRank(1, ...pos(2), 4)).view), ['Анна:5', 'Борис:4', 'Вера:1', 'Глеб:1']);
  ok(a.setRank(1, ...pos(3), 4));

  // An officer removes a member, not another officer and not the leader; a member removes nobody.
  assert.deepEqual(a.kick(2, ...pos(3)), { ok: false, reason: 'no_rights' });
  assert.deepEqual(a.kick(2, ...pos(1)), { ok: false, reason: 'no_rights' });
  assert.deepEqual(a.kick(4, ...pos(3)), { ok: false, reason: 'no_rights' });
  assert.deepEqual(a.kick(5, ...pos(4)), { ok: false, reason: 'not_in_alliance' });
  assert.deepEqual(roster(ok(a.kick(2, ...pos(4))).view), ['Анна:5', 'Борис:4', 'Вера:4']);
  assert.equal(game.getCity(4).alliance, null);
  assert.deepEqual(a.kick(2, ...pos(4)), { ok: false, reason: 'no_member' });

  // Officers write the notice and open or close the doors; a member does not.
  ok(a.setRank(1, ...pos(3), 1));
  assert.deepEqual(a.settings(3, false, 'моё'), { ok: false, reason: 'no_rights' });
  const set = ok(a.settings(2, false, '  Сбор   в 20:00\n<b>жирно</b>  ')).view.alliance!;
  assert.equal(set.open, false);
  assert.equal(set.notice, 'Сбор в 20:00 <b>жирно</b>', 'kept as text, the screen shows it as text');
  assert.equal(ok(a.settings(2, undefined, undefined)).view.alliance!.notice, set.notice);
  assert.deepEqual(a.settings(2, 'yes', 'x'), { ok: false, reason: 'bad_text' });
  assert.deepEqual(a.settings(2, true, 5), { ok: false, reason: 'bad_text' });
  assert.equal(ok(a.settings(2, true, 'я'.repeat(500))).view.alliance!.notice.length, 300);

  // The leader cannot walk away from his people; he hands the alliance over first.
  assert.deepEqual(a.leave(1), { ok: false, reason: 'leader_must_transfer' });
  assert.deepEqual(a.transfer(2, ...pos(3)), { ok: false, reason: 'no_rights' });
  assert.deepEqual(roster(ok(a.transfer(1, ...pos(3))).view), ['Вера:5', 'Анна:4', 'Борис:4']);
  assert.equal(a.list(5, '')[0]!.leaderName, 'Вера');
  assert.equal(ok(a.leave(1)).view.alliance, null);
  assert.equal(ok(a.leave(2)).view.alliance, null);
  assert.deepEqual(a.leave(2), { ok: false, reason: 'not_in_alliance' });
  // The last one out closes the door: the alliance is gone, its name is free again.
  assert.equal(ok(a.leave(3)).view.alliance, null);
  assert.deepEqual(a.list(5, ''), []);
  assert.equal(store.alliances.total(), 0);
  assert.equal(ok(a.create(5, 'Дружина', 'ДР', true)).view.alliance!.members, 1);
  store.close();
});

test('ranks R1–R5: an officer moves ranks below his own, removes those below, and makes no officers (Р-143)', () => {
  const { game, at } = world(5);
  const a = game.alliance;
  const id = ok(a.create(1, 'Пятеро', 'ПЯ', true)).view.alliance!.id;
  for (const p of [2, 3, 4, 5]) ok(a.join(p, id));
  const pos = (p: number): [number, number] => [at(p).x, at(p).y];
  assert.deepEqual(roster(a.view(1)), ['Анна:5', 'Борис:1', 'Вера:1', 'Глеб:1', 'Дина:1']);
  ok(a.setRank(1, ...pos(2), 4));
  ok(a.setRank(2, ...pos(3), 3));
  ok(a.setRank(2, ...pos(4), 2));
  assert.deepEqual(roster(a.view(1)), ['Анна:5', 'Борис:4', 'Вера:3', 'Глеб:2', 'Дина:1'], 'from R5 down');
  assert.deepEqual(a.setRank(2, ...pos(3), 4), { ok: false, reason: 'no_rights' }, 'an officer makes no officers');
  assert.deepEqual(a.setRank(3, ...pos(5), 2), { ok: false, reason: 'no_rights' }, 'R3 moves nobody');
  assert.deepEqual(a.setRank(1, ...pos(2), 5), { ok: false, reason: 'bad_rank' }, 'R5 only by handing over');
  for (const bad of [0, 6, 2.5, '3', null]) assert.deepEqual(a.setRank(1, ...pos(3), bad), { ok: false, reason: 'bad_rank' }, String(bad));
  assert.deepEqual(a.kick(3, ...pos(5)), { ok: false, reason: 'no_rights' }, 'R3 removes nobody');
  // R4 accepts newcomers and puts up banners like the leader: it manages.
  assert.equal(a.view(2).alliance!.rank, 4);
  ok(a.kick(2, ...pos(3)));
  ok(a.transfer(1, ...pos(2)));
  assert.deepEqual(roster(a.view(1)), ['Борис:5', 'Анна:4', 'Глеб:2', 'Дина:1'], 'the old leader steps down to R4');
});

test('alliance points: the treasury fills, the leader gives, each spends his own in the shop (Р-143)', () => {
  const { game, store, clock, at } = world(4);
  const a = game.alliance;
  const id = ok(a.create(1, 'Казна', 'КЗ', true)).view.alliance!.id;
  for (const p of [2, 3]) ok(a.join(p, id));
  const pos = (p: number): [number, number] => [at(p).x, at(p).y];
  a.earnPoints(id, 'boss', 500, 1);
  a.earnPoints(id, 'event', 0, 2);
  const view = a.view(2).alliance!;
  assert.equal(view.points, 500);
  assert.deepEqual(view.pointsLog.map((l) => [l.kind, l.name, l.amount]), [['boss', 'Анна', 500]], 'nothing is written for nothing');
  assert.deepEqual(store.anticheat.transfersSince(0), [], 'what the leader himself brings is no transfer');
  // What a member brings to the treasury is written down as a transfer to the leader (Р-153).
  a.earnPoints(id, 'event', 40, 3);
  assert.deepEqual(store.anticheat.transfersSince(0).map((t) => [t.kind, t.fromId, t.toId, t.amount]), [['earn', 3, 1, 40]]);
  assert.deepEqual(a.view(2).alliance!.pointsLog[0], { ...a.view(2).alliance!.pointsLog[0]!, kind: 'event', name: 'Вера', amount: 40 });
  clock.now += 3_600_000;
  const stale = store.getCity(1)!.city;
  ok(a.givePoints(1, ...pos(1), 40));
  assert.deepEqual(store.anticheat.transfersSince(0).map((t) => [t.kind, t.fromId, t.toId, t.amount]).sort(), [['earn', 3, 1, 40], ['points', 1, 1, 40]], 'a gift to himself is written down too');
  assert.equal(game.getCity(1).city.allyPoints, 40);
  assert.equal(stale.resourcesAt, clock.now - 3_600_000);
  assert.equal(store.getCity(1)!.city.resourcesAt, advance(stale, balance, clock.now).resourcesAt, 'the gift saves the city brought up to date');

  // Only the leader gives, whole numbers, no more than the treasury holds, to members only.
  assert.deepEqual(a.givePoints(2, ...pos(3), 10), { ok: false, reason: 'no_rights' });
  for (const bad of [0, -5, 1.5, '10', null, 1e12]) assert.deepEqual(a.givePoints(1, ...pos(2), bad), { ok: false, reason: 'bad_amount' }, String(bad));
  assert.deepEqual(a.givePoints(1, ...pos(2), 501), { ok: false, reason: 'not_enough_points' });
  assert.deepEqual(a.givePoints(1, ...pos(4), 10), { ok: false, reason: 'no_member' });
  assert.equal(ok(a.givePoints(1, ...pos(2), 300)).view.alliance!.points, 200);
  assert.equal(game.getCity(2).city.allyPoints, 300);
  assert.deepEqual(a.givePointsAll(1, 100), { ok: false, reason: 'not_enough_points' }, 'three members, 300 > 200');
  const all = ok(a.givePointsAll(1, 60)).view.alliance!;
  assert.equal(all.points, 20);
  assert.deepEqual(all.pointsLog.slice(0, 2).map((l) => [l.kind, l.name, l.amount]), [['gift', '', 60], ['gift', 'Борис', 300]]);
  assert.deepEqual([1, 2, 3].map((p) => game.getCity(p).city.allyPoints), [100, 360, 60]);
  assert.equal(store.anticheat.transfersSince(0).filter((t) => t.kind === 'points').length, 5, 'every gift is written down');

  // The shop: own points, a daily limit, the items in the inventory; outside an alliance it is shut.
  const lot = balance.alliance.shop.find((l) => l.item === 'speed_any_1h')!;
  const before = game.getCity(2).city.items?.speed_any_1h ?? 0;
  const bought = ok(game.buyAllianceItem(2, lot.item, undefined));
  assert.equal(bought.view.city.allyPoints, 360 - lot.price);
  assert.equal(bought.view.city.items?.speed_any_1h, before + 1);
  assert.deepEqual([bought.items, bought.reward], [{ speed_any_1h: 1 }, {}]);
  for (let i = 1; i < lot.daily!; i++) ok(game.buyAllianceItem(2, lot.item, 1));
  assert.deepEqual(game.buyAllianceItem(2, lot.item, 1), { ok: false, reason: 'limit' });
  assert.deepEqual(game.buyAllianceItem(2, 'crystals_10000', 1), { ok: false, reason: 'no_lot' }, 'no crystals for points');
  assert.deepEqual(game.buyAllianceItem(3, 'shield_attack_24h', 1), { ok: false, reason: 'not_enough_points' });
  assert.deepEqual(game.buyAllianceItem(4, 'speed_any_5m', 1), { ok: false, reason: 'not_in_alliance' });
  // A resource lot: hours of the buyer's own production, straight into the city (Р-153).
  const foodBefore = game.getCity(2).city.resources.food;
  const food = ok(game.buyAllianceItem(2, 'food_2h', 1));
  assert.ok((food.reward.food ?? 0) > 0);
  assert.deepEqual(food.items, {});
  assert.equal(food.view.city.resources.food, foodBefore + food.reward.food!);
  // A new day: the limit is whole again.
  clock.now += 86_400_000;
  a.earnPoints(id, 'fort', 100, 1);
  ok(a.givePoints(1, ...pos(2), 100));
  ok(game.buyAllianceItem(2, lot.item, undefined));
  // Points stay with the player who leaves.
  ok(a.leave(3));
  assert.equal(game.getCity(3).city.allyPoints, 60);
});

test('allies cannot attack or scout each other, wear one colour on the map, and an army on the road turns back', () => {
  const { game, store, clock, at } = world(3);
  const a = game.alliance;
  for (const p of [1, 2, 3]) equip(store, clock, p, { buildings: { castle: 4, embassy: 1 }, troops: { inf1: 3 } });
  const target = at(2);

  // Before the alliance: the army and the scout leave.
  const attack = ok(game.sendAttack(1, target.x, target.y, { inf1: 1 }));
  const scout = ok(game.sendScout(1, target.x, target.y));
  clock.now += 1000;
  const id = ok(a.create(1, 'Союз', 'СЗ', true)).view.alliance!.id;
  ok(a.join(2, id));

  assert.deepEqual(game.sendAttack(1, target.x, target.y, { inf1: 1 }), { ok: false, reason: 'ally' });
  assert.deepEqual(game.sendScout(1, target.x, target.y), { ok: false, reason: 'ally' });
  assert.deepEqual(game.sendAttack(2, at(1).x, at(1).y, { inf1: 1 }), { ok: false, reason: 'ally' });
  // An outsider is attacked as before.
  const outsider = ok(game.sendAttack(3, target.x, target.y, { inf1: 1 }));

  const castles = (viewer: number, of: number) =>
    game.mapState(Math.floor(at(of).x / 25), Math.floor(at(of).y / 25), viewer).castles.find((c) => c.x === at(of).x && c.y === at(of).y)!;
  assert.deepEqual([castles(1, 2).tag, castles(1, 2).ally, castles(1, 2).mine], ['СЗ', true, false]);
  assert.deepEqual([castles(1, 1).tag, castles(1, 1).ally, castles(1, 1).mine], ['СЗ', false, true]);
  assert.deepEqual([castles(3, 2).tag, castles(3, 2).ally], ['СЗ', false]);
  assert.deepEqual([castles(1, 3).tag, castles(1, 3).ally], [null, false]);
  assert.equal(castles(3, 1).banner, castles(3, 2).banner, 'one colour for the alliance');

  // The marches that left before the alliance arrive at an ally: no battle, no look, nothing taken.
  const before = store.getCity(2)!.city;
  clock.now = Math.max(
    attack.view.marches.find((m) => m.kind === 'attack')!.arriveAt,
    scout.view.marches.find((m) => m.kind === 'scout')!.arriveAt,
    outsider.view.marches.find((m) => m.kind === 'attack')!.arriveAt,
  );
  game.processDue();
  const reports = game.reports(1).map((r) => r.report);
  const fight = reports.find((r) => r.kind === 'attack')!;
  const look = reports.find((r) => r.kind === 'scout')!;
  assert.ok(fight.kind === 'attack' && look.kind === 'scout');
  assert.equal(fight.outcome, 'allied');
  assert.equal(fight.battle, null);
  assert.equal(look.outcome, 'allied');
  assert.equal(look.resources, null);
  // Only the outsider's attack is in the defender's reports: the ally's army and scout did nothing.
  assert.deepEqual(game.reports(2).map((r) => r.report.kind), ['defense']);
  assert.ok(before.troops);
  const ally = store.marchesOf(1).find((m) => m.kind === 'attack');
  if (ally) assert.deepEqual(ally.troops, { inf1: 1 }, 'the army walks home whole');
  else assert.equal(store.getCity(1)!.city.troops!.inf1, 30, 'the army is home whole');

  // Out of the alliance, the neighbour is a target again.
  ok(a.leave(2));
  clock.now += 24 * 3_600_000;
  assert.equal(game.sendScout(1, target.x, target.y).ok, true);
  store.close();
});

test('help of the alliance: asked once, given once by each ally, the timer moves exactly, the end is told once', () => {
  const { game, store, clock, sent } = world(4);
  const a = game.alliance;
  equip(store, clock, 1, {
    buildings: { castle: 4, embassy: 1, academy: 1, wall: 4, warehouse: 4 },
    resources: { food: 500_000, wood: 500_000, stone: 500_000, gold: 0 },
  });
  const id = ok(a.create(1, 'Помощники', 'ПМ', true)).view.alliance!.id;
  ok(a.join(2, id));
  ok(a.join(3, id));

  assert.deepEqual(a.askHelp(4, 'build'), { ok: false, reason: 'not_in_alliance' });
  assert.deepEqual(a.askHelp(1, 'build'), { ok: false, reason: 'no_order' });
  assert.deepEqual(a.askHelp(1, 'training'), { ok: false, reason: 'no_order' });
  ok(game.upgrade(1, 'castle'));
  const order = game.getCity(1).city.buildQueue!;
  const asked = ok(a.askHelp(1, 'build')).view.alliance!.helps;
  assert.deepEqual(a.askHelp(1, 'build'), { ok: false, reason: 'already_asked' });
  const max = balance.alliance.helpBase + balance.alliance.helpPerEmbassyLevel;
  assert.equal(asked.length, 1);
  assert.deepEqual(
    { ...asked[0], id: 0 },
    { id: 0, ownerName: 'Анна', kind: 'build', what: balance.buildings.castle.name, level: order.toLevel, count: 0, max, finishAt: order.finishAt, mine: true, helped: false },
  );
  assert.deepEqual(game.getCity(1).city.buildQueue!.help, { count: 0, max });
  const helpId = asked[0]!.id;

  assert.deepEqual(a.help(1, helpId), { ok: false, reason: 'own_help' });
  assert.deepEqual(a.help(4, helpId), { ok: false, reason: 'not_in_alliance' });
  for (const bad of [999, '1', null, -1, 1.5]) assert.deepEqual(a.help(2, bad), { ok: false, reason: 'no_such_help' }, String(bad));

  clock.now += 5000;
  const cut = helpCutMs(balance, order);
  const helped = ok(a.help(2, helpId)).view.alliance!.helps[0]!;
  assert.equal(helped.count, 1);
  assert.equal(helped.helped, true);
  assert.equal(helped.finishAt, order.finishAt - cut);
  assert.equal(game.getCity(1).city.buildQueue!.finishAt, order.finishAt - cut);
  assert.deepEqual(game.getCity(1).city.buildQueue!.help, { count: 1, max });
  assert.deepEqual(a.help(2, helpId), { ok: false, reason: 'already_helped' });
  // The helper earns alliance points himself, straight away (Р-143).
  assert.equal(game.getCity(2).city.allyPoints, balance.alliance.points.perHelp);
  assert.equal(a.view(3).alliance!.helps[0]!.helped, false);

  // "Help everyone": every open request of the others, once; one's own is skipped.
  ok(game.research(3, 'farming'));
  ok(a.askHelp(3, 'research'));
  const all = ok(a.helpAll(3));
  assert.equal(all.helped, 1, 'the castle of the leader; the research is his own');
  assert.equal(ok(a.helpAll(3)).helped, 0);
  assert.equal(game.getCity(1).city.buildQueue!.help!.count, 2);
  assert.equal(ok(a.helpAll(1)).helped, 1);

  // The order ends at its new time, and its owner is told once.
  sent.length = 0;
  const finishAt = game.getCity(1).city.buildQueue!.finishAt;
  assert.ok(finishAt < order.finishAt);
  clock.now = finishAt - 1;
  game.processDue();
  assert.equal(store.getCity(1)!.city.buildQueue !== null, true);
  clock.now = finishAt + 200_000;
  game.processDue();
  assert.equal(store.getCity(1)!.city.buildings.castle, order.toLevel);
  assert.deepEqual(sent.filter((n) => n.to === 1).map((n) => n.event.kind), ['built']);
  // The request is gone with the order.
  assert.deepEqual(a.view(2).alliance!.helps.filter((h) => h.kind === 'build'), []);
  assert.deepEqual(a.help(3, helpId), { ok: false, reason: 'no_such_help' });
  store.close();
});

test('help runs out at its limit, and leaves with the player who asked', () => {
  const { game, store, clock, at } = world(6);
  const tight = { ...balance, alliance: { ...balance.alliance, helpBase: 2, helpPerEmbassyLevel: 0 } };
  const tightGame = createGame({ store, balance: tight, worldSeed: 777, now: () => clock.now });
  const a = tightGame.alliance;
  equip(store, clock, 1, {
    buildings: { castle: 4, embassy: 1, wall: 4, warehouse: 4 },
    resources: { food: 500_000, wood: 500_000, stone: 500_000, gold: 0 },
  });
  const id = ok(a.create(1, 'Тесные', 'ТС', true)).view.alliance!.id;
  for (const p of [2, 3, 4, 5]) ok(a.join(p, id));
  ok(tightGame.upgrade(1, 'castle'));
  const helpId = ok(a.askHelp(1, 'build')).view.alliance!.helps[0]!.id;
  ok(a.help(2, helpId));
  assert.deepEqual(ok(a.help(3, helpId)).view.alliance!.helps, [], 'the second help was the last one allowed');
  assert.deepEqual(a.help(4, helpId), { ok: false, reason: 'no_such_help' });
  assert.deepEqual(tightGame.getCity(1).city.buildQueue!.help, { count: 2, max: 2 });

  // A member who asked and then left (or was removed) gets no more help with that order, in any alliance:
  // the order remembers that it was asked about.
  equip(store, clock, 5, { buildings: { castle: 6, embassy: 1, farm: 5, warehouse: 6 }, resources: { food: 50_000, wood: 50_000, stone: 50_000, gold: 0 } });
  ok(tightGame.upgrade(5, 'farm'));
  ok(a.askHelp(5, 'build'));
  ok(a.help(2, a.view(2).alliance!.helps[0]!.id));
  assert.equal(a.view(3).alliance!.helps.length, 1);
  const end = tightGame.getCity(5).city.buildQueue!.finishAt;
  ok(a.kick(1, at(5).x, at(5).y));
  assert.deepEqual(a.view(3).alliance!.helps, []);
  assert.deepEqual(tightGame.getCity(5).city.buildQueue!.help, { count: 1, max: 2, closed: true });
  const other = ok(a.create(6, 'Новые', 'НВ', true)).view.alliance!.id;
  ok(a.join(5, other));
  assert.deepEqual(a.askHelp(5, 'build'), { ok: false, reason: 'already_asked' });
  assert.deepEqual(a.view(6).alliance!.helps, []);
  assert.equal(game.getCity(5).alliance!.tag, 'НВ');
  assert.equal(tightGame.getCity(5).city.buildQueue!.finishAt, end, 'the timer stays where the old alliance left it');
  store.close();
});

test('the chat of an alliance: members only, in order, not too fast, only the latest are kept', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const small = { ...balance, alliance: { ...balance.alliance, chatKeep: 5 } };
  const game = createGame({ store, balance: small, worldSeed: 777, now: () => clock.now });
  for (let id = 1; id <= 3; id++) {
    game.ensurePlayer(id, NAMES[id - 1]!);
    store.saveCity(id, { ...store.getCity(id)!.city, buildings: { castle: 4, embassy: 1 } }, clock.now);
  }
  const a = game.alliance;
  assert.deepEqual(a.say(1, 'привет'), { ok: false, reason: 'not_in_alliance' });
  assert.equal(a.messages(1, 0), null);
  const id = ok(a.create(1, 'Болтуны', 'БЛ', true)).view.alliance!.id;
  ok(a.join(2, id));

  for (const bad of ['', '   ', '\n\t', 5, null, undefined, { text: 'x' }]) assert.deepEqual(a.say(1, bad), { ok: false, reason: 'bad_text' }, JSON.stringify(bad));
  const first = ok(a.say(1, '  привет,\nсоюзники <script>  ')).id;
  assert.deepEqual(a.say(1, 'ещё'), { ok: false, reason: 'too_fast' });
  ok(a.say(2, 'и тебе привет'));
  clock.now += 2000;
  ok(a.say(1, 'я'.repeat(1000)));

  const seenBy2 = a.messages(2, 0)!;
  assert.deepEqual(seenBy2.map((m) => `${m.name}:${m.mine}:${m.text.length}`), ['Анна:false:25', 'Борис:true:13', 'Анна:false:300']);
  assert.equal(seenBy2[0]!.text, 'привет, союзники <script>');
  assert.equal(seenBy2[0]!.id, first);
  assert.deepEqual(a.messages(2, seenBy2[1]!.id)!.map((m) => m.id), [seenBy2[2]!.id], 'only what is newer');
  for (const bad of ['abc', -1, null, Number.NaN, 1.5]) assert.equal(a.messages(2, bad)!.length, 3, String(bad));
  assert.ok(!JSON.stringify(seenBy2).includes('playerId'));
  // An outsider reads nothing and writes nothing.
  assert.equal(a.messages(3, 0), null);
  assert.deepEqual(a.say(3, 'пустите'), { ok: false, reason: 'not_in_alliance' });

  // Only the latest messages are kept.
  for (let i = 0; i < 8; i++) {
    clock.now += 2000;
    ok(a.say(2, `сообщение ${i}`));
  }
  assert.deepEqual(a.messages(1, 0)!.map((m) => m.text), ['сообщение 3', 'сообщение 4', 'сообщение 5', 'сообщение 6', 'сообщение 7']);
  // A clock that stepped back does not silence anybody.
  clock.now -= 60_000;
  ok(a.say(2, 'после перевода часов'));
  // A dissolved alliance takes its chat with it.
  ok(a.kick(1, game.getCity(2).position.x, game.getCity(2).position.y));
  ok(a.leave(1));
  ok(a.create(2, 'Болтуны', 'БЛ', true));
  assert.deepEqual(a.messages(2, 0), []);
  store.close();
});

test('the world chat: everybody reads and writes, alliance or not, not too fast, apart from the alliances', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const small = { ...balance, alliance: { ...balance.alliance, chatKeep: 3 } };
  const game = createGame({ store, balance: small, worldSeed: 777, now: () => clock.now });
  for (let id = 1; id <= 3; id++) {
    game.ensurePlayer(id, NAMES[id - 1]!);
    store.saveCity(id, { ...store.getCity(id)!.city, buildings: { castle: 4, embassy: 1 } }, clock.now);
  }
  const a = game.alliance;
  assert.deepEqual(a.worldMessages(1, 0), []);
  for (const bad of ['', '   ', 5, null, { text: 'x' }]) assert.deepEqual(a.sayWorld(1, bad), { ok: false, reason: 'bad_text' }, JSON.stringify(bad));
  const first = ok(a.sayWorld(1, '  всем привет  ')).id;
  assert.deepEqual(a.sayWorld(1, 'ещё'), { ok: false, reason: 'too_fast' });
  clock.now += 2000;
  assert.deepEqual(a.sayWorld(1, 'ещё'), { ok: false, reason: 'too_fast' }, 'the world chat waits longer than an alliance one');
  ok(a.sayWorld(2, 'привет'));

  // An alliance chat and the world one do not mix.
  const allianceId = ok(a.create(3, 'Болтуны', 'БЛ', true)).view.alliance!.id;
  ok(a.say(3, 'только своим'));
  assert.deepEqual(a.worldMessages(3, 0).map((m) => `${m.name}:${m.text}:${m.mine}`), ['Анна:всем привет:false', 'Борис:привет:false']);
  assert.deepEqual(a.messages(3, 0)!.map((m) => m.text), ['только своим']);
  assert.ok(allianceId > 0);
  assert.deepEqual(a.worldMessages(1, first).map((m) => m.text), ['привет'], 'only what is newer');
  assert.equal(a.worldMessages(1, 'abc').length, 2);
  assert.ok(!JSON.stringify(a.worldMessages(1, 0)).includes('playerId'));

  // Only the latest are kept; a dissolved alliance does not take the world chat with it.
  for (let i = 0; i < 4; i++) {
    clock.now += 6000;
    ok(a.sayWorld(1, `слово ${i}`));
  }
  assert.deepEqual(a.worldMessages(2, 0).map((m) => m.text), ['слово 1', 'слово 2', 'слово 3']);
  ok(a.leave(3));
  assert.equal(a.worldMessages(2, 0).length, 3);
  store.close();
});

test('everything about alliances lives in the database: a restart changes nothing, a backup carries it', () => {
  const { game, store, clock } = world(3);
  const a = game.alliance;
  const id = ok(a.create(1, 'Вечные', 'ВЧ', false)).view.alliance!.id;
  ok(a.join(2, id));
  const p2 = game.getCity(2).position;
  ok(a.accept(1, p2.x, p2.y));
  ok(a.join(3, id));
  ok(a.say(1, 'записано'));
  const before = a.view(1);
  const reborn = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  assert.deepEqual(reborn.alliance.view(1), before);
  assert.deepEqual(reborn.alliance.messages(2, 0)!.map((m) => m.text), ['записано']);
  assert.deepEqual(reborn.getCity(2).alliance, { id, name: 'Вечные', tag: 'ВЧ', rank: 1, toHelp: 0, waiting: 0, lastMessageId: 1, centerLevel: 0 });
  assert.throws(() => reborn.alliance.view(99), /unknown_player/);
  store.close();
});

test('the bot tells a player who is away that he was accepted, and that he was shown the door', () => {
  const { game, clock, sent, at } = world(3);
  const a = game.alliance;
  ok(a.create(1, 'Закрытый круг', 'ЗК', false));
  ok(a.join(2, a.list(2, '')[0]!.id));
  // Asking for a castle's place is a look into the game: the places are noted before the players leave.
  const [second, third] = [at(2), at(3)];
  // Player 2 has gone away; the leader looks at the request ten minutes later.
  clock.now += 10 * 60_000;
  sent.length = 0;
  ok(a.accept(1, second.x, second.y));
  assert.deepEqual(sent, [{ to: 2, event: { kind: 'alliance_accepted', alliance: 'Закрытый круг', tag: 'ЗК' } }]);
  clock.now += 10 * 60_000;
  sent.length = 0;
  ok(a.kick(1, second.x, second.y));
  assert.deepEqual(sent, [{ to: 2, event: { kind: 'alliance_kicked', alliance: 'Закрытый круг', tag: 'ЗК' } }]);
  // Somebody who is in the game sees it on the screen and gets no message.
  clock.now += 10 * 60_000;
  ok(a.join(3, a.list(3, '')[0]!.id));
  sent.length = 0;
  ok(a.accept(1, third.x, third.y));
  assert.equal(sent.length, 0);
});

test('the city answer carries the news of the alliance: whom to help, who waits at the door, the newest message', () => {
  const { game, clock, at } = world(3);
  const a = game.alliance;
  assert.equal(game.getCity(1).alliance, null);
  ok(a.create(1, 'Вестники', 'ВЕ', true));
  ok(a.join(2, a.list(2, '')[0]!.id));
  assert.deepEqual(game.getCity(2).alliance, { id: a.view(1).alliance!.id, name: 'Вестники', tag: 'ВЕ', rank: 1, toHelp: 0, waiting: 0, lastMessageId: 0, centerLevel: 0 });

  // A running order asks for help: the ally has one to answer, its owner has none.
  ok(game.upgrade(1, 'farm'));
  ok(a.askHelp(1, 'build'));
  assert.equal(game.getCity(2).alliance!.toHelp, 1);
  assert.equal(game.getCity(1).alliance!.toHelp, 0);
  ok(a.help(2, a.view(2).alliance!.helps[0]!.id));
  assert.equal(game.getCity(2).alliance!.toHelp, 0);

  // A closed door: the leader sees who waits, a plain member does not.
  ok(a.settings(1, false, undefined));
  ok(a.join(3, a.view(1).alliance!.id));
  assert.equal(game.getCity(1).alliance!.waiting, 1);
  assert.equal(game.getCity(2).alliance!.waiting, 0);
  ok(a.decline(1, at(3).x, at(3).y));
  assert.equal(game.getCity(1).alliance!.waiting, 0);

  clock.now += 5000;
  const said = ok(a.say(2, 'Привет'));
  assert.equal(game.getCity(1).alliance!.lastMessageId, said.id);
});

test('leaving and coming back does not buy more help: one order, one count', () => {
  const { game, store, clock } = world(2);
  const a = game.alliance;
  equip(store, clock, 1, {
    buildings: { castle: 4, embassy: 1, wall: 4, warehouse: 4 },
    resources: { food: 500_000, wood: 500_000, stone: 500_000, gold: 0 },
  });
  const id = ok(a.create(2, 'Карусель', 'КР', true)).view.alliance!.id;
  ok(a.join(1, id));
  ok(game.upgrade(1, 'castle'));
  const whole = game.getCity(1).city.buildQueue!;
  const cut = helpCutMs(balance, whole);
  // The owner asks, his friend helps, the owner leaves and comes back, and so on: a hundred rounds.
  let helped = 0;
  for (let round = 0; round < 100; round++) {
    const asked = a.askHelp(1, 'build');
    if (asked.ok) {
      const helps = a.view(2).alliance!.helps;
      if (helps.length > 0 && a.help(2, helps[0]!.id).ok) helped++;
    }
    ok(a.leave(1));
    ok(a.join(1, id));
    clock.now += 2000;
  }
  assert.equal(helped, 1, 'the friend helped once, and never again with this order');
  const order = game.getCity(1).city.buildQueue!;
  assert.equal(order.finishAt, whole.finishAt - cut);
  assert.deepEqual(order.help, { count: 1, max: 6, closed: true });
  // The next order is a new one: it may be asked about.
  clock.now = order.finishAt + 1000;
  ok(game.upgrade(1, 'farm'));
  assert.equal(ok(a.askHelp(1, 'build')).view.alliance!.helps.length, 1);
});

test('joining the alliance of an army already on the road is no shield; coming over to the defender is peace', () => {
  const { game, store, clock, at } = world(3);
  const a = game.alliance;
  for (const p of [1, 2, 3]) equip(store, clock, p, { buildings: { castle: 4, embassy: 1 }, troops: { inf1: 3 }, resources: { food: 20_000, wood: 20_000, stone: 0, gold: 0 } });
  const [first, second] = [at(1), at(2)];
  const id = ok(a.create(1, 'Открытые', 'ОТ', true)).view.alliance!.id;
  clock.now += 1000;
  // Player 1 marches on player 2; player 3 marches on player 1.
  const raid = ok(game.sendAttack(1, second.x, second.y, { inf1: 3 })).view.marches.find((m) => m.kind === 'attack')!;
  const visit = ok(game.sendAttack(3, first.x, first.y, { inf1: 1 })).view.marches.find((m) => m.kind === 'attack')!;
  assert.equal(game.getCity(1).incoming.length, 1);
  clock.now += 1000;
  // The victim walks into the raider's open alliance a moment before the blow; the other attacker comes over too.
  ok(a.join(2, id));
  ok(a.join(3, id));
  assert.equal(game.getCity(2).incoming.length, 1, 'the raid is still coming');
  assert.equal(game.getCity(1).incoming.length, 0, 'an army that will turn back is no alarm');

  clock.now = Math.max(raid.arriveAt, visit.arriveAt);
  game.processDue();
  const raided = game.reports(2).map((r) => r.report);
  assert.deepEqual(raided.map((r) => r.kind), ['defense'], 'the raid was fought');
  const fought = game.reports(1).map((r) => r.report).find((r) => r.kind === 'attack')!;
  assert.ok(fought.kind === 'attack' && fought.outcome !== 'allied' && fought.battle !== null);
  const turned = game.reports(3).map((r) => r.report).find((r) => r.kind === 'attack')!;
  assert.ok(turned.kind === 'attack' && turned.outcome === 'allied' && turned.battle === null);
  assert.deepEqual(game.reports(1).map((r) => r.report.kind), ['attack'], 'nobody fought at the walls of player 1');
});

test('a player shown the door does not walk back in: a day outside, then welcome again', () => {
  const { game, clock, at } = world(3);
  const a = game.alliance;
  const id = ok(a.create(1, 'Строгие', 'СТ', true)).view.alliance!.id;
  ok(a.join(2, id));
  ok(a.kick(1, at(2).x, at(2).y));
  assert.deepEqual(a.join(2, id), { ok: false, reason: 'banned' });
  // Closing the doors changes nothing: he cannot even ask.
  ok(a.settings(1, false, undefined));
  assert.deepEqual(a.join(2, id), { ok: false, reason: 'banned' });
  assert.deepEqual(a.view(1).alliance!.requests, []);
  // Leaving by oneself is no ban.
  ok(a.settings(1, true, undefined));
  ok(a.join(3, id));
  ok(a.leave(3));
  ok(a.join(3, id));
  clock.now += balance.alliance.kickBanHours * 3_600_000;
  ok(a.join(2, id));
  assert.equal(a.view(1).alliance!.members, 3);
});

test('names nobody can read or tell apart are refused; a text of blanks is empty', () => {
  assert.equal(cleanAllianceName('ㅤㅤㅤ'), null);
  assert.equal(cleanAllianceName('ᅟᅠᅟ'), null);
  assert.equal(cleanAllianceTag('ㅤㅤ'), null);
  assert.equal(cleanAllianceName('Северные волки'), 'Северные волки');
  assert.equal(allianceNameKey('ВОЛКИ'), allianceNameKey('Вол-ки'));
  assert.equal(allianceNameKey('ВК'), allianceNameKey('BK'), 'Latin letters that look like Cyrillic ones are the same letters');
  assert.equal(allianceNameKey('Орёл 3'), allianceNameKey('OPEЛ-З'));
  assert.notEqual(allianceNameKey('Волки'), allianceNameKey('Вилки'));
  assert.equal(cleanText('ㅤ ⠀​', 300), '');
  assert.equal(cleanText('при‮вет​  всем\n\tздесь', 300), 'привет всем здесь');
  assert.equal(cleanText('семья \u{1F468}‍\u{1F469}‍\u{1F467}!', 300), 'семья \u{1F468}‍\u{1F469}‍\u{1F467}!');
  assert.equal(cleanText('a‍b', 300), 'ab');

  const { game } = world(3);
  const a = game.alliance;
  ok(a.create(1, 'Волки', 'ВК', true));
  assert.deepEqual(a.create(2, 'ВОЛ-КИ', 'ЛК', true), { ok: false, reason: 'name_taken' });
  assert.deepEqual(a.create(2, 'Лисы', 'BK', true), { ok: false, reason: 'tag_taken' });
  assert.deepEqual(a.create(2, 'Лисы', 'ЛС', 'false'), { ok: false, reason: 'bad_text' });
  assert.deepEqual(a.create(2, 'Лисы', 'ЛС', 0), { ok: false, reason: 'bad_text' });
  ok(a.create(2, 'Лисы', 'ЛС', false));
  // The search does not care about case, spaces or the alphabet of look-alikes either.
  assert.deepEqual(a.list(3, 'вол ки').map((item) => item.tag), ['ВК']);
  assert.deepEqual(a.list(3, 'bk').map((item) => item.tag), ['ВК']);
  assert.deepEqual(a.list(3, '%').map((item) => item.tag), []);
  assert.equal(a.say(1, 'ㅤ⠀').ok, false);
});

test('the whole kept chat can be read: a newcomer gets everything that is stored', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const small = { ...balance, alliance: { ...balance.alliance, chatKeep: 70 } };
  const game = createGame({ store, balance: small, worldSeed: 777, now: () => clock.now });
  for (const id of [1, 2]) {
    game.ensurePlayer(id, NAMES[id - 1]!);
    equip(store, clock, id, { buildings: { castle: 4, embassy: 1 } });
  }
  const a = game.alliance;
  const id = ok(a.create(1, 'Болтуны', 'БЛ', true)).view.alliance!.id;
  for (let i = 1; i <= 90; i++) {
    clock.now += 2000;
    ok(a.say(1, `слово ${i}`));
  }
  ok(a.join(2, id));
  const all = a.messages(2, 0)!;
  assert.equal(all.length, 70);
  assert.deepEqual([all[0]!.text, all[69]!.text], ['слово 21', 'слово 90']);
  assert.deepEqual(a.messages(2, all[69]!.id), []);
  store.close();
});
