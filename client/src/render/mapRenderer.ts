import { CHUNKS_PER_SIDE, CHUNK_SIZE, MAP_SIZE } from '../../../shared/src/map/constants.ts';
import { STRONGHOLDS, generateChunk } from '../../../shared/src/map/generator.ts';
import { STRONGHOLD_TYPES } from '../../../shared/src/map/tiles.ts';
import { isArmyMarch, marchPosition } from '../../../shared/src/march.ts';
import { areaSquare, routeBehind, scoutRoute } from '../../../shared/src/map/route.ts';
import { scoutRoad } from '../../../shared/src/siege.ts';
import type { Route } from '../../../shared/src/map/route.ts';
import type { MarchKind } from '../../../shared/src/march.ts';
import type { Balance } from '../../../shared/src/balance/types.ts';
import type { BossOnMap, CastleOnMap, FlagOnMap, FortOnMap, IncomingAttack, MapStateResponse, MarchView, NodeOnMap, PublicMarch } from '../../../shared/src/protocol.ts';
import { flagRadius, flagReady, territoryOf } from '../../../shared/src/territory.ts';
import { ZONES, squareStart, zoneAt } from '../../../shared/src/map/zones.ts';
import type { Camera } from '../camera.ts';
import type { ChunkSource } from '../chunkSource.ts';
import {
  ALLIANCE_COLORS,
  COLORS,
  STRONGHOLD_COLORS,
  drawCastle,
  drawFlag,
  drawLabel,
  drawTileDetail,
  drawTileSimple,
  overviewColor,
} from './sprites.ts';
import { t } from '../../../shared/src/i18n.ts';
import type { Fog } from '../../../shared/src/fog.ts';
import { createFogLayer } from './fogLayer.ts';

/**
 * Map renderer on a plain 2D canvas with three levels of detail:
 *   far    — one 1000×1000 picture of the whole map, 1 pixel per tile;
 *   middle — chunks pre-drawn at 8 px per tile, objects as colored dots;
 *   near   — chunks pre-drawn at 32 px per tile with full tile art.
 * A frame is a handful of drawImage calls whatever the number of objects,
 * so 150 000 castles cost the same as an empty map.
 */

const DETAIL_CELL = 32;
const MID_CELL = 8;
/** Zoom (screen px per tile) from which each level is used. */
/** Marches that go to stand guard in an ally's castle. */
const GUARD_COLOR = '#7fc98a';

export const DETAIL_MIN_ZOOM = 14;
export const MID_MIN_ZOOM = 3;

/** Memory budget: 12 × 800×800 px ≈ 31 MB, 96 × 200×200 px ≈ 15 MB. */
const DETAIL_CACHE_SIZE = 12;
const MID_CACHE_SIZE = 96;
/** Chunk pictures drawn per frame at most, so a frame never stalls on a burst of new chunks. */
const DETAIL_RENDERS_PER_FRAME = 1;
const MID_RENDERS_PER_FRAME = 4;

const BACKGROUND = '#1e2a22';

class LruCache<V> {
  private map = new Map<number, V>();
  private limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  get(key: number): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }
  /**
   * Keeps at least `limit` entries. A screen that shows more chunks than the cache holds would
   * otherwise push out the pictures it is drawing, draw them again next frame and flicker for ever.
   */
  holdAtLeast(limit: number): void {
    this.limit = Math.max(this.limit, limit);
  }
  set(key: number, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
  clear(): void {
    this.map.clear();
  }
}

export interface MapRendererOptions {
  seed: number;
  /** Called when something finished loading and the map should be drawn again. */
  onNeedsRedraw: () => void;
  /** Castles and touched resource nodes of a chunk. Without it the map shows only the static world. */
  state?: (cx: number, cy: number) => Promise<MapStateResponse>;
  /** The viewer's caravans and the server time: drawn as a path with a moving wagon. */
  marches?: () => { list: MarchView[]; now: number };
  /** Armies marching on the viewer's castle: drawn as a dark red path towards it. */
  incoming?: () => IncomingAttack[];
  /** Marches of other players near the view: drawn thin and pale, so the viewer's own stand out. */
  others?: () => PublicMarch[];
  /** The viewer's own castle: it is marked on the map at every zoom. */
  home?: { x: number; y: number };
  /** Starts with the placeholder castles of the density test switched on. */
  showDensity?: boolean;
  /** The rules of the game: with them the map paints the land of alliances around their banners. */
  balance?: Balance;
}

