import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createErrorReporter, describeError } from './errorReport.ts';
import type { ErrorReport } from './errorReport.ts';

const ORIGIN = 'https://game.example';

test('an error is told by its words and the first lines of its stack, without the page address', () => {
  const error = new TypeError('city is undefined');
  error.stack = [
    'TypeError: city is undefined',
    `    at tick (${ORIGIN}/client/src/hud.ts:120:7)`,
    `    at ${ORIGIN}/client/src/main.ts:80:3`,
    '    at a (x:1:1)',
    '    at b (x:2:2)',
    '    at c (x:3:3)',
  ].join('\n');
  assert.deepEqual(describeError(error, ORIGIN), {
    message: 'TypeError: city is undefined',
    source: 'at tick (/client/src/hud.ts:120:7)\nat /client/src/main.ts:80:3\nat a (x:1:1)\nat b (x:2:2)',
  });
  // Safari and Firefox write the stack without the message line.
  const firefox = new Error('boom');
  firefox.stack = `tick@${ORIGIN}/client/src/hud.ts:120:7\n`;
  assert.deepEqual(describeError(firefox, ORIGIN), { message: 'Error: boom', source: 'tick@/client/src/hud.ts:120:7' });
  // Whatever else is thrown is told as it is, with the place the browser gave.
  assert.deepEqual(describeError('no', ORIGIN, `${ORIGIN}/client/src/map.ts:5:1`), { message: 'no', source: '/client/src/map.ts:5:1' });
  assert.deepEqual(describeError(42, ORIGIN), { message: 'Non-error thrown: 42', source: '' });
});

test('a page tells each kind of error once, and only a few in all', () => {
  const sent: ErrorReport[] = [];
  const report = createErrorReporter((r) => sent.push(r), ORIGIN, 3);
  report('a', 'x');
  report('a', 'x');
  report('a', 'y');
  report('');
  report('b');
  report('c');
  assert.deepEqual(sent.map((r) => r.message), ['a', 'a', 'b']);
  assert.deepEqual(sent.map((r) => r.source), ['x', 'y', '']);
});
