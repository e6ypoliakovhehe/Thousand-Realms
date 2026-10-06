import { hashUnit } from '../rng.ts';
import { MAP_SIZE } from './constants.ts';
import { OBJECT, TERRAIN, packTile } from './tiles.ts';
import { RINGS, ZONES, zoneEdge, zonePlace } from './zones.ts';
import type { RingId } from './zones.ts';

/**
 * The borders between the zones (Р-127): a mountain ridge winds along the edge of every zone,
 * thick in one place and thin in another, with foothills spilling off it. Here and there the ridge
 * breaks into a pass, and the pass is shut by a short stone wall with a gate in it: the only ways
 * from one zone into the next. A pure function of the seed and the tile, like the rest of the map.
 */

/** Where the passes are: directions from the centre, a quarter turn being π/2. */
const PASSES: Record<RingId, readonly number[]> = {
  midlands: angles(12, 0.13, 1),
  heart: angles(8, 0.31, 2),
  // The throne lands open on the four sides, away from the citadels on the diagonals.
  throne: [0, Math.PI / 2, Math.PI, -Math.PI / 2],
};

/** `count` directions round the circle, evenly spaced from `start`, each nudged a little. */
function angles(count: number, start: number, salt: number): number[] {
  const step = (Math.PI * 2) / count;
  return Array.from({ length: count }, (_, i) => {
    const a = start + i * step + (hashUnit(20261006, i, salt, 5) - 0.5) * step * 0.4;
    return a > Math.PI ? a - Math.PI * 2 : a;
  });
}

/** In tiles along the edge from the middle of a gate: the way through, the towers, the wall. */
const WAY = 1;
const TOWER = 2.4;
const WALL = 7;
/** Where the ridge is still thin either side of a wall. */
const NARROW = 14;
/** The ground before and behind a gate stays open: this far along the edge and this deep. */
const APPROACH_ALONG = 4;
const APPROACH_DEPTH = 6;
/** Half the thickness of the ridge at a gate, and the most it swells to elsewhere. */
const HALF_AT_GATE = 2;
const HALF_MOST = 4.5;
/** Foothills fall this far off the ridge. */
const FOOTHILLS = 6;
const SALT = 97;

