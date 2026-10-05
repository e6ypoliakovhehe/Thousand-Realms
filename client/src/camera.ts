import { MAP_SIZE } from '../../shared/src/map/constants.ts';

/** Camera over the world map. x, y are the tile coordinates at the screen center. */
export interface Camera {
  x: number;
  y: number;
  /** Screen pixels per tile. */
  zoom: number;
  viewW: number;
  viewH: number;
}

export const MAX_ZOOM = 64;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** At the smallest zoom the whole map fits the shorter side of the screen. */
export function minZoom(cam: Camera): number {
  return Math.min(cam.viewW, cam.viewH) / MAP_SIZE;
}

export function clampCamera(cam: Camera): void {
  cam.zoom = clamp(cam.zoom, minZoom(cam), MAX_ZOOM);
  cam.x = clamp(cam.x, 0, MAP_SIZE);
  cam.y = clamp(cam.y, 0, MAP_SIZE);
}

export function screenToWorld(cam: Camera, sx: number, sy: number): { x: number; y: number } {
  return {
    x: cam.x + (sx - cam.viewW / 2) / cam.zoom,
    y: cam.y + (sy - cam.viewH / 2) / cam.zoom,
  };
}

export function panBy(cam: Camera, dxPx: number, dyPx: number): void {
  cam.x -= dxPx / cam.zoom;
  cam.y -= dyPx / cam.zoom;
  clampCamera(cam);
}

/** Zooms by `factor`, keeping the world point under (sx, sy) in place. */
export function zoomAt(cam: Camera, sx: number, sy: number, factor: number): void {
  const before = screenToWorld(cam, sx, sy);
  cam.zoom = clamp(cam.zoom * factor, minZoom(cam), MAX_ZOOM);
  const after = screenToWorld(cam, sx, sy);
  cam.x += before.x - after.x;
  cam.y += before.y - after.y;
  clampCamera(cam);
}
