import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAmount, formatCompact, formatCoords, formatDuration } from './format.ts';
import { counted, plural } from './format.ts';

const NBSP = String.fromCharCode(0xa0);

test('durations use at most two units', () => {
  assert.equal(formatDuration(0), '0 с');
  assert.equal(formatDuration(400), '1 с');
  assert.equal(formatDuration(45_000), '45 с');
  assert.equal(formatDuration(60_000), '1 мин');
  assert.equal(formatDuration(245_000), '4 мин 5 с');
  assert.equal(formatDuration(3_600_000), '1 ч');
  assert.equal(formatDuration(12_000_000), '3 ч 20 мин');
  assert.equal(formatDuration(86_400_000), '1 д');
  assert.equal(formatDuration(187_200_000), '2 д 4 ч');
  assert.equal(formatDuration(-5), '0 с');
});

test('a countdown never shows zero while time remains', () => {
  assert.equal(formatDuration(1), '1 с');
  assert.equal(formatDuration(59_001), '1 мин');
});

test('unit borders never show 60 minutes or 24 hours, and days round up', () => {
  assert.equal(formatDuration(3_599_001), '1 ч');
  assert.equal(formatDuration(86_340_001), '1 д');
  assert.equal(formatDuration(24 * 3_600_000 + 29 * 60_000), '1 д 1 ч');
  assert.equal(formatDuration(47 * 3_600_000 + 31 * 60_000), '2 д');
  assert.equal(formatDuration(Number.NaN), '0 с');
  assert.equal(formatAmount(Number.NaN), '0');
});

test('amounts are floored and grouped', () => {
  assert.equal(formatAmount(0), '0');
  assert.equal(formatAmount(999.99), '999');
  assert.equal(formatAmount(1234567), `1${NBSP}234${NBSP}567`);
  assert.equal(formatAmount(-3), '0');
});

test('compact amounts never round up past what the player has', () => {
  assert.equal(formatCompact(9_999), `9${NBSP}999`);
  assert.equal(formatCompact(12_345), '12,3 тыс.');
  assert.equal(formatCompact(12_999), '12,9 тыс.');
  assert.equal(formatCompact(400_000), '400 тыс.');
  assert.equal(formatCompact(1_250_000), '1,2 млн');
});

test('plural picks the Russian form for the count', () => {
  const forms = ['воин', 'воина', 'воинов'] as const;
  const expected: Record<number, string> = { 0: 'воинов', 1: 'воин', 2: 'воина', 4: 'воина', 5: 'воинов', 11: 'воинов', 12: 'воинов', 14: 'воинов', 21: 'воин', 22: 'воина', 25: 'воинов', 101: 'воин', 111: 'воинов', 112: 'воинов', 1000: 'воинов' };
  for (const [n, word] of Object.entries(expected)) assert.equal(plural(Number(n), forms), word, n);
  assert.equal(counted(1, forms), '1 воин');
  assert.equal(counted(23, forms), '23 воина');
});

test('a tile is named by both axes and the pair never breaks across lines', () => {
  assert.equal(formatCoords(512, 204), `X:512${NBSP}Y:204`);
  assert.equal(formatCoords(0, 999), `X:0${NBSP}Y:999`);
});
