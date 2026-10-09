import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { OK_RETURN_GAIN, anticheatRound, findFeeders, markChecked, netKey, networkOf, scanFeeders, twinsOf } from './anticheat.ts';
import type { SearchInput } from './anticheat.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { ACTIONS_KEPT_MS, TRANSFERS_KEPT_MS } from './store/anticheatStore.ts';
import type { TransferRow } from './store/anticheatStore.ts';
import { openStore } from './store/store.ts';
import { clearSky } from './clearSky.ts';
import type { Store } from './store/store.ts';

const balance = loadBalance();
const DAY = 86_400_000;
const T0 = 100 * DAY;

/** A raid of `to` on `from`'s castle: `loot` carried away, the defender lost `defLost`. */
const raid = (from: number, to: number, at: number, loot = 5000, defLost = 0): TransferRow => ({
  at,
  kind: 'battle',
  fromId: from,
  toId: to,
  amount: loot,
  fromLost: defLost,
  toLost: 0,
  army: 100,
});

function input(patch: Partial<SearchInput>): SearchInput {
  return { transfers: [], sums: [], nets: [], referrals: [], activeDays: new Map(), createdAt: new Map(), ...patch };
}

test('a strong player farming a castle whose owner has left is the game, not a cheat', () => {
  const transfers = [1, 2, 3, 4, 5, 6].map((i) => raid(2, 1, T0 + i * 3600_000));
  assert.deepEqual(findFeeders(input({ transfers, createdAt: new Map([[1, 0], [2, 1]]) })), [], 'the transfer alone is not enough');
});

test('a second account in the same network that is looted again and again is flagged, with the reasons', () => {
  const transfers = [1, 2, 3, 4].map((i) => raid(2, 1, T0 + i * 3600_000));
  // Somebody else took a little from the same castle once.
  transfers.push(raid(2, 3, T0, 500, 4));
  const found = findFeeders(
    input({
      transfers,
      nets: [
        { playerId: 1, net: 'home' },
        { playerId: 2, net: 'home' },
        { playerId: 3, net: 'elsewhere' },
      ],
      createdAt: new Map([[1, 0], [2, 10], [3, 0]]),
    }),
  );
  assert.equal(found.length, 1);
  const pair = found[0]!;
  assert.equal(pair.giverId, 2);
  assert.equal(pair.receiverId, 1);
  assert.equal(pair.transfer, 4 + 2);
  assert.equal(pair.same, 3 + 1);
  assert.equal(pair.score, 10);
  assert.deepEqual(pair.reasons, [
    'грабил замок 4 раза, вынес 20 000 ресурсов, защиты не было 4 раза',
    '98 % всего, что вынесли из замка, взял он',
    'заходили из одной сети (1)',
    'аккаунт кормильца моложе',
  ]);
});

test('a feeder on another network is still found: he plays every day and never defends', () => {
  const transfers = [1, 2, 3, 4].map((i) => raid(2, 1, T0 + i * DAY));
  const found = findFeeders(input({ transfers, activeDays: new Map([[2, 5]]), createdAt: new Map([[1, 0], [2, 10]]) }));
  assert.equal(found.length, 1);
  assert.ok(found[0]!.reasons.includes('хозяин замка заходил в игру 5 дн., но не защищался'));
  // The same raids on a castle whose owner was away are not.
  assert.deepEqual(findFeeders(input({ transfers, activeDays: new Map([[2, 1]]), createdAt: new Map([[1, 0], [2, 10]]) })), []);
});

test('an army thrown at the same walls again and again feeds the defender', () => {
  const thrown = (at: number): TransferRow => ({ at, kind: 'battle', fromId: 1, toId: 2, amount: 0, fromLost: 2, toLost: 100, army: 100 });
  const fair = (at: number): TransferRow => ({ at, kind: 'battle', fromId: 1, toId: 2, amount: 0, fromLost: 60, toLost: 100, army: 100 });
  const found = findFeeders(input({ transfers: [thrown(T0), thrown(T0 + 1), thrown(T0 + 2)] }));
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.giverId, found[0]!.receiverId], [2, 1], 'the attacker is the giver');
  assert.deepEqual(findFeeders(input({ transfers: [fair(T0), fair(T0 + 1), fair(T0 + 2)] })), [], 'a lost battle that cost the defender is war');
});

