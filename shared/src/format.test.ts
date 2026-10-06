import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAmount, formatCompact, formatCoords, formatDuration, formatHud, formatShare } from './format.ts';
import { withLang } from './i18n.ts';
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

test('HUD numbers: in full to 9 999, then K, M, B with four digits at most, never rounded up', () => {
  assert.equal(formatHud(0), '0');
  assert.equal(formatHud(8_450), `8${NBSP}450`);
  assert.equal(formatHud(9_999), `9${NBSP}999`);
  assert.equal(formatHud(10_000), '10K');
  assert.equal(formatHud(12_399), '12,3K');
  assert.equal(formatHud(647_000), '647K');
  assert.equal(formatHud(999_999), '999,9K');
  assert.equal(formatHud(1_000_000), '1M');
  assert.equal(formatHud(32_590_000), '32,5M');
  assert.equal(formatHud(999_999_999), '999,9M');
  assert.equal(formatHud(1_234_567_890), '1,2B');
  assert.equal(formatHud(9_876_543_210_000), '9876B');
  assert.equal(formatHud(-5), '0');
  assert.equal(formatHud(Number.NaN), '0');
  withLang('en', () => {
    assert.equal(formatHud(8_450), '8,450');
    assert.equal(formatHud(32_590_000), '32.5M');
    assert.equal(formatHud(647_000), '647K');
  });
  for (const value of [10_000, 123_456, 999_999, 54_321_000, 987_654_321, 5_555_555_555]) {
    const digits = formatHud(value).replace(/\D/g, '');
    assert.ok(digits.length <= 4, `${formatHud(value)} has more than four digits`);
  }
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

test('formatShare: one decimal, never rounded up', () => {
  const NBSP = String.fromCharCode(0xa0);
  assert.equal(formatShare(0.032), `3,2${NBSP}%`);
  assert.equal(formatShare(0.25), `25${NBSP}%`);
  assert.equal(formatShare(0.99999), `99,9${NBSP}%`);
  assert.equal(formatShare(1), `100${NBSP}%`);
  assert.equal(formatShare(0), `0${NBSP}%`);
  withLang('en', () => assert.equal(formatShare(0.032), '3.2%'));
});
