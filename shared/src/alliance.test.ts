import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import {
  allianceNameKey,
  applyHelp,
  askHelp,
  canFound,
  canKick,
  canManage,
  cleanAllianceName,
  cleanAllianceTag,
  cleanText,
  helpCutMs,
  helpLimit,
  canSetRank,
  isAllianceRank,
  isHelpKind,
} from './alliance.ts';
import { validateBalance } from './balance/validate.ts';
import { advance, createCity, finishedOrders, nextOrderEnd } from './city.ts';
import type { CityState } from './city.ts';

const balance = loadBalance();

test('names and tags: what is kept and what is refused', () => {
  assert.equal(cleanAllianceName('  Северные   волки '), 'Северные волки');
  assert.equal(cleanAllianceName('Iron-Fist 7'), 'Iron-Fist 7');
  assert.equal(cleanAllianceName('Ａｂｃ'), 'Abc', 'wide letters are folded to plain ones');
  for (const bad of ['', 'ab', 'x'.repeat(21), ' - ', '-волки', 'волки-', 'Вол<b>ки', 'a\u0000bc', 'волки!', '🙂🙂🙂', 5, null, undefined, ['abc'], { toString: () => 'abc' }]) {
    assert.equal(cleanAllianceName(bad), null, JSON.stringify(bad));
  }
  assert.equal(cleanAllianceTag(' вк '), 'ВК');
  assert.equal(cleanAllianceTag('a1b2'), 'A1B2');
  for (const bad of ['', 'a', 'abcde', 'a b', 'a-b', '[x]', '🙂🙂', 12, null, undefined]) {
    assert.equal(cleanAllianceTag(bad), null, JSON.stringify(bad));
  }
  assert.equal(allianceNameKey('ВОЛКИ Севера'), allianceNameKey('волки севера'));
  assert.notEqual(allianceNameKey('Волки'), allianceNameKey('Волк'));

  assert.equal(cleanText('  привет,\n\tмир\u0007  ', 300), 'привет, мир');
  assert.equal(cleanText('a'.repeat(400), 300)!.length, 300);
  assert.equal(cleanText('🙂'.repeat(10), 4), '🙂🙂🙂🙂', 'cut by whole characters');
  assert.equal(cleanText('   ', 300), '');
  for (const bad of [5, null, undefined, {}, ['x']]) assert.equal(cleanText(bad, 300), null);
});

test('ranks: who manages and who may remove whom', () => {
  assert.equal(canManage(5), true);
  assert.equal(canManage(4), true);
  assert.equal(canManage(1), false);
  assert.equal(canKick(5, 4), true);
  assert.equal(canKick(5, 1), true);
  assert.equal(canKick(4, 1), true);
  assert.equal(canKick(4, 4), false);
  assert.equal(canKick(4, 5), false);
  assert.equal(canKick(1, 1), false);
  assert.equal(canKick(5, 5), false);
  assert.equal(canManage(3), false);
  assert.equal(canKick(3, 1), false, 'R3 removes nobody');
  assert.equal(isAllianceRank(4), true);
  for (const bad of ['king', '', '5', 0, 6, 2.5, null, 'constructor']) assert.equal(isAllianceRank(bad), false);
  // Ranks are moved only below oneself; R5 is never given this way.
  assert.equal(canSetRank(5, 1, 4), true);
  assert.equal(canSetRank(5, 4, 1), true);
  assert.equal(canSetRank(4, 1, 3), true);
  assert.equal(canSetRank(4, 3, 2), true);
  assert.equal(canSetRank(4, 1, 4), false, 'an officer makes no officers');
  assert.equal(canSetRank(4, 4, 1), false, 'nor demotes his equal');
  assert.equal(canSetRank(3, 1, 2), false, 'R3 moves nobody');
  assert.equal(canSetRank(5, 2, 2), false);
  assert.equal(isHelpKind('build'), true);
  assert.equal(isHelpKind('training'), false);
});

function busy(patch: Partial<CityState> = {}): CityState {
  return {
    ...createCity(balance, 0),
    buildings: { castle: 3, embassy: 2, academy: 1 },
    buildQueue: { building: 'farm', toLevel: 1, startedAt: 1000, finishAt: 1000 + 3_600_000 },
    researchQueue: { research: 'farming', toLevel: 1, startedAt: 2000, finishAt: 2000 + 100_000 },
    ...patch,
  };
}

