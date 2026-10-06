import { CHUNK_SIZE, CHUNKS_PER_SIDE, MAP_SIZE } from './map/constants.ts';
import { routePoint } from './map/route.ts';

/**
 * The fog of war (Р-106). The map is covered until the player has seen it: the land around his
 * castle and of his allies' castles, and what his scouts and theirs rode through. The fog is kept
 * in cells of FOG_CELL × FOG_CELL tiles; a cell is either seen or not, and a seen cell stays seen.
 *
 * A fog is a bitset of FOG_SIDE × FOG_SIDE cells, row by row, the lowest bit first. The server
 * keeps what scouts saw as one 25-bit mask per player and chunk (a chunk is 5 × 5 cells).
 */

/** Tiles on a side of one cell of the fog. A chunk holds a whole number of cells. */
export const FOG_CELL = 5;
export const FOG_SIDE = MAP_SIZE / FOG_CELL;
/** Cells on a side of a chunk. */
export const FOG_CELLS_PER_CHUNK = CHUNK_SIZE / FOG_CELL;
const CELL_COUNT = FOG_SIDE * FOG_SIDE;
/** Every cell of a chunk seen. */
export const FULL_CHUNK_MASK = 2 ** (FOG_CELLS_PER_CHUNK * FOG_CELLS_PER_CHUNK) - 1;

export type Fog = Uint8Array;

/** A map nobody has seen. */
export function emptyFog(): Fog {
  return new Uint8Array(CELL_COUNT / 8);
}

function setCell(fog: Fog, cx: number, cy: number): void {
  if (cx < 0 || cy < 0 || cx >= FOG_SIDE || cy >= FOG_SIDE) return;
  const i = cy * FOG_SIDE + cx;
  fog[i >> 3]! |= 1 << (i & 7);
}

/** Is the cell (in cells, not tiles) seen? Outside the map nothing is. */
export function cellSeen(fog: Fog, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= FOG_SIDE || cy >= FOG_SIDE) return false;
  const i = cy * FOG_SIDE + cx;
  return (fog[i >> 3]! & (1 << (i & 7))) !== 0;
}

/** Is the tile seen? */
export function sees(fog: Fog, x: number, y: number): boolean {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  return cellSeen(fog, Math.floor(x / FOG_CELL), Math.floor(y / FOG_CELL));
}

/**
 * Opens every cell whose middle lies within `radius` tiles of the middle of tile (x, y), and
 * always the cell of the tile itself.
 */
export function revealCircle(fog: Fog, x: number, y: number, radius: number): void {
  const px = x + 0.5;
  const py = y + 0.5;
  setCell(fog, Math.floor(x / FOG_CELL), Math.floor(y / FOG_CELL));
  const c0x = Math.floor((px - radius) / FOG_CELL);
  const c1x = Math.floor((px + radius) / FOG_CELL);
  const c0y = Math.floor((py - radius) / FOG_CELL);
  const c1y = Math.floor((py + radius) / FOG_CELL);
  for (let cy = c0y; cy <= c1y; cy++) {
    for (let cx = c0x; cx <= c1x; cx++) {
      const mx = (cx + 0.5) * FOG_CELL;
      const my = (cy + 0.5) * FOG_CELL;
      if ((mx - px) ** 2 + (my - py) ** 2 <= radius * radius) setCell(fog, cx, cy);
    }
  }
}

/** Opens every cell that touches the rectangle of tiles from (x0, y0) to (x1, y1). */
export function revealRect(fog: Fog, x0: number, y0: number, x1: number, y1: number): void {
  for (let cy = Math.floor(y0 / FOG_CELL); cy <= Math.floor(y1 / FOG_CELL); cy++) {
    for (let cx = Math.floor(x0 / FOG_CELL); cx <= Math.floor(x1 / FOG_CELL); cx++) setCell(fog, cx, cy);
  }
}

/** Opens a band `radius` tiles wide on each side of the straight road between two tiles. */
export function revealPath(fog: Fog, fromX: number, fromY: number, toX: number, toY: number, radius: number): void {
  const length = Math.hypot(toX - fromX, toY - fromY);
  // A step of half a cell misses no cell the band touches.
  const steps = Math.max(1, Math.ceil(length / (FOG_CELL / 2)));
  for (let i = 0; i <= steps; i++) {
    const k = i / steps;
    revealCircle(fog, Math.round(fromX + (toX - fromX) * k), Math.round(fromY + (toY - fromY) * k), radius);
  }
}

/** Index of a chunk as the map counts them: `cy * CHUNKS_PER_SIDE + cx`. */
function chunkOrigin(chunk: number): { cx: number; cy: number } {
  const cy = Math.floor(chunk / CHUNKS_PER_SIDE);
  return { cx: (chunk - cy * CHUNKS_PER_SIDE) * FOG_CELLS_PER_CHUNK, cy: cy * FOG_CELLS_PER_CHUNK };
}

/** The seen cells of a chunk as 25 bits, row by row. */
export function chunkMask(fog: Fog, chunk: number): number {
  const { cx, cy } = chunkOrigin(chunk);
  let mask = 0;
  for (let ly = 0; ly < FOG_CELLS_PER_CHUNK; ly++) {
    for (let lx = 0; lx < FOG_CELLS_PER_CHUNK; lx++) {
      if (cellSeen(fog, cx + lx, cy + ly)) mask |= 1 << (ly * FOG_CELLS_PER_CHUNK + lx);
    }
  }
  return mask;
}

