import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ZOOM_IN, ZOOM_OUT, cityToScreen, clampCity, fitCamera, fitZoom, focusTarget, panCity, screenToCity, zoomCity } from './cityCamera.ts';
import type { CityCamera } from './cityCamera.ts';

const picture = { width: 100, height: 100 };
const phone = (): CityCamera => ({ x: 0, y: 0, zoom: 1, viewW: 390, viewH: 780, insetTop: 120, insetBottom: 0 });
const desktop = (): CityCamera => ({ x: 0, y: 0, zoom: 1, viewW: 1400, viewH: 800, insetTop: 100, insetBottom: 0 });

test('the fitted picture lies whole in the free part of the screen', () => {
  for (const cam of [phone(), desktop()]) {
    fitCamera(cam, picture);
    const topLeft = cityToScreen(cam, 0, 0);
    const bottomRight = cityToScreen(cam, picture.width, picture.height);
    assert.ok(topLeft.x >= 0 && bottomRight.x <= cam.viewW, 'fits the width');
    assert.ok(topLeft.y >= cam.insetTop - 0.001 && bottomRight.y <= cam.viewH - cam.insetBottom + 0.001, 'fits under the HUD');
  }
});

test('on a phone the picture takes the whole width', () => {
  const cam = phone();
  fitCamera(cam, picture);
  assert.ok(cam.zoom * picture.width > cam.viewW * 0.95);
});

test('screen and city coordinates are inverse', () => {
  const cam = phone();
  fitCamera(cam, picture);
  const p = screenToCity(cam, 123, 456);
  const back = cityToScreen(cam, p.x, p.y);
  assert.ok(Math.abs(back.x - 123) < 1e-9 && Math.abs(back.y - 456) < 1e-9);
});

test('zoom keeps the point under the fingers and stays within its range', () => {
  const cam = phone();
  fitCamera(cam, picture);
  const fit = fitZoom(cam, picture);
  const before = screenToCity(cam, 200, 400);
  zoomCity(cam, picture, 200, 400, 1.5);
  const after = screenToCity(cam, 200, 400);
  assert.ok(Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9);
  zoomCity(cam, picture, 200, 400, 100);
  assert.equal(cam.zoom, fit * ZOOM_IN);
  zoomCity(cam, picture, 200, 400, 0.0001);
  assert.equal(cam.zoom, fit * ZOOM_OUT);
});

test('panning cannot lose the picture', () => {
  const cam = phone();
  fitCamera(cam, picture);
  panCity(cam, picture, 100000, 100000);
  assert.ok(cam.x >= 0 && cam.x <= picture.width);
  const center = cityToScreen(cam, picture.width / 2, picture.height / 2);
  assert.ok(center.x < cam.viewW + 1 && center.y < cam.viewH + cam.zoom * picture.height);
  clampCity(cam, picture);
});

test('a tapped building is brought into the upper middle of the screen, and one already there stays', () => {
  const cam = phone();
  fitCamera(cam, picture);
  cam.zoom *= 2;
  clampCity(cam, picture);
  const target = focusTarget(cam, picture, 90, 95);
  const moved = { ...cam, ...target };
  const at = cityToScreen(moved, 90, 95);
  assert.ok(at.x <= cam.viewW * 0.88 + 1e-6);
  assert.ok(at.y <= cam.insetTop + (cam.viewH - cam.insetTop) * 0.5 + 1e-6);
  const here = screenToCity(cam, cam.viewW / 2, cam.insetTop + (cam.viewH - cam.insetTop) * 0.3);
  const still = focusTarget(cam, picture, here.x, here.y);
  assert.ok(Math.abs(still.x - cam.x) < 1e-9 && Math.abs(still.y - cam.y) < 1e-9);
});