test('an alliance is founded with an embassy; the embassy lets more allies help', () => {
  assert.equal(canFound(createCity(balance, 0), balance), false);
  assert.equal(canFound(busy(), balance), true);
  assert.equal(helpLimit(createCity(balance, 0), balance), balance.alliance.helpBase);
  assert.equal(helpLimit(busy(), balance), balance.alliance.helpBase + 2 * balance.alliance.helpPerEmbassyLevel);
});

test('help is asked once per order and every help cuts the same order, never below now', () => {
  const city = busy();
  assert.deepEqual(askHelp({ ...city, buildQueue: null }, balance, 'build'), { ok: false, reason: 'no_order' });
  const asked = askHelp(city, balance, 'build');
  assert.ok(asked.ok);
  const max = helpLimit(city, balance);
  assert.deepEqual(asked.city.buildQueue!.help, { count: 0, max });
  assert.equal(asked.startedAt, 1000);
  assert.equal(asked.city.researchQueue!.help, undefined, 'the other order is not touched');
  assert.equal(city.buildQueue!.help, undefined, 'the input is not changed');
  assert.deepEqual(askHelp(asked.city, balance, 'build'), { ok: false, reason: 'already_asked' });

  // One per cent of an hour is less than the minimum: the minimum is cut.
  const cut = helpCutMs(balance, city.buildQueue!);
  assert.equal(cut, Math.max(balance.alliance.helpCutMinSec * 1000, 36_000));
  const once = applyHelp(asked.city, balance, 'build', 1000, 5000);
  assert.ok(once);
  assert.equal(once.finishAt, city.buildQueue!.finishAt - cut);
  assert.equal(once.count, 1);
  assert.deepEqual(once.city.buildQueue!.help, { count: 1, max });
  assert.equal(once.city.buildQueue!.startedAt, 1000, 'the order is still the same order');
  // The owner is told nothing yet: the order has moved, not ended.
  assert.deepEqual(finishedOrders(asked.city, once.city), []);
  assert.equal(nextOrderEnd(once.city), Math.min(once.finishAt, once.city.researchQueue!.finishAt));

  // Help for another order, an order nobody asked about, or an order that is gone: nothing.
  assert.equal(applyHelp(asked.city, balance, 'build', 999, 5000), null);
  assert.equal(applyHelp(asked.city, balance, 'research', 2000, 5000), null);
  assert.equal(applyHelp({ ...asked.city, buildQueue: null }, balance, 'build', 1000, 5000), null);

  // All the help an order may have, and not one more.
  let current = asked.city;
  for (let i = 0; i < max; i++) current = applyHelp(current, balance, 'build', 1000, 5000)!.city;
  assert.equal(current.buildQueue!.help!.count, max);
  assert.ok(current.buildQueue!.finishAt < city.buildQueue!.finishAt);
  assert.equal(applyHelp(current, balance, 'build', 1000, 5000), null);

  // A short order: the help ends it right now, and not in the past.
  const short = askHelp(city, balance, 'research');
  assert.ok(short.ok);
  const now = 2000 + 70_000;
  const ended = applyHelp(short.city, balance, 'research', 2000, now)!;
  assert.equal(ended.finishAt, now);
  const done = advance(ended.city, balance, now);
  assert.equal(done.researchQueue, null);
  assert.equal(done.research?.farming, 1);
  assert.deepEqual(finishedOrders(ended.city, done).map((o) => o.kind), ['research']);
});

test('broken alliance tables are refused', () => {
  const cases: [string, (b: any) => void, RegExp][] = [
    ['no alliance', (b) => delete b.alliance, /alliance/],
    ['one member', (b) => (b.alliance.maxMembers = 1), /maxMembers/],
    ['embassy level', (b) => (b.alliance.createEmbassyLevel = 99), /createEmbassyLevel/],
    ['cut', (b) => (b.alliance.helpCutPct = 80), /helpCutPct/],
    ['negative help', (b) => (b.alliance.helpBase = -1), /helpBase/],
    ['chat', (b) => (b.alliance.chatKeep = 0), /chatKeep/],
  ];
  for (const [name, breakIt, pattern] of cases) {
    const copy = structuredClone(balance) as any;
    breakIt(copy);
    assert.throws(() => validateBalance(copy), pattern, name);
  }
});
