import { FOG_CELL, FOG_SIDE, cellSeen, chunkMask } from '../../../shared/src/fog.ts';
import type { Fog } from '../../../shared/src/fog.ts';
import { CHUNKS_PER_SIDE } from '../../../shared/src/map/constants.ts';
import { hashCoords } from '../../../shared/src/rng.ts';

/**
 * The fog of war over the map (Р-106): flat light clouds over every cell the player has not seen.
 * One small picture holds the whole map, a few pixels per cell; it is stretched over the screen
 * with smoothing, so the edge of the clouds is soft, and filled with a cloud pattern pinned to
 * the land: it moves and grows with it. The picture is redrawn only when the fog changes.
 */

/** Pixels of the fog picture per cell. */
const PX = 4;
const CLOUD = '#cfd6dc';
const CLOUD_LIGHT = '#d8dee3';
const CLOUD_SHADE = '#c7cfd6';
/** Size of the cloud pattern's picture, and how many tiles it covers on the map up close. */
const PATTERN_PX = 256;
const PATTERN_TILES = 16;

export interface FogLayer {
  /**
   * The fog to draw; null draws none (the map probe, or before the first answer). Returns the
   * chunks whose seen cells changed: what the server says of them is worth asking again.
   */
  set(fog: Fog | null): number[];
  /** Has the player seen any cell of the chunk? Without a fog, every chunk is seen. */
  seesChunk(key: number): boolean;
  /** Does the tile lie under the fog? Without a fog, nothing does. */
  covers(x: number, y: number): boolean;
  /**
   * Draws the clouds over the frame. `ctx` is set for CSS pixels (scaled by `dpr`); `left` and
   * `top` are the world coordinates of the screen's corner, `zoom` is pixels per tile.
   */
  draw(ctx: CanvasRenderingContext2D, view: { width: number; height: number; dpr: number; left: number; top: number; zoom: number }): void;
}