export interface Gate {
  x: number;
  y: number;
  zone: RingId;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Smooth noise along the edge of one ring (by distance along it). */
function edgeNoise(seed: number, along: number, ring: number, salt: number): number {
  const cell = 22;
  const g = Math.floor(along / cell);
  const t = smooth(along / cell - g);
  const a = hashUnit(seed, g, ring, salt);
  const b = hashUnit(seed, g + 1, ring, salt);
  return a + (b - a) * t;
}

function patchNoise(seed: number, x: number, y: number): number {
  const cell = 5;
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const sx = smooth(x / cell - gx);
  const sy = smooth(y / cell - gy);
  const a = hashUnit(seed, gx, gy, SALT + 3);
  const b = hashUnit(seed, gx + 1, gy, SALT + 3);
  const c = hashUnit(seed, gx, gy + 1, SALT + 3);
  const d = hashUnit(seed, gx + 1, gy + 1, SALT + 3);
  const top = a + (b - a) * sx;
  return top + (c + (d - c) * sx - top) * sy;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** The signed angle from `b` to `a`, in (-π, π]. */
function turn(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * The border tile at (x, y): ridge, foothill, wall, gate, or the open ground before a gate.
 * `undefined` when the tile is not part of any border.
 */
export function borderTile(seed: number, x: number, y: number): number | undefined {
  const { distance, angle } = zonePlace(x, y);
  for (let r = 0; r < RINGS.length; r++) {
    const ring = RINGS[r]!;
    const across = distance - zoneEdge(ring, angle);
    if (Math.abs(across) > HALF_MOST + FOOTHILLS + APPROACH_DEPTH) continue;
    // Along the edge, in tiles: from the nearest pass, and from where the ring starts.
    const reach = ZONES[ring].reach;
    let fromPass = Infinity;
    let passAngle = 0;
    for (const a of PASSES[ring]) {
      const along = turn(angle, a) * reach;
      if (Math.abs(along) < Math.abs(fromPass)) {
        fromPass = along;
        passAngle = a;
      }
    }
    const gap = Math.abs(fromPass);
    const free = clamp01((gap - NARROW) / 16);
    const half = HALF_AT_GATE + free * (HALF_MOST - HALF_AT_GATE) * edgeNoise(seed, (angle + Math.PI) * reach, r, SALT);
    if (Math.abs(across) <= half) {
      if (gap <= TOWER) {
        // Subtype: the way the wall runs (0 east to west, 1 north to south), and which part of
        // the gate this is (0 the way through, 2 the tower on one side, 4 on the other).
        // The towers are wall: only the middle of the gate lets a scout through.
        const vertical = Math.abs(Math.cos(passAngle)) > Math.abs(Math.sin(passAngle)) ? 1 : 0;
        if (gap <= WAY) return packTile(TERRAIN.plain, OBJECT.gate, vertical);
        return packTile(TERRAIN.wall, OBJECT.gate, vertical + (fromPass < 0 ? 2 : 4));
      }
      return packTile(gap <= WALL ? TERRAIN.wall : TERRAIN.mountain);
    }
    if (gap <= APPROACH_ALONG && Math.abs(across) <= half + APPROACH_DEPTH) return packTile(TERRAIN.plain);
    // Foothills: crags off the ridge, fewer the further out, none near a pass.
    const off = Math.abs(across) - half;
    if (gap > WALL + 6 && off <= FOOTHILLS && patchNoise(seed, x, y) > 0.52 + off * 0.06) {
      return packTile(TERRAIN.mountain);
    }
  }
  return undefined;
}

/** Is the tile part of a border's barrier (ridge, foothill or wall), which no pass may be cut through? */
export function isBarrier(seed: number, x: number, y: number): boolean {
  const tile = borderTile(seed, x, y);
  return tile !== undefined && (tile & 3) !== TERRAIN.plain;
}

/** Every tile of every gate: the way through and the towers. They do not depend on the seed. */
export const GATES: readonly Gate[] = [];
/** The middle of the way through each gate, ring by ring: where a scout's road crosses the ridge. */
export const GATE_WAYS: Record<RingId, readonly { x: number; y: number }[]> = { midlands: [], heart: [], throne: [] };
buildGates(GATES as Gate[]);

/** One gate as a place: the middle of its way, and the ring whose edge it opens (Р-128). */
export interface GateSite {
  x: number;
  y: number;
  zone: RingId;
}

/** Every gate of the map, ring by ring from the outside in. */
export const GATE_SITES: readonly GateSite[] = RINGS.flatMap((zone) => GATE_WAYS[zone].map((way) => ({ x: way.x, y: way.y, zone })));

/** The gate a tile of it belongs to (its way, its towers or the middle itself), or null. */
export function gateNear(x: number, y: number): GateSite | null {
  for (const site of GATE_SITES) if (Math.abs(site.x - x) <= 4 && Math.abs(site.y - y) <= 4) return site;
  return null;
}

function buildGates(list: Gate[]): void {
  const half = MAP_SIZE / 2;
  for (const ring of RINGS) {
    for (const a of PASSES[ring]) {
      // The edge lies at this distance along the rounded square; find the tile on the map.
      const c = Math.abs(Math.cos(a));
      const s = Math.abs(Math.sin(a));
      const radius = zoneEdge(ring, a) / Math.sqrt(Math.sqrt(c ** 4 + s ** 4));
      const cx = Math.round(half + Math.cos(a) * radius);
      const cy = Math.round(half + Math.sin(a) * radius);
      const ways: { x: number; y: number }[] = [];
      for (let y = cy - 12; y <= cy + 12; y++) {
        for (let x = cx - 12; x <= cx + 12; x++) {
          const tile = borderTile(0, x, y);
          if (tile === undefined || ((tile >> 2) & 7) !== OBJECT.gate) continue;
          list.push({ x, y, zone: ring });
          if ((tile & 3) === TERRAIN.plain) ways.push({ x, y });
        }
      }
      const mx = ways.reduce((sum, w) => sum + w.x, 0) / ways.length;
      const my = ways.reduce((sum, w) => sum + w.y, 0) / ways.length;
      const middle = ways.reduce((best, w) => (Math.hypot(w.x - mx, w.y - my) < Math.hypot(best.x - mx, best.y - my) ? w : best));
      (GATE_WAYS[ring] as { x: number; y: number }[]).push(middle);
    }
  }
}
