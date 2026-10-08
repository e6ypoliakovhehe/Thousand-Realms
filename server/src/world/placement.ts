import { CHUNKS_PER_SIDE, CHUNK_SIZE, MAP_SIZE } from '../../../shared/src/map/constants.ts';
import { tileAt } from '../../../shared/src/map/generator.ts';
import { isBuildable } from '../../../shared/src/map/tiles.ts';
import { zoneAt } from '../../../shared/src/map/zones.ts';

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

const TRIES_IN_ZONE = 20_000;

/**
 * A free buildable tile of the zone `zone`, at least `away` tiles from (x, y) on either axis: where a
 * castle goes after a change of identity (Р-145), on land like its old one and far from it. Tiles are
 * tried at random over the whole map; when none so far is found, any free tile of the zone will do.
 */
export function findSpotInZone(world: PlacementWorld, zone: string, x: number, y: number, away: number, rng: () => number): { x: number; y: number } | null {
  let near: { x: number; y: number } | null = null;
  for (let i = 0; i < TRIES_IN_ZONE; i++) {
    const tx = Math.floor(rng() * MAP_SIZE);
    const ty = Math.floor(rng() * MAP_SIZE);
    if (zoneAt(tx, ty) !== zone || !isBuildable(tileAt(world.seed, tx, ty)) || world.isOccupied(tx, ty)) continue;
    if (Math.max(Math.abs(tx - x), Math.abs(ty - y)) >= away) return { x: tx, y: ty };
    if (!near && (tx !== x || ty !== y)) near = { x: tx, y: ty };
  }
  return near;
}
