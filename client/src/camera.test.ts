import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_ZOOM, clampCamera, minZoom, panBy, screenToWorld, zoomAt } from './camera.ts';
import type { Camera } from './camera.ts';
import { STRESS_DURATION_MS, stressCameraAt, summarize } from './stressTest.ts';

const phone = (): Camera => ({ x: 500, y: 500, zoom: 20, viewW: 390, viewH: 844 });

test('the smallest zoom shows the whole map across the shorter side', () => {
  const cam = phone();
  assert.equal(minZoom(cam), 0.39);
  cam.zoom = 0.001;
  clampCamera(cam);
  assert.equal(cam.zoom, 0.39);
  cam.zoom = 1000;
  clampCamera(cam);
  assert.equal(cam.zoom, MAX_ZOOM);
});

test('the camera center never leaves the map', () => {
  const cam = phone();
  panBy(cam, 1e9, 1e9);
  assert.equal(cam.x, 0);
  assert.equal(cam.y, 0);
  panBy(cam, -1e9, -1e9);
  assert.equal(cam.x, 1000);
  assert.equal(cam.y, 1000);
});

test('zooming keeps the tile under the finger in place', () => {
  const cam = phone();
  const before = screenToWorld(cam, 100, 600);
  zoomAt(cam, 100, 600, 1.7);
  const after = screenToWorld(cam, 100, 600);
  assert.ok(Math.abs(before.x - after.x) < 1e-9);
  assert.ok(Math.abs(before.y - after.y) < 1e-9);
  assert.equal(cam.zoom, 34);
});

test('dragging by a screen pixel moves the map by 1/zoom tiles', () => {
  const cam = phone();
  panBy(cam, 40, -20);
  assert.equal(cam.x, 498);
  assert.equal(cam.y, 501);
});

test('the stress flight stays on the map and ends over the middle lands', () => {
  const cam = phone();
  for (let t = 0; t <= STRESS_DURATION_MS; t += 100) {
    stressCameraAt(cam, t);
    assert.ok(cam.x >= 0 && cam.x <= 1000 && cam.y >= 0 && cam.y <= 1000);
    assert.ok(cam.zoom >= minZoom(cam) && cam.zoom <= MAX_ZOOM);
  }
  assert.equal(Math.round(cam.x), 720);
  assert.equal(Math.round(cam.zoom), 10);
});

test('frame statistics and verdicts', () => {
  const smooth = summarize(new Array<number>(600).fill(16.7));
  assert.equal(smooth.verdict, 'good');
  assert.equal(Math.round(smooth.avgFps), 60);
  const choppy = summarize(new Array<number>(300).fill(30));
  assert.equal(choppy.verdict, 'ok');
  const slow = summarize(new Array<number>(100).fill(80));
  assert.equal(slow.verdict, 'bad');
  const spiky = summarize([...new Array<number>(90).fill(16), ...new Array<number>(10).fill(120)]);
  assert.equal(spiky.worstMs, 120);
  assert.equal(spiky.p95Ms, 120);
  assert.notEqual(spiky.verdict, 'good');
  assert.equal(summarize([]).verdict, 'bad');
});
