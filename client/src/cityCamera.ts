/**
 * The camera over the castle seen from inside. The picture is measured in units of the city
 * layout (cityLayout.ts): as wide and as tall as the city and its yard need. The screen shows it from
 * edge to edge; the HUD lies over its top and the tab bar under it, so the picture is fitted
 * into the part of the screen between them (`insetTop`, `insetBottom`).
 */

export interface CityCamera {
  /** The unit at the center of the screen. */
  x: number;
  y: number;
  /** Screen pixels per unit. */
  zoom: number;
  viewW: number;
  viewH: number;
  /** Pixels at the top and at the bottom of the screen that the HUD covers. */
  insetTop: number;
  insetBottom: number;
}

/** The picture the camera looks at. */
export interface CityPicture {
  width: number;
  height: number;
}

/** A margin of units around the picture when it is fitted, so the wall does not touch the edge. */
const FIT_MARGIN = 2;
/** How far in and out the player may zoom, against the fitted view. */
export const ZOOM_OUT = 0.8;
export const ZOOM_IN = 3;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function freeHeight(cam: CityCamera): number {
  return Math.max(1, cam.viewH - cam.insetTop - cam.insetBottom);
}

/** Zoom at which the whole picture fits the free part of the screen. */
export function fitZoom(cam: CityCamera, picture: CityPicture): number {
  return Math.min(cam.viewW / (picture.width + FIT_MARGIN * 2), freeHeight(cam) / (picture.height + FIT_MARGIN * 2));
}

/** The camera that shows the whole picture in the middle of the free part of the screen. */
export function fitCamera(cam: CityCamera, picture: CityPicture): void {
  cam.zoom = fitZoom(cam, picture);
  cam.x = picture.width / 2;
  // The free part is shifted by the difference of the insets.
  cam.y = picture.height / 2 - (cam.insetTop - cam.insetBottom) / 2 / cam.zoom;
}

/** Keeps the zoom within its range and some of the picture always on the screen. */
export function clampCity(cam: CityCamera, picture: CityPicture): void {
  const fit = fitZoom(cam, picture);
  cam.zoom = clamp(cam.zoom, fit * ZOOM_OUT, fit * ZOOM_IN);
  // The center of the screen never leaves the picture by more than the HUD covers.
  const top = -cam.insetTop / cam.zoom / 2;
  const bottom = picture.height + cam.insetBottom / cam.zoom / 2;
  cam.x = clamp(cam.x, 0, picture.width);
  cam.y = clamp(cam.y, Math.min(top, bottom), Math.max(top, bottom));
}

export function cityToScreen(cam: CityCamera, x: number, y: number): { x: number; y: number } {
  return { x: cam.viewW / 2 + (x - cam.x) * cam.zoom, y: cam.viewH / 2 + (y - cam.y) * cam.zoom };
}

export function screenToCity(cam: CityCamera, sx: number, sy: number): { x: number; y: number } {
  return { x: cam.x + (sx - cam.viewW / 2) / cam.zoom, y: cam.y + (sy - cam.viewH / 2) / cam.zoom };
}

export function panCity(cam: CityCamera, picture: CityPicture, dx: number, dy: number): void {
  cam.x -= dx / cam.zoom;
  cam.y -= dy / cam.zoom;
  clampCity(cam, picture);
}

/** Zooms by `factor`, keeping the unit under (sx, sy) in place. */
export function zoomCity(cam: CityCamera, picture: CityPicture, sx: number, sy: number, factor: number): void {
  const before = screenToCity(cam, sx, sy);
  const fit = fitZoom(cam, picture);
  cam.zoom = clamp(cam.zoom * factor, fit * ZOOM_OUT, fit * ZOOM_IN);
  const after = screenToCity(cam, sx, sy);
  cam.x += before.x - after.x;
  cam.y += before.y - after.y;
  clampCity(cam, picture);
}

/**
 * Where the camera should stand so the unit (x, y) is well inside the screen: within the middle
 * of the width and in the upper part of the free height, so the menu under a tapped building fits.
 * The camera moves as little as it can; a building already in place does not move the picture.
 */
export function focusTarget(cam: CityCamera, picture: CityPicture, x: number, y: number): { x: number; y: number } {
  const at = cityToScreen(cam, x, y);
  const free = freeHeight(cam);
  const band = { left: cam.viewW * 0.12, right: cam.viewW * 0.88, top: cam.insetTop + free * 0.2, bottom: cam.insetTop + free * 0.5 };
  const dx = at.x < band.left ? band.left - at.x : at.x > band.right ? band.right - at.x : 0;
  const dy = at.y < band.top ? band.top - at.y : at.y > band.bottom ? band.bottom - at.y : 0;
  const target: CityCamera = { ...cam, x: cam.x - dx / cam.zoom, y: cam.y - dy / cam.zoom };
  clampCity(target, picture);
  return { x: target.x, y: target.y };
}
