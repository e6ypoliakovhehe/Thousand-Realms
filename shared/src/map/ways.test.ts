import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRng } from '../rng.ts';
import { GATE_SITES } from './borders.ts';
import { gateWay } from './ways.ts';
import { zoneAt } from './zones.ts';

const near = (p: { x: number; y: number }, q: { x: number; y: number }, d: number): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= d;

/** Where along the road the zone changes: the tiles it changes on. */
function crossings(from: { x: number; y: number }, via: { x: number; y: number }[], to: { x: number; y: number }): { x: number; y: number }[] {
  const stops = [from, ...via, to];
  const found: { x: number; y: number }[] = [];
  let zone = zoneAt(from.x, from.y);
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]!;
    const b = stops[i]!;
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2);
    for (let k = 1; k <= n; k++) {
      const x = Math.round(a.x + ((b.x - a.x) * k) / n);
      const y = Math.round(a.y + ((b.y - a.y) * k) / n);
      if (zoneAt(x, y) !== zone) {
        zone = zoneAt(x, y);
        found.push({ x, y });
      }
    }
  }
  return found;
}

test('an army crosses from zone to zone only in the gates (Р-128)', () => {
  const rng = createRng(128);
  for (let i = 0; i < 300; i++) {
    const from = { x: Math.floor(rng() * 1000), y: Math.floor(rng() * 1000) };
    const to = { x: Math.floor(rng() * 1000), y: Math.floor(rng() * 1000) };
    const via = gateWay(from.x, from.y, to.x, to.y);
    assert.ok(via, `${from.x}:${from.y} -> ${to.x}:${to.y} has a road`);
    for (const at of crossings(from, via, to)) {
      assert.ok(GATE_SITES.some((g) => near(g, at, 5)), `${from.x}:${from.y} -> ${to.x}:${to.y} crosses at ${at.x}:${at.y}, no gate there`);
    }
  }
});

test('a shut gate is gone round by another; with every gate of a ring shut, there is no road in, but the gate itself is reached', () => {
  const gate = GATE_SITES.find((g) => g.zone === 'midlands')!;
  const out = { x: Math.round(gate.x + (gate.x - 499.5) * 0.08), y: Math.round(gate.y + (gate.y - 499.5) * 0.08) };
  const inside = { x: Math.round(gate.x - (gate.x - 499.5) * 0.08), y: Math.round(gate.y - (gate.y - 499.5) * 0.08) };
  const passes = (via: { x: number; y: number }[], g: { x: number; y: number }): boolean => via.some((p) => p.x === g.x && p.y === g.y);
  const open = gateWay(out.x, out.y, inside.x, inside.y)!;
  assert.ok(passes(open, gate));
  const shutOne = (x: number, y: number): boolean => x === gate.x && y === gate.y;
  const round = gateWay(out.x, out.y, inside.x, inside.y, shutOne)!;
  assert.ok(!passes(round, gate) && GATE_SITES.some((g) => g.zone === 'midlands' && passes(round, g)));
  const midlands = new Set(GATE_SITES.filter((g) => g.zone === 'midlands').map((g) => `${g.x}:${g.y}`));
  const shutAll = (x: number, y: number): boolean => midlands.has(`${x}:${y}`);
  assert.equal(gateWay(out.x, out.y, inside.x, inside.y, shutAll), null);
  // Inside the ring all is open, and the shut gate is reached from either side to fight for it.
  assert.ok(gateWay(inside.x, inside.y, 500, 500, shutAll));
  assert.deepEqual(gateWay(out.x, out.y, gate.x, gate.y, shutAll), []);
  assert.deepEqual(gateWay(inside.x, inside.y, gate.x, gate.y, shutAll), []);
  // Nearby in one zone: straight.
  assert.deepEqual(gateWay(out.x, out.y, out.x + 3, out.y + 3), []);
});
