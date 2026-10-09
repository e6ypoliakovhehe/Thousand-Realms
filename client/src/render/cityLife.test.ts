import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CITY, GATE_Y, YARD_FROM, insideCity } from '../cityLayout.ts';
import { GATE_LANE, RING_LANE, ROAD, cartsAt, lifeCounts, smokeAt, walkersAt } from './cityLife.ts';

test('walkers stay on the lanes inside the city and the same minute gives the same picture', () => {
  for (const t of [0, 12345, 987654, 3_600_000]) {
    const a = walkersAt(t, 8);
    const b = walkersAt(t, 8);
    assert.deepEqual(a, b);
    assert.equal(a.length, 8);
    for (const w of a) {
      assert.ok(insideCity(w.x, w.y, -0.5), `walker at ${w.x}:${w.y} is in the city`);
      // On the ring or on the gate lane, give or take the step aside.
      const onRing = Math.abs(w.x - RING_LANE[0]![0]) < 0.3 || Math.abs(w.x - RING_LANE[1]![0]) < 0.3 || Math.abs(w.y - RING_LANE[0]![1]) < 0.3 || Math.abs(w.y - RING_LANE[2]![1]) < 0.3;
      const onLane = Math.abs(w.y - GATE_Y) < 0.3 && w.x >= GATE_LANE[0]![0] - 0.3 && w.x <= CITY + 0.5;
      assert.ok(onRing || onLane, `walker at ${w.x}:${w.y} is on a lane`);
      assert.ok(Math.abs(w.dx) + Math.abs(w.dy) >= 1, 'a walker faces somewhere');
    }
  }
  // Walkers move.
  assert.notDeepEqual(walkersAt(0, 2), walkersAt(2000, 2));
});

test('carts roll along the road between the gate and the fields, loaded on the way back', () => {
  let outward = 0;
  let homeward = 0;
  for (let t = 0; t < 120_000; t += 500) {
    for (const c of cartsAt(t, 2)) {
      assert.ok(Math.abs(c.y - GATE_Y - 0.18) < 0.01, 'the cart keeps to the road');
      assert.ok(c.x >= ROAD[0]![0] - 0.2 && c.x <= YARD_FROM + 2.7, `the cart at ${c.x} is between the gate and the fields`);
      if (c.loaded) homeward++;
      else outward++;
    }
  }
  assert.ok(outward > 0 && homeward > 0);
});

test('smoke rises from every chimney and fades', () => {
  const puffs = smokeAt(5000, [{ x: 1, y: 1, z: 1.5 }, { x: 4, y: 4, z: 2 }]);
  assert.equal(puffs.length, 6);
  for (const p of puffs) {
    assert.ok(p.z > 1.5 && p.alpha >= 0 && p.alpha <= 0.55 && p.r > 0);
  }
  assert.deepEqual(smokeAt(777, [{ x: 0, y: 0, z: 1 }]), smokeAt(777, [{ x: 0, y: 0, z: 1 }]));
  assert.deepEqual(lifeCounts(1), { walkers: 2, carts: 1 });
  assert.ok(lifeCounts(20).walkers > lifeCounts(5).walkers);
});