test('a friend invited for the reward from the same network is flagged; an invited friend elsewhere is not', () => {
  const referrals = [{ inviteeId: 2, inviterId: 1, rewarded: true }];
  const found = findFeeders(input({ referrals, nets: [{ playerId: 1, net: 'n' }, { playerId: 2, net: 'n' }] }));
  assert.equal(found.length, 1);
  assert.equal(found[0]!.score, 3 + 2 + 3);
  assert.deepEqual(findFeeders(input({ referrals })), []);
});

test('help and reinforcements count only on top of the rest; help shared with the alliance is normal', () => {
  const helps = (from: number, to: number, n: number): TransferRow[] =>
    Array.from({ length: n }, (_, i) => ({ at: T0 + i, kind: 'help' as const, fromId: from, toId: to, amount: 1 }));
  const nets = [{ playerId: 1, net: 'n' }, { playerId: 2, net: 'n' }];
  const reinforce: TransferRow[] = [0, 1].map((i) => ({ at: T0 + i, kind: 'reinforce', fromId: 2, toId: 1, amount: 50 }));
  const createdAt = new Map([[1, 0], [2, 1]]);
  // Help and soldiers are small gifts: from one network they are not enough by themselves...
  assert.deepEqual(findFeeders(input({ transfers: [...helps(2, 1, 12), ...reinforce], nets, createdAt })), []);
  // ...with an invitation they are.
  const referrals = [{ inviteeId: 2, inviterId: 1, rewarded: false }];
  const only = findFeeders(input({ transfers: [...helps(2, 1, 12), ...reinforce], nets, createdAt, referrals }));
  assert.equal(only.length, 1);
  assert.equal(only[0]!.score, 2 + 1 + 2 + 3 + 1);
  const shared = findFeeders(input({ transfers: [...helps(2, 1, 12), ...helps(2, 3, 12)], nets }));
  assert.deepEqual(shared, []);
});

test('a leader who gives most of the alliance points to one member counts toward a pair; points shared with all do not', () => {
  const gift = (to: number, amount: number, i = 0): TransferRow => ({ at: T0 + i, kind: 'points', fromId: 2, toId: to, amount });
  const nets = [{ playerId: 1, net: 'n' }, { playerId: 2, net: 'n' }];
  const createdAt = new Map([[1, 0], [2, 1]]);
  // Like help, a gift of points counts only on top of the rest: here, an invitation.
  const referrals = [{ inviteeId: 2, inviterId: 1, rewarded: false }];
  assert.deepEqual(findFeeders(input({ transfers: [gift(1, 3000), gift(3, 100, 1)], nets, createdAt })), []);
  const found = findFeeders(input({ transfers: [gift(1, 3000), gift(3, 100, 1)], nets, createdAt, referrals }));
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.giverId, found[0]!.receiverId], [2, 1]);
  assert.match(found[0]!.reasons.join(' '), /3 000 очков альянса из 3 100/);
  // The same points shared with the alliance: no pair stands out.
  assert.deepEqual(findFeeders(input({ transfers: [gift(1, 600), gift(3, 600, 1), gift(4, 600, 2)], nets, createdAt, referrals })), []);
});

test('a member who fills the treasury while the leader takes the points for himself counts toward a pair (Р-153)', () => {
  const earn = (from: number, amount: number, i = 0): TransferRow => ({ at: T0 + i, kind: 'earn', fromId: from, toId: 1, amount });
  const self = (amount: number, i = 0): TransferRow => ({ at: T0 + i, kind: 'points', fromId: 1, toId: 1, amount });
  const nets = [{ playerId: 1, net: 'n' }, { playerId: 2, net: 'n' }];
  const createdAt = new Map([[1, 0], [2, 1]]);
  const referrals = [{ inviteeId: 2, inviterId: 1, rewarded: false }];
  // The points brought alone, or the leader's own share alone, say nothing.
  assert.deepEqual(findFeeders(input({ transfers: [earn(2, 900)], nets, createdAt, referrals })), []);
  assert.deepEqual(findFeeders(input({ transfers: [self(900)], nets, createdAt, referrals })), []);
  assert.deepEqual(findFeeders(input({ transfers: [earn(2, 900), self(100, 1)], nets, createdAt, referrals })), [], 'the leader took little');
  const found = findFeeders(input({ transfers: [earn(2, 900), self(600, 1)], nets, createdAt, referrals }));
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.giverId, found[0]!.receiverId], [2, 1]);
  assert.match(found[0]!.reasons.join(' '), /принёс в казну 900 очков альянса, а лидер забрал себе 600/);
  // Like the rest, it counts only on top of the same-person half: strangers in one alliance are not a pair.
  assert.deepEqual(findFeeders(input({ transfers: [earn(2, 900), self(600, 1)], createdAt })), []);
});

