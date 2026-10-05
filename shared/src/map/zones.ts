import { MAP_SIZE } from './constants.ts';

export const ZONE_IDS = ['outskirts', 'midlands', 'heart', 'throne'] as const;
export type ZoneId = (typeof ZONE_IDS)[number];

export interface ZoneDef {
  id: ZoneId;
  name: string;
  /** Side of the centered square that bounds the zone from outside. */
  squareSize: number;
  /** Castle level needed to settle here; null = castles are not allowed. */
  minCastleLevel: number | null;
}

/**
 * Four square rings around the center (500:500).
 * Tile counts: outskirts 510 000, midlands 330 000, heart 145 600, throne 14 400.
 */
export const ZONES: Record<ZoneId, ZoneDef> = {
  outskirts: { id: 'outskirts', name: 'Окраины', squareSize: 1000, minCastleLevel: 1 },
  midlands: { id: 'midlands', name: 'Срединные земли', squareSize: 700, minCastleLevel: 10 },
  heart: { id: 'heart', name: 'Сердце королевства', squareSize: 400, minCastleLevel: 17 },
  throne: { id: 'throne', name: 'Тронные земли', squareSize: 120, minCastleLevel: null },
};

export function inBounds(x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < MAP_SIZE && y < MAP_SIZE;
}

/** First tile index of a centered square of the given side. */
export function squareStart(size: number): number {
  return (MAP_SIZE - size) / 2;
}

function inCenteredSquare(x: number, y: number, size: number): boolean {
  const lo = squareStart(size);
  const hi = lo + size;
  return x >= lo && x < hi && y >= lo && y < hi;
}

export function zoneAt(x: number, y: number): ZoneId {
  if (inCenteredSquare(x, y, ZONES.throne.squareSize)) return 'throne';
  if (inCenteredSquare(x, y, ZONES.heart.squareSize)) return 'heart';
  if (inCenteredSquare(x, y, ZONES.midlands.squareSize)) return 'midlands';
  return 'outskirts';
}