export interface MapRenderer {
  /** Fits the canvas to its CSS size. Call on start and on every resize. */
  resize(cam: Camera): void;
  /** Draws a frame and returns how long it took, in milliseconds. */
  draw(cam: Camera): number;
  setShowCastles(value: boolean): void;
  /** Marks a tile; forgets the square of `setArea`. */
  setSelected(tile: { x: number; y: number } | null): void;
  /** Shows the grid of squares a scout combs and the chosen one (Р-106); null hides them. */
  setArea(area: { x0: number; y0: number; x1: number; y1: number; side: number } | null): void;
  /** Static tile at world coordinates, or null while its chunk is not loaded. */
  tileAt(x: number, y: number): number | null;
  /** The real castle on a tile, if one is known. */
  castleAt(x: number, y: number): CastleOnMap | null;
  /** The changed state of a resource node, if the node was ever touched. */
  nodeAt(x: number, y: number): NodeOnMap | null;
  /** True while the monster camp on the tile is known to be destroyed. */
  isMonsterDead(x: number, y: number): boolean;
  /** The banner standing on the tile, if one is known. */
  flagAt(x: number, y: number): FlagOnMap | null;
  /** The banner whose land the tile is, if one is known (Р-087). */
  landAt(x: number, y: number): FlagOnMap | null;
  /** The boss on the tile while it is known to be dead or wounded; null when it is whole. */
  bossAt(x: number, y: number): BossOnMap | null;
  /** The fort or fortress on the tile as the server last told: who holds it and what guards it (Р-088). */
  fortAt(x: number, y: number): FortOnMap | null;
  /**
   * The fog of war the player sees the map through (Р-106); null shows the map without it. The
   * chunks whose cells opened or closed are asked for again: they have something else to show now.
   */
  setFog(fog: Fog | null): void;
  /** Does the tile lie under the fog of war? */
  fogged(x: number, y: number): boolean;
  /** Forgets loaded castles and node states, so they are fetched again. */
  refreshState(): void;
  /** The same for the one chunk that holds the tile: a tap on a tile needs no more. */
  refreshStateAt(x: number, y: number): void;
  /** The same for chunks by key (`cy * CHUNKS_PER_SIDE + cx`): the server said they changed. */
  refreshChunks(keys: number[]): void;
}

/** A chunk whose state failed to load is asked for again no sooner than this. */
const STATE_RETRY_MS = 5000;

