import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESOURCE_IDS, TROOP_IDS } from './balance/types.ts';
import type { ResourceBag, TroopBag } from './balance/types.ts';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { createCity } from './city.ts';
import { armyLoad, armyTravelMs } from './hunt.ts';
import { NEVER, tileDistance } from './march.ts';
import type { March } from './march.ts';
import { isRallyWait, leaveRally, planJoin, planRally, rallyCapacity, ridesWithRally, setOut, shareRally, walkHome } from './rally.ts';
import { createRng } from './rng.ts';
import { troopCount } from './troops.ts';

const balance = loadBalance();
const city = createCity(balance, 0);

test('the waits a caller may pick are those of the table, numbers only', () => {
  for (const minutes of balance.alliance.rallyWaitMinutes) assert.equal(isRallyWait(balance, minutes), true);
  for (const bad of [0, 7, -5, 1e9, Number.NaN, '10', null, undefined, [10]]) assert.equal(isRallyWait(balance, bad), false, String(bad));
});

test('the embassy decides how big a rally may be; without one there is none', () => {
  assert.equal(rallyCapacity(balance, city), 0);
  const table = balance.alliance.rallyCapacityByEmbassyLevel;
  assert.equal(rallyCapacity(balance, { ...city, buildings: { ...city.buildings, embassy: 1 } }), table[0]);
  assert.equal(rallyCapacity(balance, { ...city, buildings: { ...city.buildings, embassy: 99 } }), table[table.length - 1]);
});

test('a rally waits, the allies walk to the caller, and all set out together at the pace of the slowest', () => {
  const rally: March = {
    ...planRally(balance, { playerId: 1, from: { x: 100, y: 100 }, to: { x: 140, y: 130 }, targetLevel: 5, troops: { cav1: 10 }, city, now: 1000, waitMs: 600_000 }),
    id: 7,
  };
  assert.deepEqual([rally.state, rally.departAt, rally.nextEventAt], ['waiting', 601_000, 601_000]);
  const member: March = {
    ...planJoin(balance, { playerId: 2, from: { x: 110, y: 100 }, rally, troops: { inf1: 20 }, city, now: 2000 }),
    id: 8,
  };
  assert.deepEqual([member.rallyId, member.toX, member.toY, member.state], [7, 100, 100, 'going']);
  const waiting: March = { ...member, state: 'stationed', nextEventAt: NEVER };
  assert.equal(leaveRally(rally, 5000), null, 'the caller does not leave his own castle');
  assert.equal(leaveRally(waiting, 5000)!.returnAt, 5000 + member.arriveAt - member.departAt);

  const out = setOut(balance, rally, [waiting], city);
  const slowest = armyTravelMs(balance, city, { cav1: 10, inf1: 20 }, tileDistance(100, 100, 140, 130));
  assert.equal(out.rally.arriveAt, 601_000 + slowest);
  assert.ok(slowest > armyTravelMs(balance, city, { cav1: 10 }, 50), 'the infantry slows the horsemen');
  const rider = out.members[0]!;
  assert.deepEqual([rider.fromX, rider.toX, rider.arriveAt, rider.nextEventAt], [100, 140, out.rally.arriveAt, NEVER]);
  assert.equal(ridesWithRally(rider), true);
  assert.equal(ridesWithRally(out.rally), false, 'the caller\'s march carries the event');

  const home = walkHome(balance, rider, { x: 110, y: 100 }, city, { inf1: 5 }, { food: 3 }, 900_000);
  const back = armyTravelMs(balance, city, { inf1: 5 }, tileDistance(110, 100, 140, 130));
  assert.deepEqual([home.state, home.fromX, home.returnAt, home.arriveAt - home.departAt], ['returning', 110, 900_000 + back, back]);
});

test('shares of a rally add up to the whole: no soldier and no unit of loot is lost or made up', () => {
  const rng = createRng(4242);
  const pick = (max: number): number => Math.floor(rng() * (max + 1));
  for (let round = 0; round < 500; round++) {
    const parts = Array.from({ length: 1 + pick(5) }, () => {
      const troops: TroopBag = {};
      for (const id of TROOP_IDS) if (rng() < 0.4) troops[id] = pick(300);
      return { troops, beds: pick(200) };
    });
    const left: TroopBag = {};
    for (const id of TROOP_IDS) {
      const brought = parts.reduce((sum, part) => sum + troopCount(part.troops, id), 0);
      const alive = pick(brought);
      if (alive > 0) left[id] = alive;
    }
    const loot: ResourceBag = {};
    for (const res of RESOURCE_IDS) if (rng() < 0.7) loot[res] = pick(Math.min(armyLoad(balance, left), 50_000));
    const shares = shareRally(balance, parts, left, loot);
    for (const id of TROOP_IDS) {
      assert.equal(shares.reduce((sum, s) => sum + troopCount(s.left, id), 0), troopCount(left, id));
      parts.forEach((part, i) => {
        assert.equal(troopCount(shares[i]!.left, id) + troopCount(shares[i]!.lost, id), troopCount(part.troops, id));
        assert.ok(troopCount(shares[i]!.wounded, id) <= troopCount(shares[i]!.lost, id));
      });
    }
    parts.forEach((part, i) => {
      const wounded = Object.values(shares[i]!.wounded).reduce((sum, n) => sum + (n ?? 0), 0);
      assert.ok(wounded <= part.beds, 'no more wounded than beds');
    });
    for (const res of RESOURCE_IDS) {
      assert.equal(shares.reduce((sum, s) => sum + (s.loot[res] ?? 0), 0), loot[res] ?? 0, res);
    }
    // Who has nobody left to carry it gets no loot.
    shares.forEach((share) => {
      if (armyLoad(balance, share.left) === 0) assert.deepEqual(share.loot, {});
    });
  }
});