test('resources sent from the market mostly to one ally count toward a pair; a little, or sent to many, does not', () => {
  const ship = (to: number, amount: number, i = 0): TransferRow => ({ at: T0 + i, kind: 'ship', fromId: 2, toId: to, amount });
  const nets = [{ playerId: 1, net: 'n' }, { playerId: 2, net: 'n' }];
  const createdAt = new Map([[1, 0], [2, 1]]);
  // The shipments alone are no proof: allies send each other resources. With the same network they are.
  assert.deepEqual(findFeeders(input({ transfers: [ship(1, 2000), ship(1, 2000, 1), ship(1, 2000, 2)], createdAt })), []);
  const found = findFeeders(input({ transfers: [ship(1, 2000), ship(1, 2000, 1), ship(1, 2000, 2), ship(3, 500, 3)], nets, createdAt }));
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.giverId, found[0]!.receiverId, found[0]!.transfer], [2, 1, 5]);
  assert.match(found[0]!.reasons.join(' '), /отправил ему с рынка 3 раза ресурсов на 6 000 из 6 500/);
  // Under the threshold, or spread over the alliance, it does not count.
  assert.deepEqual(findFeeders(input({ transfers: [ship(1, 1000)], nets, createdAt })).flatMap((f) => f.reasons).filter((r) => r.includes('рынка')), []);
  const spread = findFeeders(input({ transfers: [ship(1, 3000), ship(3, 3000, 1), ship(4, 3000, 2)], nets, createdAt }));
  assert.equal(spread.some((f) => f.reasons.some((r) => r.includes('рынка'))), false);
});

