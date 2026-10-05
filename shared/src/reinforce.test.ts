import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { createCity } from './city.ts';
import { NEVER } from './march.ts';
import type { March } from './march.ts';
import { arriveAsReinforcement, leaveCastle, planReinforce, reinforceCapacity, shareSurvivors } from './reinforce.ts';
import { armySize } from './troops.ts';

const balance = loadBalance();

test('the embassy of the host decides how many soldiers of allies his castle holds', () => {
  const city = createCity(balance, 0);
  assert.equal(reinforceCapacity(balance, city), 0, 'no embassy, no guests');
  const table = balance.alliance.reinforceCapacityByEmbassyLevel;
  assert.equal(reinforceCapacity(balance, { ...city, buildings: { ...city.buildings, embassy: 1 } }), table[0]);
  assert.equal(reinforceCapacity(balance, { ...city, buildings: { ...city.buildings, embassy: 10 } }), table[9]);
  for (let i = 1; i < table.length; i++) assert.ok(table[i]! > table[i - 1]!, 'every level adds room');
});

test('a reinforcement walks there, stands until it is sent home, and walks back as long as it came', () => {
  const city = { ...createCity(balance, 0), troops: { inf1: 40 } };
  const plan = planReinforce(balance, { playerId: 1, from: { x: 10, y: 10 }, to: { x: 40, y: 10 }, targetLevel: 3, troops: { inf1: 20 }, city, now: 1000 });
  assert.equal(plan.kind, 'reinforce');
  assert.equal(plan.state, 'going');
  assert.deepEqual(plan.troops, { inf1: 20 });
  assert.ok(plan.arriveAt > 1000 && plan.nextEventAt === plan.arriveAt);
  const march: March = { ...plan, id: 7 };
  const travel = march.arriveAt - march.departAt;

  const standing = arriveAsReinforcement(march, true);
  assert.equal(standing.state, 'stationed');
  assert.equal(standing.nextEventAt, NEVER, 'no clock ends the stay');
  assert.equal(standing.returnAt, null);

  const refused = arriveAsReinforcement(march, false);
  assert.deepEqual([refused.state, refused.returnAt, refused.nextEventAt], ['returning', march.arriveAt + travel, march.arriveAt + travel]);
  assert.deepEqual(refused.troops, { inf1: 20 });

  const later = march.arriveAt + 5 * 3_600_000;
  const home = leaveCastle(standing, later)!;
  assert.deepEqual([home.state, home.returnAt, home.nextEventAt], ['returning', later + travel, later + travel]);
  assert.equal(leaveCastle(march, later), null, 'an army on the road is not in a castle');
  assert.equal(leaveCastle(home, later), null);
  assert.equal(leaveCastle({ ...standing, kind: 'attack' }, later), null);
});

test('survivors are shared by what each defender brought: nothing lost, nothing made up', () => {
  // 100 + 50 + 50 of one kind, 80 left: 40, 20, 20.
  assert.deepEqual(shareSurvivors([{ inf1: 100 }, { inf1: 50 }, { inf1: 50 }], { inf1: 80 }), [{ inf1: 40 }, { inf1: 20 }, { inf1: 20 }]);
  // What does not divide goes to the biggest remainders, earlier parts first.
  assert.deepEqual(shareSurvivors([{ inf1: 1 }, { inf1: 1 }, { inf1: 1 }], { inf1: 2 }), [{ inf1: 1 }, { inf1: 1 }, {}]);
  assert.deepEqual(shareSurvivors([{ inf1: 10 }, { inf1: 3 }], { inf1: 1 }), [{ inf1: 1 }, {}]);
  // Kinds are shared apart; a kind only one of them has stays with him.
  assert.deepEqual(shareSurvivors([{ inf1: 10, arc1: 4 }, { inf1: 10 }], { inf1: 10, arc1: 3 }), [{ inf1: 5, arc1: 3 }, { inf1: 5 }]);
  assert.deepEqual(shareSurvivors([{}, { cav1: 9 }], { cav1: 9 }), [{}, { cav1: 9 }]);
  assert.deepEqual(shareSurvivors([{ inf1: 5 }, { inf1: 5 }], {}), [{}, {}]);
  // More "survivors" than soldiers is not believed.
  assert.deepEqual(shareSurvivors([{ inf1: 5 }], { inf1: 50 }), [{ inf1: 5 }]);

  // Any numbers: the shares add up to what is left, and nobody gets more than he brought.
  let seed = 12345;
  const next = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  for (let round = 0; round < 500; round++) {
    const parts = Array.from({ length: 1 + next(5) }, () => ({ inf1: next(200), arc1: next(3) }));
    const brought = { inf1: parts.reduce((s, p) => s + p.inf1, 0), arc1: parts.reduce((s, p) => s + p.arc1, 0) };
    const left = { inf1: next(brought.inf1 + 1), arc1: next(brought.arc1 + 1) };
    const shares = shareSurvivors(parts, left);
    assert.equal(shares.reduce((s, p) => s + (p.inf1 ?? 0), 0), left.inf1);
    assert.equal(shares.reduce((s, p) => s + (p.arc1 ?? 0), 0), left.arc1);
    shares.forEach((share, i) => {
      assert.ok((share.inf1 ?? 0) <= parts[i]!.inf1 && (share.arc1 ?? 0) <= parts[i]!.arc1);
      assert.ok(Math.abs((share.inf1 ?? 0) - (parts[i]!.inf1 * left.inf1) / Math.max(1, brought.inf1)) < 1, 'within one soldier of the exact share');
    });
    assert.equal(armySize(left), shares.reduce((s, p) => s + armySize(p), 0));
  }
});
