import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STEP_LEVELS, TIERS, lookFor, stepOf, tierOf } from './cityLook.ts';

test('the tiers cover every castle level from the first and never go back', () => {
  assert.equal(TIERS[0]!.from, 1);
  for (let i = 1; i < TIERS.length; i++) assert.ok(TIERS[i]!.from > TIERS[i - 1]!.from);
  let last = -1;
  for (let level = 1; level <= 30; level++) {
    const at = TIERS.indexOf(tierOf(level));
    assert.ok(at >= last, `tier does not fall at level ${level}`);
    last = at;
  }
  assert.equal(tierOf(1).name, 'village');
  assert.equal(tierOf(5).name, 'village');
  assert.equal(tierOf(6).name, 'town');
  assert.equal(tierOf(12).name, 'town');
  assert.equal(tierOf(13).name, 'city');
  assert.equal(tierOf(20).name, 'city');
  assert.equal(tierOf(21).name, 'capital');
  assert.equal(tierOf(30).name, 'capital');
});

test('the steps of detail come with the building level, one at each threshold', () => {
  assert.equal(stepOf(0), 0);
  assert.equal(stepOf(4), 0);
  assert.equal(stepOf(5), 1);
  assert.equal(stepOf(14), 2);
  assert.equal(stepOf(15), 3);
  assert.equal(stepOf(30), STEP_LEVELS.length);
  const look = lookFor(12, 7);
  assert.equal(look.tier.name, 'town');
  assert.equal(look.step, 1);
});

test('every tier names every colour', () => {
  for (const tier of TIERS) {
    for (const [key, value] of Object.entries(tier)) {
      if (key === 'name' || key === 'from') continue;
      assert.match(String(value), /^#[0-9A-Fa-f]{6}$/, `${tier.name}.${key}`);
    }
  }
});