export function createMapRenderer(canvas: HTMLCanvasElement, source: ChunkSource, options: MapRendererOptions): MapRenderer {
  const ctx = canvas.getContext('2d', { alpha: false })!;
  let dpr = 1;
  let showCastles = options.showDensity ?? false;
  let selected: { x: number; y: number } | null = null;
  let area: { x0: number; y0: number; x1: number; y1: number; side: number } | null = null;

  const chunkData = new Map<number, Uint16Array>();
  const inFlight = new Set<number>();
  /** Chunks that failed to load, with the time: they are not asked for again at once. */
  const chunkFailedAt = new Map<number, number>();
  const detailCache = new LruCache<HTMLCanvasElement>(DETAIL_CACHE_SIZE);
  const midCache = new LruCache<HTMLCanvasElement>(MID_CACHE_SIZE);

  const chunkKey = (cx: number, cy: number): number => cy * CHUNKS_PER_SIDE + cx;
  const fogLayer = createFogLayer();

  // ---- Dynamic layer: castles and node states, loaded per chunk and drawn over the chunk pictures.
  const stateData = new Map<number, MapStateResponse>();
  const stateInFlight = new Set<number>();
  // Chunks whose state is shown but is due to be loaded again: old data stays on screen meanwhile.
  const stateStale = new Set<number>();
  // A failed load is not repeated at once: the map is redrawn every frame while caravans move.
  const stateFailedAt = new Map<number, number>();
  // Bumped on every refresh, so an answer that was requested before the refresh is dropped.
  let stateEpoch = 0;
  // Chunks said to have changed while their state was on its way: that answer may be older.
  const staleOnArrival = new Set<number>();

  function requestState(cx: number, cy: number): void {
    const key = chunkKey(cx, cy);
    if (!options.state || stateInFlight.has(key)) return;
    if (stateData.has(key) && !stateStale.has(key)) return;
    const failedAt = stateFailedAt.get(key);
    if (failedAt !== undefined && performance.now() - failedAt < STATE_RETRY_MS) return;
    stateInFlight.add(key);
    const epoch = stateEpoch;
    options
      .state(cx, cy)
      .then((state) => {
        if (epoch !== stateEpoch) return;
        stateData.set(key, state);
        if (staleOnArrival.delete(key)) stateStale.add(key);
        else stateStale.delete(key);
        stateFailedAt.delete(key);
        options.onNeedsRedraw();
      })
      .catch((error: unknown) => {
        stateFailedAt.set(key, performance.now());
        console.warn('map state load failed', cx, cy, error);
      })
      .finally(() => {
        if (epoch === stateEpoch) stateInFlight.delete(key);
      });
  }

  const bannerOf = (castle: CastleOnMap): string =>
    castle.mine ? COLORS.gold : ALLIANCE_COLORS[castle.banner % ALLIANCE_COLORS.length]!;
  const flagColor = (flag: FlagOnMap): string => ALLIANCE_COLORS[flag.banner % ALLIANCE_COLORS.length]!;
  /** Server time: a banner starts to paint the land when it is built. */
  const clockNow = (): number => options.marches?.().now ?? Date.now();

  /** The banners that reach the tile's chunk, and the land they paint. */
  function landOfChunk(x: number, y: number): { flags: FlagOnMap[]; owner: FlagOnMap | null } {
    const flags = stateData.get(chunkKey(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)))?.flags ?? [];
    if (!options.balance || flags.length === 0) return { flags, owner: null };
    const land = territoryOf(options.balance, flags, clockNow());
    const id = land.flagAt(x, y)?.id;
    return { flags, owner: flags.find((flag) => flag.id === id) ?? null };
  }

  /**
   * The land of alliances: a pale wash of the alliance's colour over its tiles and a line where it
   * ends. Each built banner draws the tiles of its square that are its own, so overlapping squares
   * are painted once, by the banner that holds them.
   */
  function drawLand(
    flags: Map<number, FlagOnMap>,
    view: { left: number; top: number; right: number; bottom: number },
    sx: (wx: number) => number,
    sy: (wy: number) => number,
    z: number,
  ): void {
    const balance = options.balance;
    if (!balance || flags.size === 0) return;
    const list = [...flags.values()];
    const now = clockNow();
    const land = territoryOf(balance, list, now);
    const x0 = Math.max(0, Math.floor(view.left));
    const y0 = Math.max(0, Math.floor(view.top));
    const x1 = Math.min(MAP_SIZE - 1, Math.ceil(view.right));
    const y1 = Math.min(MAP_SIZE - 1, Math.ceil(view.bottom));
    const line = Math.max(1.5, Math.min(3, z * 0.1));
    for (const flag of list) {
      if (!flagReady(flag, now)) continue;
      const r = flagRadius(balance, flag);
      const color = flagColor(flag);
      const edges = new Path2D();
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.24;
      for (let y = Math.max(y0, flag.y - r); y <= Math.min(y1, flag.y + r); y++) {
        for (let x = Math.max(x0, flag.x - r); x <= Math.min(x1, flag.x + r); x++) {
          if (land.flagAt(x, y)?.id !== flag.id) continue;
          const px = sx(x);
          const py = sy(y);
          const qx = sx(x + 1);
          const qy = sy(y + 1);
          ctx.fillRect(px, py, qx - px, qy - py);
          const edge = (ax: number, ay: number, bx: number, by: number): void => {
            edges.moveTo(ax, ay);
            edges.lineTo(bx, by);
          };
          const own = flag.allianceId;
          if (land.ownerAt(x, y - 1) !== own) edge(px, py, qx, py);
          if (land.ownerAt(x, y + 1) !== own) edge(px, qy, qx, qy);
          if (land.ownerAt(x - 1, y) !== own) edge(px, py, px, qy);
          if (land.ownerAt(x + 1, y) !== own) edge(qx, py, qx, qy);
        }
      }
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = line;
      ctx.strokeStyle = color;
      ctx.stroke(edges);
      ctx.globalAlpha = 1;
    }
  }

  // ---- Far level: the whole map as one picture, filled in slices so the page never freezes.
  const overview = document.createElement('canvas');
  overview.width = MAP_SIZE;
  overview.height = MAP_SIZE;
  const overviewCtx = overview.getContext('2d', { alpha: false })!;
  overviewCtx.fillStyle = BACKGROUND;
  overviewCtx.fillRect(0, 0, MAP_SIZE, MAP_SIZE);

  let overviewRow = 0;
  function buildOverviewSlice(): void {
    if (overviewRow >= CHUNKS_PER_SIDE) return;
    const cy = overviewRow++;
    const image = overviewCtx.createImageData(MAP_SIZE, CHUNK_SIZE);
    for (let cx = 0; cx < CHUNKS_PER_SIDE; cx++) {
      // The far view shows terrain only, so the client generates it from the seed itself.
      const tiles = generateChunk(options.seed, cx, cy);
      // The same tiles the server would send for the chunk (the generator is shared and exact):
      // kept for the near views too, so the map asks the server for no chunk it has made here (Р-091).
      const key = chunkKey(cx, cy);
      if (!chunkData.has(key)) chunkData.set(key, tiles);
      for (let i = 0; i < tiles.length; i++) {
        const lx = i % CHUNK_SIZE;
        const ly = (i - lx) / CHUNK_SIZE;
        const wx = cx * CHUNK_SIZE + lx;
        const [r, g, b] = overviewColor(tiles[i]!, zoneAt(wx, cy * CHUNK_SIZE + ly));
        const p = (ly * MAP_SIZE + wx) * 4;
        image.data[p] = r;
        image.data[p + 1] = g;
        image.data[p + 2] = b;
        image.data[p + 3] = 255;
      }
    }
    overviewCtx.putImageData(image, 0, cy * CHUNK_SIZE);
    options.onNeedsRedraw();
    setTimeout(buildOverviewSlice, 0);
  }
  setTimeout(buildOverviewSlice, 0);

  // ---- Middle and near levels: one cached picture per chunk.
  function renderChunk(cx: number, cy: number, tiles: Uint16Array, cell: number): HTMLCanvasElement {
    const picture = document.createElement('canvas');
    picture.width = CHUNK_SIZE * cell;
    picture.height = CHUNK_SIZE * cell;
    const g = picture.getContext('2d', { alpha: false })!;
    const drawTile = cell === DETAIL_CELL ? drawTileDetail : drawTileSimple;
    let i = 0;
    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const wx = cx * CHUNK_SIZE + lx;
        const wy = cy * CHUNK_SIZE + ly;
        drawTile(g, tiles[i++]!, wx, wy, zoneAt(wx, wy), lx * cell, ly * cell, cell, showCastles);
      }
    }
    return picture;
  }

  function requestChunk(cx: number, cy: number): void {
    const key = chunkKey(cx, cy);
    if (inFlight.has(key) || chunkData.has(key)) return;
    // A map that is redrawn every frame must not ask for a missing chunk every frame.
    const failedAt = chunkFailedAt.get(key);
    if (failedAt !== undefined && performance.now() - failedAt < STATE_RETRY_MS) return;
    inFlight.add(key);
    source
      .load(cx, cy)
      .then((tiles) => {
        chunkData.set(key, tiles);
        chunkFailedAt.delete(key);
        options.onNeedsRedraw();
      })
      .catch((error: unknown) => {
        chunkFailedAt.set(key, performance.now());
        console.warn('chunk load failed', cx, cy, error);
        // The map may be standing still: come back when the pause is over.
        setTimeout(options.onNeedsRedraw, STATE_RETRY_MS);
      })
      .finally(() => inFlight.delete(key));
  }

  function draw(cam: Camera): number {
    const started = performance.now();
    const z = cam.zoom;
    const left = cam.x - cam.viewW / 2 / z;
    const top = cam.y - cam.viewH / 2 / z;
    const right = left + cam.viewW / z;
    const bottom = top + cam.viewH / z;
    const sx = (wx: number): number => Math.round((wx - left) * z);
    const sy = (wy: number): number => Math.round((wy - top) * z);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, cam.viewW, cam.viewH);

    const drawOverviewPart = (x0: number, y0: number, x1: number, y1: number): void => {
      const ix0 = Math.max(0, Math.floor(x0));
      const iy0 = Math.max(0, Math.floor(y0));
      const ix1 = Math.min(MAP_SIZE, Math.ceil(x1));
      const iy1 = Math.min(MAP_SIZE, Math.ceil(y1));
      if (ix1 <= ix0 || iy1 <= iy0) return;
      ctx.drawImage(overview, ix0, iy0, ix1 - ix0, iy1 - iy0, sx(ix0), sy(iy0), sx(ix1) - sx(ix0), sy(iy1) - sy(iy0));
    };

    if (z < MID_MIN_ZOOM) {
      ctx.imageSmoothingEnabled = z < 1;
      drawOverviewPart(left, top, right, bottom);
    } else {
      const detail = z >= DETAIL_MIN_ZOOM;
      const cache = detail ? detailCache : midCache;
      const cell = detail ? DETAIL_CELL : MID_CELL;
      let budget = detail ? DETAIL_RENDERS_PER_FRAME : MID_RENDERS_PER_FRAME;
      let pending = false;
      const visibleCastles: CastleOnMap[] = [];
      const visibleNodes: NodeOnMap[] = [];
      const visibleDead: { x: number; y: number }[] = [];
      const visibleFlags = new Map<number, FlagOnMap>();
      const visibleBosses: BossOnMap[] = [];
      const cx0 = Math.max(0, Math.floor(left / CHUNK_SIZE));
      const cy0 = Math.max(0, Math.floor(top / CHUNK_SIZE));
      const cx1 = Math.min(CHUNKS_PER_SIDE - 1, Math.floor(right / CHUNK_SIZE));
      const cy1 = Math.min(CHUNKS_PER_SIDE - 1, Math.floor(bottom / CHUNK_SIZE));
      // A wide screen (a computer) shows more chunks than a phone: the cache grows to hold them all.
      cache.holdAtLeast((cx1 - cx0 + 1) * (cy1 - cy0 + 1) + 8);

      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = chunkKey(cx, cy);
          const state = stateData.get(key);
          if (state) {
            for (const castle of state.castles) visibleCastles.push(castle);
            for (const node of state.nodes) visibleNodes.push(node);
            for (const camp of state.deadMonsters) visibleDead.push(camp);
            for (const flag of state.flags ?? []) visibleFlags.set(flag.id, flag);
            for (const boss of state.bosses ?? []) visibleBosses.push(boss);
          }
          // A chunk the player has not seen a cell of holds nothing for him: it is not asked for.
          if ((!state || stateStale.has(key)) && fogLayer.seesChunk(key)) requestState(cx, cy);
          let picture = cache.get(key);
          if (!picture) {
            const tiles = chunkData.get(key);
            if (tiles && budget > 0) {
              budget--;
              picture = renderChunk(cx, cy, tiles, cell);
              cache.set(key, picture);
            } else if (tiles) {
              pending = true;
            } else {
              requestChunk(cx, cy);
            }
          }
          const wx0 = cx * CHUNK_SIZE;
          const wy0 = cy * CHUNK_SIZE;
          if (picture) {
            ctx.imageSmoothingEnabled = z < cell;
            ctx.drawImage(picture, sx(wx0), sy(wy0), sx(wx0 + CHUNK_SIZE) - sx(wx0), sy(wy0 + CHUNK_SIZE) - sy(wy0));
          } else {
            // Until the chunk picture is ready, show the same place from the far view.
            ctx.imageSmoothingEnabled = false;
            drawOverviewPart(wx0, wy0, wx0 + CHUNK_SIZE, wy0 + CHUNK_SIZE);
          }
        }
      }
      if (pending) options.onNeedsRedraw();

      drawLand(visibleFlags, { left, top, right, bottom }, sx, sy, z);

      // A destroyed monster camp is faded out until it comes back.
      ctx.fillStyle = 'rgba(120, 150, 110, 0.82)';
      for (const camp of visibleDead) {
        const x = sx(camp.x);
        ctx.fillRect(x, sy(camp.y), sx(camp.x + 1) - x, sy(camp.y + 1) - sy(camp.y));
      }

      // A dead boss is faded out like a camp; a wounded one shows how much of it is left.
      for (const boss of visibleBosses) {
        const x = sx(boss.x);
        const y = sy(boss.y);
        const size = sx(boss.x + 1) - x;
        if (boss.left <= 0) {
          ctx.fillStyle = 'rgba(120, 150, 110, 0.82)';
          ctx.fillRect(x, y, size, size);
        } else if (size >= 8) {
          const h = Math.max(2, size * 0.08);
          ctx.fillStyle = 'rgba(20, 16, 10, 0.75)';
          ctx.fillRect(x + size * 0.1, y + size * 0.02, size * 0.8, h);
          ctx.fillStyle = '#d64545';
          ctx.fillRect(x + size * 0.1, y + size * 0.02, size * 0.8 * Math.min(1, boss.left / boss.count), h);
        }
      }

      // A dry node is faded out; a node with a caravan on it gets a white ring.
      for (const node of visibleNodes) {
        const x = sx(node.x);
        const y = sy(node.y);
        const size = sx(node.x + 1) - x;
        if (node.depleted) {
          ctx.fillStyle = 'rgba(120, 150, 110, 0.78)';
          ctx.fillRect(x, y, size, size);
        } else if (node.busy && size >= 8) {
          ctx.beginPath();
          ctx.arc(x + size / 2, y + size / 2, size * 0.46, 0, Math.PI * 2);
          ctx.lineWidth = Math.max(1.5, size * 0.06);
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
        }
      }

      for (const castle of visibleCastles) {
        const x = sx(castle.x);
        const y = sy(castle.y);
        const size = sx(castle.x + 1) - x;
        if (detail) {
          drawCastle(ctx, x, y, size, bannerOf(castle));
          drawLabel(ctx, String(castle.level), x, y, size);
          if (castle.shielded) {
            // A shield: a pale blue dome over the castle.
            ctx.beginPath();
            ctx.arc(x + size / 2, y + size * 0.55, size * 0.52, Math.PI, 0);
            ctx.lineWidth = Math.max(1.5, size * 0.07);
            ctx.strokeStyle = 'rgba(150, 215, 255, 0.95)';
            ctx.stroke();
            ctx.fillStyle = 'rgba(150, 215, 255, 0.18)';
            ctx.fill();
          }
        } else {
          ctx.fillStyle = COLORS.wallDark;
          ctx.fillRect(x, y, size, size);
          ctx.fillStyle = bannerOf(castle);
          ctx.fillRect(x + size * 0.25, y + size * 0.25, size * 0.5, size * 0.5);
        }
      }

      // Banners: a pole with the alliance's flag; one still being built is pale.
      const clock = clockNow();
      for (const flag of visibleFlags.values()) {
        if (flag.x < left - 1 || flag.x > right || flag.y < top - 1 || flag.y > bottom) continue;
        const x = sx(flag.x);
        const y = sy(flag.y);
        const size = sx(flag.x + 1) - x;
        // A held fort is drawn as itself: only the tag of its holder goes over it.
        if (flag.fort) {
          if (detail && z >= 24) drawLabel(ctx, `[${flag.tag}]`, x, y, size);
          continue;
        }
        ctx.globalAlpha = flagReady(flag, clock) ? 1 : 0.55;
        if (detail) {
          drawFlag(ctx, x, y, size, flagColor(flag));
          if (z >= 24) drawLabel(ctx, flag.tag, x, y, size);
        } else {
          ctx.fillStyle = '#3a2a1a';
          ctx.fillRect(x, y, size, size);
          ctx.fillStyle = flagColor(flag);
          ctx.fillRect(x + size * 0.2, y + size * 0.2, size * 0.6, size * 0.6);
        }
        ctx.globalAlpha = 1;
      }

      // Names go on top of all castles. Where castles stand side by side, a name that would run
      // into one already written is left out: one's own first, then the allies, then the rest.
      if (detail && z >= 24) {
        const placed: { l: number; r: number; t: number; b: number }[] = [];
        const weight = (c: CastleOnMap): number => (c.mine ? 0 : c.ally ? 1 : 2);
        const size = sx(1) - sx(0);
        const height = Math.round(size * 0.3);
        ctx.font = `600 ${height}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.lineWidth = 3;
        ctx.lineJoin = 'round';
        for (const castle of [...visibleCastles].sort((a, b) => weight(a) - weight(b))) {
          const label = castle.mine ? t('Вы') : castle.tag ? `[${castle.tag}] ${castle.name}` : castle.name;
          const cx = sx(castle.x) + size / 2;
          const bottom = sy(castle.y) + size * 0.1;
          const half = ctx.measureText(label).width / 2 + 2;
          const box = { l: cx - half, r: cx + half, t: bottom - height, b: bottom };
          if (placed.some((p) => box.l < p.r && box.r > p.l && box.t < p.b && box.b > p.t)) continue;
          placed.push(box);
          ctx.strokeStyle = 'rgba(20, 16, 10, 0.75)';
          ctx.strokeText(label, cx, bottom);
          ctx.fillStyle = castle.mine ? '#ffe9a8' : castle.ally ? '#c9f5c0' : '#ffffff';
          ctx.fillText(label, cx, bottom);
        }
      }

      if (z >= 24) {
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.08)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = Math.max(0, Math.ceil(left)); x <= Math.min(MAP_SIZE, right); x++) {
          ctx.moveTo(sx(x) + 0.5, Math.max(0, sy(0)));
          ctx.lineTo(sx(x) + 0.5, Math.min(cam.viewH, sy(MAP_SIZE)));
        }
        for (let y = Math.max(0, Math.ceil(top)); y <= Math.min(MAP_SIZE, bottom); y++) {
          ctx.moveTo(Math.max(0, sx(0)), sy(y) + 0.5);
          ctx.lineTo(Math.min(cam.viewW, sx(MAP_SIZE)), sy(y) + 0.5);
        }
        ctx.stroke();
      }
    }

    // Strongholds stay visible when tiles are too small to show them.
    if (z < DETAIL_MIN_ZOOM) {
      for (const s of STRONGHOLDS) {
        if (s.x < left - 5 || s.x > right + 5 || s.y < top - 5 || s.y > bottom + 5) continue;
        const type = STRONGHOLD_TYPES.indexOf(s.type);
        const radius = type === 3 ? 6 : type === 2 ? 4.5 : 3.5;
        ctx.beginPath();
        ctx.arc(sx(s.x + 0.5), sy(s.y + 0.5), radius, 0, Math.PI * 2);
        ctx.fillStyle = STRONGHOLD_COLORS[type] ?? '#fff';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }

    // The fog of war covers the land and everything on it; the borders of the zones show through.
    fogLayer.draw(ctx, { width: cam.viewW, height: cam.viewH, dpr, left, top, zoom: z });

    // Zone borders: the same three squares at every zoom.
    ctx.lineWidth = 2;
    for (const id of ['midlands', 'heart', 'throne'] as const) {
      const size = ZONES[id].squareSize;
      const start = squareStart(size);
      ctx.strokeStyle = id === 'throne' ? 'rgba(212, 160, 23, 0.9)' : 'rgba(255, 255, 255, 0.55)';
      ctx.strokeRect(sx(start), sy(start), sx(start + size) - sx(start), sy(start + size) - sy(start));
      if (z < MID_MIN_ZOOM && size * z > 90) {
        ctx.font = '600 11px sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(20, 28, 22, 0.75)';
        ctx.fillText(t(ZONES[id].name), sx(start) + 5, sy(start) + 5);
      }
    }

    // A scout's road bends round mountains and water (Р-106); every other march rides straight.
    type Road = { kind: MarchKind; nodeLevel?: number; fromX: number; fromY: number; toX: number; toY: number };
    const routeOf = (march: Road): Route | undefined =>
      march.kind !== 'scout'
        ? undefined
        : options.balance && march.nodeLevel !== undefined
          ? scoutRoad(options.seed, options.balance, { ...march, nodeLevel: march.nodeLevel })
          : scoutRoute(options.seed, march.fromX, march.fromY, march.toX, march.toY);
    /**
     * The line of a march. A scout on his way does not know his road ahead (Р-106): behind him the
     * road he rode, ahead a straight line to where he is going. Riding home, he knows it all.
     */
    const road = (march: Road & { state?: string; departAt: number; arriveAt: number }, clock: number): void => {
      const route = routeOf(march);
      let points = route?.points ?? [march.fromX, march.fromY, march.toX, march.toY];
      if (route && (march.state ?? 'going') === 'going') {
        const behind = routeBehind(route, (clock - march.departAt) / Math.max(1, march.arriveAt - march.departAt));
        // A scout combing an area: the square he combs stands for the road ahead.
        points = route.sweep ? behind : [...behind, march.toX, march.toY];
        if (route.sweep && options.balance) {
          const square = areaSquare(march.toX, march.toY, options.balance.fog.areaSide);
          ctx.rect(sx(square.x0), sy(square.y0), sx(square.x1 + 1) - sx(square.x0), sy(square.y1 + 1) - sy(square.y0));
        }
      }
      ctx.moveTo(sx(points[0]! + 0.5), sy(points[1]! + 0.5));
      for (let j = 2; j < points.length; j += 2) ctx.lineTo(sx(points[j]! + 0.5), sy(points[j + 1]! + 0.5));
    };

    // Enemies on their way to the viewer's castle: a dark red path and a marker.
    const threats = options.incoming?.() ?? [];
    if (threats.length > 0 && options.home) {
      const clock = options.marches?.().now ?? 0;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = 'rgba(190, 30, 30, 0.95)';
      ctx.beginPath();
      for (const threat of threats) road({ ...threat, toX: options.home.x, toY: options.home.y }, clock);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const threat of threats) {
        const at = marchPosition(
          { ...threat, state: 'going', toX: options.home.x, toY: options.home.y, returnAt: null },
          clock,
          routeOf({ ...threat, toX: options.home.x, toY: options.home.y }),
        );
        const wx = sx(at.x + 0.5);
        const wy = sy(at.y + 0.5);
        const scout = threat.kind === 'scout';
        ctx.beginPath();
        ctx.arc(wx, wy, Math.max(4, Math.min(9, z * 0.28)) * (scout ? 0.7 : 1), 0, Math.PI * 2);
        ctx.fillStyle = scout ? COLORS.scout : '#8f1d1d';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }

    // Other players on the road: a thin path and a small marker. Finished marches wait for the next answer unseen.
    const others = options.others?.() ?? [];
    if (others.length > 0) {
      const clock = options.marches?.().now ?? 0;
      // A march out of the fog is sent from where it comes into sight (Р-106): before that moment it is not drawn.
      const live = others.filter((m) =>
        m.state === 'going'
          ? clock >= m.departAt && clock < m.arriveAt + 1000
          : m.returnAt !== null && clock >= m.returnAt - (m.arriveAt - m.departAt) && clock < m.returnAt,
      );
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 5]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.beginPath();
      for (const march of live) road(march, clock);
      ctx.stroke();
      ctx.setLineDash([]);
      const r = Math.max(3, Math.min(6, z * 0.2));
      for (const march of live) {
        const at = marchPosition(march, clock, routeOf(march));
        ctx.beginPath();
        ctx.arc(sx(at.x + 0.5), sy(at.y + 0.5), r, 0, Math.PI * 2);
        ctx.fillStyle = march.kind === 'attack' || march.kind === 'rally' ? '#b33a3a' : march.kind === 'hunt' ? '#d98a5a' : march.kind === 'reinforce' ? GUARD_COLOR : '#e9dcb8';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(40, 28, 16, 0.9)';
        ctx.stroke();
      }
    }

    // The viewer's marches: a dashed path and a marker that moves along it.
    // Caravans are pale, armies are red, scouts are blue, a guard for an ally is green: its path
    // stays while it stands in his castle, so the player sees where his soldiers are.
    const marching = options.marches?.();
    if (marching && marching.list.length > 0) {
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      const groupOf = (march: { kind: MarchKind }): string =>
        march.kind === 'reinforce' ? 'guard' : isArmyMarch(march) ? 'army' : march.kind === 'scout' ? 'scout' : 'gather';
      for (const group of ['gather', 'army', 'guard', 'scout'] as const) {
        ctx.strokeStyle =
          group === 'army'
            ? 'rgba(255, 150, 130, 0.95)'
            : group === 'guard'
              ? 'rgba(150, 225, 160, 0.95)'
              : group === 'scout'
                ? 'rgba(150, 200, 255, 0.95)'
                : 'rgba(255, 233, 168, 0.9)';
        ctx.beginPath();
        for (const march of marching.list) {
          if (groupOf(march) !== group) continue;
          road(march, marching.now);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const march of marching.list) {
        const at = marchPosition(march, marching.now, routeOf(march));
        // A guard that stands in a castle is a small mark at its corner: the castle itself stays in view.
        const standing = march.state === 'stationed';
        const wx = sx(at.x + (standing ? 0.84 : 0.5));
        const wy = sy(at.y + (standing ? 0.2 : 0.5));
        const r = Math.max(4, Math.min(9, z * 0.28)) * (standing ? 0.6 : 1);
        ctx.beginPath();
        ctx.arc(wx, wy, r, 0, Math.PI * 2);
        if (march.kind === 'scout') ctx.fillStyle = COLORS.scout;
        else if (march.kind === 'reinforce') ctx.fillStyle = GUARD_COLOR;
        else if (isArmyMarch(march)) ctx.fillStyle = march.state === 'returning' && march.loot ? COLORS.gold : COLORS.monsterFlag;
        else ctx.fillStyle = march.state === 'returning' && march.amount > 0 ? COLORS.gold : '#fff4d6';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#3a2a1a';
        ctx.stroke();
      }
    }

    // The viewer's own castle is always findable: a gold ring at any zoom.
    if (options.home) {
      const hx = sx(options.home.x + 0.5);
      const hy = sy(options.home.y + 0.5);
      if (hx > -20 && hy > -20 && hx < cam.viewW + 20 && hy < cam.viewH + 20) {
        ctx.beginPath();
        ctx.arc(hx, hy, Math.max(7, z * 0.75), 0, Math.PI * 2);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = COLORS.gold;
        ctx.stroke();
        if (z < DETAIL_MIN_ZOOM) {
          ctx.beginPath();
          ctx.arc(hx, hy, 3, 0, Math.PI * 2);
          ctx.fillStyle = COLORS.gold;
          ctx.fill();
        }
      }
    }

    // The squares of the map a scout combs, and the chosen one.
    if (area) {
      const { side } = area;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(40, 52, 64, 0.45)';
      ctx.beginPath();
      for (let gx = 0; gx <= MAP_SIZE; gx += side) {
        ctx.moveTo(sx(gx), sy(0));
        ctx.lineTo(sx(gx), sy(MAP_SIZE));
      }
      for (let gy = 0; gy <= MAP_SIZE; gy += side) {
        ctx.moveTo(sx(0), sy(gy));
        ctx.lineTo(sx(MAP_SIZE), sy(gy));
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.strokeRect(sx(area.x0), sy(area.y0), sx(area.x1 + 1) - sx(area.x0), sy(area.y1 + 1) - sy(area.y0));
    }

    if (selected && z >= 4) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.strokeRect(sx(selected.x) + 1, sy(selected.y) + 1, sx(selected.x + 1) - sx(selected.x) - 2, sy(selected.y + 1) - sy(selected.y) - 2);
    }

    return performance.now() - started;
  }

  return {
    resize(cam) {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(cam.viewW * dpr);
      canvas.height = Math.round(cam.viewH * dpr);
    },
    draw,
    setShowCastles(value) {
      if (value === showCastles) return;
      showCastles = value;
      detailCache.clear();
      midCache.clear();
    },
    setSelected(tile) {
      selected = tile;
      area = null;
    },
    setArea(next) {
      area = next;
    },
    tileAt(x, y) {
      if (x < 0 || y < 0 || x >= MAP_SIZE || y >= MAP_SIZE) return null;
      const cx = Math.floor(x / CHUNK_SIZE);
      const cy = Math.floor(y / CHUNK_SIZE);
      const tiles = chunkData.get(chunkKey(cx, cy));
      if (!tiles) return null;
      return tiles[(y - cy * CHUNK_SIZE) * CHUNK_SIZE + (x - cx * CHUNK_SIZE)] ?? null;
    },
    castleAt(x, y) {
      const state = stateData.get(chunkKey(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)));
      return state?.castles.find((castle) => castle.x === x && castle.y === y) ?? null;
    },
    flagAt(x, y) {
      return landOfChunk(x, y).flags.find((flag) => flag.x === x && flag.y === y) ?? null;
    },
    landAt(x, y) {
      return landOfChunk(x, y).owner;
    },
    isMonsterDead(x, y) {
      const state = stateData.get(chunkKey(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)));
      return state?.deadMonsters.some((camp) => camp.x === x && camp.y === y) ?? false;
    },
    bossAt(x, y) {
      const state = stateData.get(chunkKey(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)));
      return state?.bosses?.find((boss) => boss.x === x && boss.y === y) ?? null;
    },
    fortAt(x, y) {
      const state = stateData.get(chunkKey(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)));
      return state?.forts?.find((fort) => fort.x === x && fort.y === y) ?? null;
    },
    nodeAt(x, y) {
      const state = stateData.get(chunkKey(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)));
      return state?.nodes.find((node) => node.x === x && node.y === y) ?? null;
    },
    refreshStateAt(x, y) {
      const key = chunkKey(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE));
      if (stateData.has(key)) stateStale.add(key);
      stateFailedAt.delete(key);
      options.onNeedsRedraw();
    },
    refreshChunks(keys) {
      for (const key of keys) {
        if (stateInFlight.has(key)) staleOnArrival.add(key);
        if (!stateData.has(key)) continue;
        stateStale.add(key);
        stateFailedAt.delete(key);
      }
      options.onNeedsRedraw();
    },
    setFog(fog) {
      this.refreshChunks(fogLayer.set(fog));
    },
    fogged(x, y) {
      return fogLayer.covers(x, y);
    },
    refreshState() {
      stateEpoch++;
      for (const key of stateData.keys()) stateStale.add(key);
      stateInFlight.clear();
      stateFailedAt.clear();
      options.onNeedsRedraw();
    },
  };
}
