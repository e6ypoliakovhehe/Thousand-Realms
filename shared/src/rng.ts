/**
 * Deterministic hashing and random numbers.
 * Game logic never calls Math.random: every random value comes from a seed,
 * so any battle or any week of the economy can be replayed in a test.
 */

function mix(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Hash of (seed, x, y, salt) as an unsigned 32-bit integer. */
export function hashCoords(seed: number, x: number, y: number, salt = 0): number {
  let h = mix((seed + Math.imul(salt + 1, 0x9e3779b1)) | 0);
  h = mix((h + Math.imul(x, 0x85ebca6b)) | 0);
  h = mix((h + Math.imul(y, 0xc2b2ae35)) | 0);
  return h;
}

/** Hash of (seed, x, y, salt) as a float in [0, 1). */
export function hashUnit(seed: number, x: number, y: number, salt = 0): number {
  return hashCoords(seed, x, y, salt) / 4294967296;
}

/** Seeded generator (mulberry32). Returns floats in [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
