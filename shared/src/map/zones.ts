import { hashUnit } from '../rng.ts';
import { MAP_SIZE } from './constants.ts';

export const ZONE_IDS = ['outskirts', 'midlands', 'heart', 'throne'] as const;
export type ZoneId = (typeof ZONE_IDS)[number];

export interface ZoneDef {
  id: ZoneId;
  name: string;
  /**
   * How far the zone reaches from the centre, in tiles: the middle of its border, which bends in
   * and out of this line (see `zoneEdge`). The Outskirts run to the edge of the map.
   */
  reach: number;
  /** Castle level needed to settle here; null = castles are not allowed. */
  minCastleLevel: number | null;
}

/**
 * Four rings around the centre (500:500), each the land inside a ridge (borders.ts). The rings
 * have no straight sides: their edges wander in and out like a coast (Р-127).
 * Tile counts, roughly: outskirts 464 000, midlands 366 000, heart 153 000, throne 17 000.
 */
export const ZONES: Record<ZoneId, ZoneDef> = {
  outskirts: { id: 'outskirts', name: 'Окраины', reach: MAP_SIZE / 2, minCastleLevel: 1 },
  midlands: { id: 'midlands', name: 'Срединные земли', reach: 380, minCastleLevel: 10 },
  heart: { id: 'heart', name: 'Сердце королевства', reach: 214, minCastleLevel: 17 },
  throne: { id: 'throne', name: 'Тронные земли', reach: 68, minCastleLevel: null },
};

/** The rings from the outside in: the edge of each is the border of a zone. */
export const RINGS = ['midlands', 'heart', 'throne'] as const;
export type RingId = (typeof RINGS)[number];

/** How far each edge bends in and out of its line, as a share of the reach. */
const BEND: Record<RingId, number> = { midlands: 0.08, heart: 0.11, throne: 0.08 };

/** The zone shapes are the same in every world: a fixed seed, not the world's. */
const SHAPE_SEED = 20261006;

/** Waves along the edge of a ring: how many times each goes round, and how strongly. */
const WAVES: readonly (readonly [number, number])[] = [
  [2, 0.4],
  [3, 0.28],
  [5, 0.16],
  [8, 0.1],
  [13, 0.06],
];
const PHASES: Record<RingId, number[]> = {
  midlands: WAVES.map((_, i) => hashUnit(SHAPE_SEED, i, 1, 3) * Math.PI * 2),
  heart: WAVES.map((_, i) => hashUnit(SHAPE_SEED, i, 2, 3) * Math.PI * 2),
  throne: WAVES.map((_, i) => hashUnit(SHAPE_SEED, i, 3, 3) * Math.PI * 2),
};

/** How far out the edge of the ring lies in the direction `angle`. */
export function zoneEdge(ring: RingId, angle: number): number {
  let wave = 0;
  const phases = PHASES[ring];
  for (let i = 0; i < WAVES.length; i++) wave += WAVES[i]![1] * Math.sin(WAVES[i]![0] * angle + phases[i]!);
  return ZONES[ring].reach * (1 + BEND[ring] * wave);
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Small wobble of the land, so no edge runs smooth for long. */
function wobble(x: number, y: number, salt: number): number {
  const cell = 23;
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const sx = smooth(x / cell - gx);
  const sy = smooth(y / cell - gy);
  const a = hashUnit(SHAPE_SEED, gx, gy, salt);
  const b = hashUnit(SHAPE_SEED, gx + 1, gy, salt);
  const c = hashUnit(SHAPE_SEED, gx, gy + 1, salt);
  const d = hashUnit(SHAPE_SEED, gx + 1, gy + 1, salt);
  return (a + (b - a) * sx + (c + (d - c) * sx - (a + (b - a) * sx)) * sy) * 2 - 1;
}
const WOBBLE = 4;

/**
 * Where the tile lies among the rings: its distance from the centre (a rounded square, so the map
 * corners stay in the Outskirts) and its direction. The edges are compared with this distance.
 */
export function zonePlace(x: number, y: number): { distance: number; angle: number } {
  const dx = x + 0.5 - MAP_SIZE / 2 + WOBBLE * wobble(x, y, 1);
  const dy = y + 0.5 - MAP_SIZE / 2 + WOBBLE * wobble(x, y, 2);
  return { distance: Math.sqrt(Math.sqrt(dx ** 4 + dy ** 4)), angle: Math.atan2(dy, dx) };
}

export function inBounds(x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < MAP_SIZE && y < MAP_SIZE;
}

export function zoneAt(x: number, y: number): ZoneId {
  const { distance, angle } = zonePlace(x, y);
  if (distance < zoneEdge('throne', angle)) return 'throne';
  if (distance < zoneEdge('heart', angle)) return 'heart';
  if (distance < zoneEdge('midlands', angle)) return 'midlands';
  return 'outskirts';
}

/**
 * How far out the tile lies, from 0 in the throne lands to 1 at the far Outskirts: the share
 * follows the bends of the edges, so the land fades ring by ring (the colour of the ground).
 */
export function landShare(x: number, y: number): number {
  const { distance, angle } = zonePlace(x, y);
  const throne = zoneEdge('throne', angle);
  const heart = zoneEdge('heart', angle);
  const midlands = zoneEdge('midlands', angle);
  if (distance < throne) return 0;
  if (distance < heart) return (0.32 * (distance - throne)) / (heart - throne);
  if (distance < midlands) return 0.32 + (0.34 * (distance - heart)) / (midlands - heart);
  return Math.min(1, 0.66 + (0.34 * (distance - midlands)) / (560 - midlands));
}
