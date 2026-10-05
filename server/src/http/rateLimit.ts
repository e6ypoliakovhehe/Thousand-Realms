/**
 * A limit on how often one caller may ask: a bucket of tokens per key. Every request takes
 * a token; tokens come back at a steady rate up to the size of the bucket. A caller who plays
 * the game never notices it; a script that hammers the server is told to slow down.
 */

export interface RateLimiter {
  /** Takes a token for the key. False = the bucket is empty, the request must be refused. */
  take(key: string, now: number): boolean;
  /** Keys remembered right now. */
  size(): number;
}

export interface RateLimit {
  /** Requests allowed at once after a quiet time. */
  burst: number;
  /** Requests per second allowed for ever. */
  perSec: number;
}

interface Bucket {
  tokens: number;
  at: number;
}

/** @param maxKeys buckets kept in memory; beyond that the fullest (the quietest callers) are forgotten. */
export function createRateLimiter(limit: RateLimit, maxKeys = 50_000): RateLimiter {
  const buckets = new Map<string, Bucket>();

  function prune(now: number): void {
    // A bucket that has filled up again says nothing: forgetting it changes no answer.
    for (const [key, bucket] of buckets) {
      if (bucket.tokens + ((now - bucket.at) / 1000) * limit.perSec >= limit.burst) buckets.delete(key);
    }
    // Still too many (a flood from countless addresses): the oldest go, the newest stay limited.
    for (const key of buckets.keys()) {
      if (buckets.size <= maxKeys / 2) break;
      buckets.delete(key);
    }
  }

  return {
    take(key, now) {
      let bucket = buckets.get(key);
      if (!bucket) {
        if (buckets.size >= maxKeys) prune(now);
        bucket = { tokens: limit.burst, at: now };
        buckets.set(key, bucket);
      } else {
        // A clock that steps back gives nothing and takes nothing.
        const elapsed = Math.max(0, now - bucket.at);
        bucket.tokens = Math.min(limit.burst, bucket.tokens + (elapsed / 1000) * limit.perSec);
        bucket.at = Math.max(bucket.at, now);
      }
      if (bucket.tokens < 1) return false;
      bucket.tokens -= 1;
      return true;
    },
    size: () => buckets.size,
  };
}
