import { GATE_WAYS } from './borders.ts';
import { MAP_SIZE } from './constants.ts';
import { RINGS, ZONES, zoneEdge, zonePlace } from './zones.ts';

/**
 * The turning points of a long ride across the zones (Р-127). The ridges between the zones are
 * long and bend, so a scout who only follows the rock round them may never get there. He knows the
 * land in large: from turning point to turning point, each ride straight across one zone, round a
 * ridge just clear of it or through a gate, by the shortest chain. Between the turning points he
 * finds his way as before (`findRoute`). A pure function of the two ends.
 */

interface Node {
  x: number;
  y: number;
  /** 0 in the Outskirts .. 3 in the throne lands. */
  depth: number;
  /** For the two sides of a gate: the other side, and the middle of the gate between them. */
  through?: { node: number; x: number; y: number };
}

/** How far from the line of a ridge its rock and foothills can reach. */
const CLEAR = 11;
/** How far from the line of a ridge the turning points round it stand. */
const AROUND = 16;
/** Turning points round each ring: one every this many tiles along its edge. */
const SPACING = 36;
/** Turning points this far apart are not joined: the way between them goes by others. */
const LONGEST = 300;
/** A straight ride is checked every this many tiles. */
const SAMPLE = 5;

const HALF = MAP_SIZE / 2;

/** The tile at distance `distance` (as the zones measure it) from the centre in direction `angle`. */
function atDistance(angle: number, distance: number): { x: number; y: number } {
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  const r = distance / Math.sqrt(Math.sqrt(c ** 4 + s ** 4));
  return {
    x: Math.min(MAP_SIZE - 1, Math.max(0, Math.round(HALF - 0.5 + Math.cos(angle) * r))),
    y: Math.min(MAP_SIZE - 1, Math.max(0, Math.round(HALF - 0.5 + Math.sin(angle) * r))),
  };
}

/** Which ring the point lies in, and whether it is clear of every ridge. */
function where(x: number, y: number): { depth: number; clear: boolean } {
  const { distance, angle } = zonePlace(x, y);
  let depth = 0;
  let clear = true;
  for (const ring of RINGS) {
    const across = distance - zoneEdge(ring, angle);
    if (across < 0) depth++;
    if (Math.abs(across) < CLEAR) clear = false;
  }
  return { depth, clear };
}

const FIXED: readonly Node[] = buildNodes();

function buildNodes(): Node[] {
  const nodes: Node[] = [];
  RINGS.forEach((ring, r) => {
    const count = Math.max(12, Math.round((Math.PI * 2 * ZONES[ring].reach) / SPACING));
    for (let i = 0; i < count; i++) {
      const angle = -Math.PI + ((i + 0.5) * Math.PI * 2) / count;
      const edge = zoneEdge(ring, angle);
      nodes.push({ ...atDistance(angle, edge + AROUND), depth: r });
      if (edge - AROUND > 0) nodes.push({ ...atDistance(angle, edge - AROUND), depth: r + 1 });
    }
    for (const gate of GATE_WAYS[ring]) {
      const angle = Math.atan2(gate.y + 0.5 - HALF, gate.x + 0.5 - HALF);
      const edge = zoneEdge(ring, angle);
      const outer = nodes.length;
      nodes.push({ ...atDistance(angle, edge + AROUND), depth: r, through: { node: outer + 1, x: gate.x, y: gate.y } });
      nodes.push({ ...atDistance(angle, edge - AROUND), depth: r + 1, through: { node: outer, x: gate.x, y: gate.y } });
    }
  });
  return nodes;
}

/** Can one ride straight from a to b without coming near a ridge? Near the two ends of the whole ride, being in the right ring is enough. */
function straight(a: Node, b: Node, depth: number, ends: readonly Node[]): boolean {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / SAMPLE));
  for (let i = 0; i <= n; i++) {
    const x = Math.round(a.x + ((b.x - a.x) * i) / n);
    const y = Math.round(a.y + ((b.y - a.y) * i) / n);
    const here = where(x, y);
    if (here.depth !== depth) return false;
    if (!here.clear && !ends.some((e) => Math.hypot(e.x - x, e.y - y) < AROUND + CLEAR)) return false;
  }
  return true;
}

/** Which turning points one rides straight between, worked out once: index → [index, length]. */
let joined: [number, number][][] | undefined;

function joins(): [number, number][][] {
  if (joined) return joined;
  joined = FIXED.map(() => []);
  for (let a = 0; a < FIXED.length; a++) {
    for (let b = a + 1; b < FIXED.length; b++) {
      const p = FIXED[a]!;
      const q = FIXED[b]!;
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      if (p.depth !== q.depth || length > LONGEST || !straight(p, q, p.depth, [])) continue;
      joined[a]!.push([b, length]);
      joined[b]!.push([a, length]);
    }
  }
  return joined;
}

/**
 * The turning points between (fromX, fromY) and (toX, toY), the ends left out: corners round the
 * ridges and the middles of the gates passed. Empty when the straight ride crosses no ridge.
 */
export function waypoints(fromX: number, fromY: number, toX: number, toY: number): { x: number; y: number }[] {
  const from: Node = { x: fromX, y: fromY, depth: where(fromX, fromY).depth };
  const to: Node = { x: toX, y: toY, depth: where(toX, toY).depth };
  const ends = [from, to];
  if (from.depth === to.depth && straight(from, to, from.depth, ends)) return [];
  const nodes = [from, to, ...FIXED];
  const cost = new Float64Array(nodes.length).fill(Infinity);
  const back = new Int32Array(nodes.length).fill(-1);
  const done = new Uint8Array(nodes.length);
  cost[0] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < nodes.length; i++) if (!done[i] && cost[i]! < Infinity && (u < 0 || cost[i]! < cost[u]!)) u = i;
    if (u < 0) return [];
    if (u === 1) break;
    done[u] = 1;
    const a = nodes[u]!;
    const relax = (v: number, length: number): void => {
      if (cost[u]! + length < cost[v]!) {
        cost[v] = cost[u]! + length;
        back[v] = u;
      }
    };
    if (a.through) {
      const v = a.through.node + 2;
      relax(v, Math.hypot(a.through.x - a.x, a.through.y - a.y) + Math.hypot(nodes[v]!.x - a.through.x, nodes[v]!.y - a.through.y));
    }
    // Between two turning points the way is known; from either end of the ride, look.
    if (u >= 2) for (const [v, length] of joins()[u - 2]!) if (!done[v + 2]) relax(v + 2, length);
    const ask = u < 2 ? nodes.length : 2;
    for (let v = 1; v < ask; v++) {
      const b = nodes[v]!;
      if (done[v] || b.depth !== a.depth) continue;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (cost[u]! + length >= cost[v]!) continue;
      if (straight(a, b, a.depth, ends)) relax(v, length);
    }
  }
  const path: { x: number; y: number }[] = [];
  for (let v = back[1]!; v > 0; v = back[v]!) {
    const node = nodes[v]!;
    path.unshift({ x: node.x, y: node.y });
    // Crossing from the other side of a gate: through its middle.
    const prev = back[v]!;
    if (prev >= 0 && nodes[prev]!.through && nodes[prev]!.through!.node + 2 === v) path.unshift({ x: nodes[prev]!.through!.x, y: nodes[prev]!.through!.y });
  }
  return path;
}
