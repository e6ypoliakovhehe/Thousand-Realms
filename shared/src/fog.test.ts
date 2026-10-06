import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FOG_CELL,
  FOG_SIDE,
  FULL_CHUNK_MASK,
  addChunkMask,
  cellSeen,
  chunkMask,
  chunkMasks,
  clipToSight,
  decodeFog,
  emptyFog,
  encodeFog,
  revealCircle,
  revealPath,
  revealRect,
  sees,
  seenCount,
} from './fog.ts';
import { CHUNKS_PER_SIDE } from './map/constants.ts';
import { marchPosition } from './march.ts';
import type { MarchLine } from './fog.ts';

test('a new fog covers the whole map', () => {
  const fog = emptyFog();
  assert.equal(seenCount(fog), 0);
  assert.equal(sees(fog, 0, 0), false);
  assert.equal(sees(fog, 999, 999), false);
});

test('a circle opens the cells whose middle is within the radius, and the own cell always', () => {
  const fog = emptyFog();
  revealCircle(fog, 500, 500, 25);
  assert.ok(sees(fog, 500, 500));
  assert.ok(sees(fog, 520, 500));
  assert.ok(!sees(fog, 530, 500), 'past the radius stays covered');
  // Roughly the area of the circle in cells: π·5² ≈ 79.
  const n = seenCount(fog);
  assert.ok(n > 60 && n < 100, `cells: ${n}`);

  const small = emptyFog();
  revealCircle(small, 3, 3, 0.1);
  assert.equal(seenCount(small), 1);
  assert.ok(sees(small, 0, 0) && sees(small, 4, 4));
});

test('a circle at the edge of the map opens nothing outside it', () => {
  const fog = emptyFog();
  revealCircle(fog, 0, 0, 25);
  revealCircle(fog, 999, 999, 25);
  assert.ok(sees(fog, 0, 0) && sees(fog, 999, 999));
  assert.equal(sees(fog, -1, 0), false);
  assert.equal(sees(fog, 1000, 999), false);
});

test('a path opens a band all the way between its ends', () => {
  const fog = emptyFog();
  revealPath(fog, 100, 100, 300, 250, 5);
  for (let k = 0; k <= 1; k += 0.01) {
    assert.ok(sees(fog, Math.round(100 + 200 * k), Math.round(100 + 150 * k)), `on the road at ${k}`);
  }
  assert.ok(!sees(fog, 100, 250), 'far from the road stays covered');
});

test('a rectangle opens every cell it touches and nothing else', () => {
  const fog = emptyFog();
  revealRect(fog, 100, 300, 199, 399);
  assert.equal(seenCount(fog), 20 * 20);
  assert.ok(sees(fog, 100, 300) && sees(fog, 199, 399));
  assert.ok(!sees(fog, 99, 350) && !sees(fog, 200, 350) && !sees(fog, 150, 400));
});

test('the masks of the chunks hold the same cells as the fog', () => {
  const fog = emptyFog();
  revealCircle(fog, 37, 61, 12);
  revealPath(fog, 400, 10, 410, 900, 3);
  const copy = emptyFog();
  for (const [chunk, mask] of chunkMasks(fog)) {
    assert.ok(mask > 0 && mask <= FULL_CHUNK_MASK);
    addChunkMask(copy, chunk, mask);
  }
  assert.deepEqual(copy, fog);
  // A chunk of the map's last row and column.
  const last = CHUNKS_PER_SIDE * CHUNKS_PER_SIDE - 1;
  addChunkMask(copy, last, FULL_CHUNK_MASK);
  assert.equal(chunkMask(copy, last), FULL_CHUNK_MASK);
  assert.ok(cellSeen(copy, FOG_SIDE - 1, FOG_SIDE - 1) && sees(copy, 1000 - FOG_CELL, 999));
});

test('the fog goes to the page and back unchanged', () => {
  const fog = emptyFog();
  revealCircle(fog, 812, 77, 40);
  assert.deepEqual(decodeFog(encodeFog(fog)), fog);
  assert.equal(seenCount(decodeFog('not base64 !')), 0);
  assert.equal(seenCount(decodeFog(btoa('short'))), 0);
  assert.equal(seenCount(decodeFog(42)), 0);
});

test('a march from a castle in the fog shows only the road in sight, where it really is, never the castle', () => {
  const fog = emptyFog();
  revealRect(fog, 60, 0, 149, 49);
  const going: MarchLine = { state: 'going', fromX: 10, fromY: 10, toX: 110, toY: 30, departAt: 0, arriveAt: 100_000, returnAt: null };
  const back: MarchLine = { ...going, state: 'returning', returnAt: 300_000 };
  for (const march of [going, back]) {
    const shown = clipToSight(fog, march)!;
    assert.ok(shown.fromX >= 59 && shown.fromX <= 61, `the road starts at the edge of the seen land: ${shown.fromX}`);
    assert.deepEqual([shown.toX, shown.toY], [110, 30]);
    const ends = march.state === 'going' ? [shown.departAt, shown.arriveAt] : [shown.returnAt! - (shown.arriveAt - shown.departAt), shown.returnAt!];
    for (let at = ends[0]!; at <= ends[1]!; at += 1000) {
      const real = marchPosition(march, at);
      const seen = marchPosition(shown, at);
      assert.ok(Math.abs(real.x - seen.x) < 0.05 && Math.abs(real.y - seen.y) < 0.05, `${march.state} at ${at}`);
    }
  }
  // The other way round: going to a castle in the fog.
  const out: MarchLine = { state: 'going', fromX: 110, fromY: 30, toX: 10, toY: 10, departAt: 0, arriveAt: 100_000, returnAt: null };
  const shown = clipToSight(fog, out)!;
  assert.deepEqual([shown.fromX, shown.fromY, shown.departAt], [110, 30, 0]);
  assert.ok(shown.toX >= 59 && shown.toX <= 61 && shown.arriveAt < 100_000);
  for (let at = 0; at <= shown.arriveAt; at += 1000) {
    assert.ok(Math.abs(marchPosition(out, at).x - marchPosition(shown, at).x) < 0.05);
  }
  assert.equal(clipToSight(emptyFog(), out), null, 'neither end in sight');
  revealRect(fog, 0, 0, 59, 49);
  assert.equal(clipToSight(fog, out), out, 'both ends in sight: the march as it is');
});
