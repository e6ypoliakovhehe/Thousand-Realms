import { CHUNKS_PER_SIDE, CHUNK_SIZE, MAP_SIZE } from '../../../shared/src/map/constants.ts';
import { tileAt } from '../../../shared/src/map/generator.ts';
import { isBuildable } from '../../../shared/src/map/tiles.ts';
import { zoneAt } from '../../../shared/src/map/zones.ts';
import type { ZoneId } from '../../../shared/src/map/zones.ts';

/**
 * Where a new castle goes: on the outskirts, in the emptiest of a few sampled chunks.
 * Randomness comes from the caller, so placement can be replayed in tests.
 */

export interface PlacementWorld {
  seed: number;
  isOccupied(x: number, y: number): boolean;
  /** Castles inside the rectangle, borders included. */
  countCastles(x0: number, y0: number, x1: number, y1: number): number;
}

const SAMPLED_CHUNKS = 8;
const TRIES_PER_CHUNK = 60;

function isOutskirtsChunk(cx: number, cy: number): boolean {
  const x0 = cx * CHUNK_SIZE;
  const y0 = cy * CHUNK_SIZE;
  // The edge of the Midlands bends (Р-127): every tile of the chunk must lie outside it.
  for (let y = y0; y < y0 + CHUNK_SIZE; y++) {
    for (let x = x0; x < x0 + CHUNK_SIZE; x++) if (zoneAt(x, y) !== 'outskirts') return false;
  }
  return true;
}

const OUTSKIRTS_CHUNKS: readonly (readonly [number, number])[] = (() => {
  const list: [number, number][] = [];
  for (let cy = 0; cy < CHUNKS_PER_SIDE; cy++) {
    for (let cx = 0; cx < CHUNKS_PER_SIDE; cx++) {
      if (isOutskirtsChunk(cx, cy)) list.push([cx, cy]);
    }
  }
  return list;
})();

function freeTileIn(world: PlacementWorld, cx: number, cy: number, rng: () => number): { x: number; y: number } | null {
  for (let i = 0; i < TRIES_PER_CHUNK; i++) {
    const x = cx * CHUNK_SIZE + Math.floor(rng() * CHUNK_SIZE);
    const y = cy * CHUNK_SIZE + Math.floor(rng() * CHUNK_SIZE);
    if (isBuildable(tileAt(world.seed, x, y)) && !world.isOccupied(x, y)) return { x, y };
  }
  return null;
}

/** A free buildable tile on the outskirts, or null when none was found (the map is full). */
export function findCastleSpot(world: PlacementWorld, rng: () => number): { x: number; y: number } | null {
  const sampled: { cx: number; cy: number; castles: number }[] = [];
  for (let i = 0; i < SAMPLED_CHUNKS; i++) {
    const [cx, cy] = OUTSKIRTS_CHUNKS[Math.floor(rng() * OUTSKIRTS_CHUNKS.length)]!;
    const x0 = cx * CHUNK_SIZE;
    const y0 = cy * CHUNK_SIZE;
    sampled.push({ cx, cy, castles: world.countCastles(x0, y0, x0 + CHUNK_SIZE - 1, y0 + CHUNK_SIZE - 1) });
  }
  sampled.sort((a, b) => a.castles - b.castles);
  for (const chunk of sampled) {
    const spot = freeTileIn(world, chunk.cx, chunk.cy, rng);
    if (spot) return spot;
  }
  return null;
}

const TRIES_NEAR = 80;

/**
 * A free buildable tile no farther than `radius` from (x, y) on either axis, never right next
 * to it: a friend's castle goes beside the inviter's. Null when nothing was found nearby.
 */
export function findSpotNear(world: PlacementWorld, x: number, y: number, radius: number, rng: () => number): { x: number; y: number } | null {
  for (let i = 0; i < TRIES_NEAR; i++) {
    const tx = x + Math.floor(rng() * (2 * radius + 1)) - radius;
    const ty = y + Math.floor(rng() * (2 * radius + 1)) - radius;
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) continue;
    if (Math.max(Math.abs(tx - x), Math.abs(ty - y)) < 2) continue;
    if (isBuildable(tileAt(world.seed, tx, ty)) && !world.isOccupied(tx, ty)) return { x: tx, y: ty };
  }
  return null;
}

export const OUTSKIRTS_CHUNK_COUNT = OUTSKIRTS_CHUNKS.length;

/**
 * Chunks each zone touches: a teleport looks for its tile in them (Р-146). Counted when first asked, by a
 * few points of each chunk: a chunk the zone only grazes may be missed, which costs nothing but its tiles.
 */
const zoneChunks = new Map<ZoneId, readonly (readonly [number, number])[]>();

function chunksOf(zone: ZoneId): readonly (readonly [number, number])[] {
  let list = zoneChunks.get(zone);
  if (list) return list;
  const found: [number, number][] = [];
  for (let cy = 0; cy < CHUNKS_PER_SIDE; cy++) {
    for (let cx = 0; cx < CHUNKS_PER_SIDE; cx++) {
      let touches = false;
      for (let i = 0; i <= ZONE_PROBES && !touches; i++) {
        for (let j = 0; j <= ZONE_PROBES; j++) {
          const x = Math.min(MAP_SIZE - 1, cx * CHUNK_SIZE + Math.floor((i * (CHUNK_SIZE - 1)) / ZONE_PROBES));
          const y = Math.min(MAP_SIZE - 1, cy * CHUNK_SIZE + Math.floor((j * (CHUNK_SIZE - 1)) / ZONE_PROBES));
          if (zoneAt(x, y) === zone) {
            touches = true;
            break;
          }
        }
      }
      if (touches) found.push([cx, cy]);
    }
  }
  zoneChunks.set(zone, (list = found));
  return list;
}

const TRIES_IN_ZONE = 200;
/** Points along each side of a chunk where its zones are looked at: (ZONE_PROBES + 1)² of them. */
const ZONE_PROBES = 4;

/**
 * A free buildable tile of the zone that `accept` takes too (not another alliance's land, a road open
 * to the player), for the random teleport (Р-146). Null when none was found in a couple of hundred tries.
 */
export function findSpotInZone(
  world: PlacementWorld,
  zone: ZoneId,
  rng: () => number,
  accept: (x: number, y: number) => boolean,
): { x: number; y: number } | null {
  const chunks = chunksOf(zone);
  if (chunks.length === 0) return null;
  for (let i = 0; i < TRIES_IN_ZONE; i++) {
    const [cx, cy] = chunks[Math.floor(rng() * chunks.length)]!;
    const x = cx * CHUNK_SIZE + Math.floor(rng() * CHUNK_SIZE);
    const y = cy * CHUNK_SIZE + Math.floor(rng() * CHUNK_SIZE);
    if (x >= MAP_SIZE || y >= MAP_SIZE || zoneAt(x, y) !== zone) continue;
    if (isBuildable(tileAt(world.seed, x, y)) && !world.isOccupied(x, y) && accept(x, y)) return { x, y };
  }
  return null;
}
