import { hashUnit } from '../rng.ts';
import { MAP_SIZE } from './constants.ts';
import { OBJECT, TERRAIN, packTile } from './tiles.ts';
import { ZONES } from './zones.ts';
import type { ZoneId } from './zones.ts';

/**
 * The borders between the zones: a mountain ridge along each zone square, a stone wall where the
 * ridge comes near a gate, and the gates themselves, the only ways from one zone into the next.
 * A pure function of the seed and the tile, like the rest of the generator.
 */

interface Ring {
  zone: Exclude<ZoneId, 'outskirts'>;
  /** Tiles from the centre to the first tile outside the zone square. */
  edge: number;
  /** Where the gates stand on every side of the square: tiles from the middle of the side. */
  gates: readonly number[];
}

const RINGS: readonly Ring[] = [
  { zone: 'midlands', edge: ZONES.midlands.squareSize / 2, gates: [-175, 0, 175] },
  { zone: 'heart', edge: ZONES.heart.squareSize / 2, gates: [-100, 100] },
  { zone: 'throne', edge: ZONES.throne.squareSize / 2, gates: [0] },
];

/** A gate is three tiles wide, a tower on each side of the way through; the wall runs this far either side of it before the ridge begins. */
const GATE_HALF = 1;
const WALL_HALF = 12;
/** The ground in front of a gate stays open on both sides, this deep and this wide. */
const APPROACH_DEPTH = 5;
const APPROACH_HALF = 3;
/** The ridge sways in and out of the line by up to this many tiles. */
const SWAY = 2;
const SALT = 97;

const HALF = MAP_SIZE / 2;

export interface Gate {
  x: number;
  y: number;
  zone: Ring['zone'];
}

/** Every gate tile of the map. */
export const GATES: readonly Gate[] = buildGates();

function buildGates(): Gate[] {
  const list: Gate[] = [];
  for (const ring of RINGS) {
    for (const g of ring.gates) {
      for (let k = -GATE_HALF; k <= GATE_HALF; k++) {
        const along = HALF + g + k;
        // Rows dd = edge-2 .. edge+1 on each of the four sides.
        for (let depth = ring.edge - 2; depth <= ring.edge + 1; depth++) {
          list.push({ x: along, y: HALF - 1 - depth, zone: ring.zone });
          list.push({ x: along, y: HALF + depth, zone: ring.zone });
          list.push({ x: HALF - 1 - depth, y: along, zone: ring.zone });
          list.push({ x: HALF + depth, y: along, zone: ring.zone });
        }
      }
    }
  }
  return list;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Smooth noise along one side of one ring. */
function sideNoise(seed: number, along: number, side: number, salt: number): number {
  const cell = 18;
  const g = Math.floor(along / cell);
  const t = smooth(along / cell - g);
  const a = hashUnit(seed, g, side, salt);
  const b = hashUnit(seed, g + 1, side, salt);
  return a + (b - a) * t;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/**
 * The border tile at (x, y): a ridge, a wall, a gate or the open ground before a gate.
 * `undefined` when the tile is not part of any border.
 */
export function borderTile(seed: number, x: number, y: number): number | undefined {
  const dx = x < HALF ? HALF - 1 - x : x - HALF;
  const dy = y < HALF ? HALF - 1 - y : y - HALF;
  const dd = Math.max(dx, dy);
  for (let r = 0; r < RINGS.length; r++) {
    const ring = RINGS[r]!;
    if (dd < ring.edge - 2 - SWAY - APPROACH_DEPTH || dd > ring.edge + 1 + SWAY + APPROACH_DEPTH) continue;
    // Which side of the square the tile is on, and how far along it.
    const vertical = dx >= dy;
    const along = vertical ? y : x;
    const side = r * 4 + (vertical ? (x < HALF ? 0 : 1) : y < HALF ? 2 : 3);
    // How far along the side from the nearest gate, and on which side of it.
    let offset = Infinity;
    for (const g of ring.gates) if (Math.abs(along - (HALF + g)) < Math.abs(offset)) offset = along - (HALF + g);
    const gap = Math.abs(offset);
    // Near the gates and the corners the line is straight, so the ridge never breaks.
    const fromCorner = ring.edge - Math.max(along < HALF ? HALF - 1 - along : along - HALF, 0);
    const free = Math.min(clamp01((gap - WALL_HALF) / 12), clamp01((fromCorner - 4) / 12));
    const sway = Math.round(free * (sideNoise(seed, along, side, SALT) - 0.5) * 2 * SWAY);
    const lo = ring.edge - 2 + sway - (free > 0.5 && sideNoise(seed, along, side, SALT + 1) > 0.6 ? 1 : 0);
    const hi = ring.edge + 1 + sway + (free > 0.5 && sideNoise(seed, along, side, SALT + 2) > 0.6 ? 1 : 0);
    if (dd >= lo && dd <= hi) {
      if (gap <= GATE_HALF) {
        // Subtype: the way the wall runs (0 east to west, 1 north to south), and which part of
        // the gate this is (0 the way through, 2 the tower on the low side, 4 on the high side).
        // The towers are wall: only the middle of the gate lets a scout through.
        const part = offset < 0 ? 2 : offset > 0 ? 4 : 0;
        return packTile(part === 0 ? TERRAIN.plain : TERRAIN.wall, OBJECT.gate, (vertical ? 1 : 0) + part);
      }
      return packTile(gap <= WALL_HALF ? TERRAIN.wall : TERRAIN.mountain);
    }
    if (gap <= APPROACH_HALF && dd >= lo - APPROACH_DEPTH && dd <= hi + APPROACH_DEPTH) return packTile(TERRAIN.plain);
  }
  return undefined;
}

/** Is the tile part of a border's barrier (ridge or wall), which no pass may be cut through? */
export function isBarrier(seed: number, x: number, y: number): boolean {
  const tile = borderTile(seed, x, y);
  return tile !== undefined && (tile & 3) !== TERRAIN.plain;
}
