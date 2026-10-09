/**
 * The fog of war counted once and kept (Р-106): a player's or an alliance's fog is read on every look
 * at the map and every check of a target, and counting it walks the fog rows, the scouts' roads and
 * the castles of every member. The game asks here first; `watch.ts` drops an entry when a write
 * changes what the fog is made of (a scout saw more, a member came or went, a banner or a fort, a
 * castle moved). While a scout rides, the band he opens grows with the clock, so such an entry lives
 * only `ttlMs` and is counted again after.
 */
import type { Fog } from '../../shared/src/fog.ts';

export interface FogCache {
  /** The fog kept under the key, or null when there is none or it has aged out. */
  get(key: string, now: number): Fog | null;
  /** Keeps the fog under the key: for good (`ttlMs` null) or for `ttlMs` of the clock. */
  put(key: string, fog: Fog, now: number, ttlMs: number | null): void;
  /** A player without an alliance sees differently now. */
  dropPlayer(playerId: number): void;
  /** The alliance sees differently now: every member reads its fog. */
  dropAlliance(allianceId: number): void;
  /** Entries kept, for the stats. */
  size(): number;
}

/** The key of a player's fog: his alliance's when he has one, since every member sees the same. */
export function fogKey(playerId: number, allianceId: number | null): string {
  return allianceId === null ? `p:${playerId}` : `a:${allianceId}`;
}

/** Entries beyond the limit push the oldest out: the cache never outgrows the number of groups looking. */
const DEFAULT_LIMIT = 4096;

export function createFogCache(limit = DEFAULT_LIMIT): FogCache {
  const kept = new Map<string, { fog: Fog; until: number }>();
  return {
    get(key, now) {
      const entry = kept.get(key);
      if (!entry) return null;
      if (now >= entry.until) {
        kept.delete(key);
        return null;
      }
      return entry.fog;
    },
    put(key, fog, now, ttlMs) {
      if (!kept.has(key) && kept.size >= limit) {
        const oldest = kept.keys().next().value;
        if (oldest !== undefined) kept.delete(oldest);
      }
      kept.delete(key);
      kept.set(key, { fog, until: ttlMs === null ? Infinity : now + ttlMs });
    },
    dropPlayer(playerId) {
      kept.delete(fogKey(playerId, null));
    },
    dropAlliance(allianceId) {
      kept.delete(fogKey(0, allianceId));
    },
    size() {
      return kept.size;
    },
  };
}
