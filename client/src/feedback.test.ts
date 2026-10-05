import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHOT_SIDE, fitSize } from './feedback.ts';

test('a screenshot is shrunk to its longest side, never enlarged', () => {
  assert.deepEqual(fitSize(1170, 2532, SHOT_SIDE), { width: 591, height: 1280 });
  assert.deepEqual(fitSize(2560, 1440, SHOT_SIDE), { width: 1280, height: 720 });
  assert.deepEqual(fitSize(390, 844, SHOT_SIDE), { width: 390, height: 844 });
  assert.deepEqual(fitSize(0, 0, SHOT_SIDE), { width: 1, height: 1 });
});