export function createFogLayer(): FogLayer {
  let fog: Fog | null = null;
  /** chunk → its seen cells (chunkMask); -1 without a fog, where every chunk counts as seen. */
  const masks = new Int32Array(CHUNKS_PER_SIDE * CHUNKS_PER_SIDE).fill(-1);
  const mask = document.createElement('canvas');
  mask.width = FOG_SIDE * PX;
  mask.height = FOG_SIDE * PX;
  const scratch = document.createElement('canvas');
  let pattern: CanvasPattern | null = null;

  function buildMask(): void {
    const g = mask.getContext('2d')!;
    g.clearRect(0, 0, mask.width, mask.height);
    if (!fog) return;
    g.fillStyle = '#000';
    g.fillRect(0, 0, mask.width, mask.height);
    // Seen cells are cut out of the cover...
    for (let cy = 0; cy < FOG_SIDE; cy++) {
      for (let cx = 0; cx < FOG_SIDE; cx++) if (cellSeen(fog, cx, cy)) g.clearRect(cx * PX, cy * PX, PX, PX);
    }
    // ...and every covered cell beside a seen one puffs out over the edge a little, so the edge is
    // round like a cloud's. The covered cell itself stays covered whole.
    g.beginPath();
    for (let cy = 0; cy < FOG_SIDE; cy++) {
      for (let cx = 0; cx < FOG_SIDE; cx++) {
        if (cellSeen(fog, cx, cy)) continue;
        const edge = cellSeen(fog, cx - 1, cy) || cellSeen(fog, cx + 1, cy) || cellSeen(fog, cx, cy - 1) || cellSeen(fog, cx, cy + 1);
        if (!edge) continue;
        const r = PX * (0.55 + (hashCoords(7, cx, cy, 105) % 100) / 400);
        const mx = (cx + 0.5) * PX;
        const my = (cy + 0.5) * PX;
        g.moveTo(mx + r, my);
        g.arc(mx, my, r, 0, Math.PI * 2);
      }
    }
    g.fill();
  }

  /** Flat puffs on a light ground, wrapped at the picture's edges so the pattern has no seams. */
  function buildPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
    const tile = document.createElement('canvas');
    tile.width = PATTERN_PX;
    tile.height = PATTERN_PX;
    const g = tile.getContext('2d')!;
    g.fillStyle = CLOUD;
    g.fillRect(0, 0, PATTERN_PX, PATTERN_PX);
    const puff = (color: string, count: number, salt: number, min: number, spread: number): void => {
      g.fillStyle = color;
      for (let i = 0; i < count; i++) {
        const h = hashCoords(11, i, salt, 105);
        const x = h % PATTERN_PX;
        const y = (h >>> 8) % PATTERN_PX;
        const r = min + ((h >>> 16) % spread);
        for (const dx of [-PATTERN_PX, 0, PATTERN_PX]) {
          for (const dy of [-PATTERN_PX, 0, PATTERN_PX]) {
            g.beginPath();
            g.arc(x + dx, y + dy, r, 0, Math.PI * 2);
            g.fill();
          }
        }
      }
    };
    puff(CLOUD_SHADE, 6, 1, 26, 18);
    puff(CLOUD_LIGHT, 8, 2, 20, 22);
    return ctx.createPattern(tile, 'repeat');
  }

  return {
    set(next) {
      fog = next;
      const changed: number[] = [];
      for (let key = 0; key < masks.length; key++) {
        const mask = fog ? chunkMask(fog, key) : -1;
        if (mask !== masks[key]) changed.push(key);
        masks[key] = mask;
      }
      if (changed.length > 0) buildMask();
      return changed;
    },

    seesChunk(key) {
      return masks[key] !== 0;
    },

    covers(x, y) {
      return fog !== null && !cellSeen(fog, Math.floor(x / FOG_CELL), Math.floor(y / FOG_CELL));
    },

    draw(ctx, view) {
      if (!fog) return;
      const w = Math.round(view.width * view.dpr);
      const h = Math.round(view.height * view.dpr);
      if (scratch.width !== w || scratch.height !== h) {
        scratch.width = w;
        scratch.height = h;
      }
      const g = scratch.getContext('2d')!;
      pattern ??= buildPattern(g);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'source-over';
      g.clearRect(0, 0, w, h);
      g.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      // Only the part of the fog picture on screen, with a margin so its smoothing has neighbours.
      const perTile = PX / FOG_CELL;
      const right = view.left + view.width / view.zoom;
      const bottom = view.top + view.height / view.zoom;
      const x0 = Math.max(0, Math.floor(view.left / FOG_CELL) - 1) * FOG_CELL;
      const y0 = Math.max(0, Math.floor(view.top / FOG_CELL) - 1) * FOG_CELL;
      const x1 = Math.min(FOG_SIDE, Math.ceil(right / FOG_CELL) + 1) * FOG_CELL;
      const y1 = Math.min(FOG_SIDE, Math.ceil(bottom / FOG_CELL) + 1) * FOG_CELL;
      if (x1 <= x0 || y1 <= y0) return;
      g.imageSmoothingEnabled = true;
      g.drawImage(
        mask,
        x0 * perTile,
        y0 * perTile,
        (x1 - x0) * perTile,
        (y1 - y0) * perTile,
        (x0 - view.left) * view.zoom,
        (y0 - view.top) * view.zoom,
        (x1 - x0) * view.zoom,
        (y1 - y0) * view.zoom,
      );
      // The clouds take the shape of the picture and move with the land.
      g.globalCompositeOperation = 'source-in';
      if (pattern) {
        // The pattern is pinned to the land at every zoom, so it never slides while the map zooms.
        // Far off it would turn into a fine grain: there it covers twice, four times… as many
        // tiles, and the two nearest of these sizes fade into each other as the zoom changes.
        const octave = Math.max(0, Math.log2(PATTERN_TILES / view.zoom));
        const near = Math.floor(octave);
        const fade = octave - near;
        const fill = (tiles: number): void => {
          pattern!.setTransform(new DOMMatrix().translate(-view.left * view.zoom, -view.top * view.zoom).scale((tiles * view.zoom) / PATTERN_PX));
          g.fillStyle = pattern!;
          g.fillRect(0, 0, view.width, view.height);
        };
        fill(PATTERN_TILES * 2 ** near);
        if (fade > 0.01) {
          g.globalCompositeOperation = 'source-atop';
          g.globalAlpha = fade;
          fill(PATTERN_TILES * 2 ** (near + 1));
          g.globalAlpha = 1;
        }
      } else {
        g.fillStyle = CLOUD;
        g.fillRect(0, 0, view.width, view.height);
      }
      g.globalCompositeOperation = 'source-over';
      ctx.drawImage(scratch, 0, 0, view.width, view.height);
    },
  };
}
