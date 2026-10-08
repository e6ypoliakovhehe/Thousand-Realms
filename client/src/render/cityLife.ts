import { CITY, GATE_Y, RING_HI, RING_LO, YARD_FROM } from '../cityLayout.ts';

/**
 * Life in the city (Р-131): townsfolk walking the lanes, carts rolling from the gate to the
 * fields and back, smoke over the chimneys. Everything is a pure function of the time, so the
 * picture is the same for the same minute and a test can ask where a walker is.
 */

export type Point = readonly [number, number];

/** The lanes of the city as polylines in tiles: the ring around the keep and the lane to the gate. */
export const RING_LANE: readonly Point[] = [
  [RING_LO, RING_LO],
  [RING_HI, RING_LO],
  [RING_HI, RING_HI],
  [RING_LO, RING_HI],
  [RING_LO, RING_LO],
];
export const GATE_LANE: readonly Point[] = [
  [RING_HI, GATE_Y],
  [CITY + 0.2, GATE_Y],
];
/** The road from the gate over the bridge to the fields, along +x. */
export const ROAD: readonly Point[] = [
  [CITY + 0.2, GATE_Y],
  [YARD_FROM + 2.6, GATE_Y],
];

export interface Walker {
  x: number;
  y: number;
  /** Which way the figure faces: along +x/-x or +y/-y. */
  dx: number;
  dy: number;
  /** Index of the cloak colour. */
  tint: number;
}

export interface Cart {
  x: number;
  y: number;
  dx: number;
  dy: number;
  /** Going out to the fields empty, coming back loaded. */
  loaded: boolean;
}

export interface Puff {
  x: number;
  y: number;
  z: number;
  /** Radius in tiles and how faded the puff is (1 = fresh). */
  r: number;
  alpha: number;
}

function pathLength(path: readonly Point[]): number {
  let len = 0;
  for (let i = 1; i < path.length; i++) len += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]);
  return len;
}

/** The point `at` tiles along the path and the direction there. */
function along(path: readonly Point[], at: number): { x: number; y: number; dx: number; dy: number } {
  let left = at;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    const seg = Math.hypot(bx - ax, by - ay);
    if (left <= seg || i === path.length - 1) {
      const k = Math.min(1, left / seg);
      return { x: ax + (bx - ax) * k, y: ay + (by - ay) * k, dx: Math.sign(bx - ax), dy: Math.sign(by - ay) };
    }
    left -= seg;
  }
  const [x, y] = path[0]!;
  return { x, y, dx: 1, dy: 0 };
}

/** Tiles per second a walker makes. */
const WALK = 0.35;
const CART = 0.5;

/** How many walkers and carts a city of this castle level shows. */
export function lifeCounts(castleLevel: number): { walkers: number; carts: number } {
  return { walkers: Math.min(10, 2 + Math.floor(castleLevel / 3)), carts: castleLevel >= 4 ? 2 : 1 };
}

/** Where the walkers are at this moment. Walker i has its own lane, pace and start. */
export function walkersAt(timeMs: number, count: number): Walker[] {
  const out: Walker[] = [];
  const lanes = [RING_LANE, GATE_LANE];
  for (let i = 0; i < count; i++) {
    const lane = lanes[i % 2]!;
    const len = pathLength(lane);
    const pace = WALK * (0.8 + ((i * 37) % 10) / 25);
    const start = ((i * 1.7) % 1) * len;
    let at = (start + (timeMs / 1000) * pace) % (len * 2);
    // A walker goes there and back along an open lane; around the ring it keeps going.
    let back = false;
    if (lane === GATE_LANE) {
      if (at > len) {
        at = len * 2 - at;
        back = true;
      }
    } else at %= len;
    const p = along(lane, at);
    out.push({ x: p.x + (i % 3 === 0 ? 0.1 : -0.08), y: p.y + (i % 2 ? 0.12 : -0.12), dx: back ? -p.dx : p.dx, dy: back ? -p.dy : p.dy, tint: i % 4 });
  }
  return out;
}

/** Where the carts are: out along the road to the fields, back loaded with the harvest. */
export function cartsAt(timeMs: number, count: number): Cart[] {
  const out: Cart[] = [];
  const len = pathLength(ROAD);
  for (let i = 0; i < count; i++) {
    const period = (len * 2) / CART + 6;
    const t = ((timeMs / 1000 + i * (period / count)) % period) - 3;
    // Waits three seconds at each end.
    let at: number;
    let loaded: boolean;
    if (t < 0) {
      at = 0;
      loaded = false;
    } else if (t < len / CART) {
      at = t * CART;
      loaded = false;
    } else if (t < len / CART + 3) {
      at = len;
      loaded = true;
    } else {
      at = Math.max(0, len - (t - len / CART - 3) * CART);
      loaded = true;
    }
    const p = along(ROAD, at);
    out.push({ x: p.x - 0.1, y: p.y + 0.18, dx: loaded ? -p.dx : p.dx, dy: loaded ? -p.dy : p.dy, loaded });
  }
  return out;
}

/** Three puffs over every chimney, rising and fading in turn. */
export function smokeAt(timeMs: number, chimneys: readonly { x: number; y: number; z: number }[]): Puff[] {
  const out: Puff[] = [];
  chimneys.forEach((c, n) => {
    for (let k = 0; k < 3; k++) {
      const phase = ((timeMs / 1000) * 0.45 + k / 3 + (n * 0.37) % 1) % 1;
      out.push({ x: c.x + phase * 0.25, y: c.y - phase * 0.15, z: c.z + 0.15 + phase * 0.7, r: 0.06 + phase * 0.12, alpha: 0.55 * (1 - phase) });
    }
  });
  return out;
}