/** Opens the cells of a chunk named by a mask of chunkMask. */
export function addChunkMask(fog: Fog, chunk: number, mask: number): void {
  if (!Number.isInteger(chunk) || chunk < 0 || chunk >= CHUNKS_PER_SIDE * CHUNKS_PER_SIDE) return;
  const { cx, cy } = chunkOrigin(chunk);
  for (let ly = 0; ly < FOG_CELLS_PER_CHUNK; ly++) {
    for (let lx = 0; lx < FOG_CELLS_PER_CHUNK; lx++) {
      if (mask & (1 << (ly * FOG_CELLS_PER_CHUNK + lx))) setCell(fog, cx + lx, cy + ly);
    }
  }
}

/** Every chunk with a seen cell, with its mask. */
export function chunkMasks(fog: Fog): Map<number, number> {
  const out = new Map<number, number>();
  for (let chunk = 0; chunk < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; chunk++) {
    const mask = chunkMask(fog, chunk);
    if (mask !== 0) out.set(chunk, mask);
  }
  return out;
}

/** How many cells are seen. */
export function seenCount(fog: Fog): number {
  let n = 0;
  for (const byte of fog) {
    let b = byte;
    while (b) {
      b &= b - 1;
      n++;
    }
  }
  return n;
}

/** The fog as text for the answer of the server. */
export function encodeFog(fog: Fog): string {
  let text = '';
  for (let i = 0; i < fog.length; i += 0x2000) text += String.fromCharCode(...fog.subarray(i, i + 0x2000));
  return btoa(text);
}

/** The fog from encodeFog; anything else is a map nobody has seen. */
export function decodeFog(text: unknown): Fog {
  const fog = emptyFog();
  if (typeof text !== 'string') return fog;
  let raw: string;
  try {
    raw = atob(text);
  } catch {
    return fog;
  }
  if (raw.length !== fog.length) return fog;
  for (let i = 0; i < raw.length; i++) fog[i] = raw.charCodeAt(i);
  return fog;
}

/** What of a march the map shows: its two ends, the turning points of its road between them, and its times. */
export interface MarchLine {
  state: 'going' | 'returning';
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** The turning points of the road (Р-128); absent when it is straight. */
  via?: { x: number; y: number }[];
  departAt: number;
  arriveAt: number;
  returnAt: number | null;
}

/**
 * The part of a march's road that can be seen from its seen end, as a march of its own: the end
 * in the fog moves to where the road leaves the seen land, and the times move with it, so the
 * march stands where it really is for as long as it is in sight. The tile it came from or goes to
 * under the fog is never sent (Р-106), nor the turning points of the road there; only the direction
 * of the road is. Null when neither end is seen.
 */
export function clipToSight<T extends MarchLine>(fog: Fog, march: T): T | null {
  const seesFrom = sees(fog, march.fromX, march.fromY);
  const seesTo = sees(fog, march.toX, march.toY);
  if (seesFrom && seesTo) return march;
  if (!seesFrom && !seesTo) return null;
  const via = march.via ?? [];
  const points = [march.fromX, march.fromY, ...via.flatMap((p) => [p.x, p.y]), march.toX, march.toY];
  // How far along the road each turning point stands, as a share of its length.
  const along: number[] = [];
  let length = 0;
  for (let j = 2; j < points.length; j += 2) {
    length += Math.hypot(points[j]! - points[j - 2]!, points[j + 1]! - points[j - 1]!);
    along.push(length);
  }
  const route = { points, length, reached: true };
  const shareOf = (i: number): number => (length > 0 ? along[i]! / length : 0);
  const steps = Math.max(1, Math.ceil(length));
  const at = (t: number): { x: number; y: number } => routePoint(route, t);
  const seen = (t: number): boolean => {
    const p = at(t);
    return sees(fog, Math.round(p.x), Math.round(p.y));
  };
  const travel = march.arriveAt - march.departAt;
  const round = (n: number): number => Math.round(n * 100) / 100;
  const { via: _all, ...rest } = march;
  const keep = (kept: { x: number; y: number }[]): { via?: { x: number; y: number }[] } => (kept.length > 0 ? { via: kept } : {});
  if (seesTo) {
    // Walking back from the seen end: s is the last point of the road still in sight.
    let i = steps;
    while (i > 0 && seen((i - 1) / steps)) i--;
    const s = i / steps;
    const p = at(s);
    return {
      ...rest,
      ...keep(via.filter((_, k) => shareOf(k) > s)),
      fromX: round(p.x),
      fromY: round(p.y),
      departAt: Math.round(march.departAt + s * travel),
      returnAt: march.returnAt === null ? null : Math.round(march.returnAt - s * travel),
    } as T;
  }
  let i = 0;
  while (i < steps && seen((i + 1) / steps)) i++;
  const s = i / steps;
  const p = at(s);
  return { ...rest, ...keep(via.filter((_, k) => shareOf(k) < s)), toX: round(p.x), toY: round(p.y), arriveAt: Math.round(march.departAt + s * travel) } as T;
}
