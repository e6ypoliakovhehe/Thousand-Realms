import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRateLimiter } from './rateLimit.ts';

test('a bucket lets a burst through, then the steady rate, and fills up again in quiet time', () => {
  const limiter = createRateLimiter({ burst: 5, perSec: 2 });
  let now = 1000;
  const taken = (n: number): number => {
    let ok = 0;
    for (let i = 0; i < n; i++) if (limiter.take('a', now)) ok++;
    return ok;
  };
  assert.equal(taken(10), 5, 'the burst');
  assert.equal(taken(3), 0, 'the bucket is empty');
  now += 1000;
  assert.equal(taken(10), 2, 'two tokens came back in a second');
  now += 60_000;
  assert.equal(taken(10), 5, 'never more than the bucket holds');
  // Another caller has a bucket of his own.
  assert.equal(limiter.take('b', now), true);
  // A clock that steps back gives nothing for free.
  now -= 30_000;
  assert.equal(taken(3), 0);
  now += 30_000 + 500;
  assert.equal(taken(3), 1);
});

test('the limiter forgets quiet callers and never grows without end', () => {
  const limiter = createRateLimiter({ burst: 2, perSec: 1 }, 100);
  let now = 0;
  for (let i = 0; i < 100; i++) limiter.take(`quiet-${i}`, now);
  assert.equal(limiter.size(), 100);
  // Much later a new caller comes: the old buckets have filled up and are dropped.
  now += 60_000;
  limiter.take('new', now);
  assert.equal(limiter.size(), 1);

  // A flood of fresh addresses, all empty buckets, within one moment: still bounded.
  for (let i = 0; i < 1000; i++) {
    limiter.take(`flood-${i}`, now);
    limiter.take(`flood-${i}`, now);
  }
  assert.ok(limiter.size() <= 100, String(limiter.size()));
  // A caller who is being limited right now stays limited after the pruning.
  assert.equal(limiter.take('flood-999', now), false);
});
