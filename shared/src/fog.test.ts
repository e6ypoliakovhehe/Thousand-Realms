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
