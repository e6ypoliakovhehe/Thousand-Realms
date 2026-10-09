import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CROWNED, CROWN_LEVEL, STEP_LEVELS, TIERS, lookFor, stepOf, tierOf } from './cityLook.ts';

test('the tiers cover every castle level from the first and never go back', () => {
  assert.equal(TIERS[0]!.from, 1);
  for (let i = 1; i < TIERS.length; i++) assert.ok(TIERS[i]!.from > TIERS[i - 1]!.from);
  let last = -1;
  for (let level = 1; level <= 30; level++) {
    const at = TIERS.findIndex((tier) => tier.name === tierOf(level).name);
    assert.ok(at >= last, `tier does not fall at level ${level}`);
    last = at;
  }
  // A new tier every six castle levels (Р-157).
  const expected: [number, number, string][] = [
    [1, 6, 'village'],
    [7, 12, 'town'],
    [13, 18, 'city'],
    [19, 24, 'fortress'],
    [25, 30, 'capital'],
  ];
  assert.equal(TIERS.length, expected.length);
  for (const [from, to, name] of expected) {
    assert.equal(tierOf(from).name, name, `level ${from}`);
    assert.equal(tierOf(to).name, name, `level ${to}`);
  }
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
      if (key === 'name' || key === 'from' || typeof value === 'boolean') continue;
      assert.match(String(value), /^#[0-9A-Fa-f]{6}$/, `${tier.name}.${key}`);
    }
  }
});

test('the last castle level is the capital crowned: the same tier, gilded', () => {
  assert.equal(CROWN_LEVEL, 30);
  assert.equal(tierOf(29), TIERS[TIERS.length - 1]);
  assert.equal(tierOf(30), CROWNED);
  assert.equal(tierOf(30).name, 'capital');
  assert.notEqual(tierOf(30).roof, tierOf(29).roof);
  assert.notEqual(tierOf(30).banner, tierOf(29).banner);
  assert.ok(tierOf(30).keepRoof, 'the crowned keep is gilded');
  assert.equal(tierOf(29).keepRoof, undefined);
});