test('the network fingerprint: one per network, nothing of the address in it, a new secret gives another', () => {
  const a = netKey('203.0.113.7', 's');
  assert.match(a!, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(netKey('::ffff:203.0.113.7', 's'), a, 'an IPv4 address written as IPv6');
  assert.notEqual(netKey('203.0.113.8', 's'), a);
  assert.notEqual(netKey('203.0.113.7', 't'), a);
  // An IPv6 network keeps its first 64 bits, however it is written.
  const v6 = netKey('2001:db8:1:2::5', 's');
  assert.equal(netKey('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd', 's'), v6);
  assert.notEqual(netKey('2001:db8:1:3::5', 's'), v6);
  assert.equal(netKey('fe80::1%eth0', 's'), netKey('fe80::2', 's'));
  assert.equal(netKey('unknown', 's'), null);
  assert.equal(netKey('', 's'), null);
});

/** Two players in a fresh database. */
function pair(): Store {
  const store = clearSky(openStore(':memory:'));
  store.createPlayerWithCity(1, 'Основной', createCity(balance, 0), 10, 10, 0);
  store.createPlayerWithCity(2, 'Кормилец', createCity(balance, 0), 20, 20, 5);
  return store;
}

function feed(store: Store, raids: number, at: number): void {
  for (let i = 0; i < raids; i++) store.anticheat.logTransfer(raid(2, 1, at + i));
  for (const id of [1, 2]) store.anticheat.logAction({ playerId: id, at, action: 'city/upgrade', status: 200, reason: null, net: 'same' });
}

test('the hourly round: a new pair is told once; "checked" quiets it until the score grows', () => {
  const store = pair();
  feed(store, 3, T0);
  const told: string[] = [];
  const first = anticheatRound(store, T0 + 1000, (text) => told.push(text));
  assert.equal(first.untold.length, 1);
  assert.equal(told.length, 1);
  assert.match(told[0]!, /Кормилец \(2\) → Основной \(1\)/);
  assert.match(told[0]!, /Сервер никого не наказывал/);
  assert.equal(store.anticheat.suspect(2, 1)!.status, 'told');
  assert.equal(store.sanctions(2).bannedUntil, null, 'nobody is banned');

  anticheatRound(store, T0 + 2000, (text) => told.push(text));
  assert.equal(told.length, 1, 'a pair already told is not told again');

  assert.equal(markChecked(store, 2, 1), true);
  assert.equal(markChecked(store, 1, 2), false);
  const score = store.anticheat.suspect(2, 1)!.score;
  feed(store, 2, T0 + 3000);
  assert.deepEqual(scanFeeders(store, T0 + 4000), [], 'a little more is still what the owner checked');
  assert.equal(store.anticheat.suspect(2, 1)!.status, 'ok');
  feed(store, 10, T0 + 5000);
  const back = scanFeeders(store, T0 + 6000);
  assert.equal(back.length, 1, 'a score well above the checked one brings it back');
  assert.ok(back[0]!.score >= score + OK_RETURN_GAIN);

  // Without a bot the pair waits in the list as new.
  const quiet = pair();
  feed(quiet, 3, T0);
  assert.equal(anticheatRound(quiet, T0 + 1000, null).untold.length, 1);
  assert.equal(quiet.anticheat.suspect(2, 1)!.status, 'new');
  store.close();
  quiet.close();
});

test('the journal keeps its time and size; a deleted account leaves nothing in it', () => {
  const store = pair();
  feed(store, 3, T0);
  store.anticheat.logAction({ playerId: 1, at: T0 + ACTIONS_KEPT_MS, action: 'march/attack', status: 409, reason: 'shielded', net: null });
  assert.deepEqual(twinsOf(store, 1, T0), [{ playerId: 2, shared: 1 }]);
  assert.equal(store.anticheat.prune(T0 + ACTIONS_KEPT_MS + 1), 2 + 2, 'the two old actions go, and the two networks seen with them');
  assert.equal(store.anticheat.actionsOf(1, 0, 10).length, 1);
  assert.equal(store.anticheat.transfersSince(0).length, 3, 'transfers are kept longer');
  assert.equal(store.anticheat.prune(T0 + TRANSFERS_KEPT_MS + 10), 3 + 1, 'the transfers go after 90 days, with the last action');

  feed(store, 3, T0 + TRANSFERS_KEPT_MS);
  scanFeeders(store, T0 + TRANSFERS_KEPT_MS + 1);
  store.deletePlayer(2);
  assert.equal(store.anticheat.transfersSince(0).length, 0);
  assert.equal(store.anticheat.actionsOf(2, 0, 10).length, 0);
  assert.equal(store.anticheat.suspect(2, 1), null);
  assert.equal(store.anticheat.actionsOf(1, 0, 10).length, 1, 'the other player keeps his');
  store.close();
});

test('the game writes down a battle at a castle and a reinforcement', () => {
  const store = clearSky(openStore(':memory:'));
  const clock = { now: 1_000_000 };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  game.ensurePlayer(1, 'Нападающий');
  game.ensurePlayer(2, 'Защитник');
  const open = (id: number, patch: Partial<CityState>): void => {
    const { shieldUntil: _u, shieldNewbie: _n, ...city } = store.getCity(id)!.city;
    store.saveCity(id, { ...city, ...patch }, clock.now);
  };
  open(1, { buildings: { ...store.getCity(1)!.city.buildings, castle: 6, embassy: 1 }, troops: { inf1: 4 } });
  open(2, { buildings: { ...store.getCity(2)!.city.buildings, castle: 6, embassy: 1 }, resources: { food: 9000, wood: 9000, stone: 0, gold: 0 } });
  const b = game.getCity(2).position;
  const sent = game.sendAttack(1, b.x, b.y, { inf1: 2 });
  assert.ok(sent.ok);
  clock.now = sent.view.marches[0]!.arriveAt;
  game.processDue();
  const [battle] = store.anticheat.transfersSince(0);
  assert.ok(battle);
  assert.equal(battle.kind, 'battle');
  assert.deepEqual([battle.fromId, battle.toId, battle.army, battle.fromLost, battle.toLost], [2, 1, 2, 0, 0]);
  assert.ok(battle.amount > 0, 'the loot is counted');

  const id = game.alliance.create(1, 'Стража', 'СТ', true);
  assert.ok(id.ok);
  assert.ok(game.alliance.join(2, id.view.alliance!.id).ok);
  const reinforced = game.sendReinforce(1, b.x, b.y, { inf1: 1 });
  assert.ok(reinforced.ok, JSON.stringify(reinforced));
  const reinforce = store.anticheat.transfersSince(0).find((t) => t.kind === 'reinforce');
  assert.deepEqual(reinforce && [reinforce.fromId, reinforce.toId, reinforce.amount], [1, 2, 1]);
  store.close();
});

test('the limits count by network: the whole IPv6 /64 is one, an IPv4 address is itself', () => {
  assert.equal(networkOf('2001:db8:1:2::1'), networkOf('2001:db8:1:2:ffff:ffff:ffff:ffff'));
  assert.notEqual(networkOf('2001:db8:1:2::1'), networkOf('2001:db8:1:3::1'));
  assert.equal(networkOf('::ffff:203.0.113.5'), '203.0.113.5');
  assert.equal(networkOf('unknown'), null);
});
