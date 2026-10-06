import type { BuildingId } from '../../../shared/src/balance/types.ts';
import { CITY, HALF_W, WALL_THICK, project, unproject, spotFootprint, tileExtent } from '../cityLayout.ts';
import type { Picture, Spot, Standing } from '../cityLayout.ts';

/**
 * Art of the castle seen from inside, in isometry (Р-126): the realm of humans. Limestone and
 * timber-framed plaster, slate roofs on the civic buildings, tile on the military ones, thatch
 * on the farm buildings, crimson and gold banners. Flat colours, two or three tones a surface,
 * no outlines.
 *
 * Every drawing takes its place in tiles (`Spot`) and draws through `Painter`, which works in
 * "sketch pixels": 24 of them to a half tile, so the proportions of the approved sketch are kept.
 */

type Ctx = CanvasRenderingContext2D;

const C = {
  grass: '#9CC66E',
  grassDark: '#92BC64',
  grassLight: '#A8CF7A',
  cobble: '#D4CCBB',
  cobbleDark: '#C6BDAA',
  cobbleLight: '#DED7C7',
  path: '#DFD0A6',
  stone: '#D2CBBB',
  stoneShade: '#AFA695',
  stoneDark: '#8B8272',
  stoneLight: '#E2DCCE',
  plaster: '#F2EAD8',
  plasterShade: '#DDD3BC',
  timber: '#5F4531',
  timberLight: '#7D5D43',
  plank: '#A9825A',
  plankDark: '#7E5C3D',
  slate: '#5C6E88',
  slateDark: '#47566C',
  tile: '#B6543E',
  tileDark: '#8E402F',
  thatch: '#CBAA5E',
  thatchDark: '#AB8C47',
  crimson: '#B33A2E',
  gold: '#E7BA40',
  cream: '#F7F2E6',
  wheat: '#E2C45F',
  wheatDark: '#C9A843',
  soil: '#A27B51',
  soilDark: '#87643F',
  tree: '#4E914B',
  treeLight: '#62A95B',
  treeDark: '#3D7B3D',
  dark: '#2B2420',
  window: '#2E2A26',
  shadow: 'rgba(28,32,20,0.22)',
  shadowSoft: 'rgba(28,32,20,0.14)',
  sand: '#D6C79C',
  sandDark: '#C4B487',
} as const;

/** Sketch pixels per half tile; the sketch was drawn with 24 of them. */
const SKETCH = 24;
/** Picture units per sketch pixel. */
const K = HALF_W / SKETCH;
/** Height of a height unit in sketch pixels. */
const HZ = 20;

type Pt = readonly [number, number];
type Pt3 = readonly [number, number, number];

/** Draws in sketch pixels over the picture. */
class Painter {
  readonly ctx: Ctx;
  readonly picture: Picture;

  constructor(ctx: Ctx, picture: Picture) {
    this.ctx = ctx;
    this.picture = picture;
  }

  /** A tile and a height as sketch pixels. */
  at(x: number, y: number, z = 0): Pt {
    const q = project(x, y, z, this.picture);
    return [q.x / K, q.y / K];
  }

  poly(fill: string, pts: readonly Pt[], alpha = 1): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
    ctx.closePath();
    ctx.fillStyle = fill;
    if (alpha < 1) ctx.globalAlpha *= alpha;
    ctx.fill();
    if (alpha < 1) ctx.globalAlpha /= alpha;
  }

  /** A polygon of tiles and heights. */
  face(fill: string, pts: readonly Pt3[], alpha = 1): void {
    this.poly(
      fill,
      pts.map(([x, y, z]) => this.at(x, y, z)),
      alpha,
    );
  }

  rect(fill: string, x: number, y: number, w: number, h: number, rx = 0, alpha = 1): void {
    const { ctx } = this;
    ctx.fillStyle = fill;
    if (alpha < 1) ctx.globalAlpha *= alpha;
    if (rx > 0) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, rx);
      ctx.fill();
    } else ctx.fillRect(x, y, w, h);
    if (alpha < 1) ctx.globalAlpha /= alpha;
  }

  circle(fill: string, cx: number, cy: number, r: number): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  }

  ellipse(fill: string, cx: number, cy: number, rx: number, ry: number): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  }

  line(color: string, width: number, pts: readonly Pt[]): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
}

/** Runs `draw` in sketch pixels. */
function sketch(ctx: Ctx, picture: Picture, draw: (p: Painter) => void): void {
  ctx.save();
  ctx.scale(K, K);
  draw(new Painter(ctx, picture));
  ctx.restore();
}

/** A number in 0…1 that is always the same for a cell: the trees and the stones lie where they lay. */
function cellNoise(x: number, y: number, salt: number): number {
  let h = (x * 374761393 + y * 668265263 + salt * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ---------- primitives ----------

/** A block on the tiles x0…x1 × y0…y1 of height h over z0: its top, its left (+y) and right (+x) faces. */
function block(p: Painter, x0: number, y0: number, x1: number, y1: number, h: number, top: string, left: string, right: string, z0 = 0): void {
  p.face(top, [
    [x0, y0, z0 + h],
    [x1, y0, z0 + h],
    [x1, y1, z0 + h],
    [x0, y1, z0 + h],
  ]);
  p.face(left, [
    [x0, y1, z0],
    [x1, y1, z0],
    [x1, y1, z0 + h],
    [x0, y1, z0 + h],
  ]);
  p.face(right, [
    [x1, y0, z0],
    [x1, y1, z0],
    [x1, y1, z0 + h],
    [x1, y0, z0 + h],
  ]);
}

/** The shadow of a block, falling to the +x side. */
function shadowOf(p: Painter, x0: number, y0: number, x1: number, y1: number, h: number): void {
  p.face(C.shadow, [
    [x1, y0, 0],
    [x1 + h * 0.45, y0 - h * 0.2, 0],
    [x1 + h * 0.45, y1 - h * 0.2, 0],
    [x1, y1, 0],
  ]);
}

/** A gable roof with the ridge along x over a block of height h: both slopes and the gable on the +x end. */
function roofX(p: Painter, x0: number, y0: number, x1: number, y1: number, h: number, rise: number, col: string, dark: string, wall: string, e = 0.15): void {
  const ym = (y0 + y1) / 2;
  p.face(dark, [
    [x0 - e, y0 - e, h],
    [x1 + e, y0 - e, h],
    [x1 + e, ym, h + rise],
    [x0 - e, ym, h + rise],
  ]);
  p.face(col, [
    [x0 - e, y1 + e, h],
    [x1 + e, y1 + e, h],
    [x1 + e, ym, h + rise],
    [x0 - e, ym, h + rise],
  ]);
  p.face(wall, [
    [x1, y0, h],
    [x1, y1, h],
    [x1, ym, h + rise],
  ]);
}

/** A gable roof with the ridge along y. */
function roofY(p: Painter, x0: number, y0: number, x1: number, y1: number, h: number, rise: number, col: string, dark: string, wall: string, e = 0.15): void {
  const xm = (x0 + x1) / 2;
  p.face(dark, [
    [x0 - e, y0 - e, h],
    [x0 - e, y1 + e, h],
    [xm, y1 + e, h + rise],
    [xm, y0 - e, h + rise],
  ]);
  p.face(col, [
    [x1 + e, y0 - e, h],
    [x1 + e, y1 + e, h],
    [xm, y1 + e, h + rise],
    [xm, y0 - e, h + rise],
  ]);
  p.face(wall, [
    [x0, y1, h],
    [x1, y1, h],
    [xm, y1, h + rise],
  ]);
}

/** A door in the left (+y) face at tile x along the edge y. */
function doorL(p: Painter, x: number, y: number, w = 0.3, h = 0.5): void {
  p.face(C.window, [
    [x - w / 2, y, 0],
    [x + w / 2, y, 0],
    [x + w / 2, y, h],
    [x - w / 2, y, h],
  ]);
}

function windowL(p: Painter, x: number, y: number, z: number, w = 0.16, h = 0.28): void {
  p.face(C.window, [
    [x - w / 2, y, z],
    [x + w / 2, y, z],
    [x + w / 2, y, z + h],
    [x - w / 2, y, z + h],
  ]);
}

function windowR(p: Painter, x: number, y: number, z: number, w = 0.16, h = 0.28): void {
  p.face(C.window, [
    [x, y - w / 2, z],
    [x, y + w / 2, z],
    [x, y + w / 2, z + h],
    [x, y - w / 2, z + h],
  ]);
}

/** A swallow-tailed banner on a pole, in sketch pixels. */
function banner(p: Painter, x: number, top: number, h: number, col: string, scale = 1): void {
  p.rect(C.timber, x - 0.8 * scale, top, 1.6 * scale, h);
  p.poly(col, [
    [x + 0.8 * scale, top],
    [x + 12 * scale, top + 2 * scale],
    [x + 8.5 * scale, top + 6.5 * scale],
    [x + 12 * scale, top + 11 * scale],
    [x + 0.8 * scale, top + 13 * scale],
  ]);
  p.circle(C.gold, x, top, 1.6 * scale);
}

interface TowerOptions {
  cone?: boolean;
  flag?: string | null;
  wall?: string;
  shade?: string;
  roof?: string;
  roofDark?: string;
}

/** A round tower of radius r tiles and height h, standing at tile (x, y). */
function tower(p: Painter, x: number, y: number, r: number, h: number, o: TowerOptions = {}): void {
  const { cone = true, flag = null, wall = C.stone, shade = C.stoneShade, roof = C.slate, roofDark = C.slateDark } = o;
  const [cx, cy] = p.at(x, y);
  const rx = r * SKETCH * 1.414;
  const ry = r * (SKETCH / 2) * 1.414;
  const top = cy - h * HZ;
  p.ellipse(C.shadow, cx + rx * 0.6, cy + ry * 0.2, rx * 1.1, ry * 1.1);
  p.rect(wall, cx - rx, top, rx * 2, h * HZ);
  p.rect(shade, cx, top, rx, h * HZ);
  p.ellipse(wall, cx, cy, rx, ry);
  if (cone) {
    p.ellipse(roofDark, cx, top, rx * 1.15, ry * 1.15);
    p.poly(roofDark, [
      [cx - rx * 1.15, top],
      [cx, top - rx * 2.1],
      [cx + rx * 1.15, top],
    ]);
    p.poly(roof, [
      [cx - rx * 1.15, top],
      [cx, top - rx * 2.1],
      [cx + rx * 0.3, top + ry * 0.8],
    ]);
    if (flag) banner(p, cx, top - rx * 2.1 - 12, 14, flag, 0.8);
  } else {
    p.ellipse(C.stoneLight, cx, top, rx, ry);
    p.ellipse(shade, cx, top, rx * 0.7, ry * 0.7);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      p.rect(wall, cx + Math.cos(a) * rx - 1.2, top + Math.sin(a) * ry - 3, 2.4, 3.5);
    }
  }
  p.rect(C.window, cx - 1, cy - h * HZ * 0.6, 2, 4);
}

// ---------- buildings ----------

type Draw = (p: Painter, x: number, y: number) => void;

const B: Record<Exclude<BuildingId, 'castle'>, Draw> = {
  academy(p, x, y) {
    shadowOf(p, x, y, x + 2, y + 2, 1);
    block(p, x, y, x + 2, y + 2, 1, C.plaster, C.plaster, C.plasterShade);
    for (const px of [0.4, 0.8, 1.2, 1.6]) {
      p.face(C.timber, [
        [x + px - 0.03, y + 2, 0],
        [x + px + 0.03, y + 2, 0],
        [x + px + 0.03, y + 2, 1],
        [x + px - 0.03, y + 2, 1],
      ]);
    }
    p.face(C.timber, [
      [x, y + 2, 0.5],
      [x + 2, y + 2, 0.5],
      [x + 2, y + 2, 0.56],
      [x, y + 2, 0.56],
    ]);
    roofY(p, x, y, x + 2, y + 2, 1, 0.9, C.slate, C.slateDark, C.plaster);
    // Bell turret on the ridge.
    const [bx, by] = p.at(x + 1, y + 1, 1.9);
    p.rect(C.stoneLight, bx - 3, by - 8, 6, 8);
    p.poly(C.slateDark, [
      [bx - 5, by - 8],
      [bx, by - 15],
      [bx + 5, by - 8],
    ]);
    p.circle(C.gold, bx, by - 4, 1.4);
    doorL(p, x + 1, y + 2);
    windowL(p, x + 0.45, y + 2, 0.55);
    windowL(p, x + 1.55, y + 2, 0.55);
  },
  embassy(p, x, y) {
    shadowOf(p, x, y, x + 2, y + 2, 0.9);
    block(p, x, y, x + 2, y + 2, 0.9, C.stone, C.stone, C.stoneShade);
    roofX(p, x, y, x + 2, y + 2, 0.9, 0.5, C.slate, C.slateDark, C.stone);
    doorL(p, x + 1, y + 2, 0.4, 0.55);
    windowL(p, x + 0.4, y + 2, 0.45);
    windowL(p, x + 1.6, y + 2, 0.45);
    windowR(p, x + 2, y + 1, 0.45);
    const [p1x, p1y] = p.at(x + 0.15, y + 2.05, 0.9);
    banner(p, p1x, p1y - 22, 22, C.crimson);
    const [p2x, p2y] = p.at(x + 1.85, y + 2.05, 0.9);
    banner(p, p2x, p2y - 22, 22, C.gold);
  },
  heroHall(p, x, y) {
    shadowOf(p, x, y, x + 2, y + 2, 1);
    block(p, x, y, x + 2, y + 2, 1, C.stoneLight, C.stoneLight, C.stoneShade);
    roofX(p, x, y, x + 2, y + 2, 1, 0.55, C.tile, C.tileDark, C.stoneLight);
    // A loggia of three arches, the shield of the realm over it.
    for (const dx of [0.4, 1, 1.6]) doorL(p, x + dx, y + 2, 0.34, 0.5);
    const [sx, sy] = p.at(x + 1, y + 2, 0.75);
    p.poly(C.crimson, [
      [sx - 4, sy - 2],
      [sx + 4, sy - 2],
      [sx + 4, sy + 3],
      [sx, sy + 6],
      [sx - 4, sy + 3],
    ]);
    p.rect(C.gold, sx - 0.7, sy - 1, 1.4, 5);
    p.rect(C.gold, sx - 2.5, sy + 0.5, 5, 1.4);
    for (const dx of [0.15, 1.85]) {
      const [px, py] = p.at(x + dx, y + 0.2, 1.55);
      banner(p, px, py - 18, 18, C.gold);
    }
  },
  watchtower(p, x, y) {
    tower(p, x + 0.75, y + 0.75, 0.45, 2.6, { flag: C.crimson });
  },
  warehouse(p, x, y) {
    shadowOf(p, x, y, x + 2, y + 2, 0.8);
    block(p, x, y, x + 2, y + 2, 0.8, C.plankDark, C.plank, C.plankDark);
    roofX(p, x, y, x + 2, y + 2, 0.8, 0.6, C.thatch, C.thatchDark, C.plank, 0.25);
    doorL(p, x + 1, y + 2, 0.7, 0.6);
    // Barrels by the door.
    const [bx, by] = p.at(x + 0.3, y + 2.3);
    p.rect(C.plank, bx - 3, by - 7, 6, 7);
    p.ellipse(C.plankDark, bx, by - 7, 3, 1.4);
    p.rect(C.plank, bx + 4, by - 6, 6, 6);
    p.ellipse(C.plankDark, bx + 7, by - 6, 3, 1.4);
  },
  hospital(p, x, y) {
    shadowOf(p, x, y, x + 2, y + 1.4, 0.9);
    block(p, x, y, x + 2, y + 1.4, 0.9, C.cream, C.cream, C.plasterShade);
    roofX(p, x, y, x + 2, y + 1.4, 0.9, 0.5, C.slate, C.slateDark, C.cream);
    doorL(p, x + 1, y + 1.4);
    windowL(p, x + 0.4, y + 1.4, 0.45);
    windowL(p, x + 1.6, y + 1.4, 0.45);
    const [bx, by] = p.at(x + 1, y + 0.7, 1.4);
    p.rect(C.cream, bx - 2.5, by - 6, 5, 6);
    p.poly(C.slateDark, [
      [bx - 4, by - 6],
      [bx, by - 11],
      [bx + 4, by - 6],
    ]);
    // A canvas awning on posts, where the wounded lie.
    for (const [px, py] of [
      [x + 0.2, y + 1.9],
      [x + 1.8, y + 1.9],
    ] as const) {
      const [ax, ay] = p.at(px, py);
      p.rect(C.timber, ax - 0.8, ay - 11, 1.6, 11);
    }
    p.face(C.cream, [
      [x + 0.05, y + 1.5, 0.62],
      [x + 1.95, y + 1.5, 0.62],
      [x + 1.95, y + 2.0, 0.62],
      [x + 0.05, y + 2.0, 0.62],
    ]);
    p.face(C.plasterShade, [
      [x + 0.05, y + 2.0, 0.55],
      [x + 1.95, y + 2.0, 0.55],
      [x + 1.95, y + 2.0, 0.62],
      [x + 0.05, y + 2.0, 0.62],
    ]);
  },
  barracks(p, x, y) {
    shadowOf(p, x, y, x + 2, y + 2, 0.9);
    block(p, x, y, x + 2, y + 2, 0.9, C.plaster, C.plaster, C.plasterShade);
    p.face(C.stoneShade, [
      [x, y + 2, 0],
      [x + 2, y + 2, 0],
      [x + 2, y + 2, 0.4],
      [x, y + 2, 0.4],
    ]);
    p.face(C.stoneDark, [
      [x + 2, y, 0],
      [x + 2, y + 2, 0],
      [x + 2, y + 2, 0.4],
      [x + 2, y, 0.4],
    ]);
    roofX(p, x, y, x + 2, y + 2, 0.9, 0.55, C.tile, C.tileDark, C.plaster);
    // Round shields hung on the wall.
    for (const dx of [0.35, 0.75, 1.25, 1.65]) {
      const [sx, sy] = p.at(x + dx, y + 2.02, 0.62);
      p.circle(C.crimson, sx, sy, 2.8);
      p.circle(C.gold, sx, sy, 1);
    }
    doorL(p, x + 1, y + 2, 0.34, 0.45);
  },
  range(p, x, y) {
    p.face(C.path, [
      [x, y, 0],
      [x + 2, y, 0],
      [x + 2, y + 2, 0],
      [x, y + 2, 0],
    ]);
    shadowOf(p, x + 1.2, y, x + 2, y + 0.8, 0.6);
    block(p, x + 1.2, y, x + 2, y + 0.8, 0.6, C.plankDark, C.plank, C.plankDark);
    roofX(p, x + 1.2, y, x + 2, y + 0.8, 0.6, 0.3, C.thatch, C.thatchDark, C.plank);
    // Straw butts on stands, a fence along the front.
    for (const [tx, ty] of [
      [x + 0.4, y + 0.5],
      [x + 0.4, y + 1.3],
    ] as const) {
      const [bx, by] = p.at(tx, ty);
      p.rect(C.timber, bx - 0.7, by - 5, 1.4, 5);
      p.circle(C.wheat, bx, by - 9, 5);
      p.circle(C.cream, bx, by - 9, 3.2);
      p.circle(C.crimson, bx, by - 9, 1.6);
    }
    for (let i = 0; i <= 4; i++) {
      const [fx, fy] = p.at(x + i * 0.5, y + 2);
      p.rect(C.plankDark, fx - 0.7, fy - 7, 1.4, 7);
    }
    const [f0x, f0y] = p.at(x, y + 2);
    const [f1x, f1y] = p.at(x + 2, y + 2);
    p.line(C.plankDark, 1.2, [
      [f0x, f0y - 5],
      [f1x, f1y - 5],
    ]);
  },
  stable(p, x, y) {
    shadowOf(p, x, y, x + 1.3, y + 2, 0.7);
    block(p, x, y, x + 1.3, y + 2, 0.7, C.plank, C.plank, C.plankDark);
    roofX(p, x, y, x + 1.3, y + 2, 0.7, 0.4, C.thatch, C.thatchDark, C.plank, 0.2);
    doorL(p, x + 0.4, y + 2, 0.4, 0.5);
    doorL(p, x + 0.95, y + 2, 0.4, 0.5);
    // The paddock and a horse in it.
    p.face(C.grassLight, [
      [x + 1.4, y + 0.1, 0],
      [x + 2, y + 0.1, 0],
      [x + 2, y + 1.9, 0],
      [x + 1.4, y + 1.9, 0],
    ]);
    for (const [px, py] of [
      [x + 1.4, y + 0.1],
      [x + 2, y + 0.1],
      [x + 2, y + 1.9],
      [x + 1.4, y + 1.9],
    ] as const) {
      const [ax, ay] = p.at(px, py);
      p.rect(C.plankDark, ax - 0.8, ay - 6, 1.6, 6);
    }
    const [hx, hy] = p.at(x + 1.7, y + 1);
    p.ellipse(C.plankDark, hx, hy - 4, 5, 2.6);
    p.rect(C.plankDark, hx + 3, hy - 9, 2, 5);
    p.poly(C.plankDark, [
      [hx + 3, hy - 9],
      [hx + 7, hy - 8],
      [hx + 5, hy - 6.5],
    ]);
    for (const lx of [hx - 3.5, hx + 2]) p.rect(C.plankDark, lx, hy - 2, 1.2, 3.5);
  },
  siegeWorkshop(p, x, y) {
    p.face(C.path, [
      [x, y, 0],
      [x + 2, y, 0],
      [x + 2, y + 2, 0],
      [x, y + 2, 0],
    ]);
    // An open shed on posts.
    for (const [px, py] of [
      [x + 1.1, y + 0.2],
      [x + 1.9, y + 0.2],
      [x + 1.9, y + 1.0],
      [x + 1.1, y + 1.0],
    ] as const) {
      const [ax, ay] = p.at(px, py);
      p.rect(C.timber, ax - 1, ay - 0.75 * HZ, 2, 0.75 * HZ);
    }
    roofX(p, x + 1.1, y + 0.2, x + 1.9, y + 1.0, 0.75, 0.35, C.tile, C.tileDark, C.tileDark);
    // A trebuchet before it.
    const [tx, ty] = p.at(x + 0.6, y + 1.3);
    p.rect(C.plankDark, tx - 9, ty - 3, 22, 3);
    for (const wx of [tx - 6, tx + 10]) {
      p.circle(C.timber, wx, ty - 1, 3);
      p.circle(C.plank, wx, ty - 1, 1.1);
    }
    p.poly(C.plank, [
      [tx - 3, ty - 3],
      [tx + 2, ty - 15],
      [tx + 4, ty - 15],
      [tx + 9, ty - 3],
      [tx + 6.5, ty - 3],
      [tx + 3, ty - 11],
      [tx - 0.5, ty - 3],
    ]);
    p.line(C.plank, 2, [
      [tx - 5, ty - 7],
      [tx + 3, ty - 13],
      [tx + 17, ty - 24],
    ]);
    p.rect(C.timber, tx - 9, ty - 9, 6, 5);
    p.circle(C.stoneShade, tx + 18, ty - 26, 2.4);
  },
  // The gate: the barbican in the bottom corner of the wall, two towers and an arch with a portcullis.
  wall(p, x, y) {
    const c = x + 2;
    block(p, c - 1.7, c - 1.2, c, c, 1.3, C.stoneLight, C.stone, C.stoneShade);
    block(p, c - 1.2, c - 1.7, c, c, 1.3, C.stoneLight, C.stone, C.stoneShade);
    for (let i = 0; i < 4; i++) {
      block(p, c - 1.6 + i * 0.4, c - 0.2, c - 1.4 + i * 0.4, c, 0.2, C.stoneLight, C.stone, C.stoneShade, 1.3);
      block(p, c - 0.2, c - 1.6 + i * 0.4, c, c - 1.4 + i * 0.4, 0.2, C.stoneLight, C.stone, C.stoneShade, 1.3);
    }
    const [cx, cy] = p.at(c, c);
    p.poly(C.dark, [
      [cx - 9, cy - 5],
      [cx, cy],
      [cx + 9, cy - 5],
      [cx + 9, cy - 16],
      [cx, cy - 22],
      [cx - 9, cy - 16],
    ]);
    for (const dx of [-5, 0, 5]) p.rect(C.timber, cx + dx - 0.7, cy - 20 + Math.abs(dx) * 0.6, 1.4, 14);
    tower(p, c - 1.7, c - 0.1, 0.45, 1.6, { flag: C.crimson });
    tower(p, c - 0.1, c - 1.7, 0.45, 1.6, { flag: C.crimson });
  },
  // Yard.
  farm(p, x, y) {
    field(p, x, y);
    const [mx, my] = p.at(x + 1.6, y + 0.4);
    p.rect(C.stoneLight, mx - 4, my - 16, 8, 16);
    p.rect(C.stoneShade, mx, my - 16, 4, 16);
    p.ellipse(C.stoneLight, mx, my, 4, 2);
    p.poly(C.slateDark, [
      [mx - 5, my - 16],
      [mx, my - 22],
      [mx + 5, my - 16],
    ]);
    p.line(C.timber, 1.3, [
      [mx - 8, my - 27],
      [mx + 8, my - 11],
    ]);
    p.line(C.timber, 1.3, [
      [mx + 8, my - 27],
      [mx - 8, my - 11],
    ]);
    for (const [ax, ay, bx, by] of [
      [-8, -27, -3, -22],
      [8, -27, 3, -22],
      [8, -11, 3, -16],
      [-8, -11, -3, -16],
    ] as const) {
      p.poly(C.cream, [
        [mx + ax, my + ay],
        [mx + bx, my + by],
        [mx + bx + (ax < 0 ? 2.6 : -2.6), my + by + (ay < -20 ? -2.6 : 2.6)],
      ]);
    }
  },
  sawmill(p, x, y) {
    shadowOf(p, x, y + 0.6, x + 1.2, y + 2, 0.6);
    block(p, x, y + 0.6, x + 1.2, y + 2, 0.6, C.plank, C.plank, C.plankDark);
    roofX(p, x, y + 0.6, x + 1.2, y + 2, 0.6, 0.3, C.slate, C.slateDark, C.plank);
    doorL(p, x + 0.6, y + 2, 0.4, 0.45);
    const [bx, by] = p.at(x + 1.25, y + 1.0, 0.5);
    p.circle(C.stoneShade, bx, by, 5);
    p.circle(C.plank, bx, by, 1.8);
    for (const [lx, ly, lz] of [
      [x + 1.5, y + 1.7, 0],
      [x + 1.85, y + 1.7, 0],
      [x + 1.68, y + 1.7, 0.2],
    ] as const) {
      const [px, py] = p.at(lx, ly, lz);
      p.circle(C.timber, px, py - 2, 3);
      p.circle(C.plank, px, py - 2, 1.7);
    }
  },
  quarry(p, x, y) {
    for (const [inset, col] of [
      [0, C.stoneDark],
      [0.2, C.stoneShade],
      [0.45, C.stone],
      [0.7, C.stoneLight],
    ] as const) {
      p.face(col, [
        [x + inset, y + inset, 0],
        [x + 2 - inset, y + inset, 0],
        [x + 2 - inset, y + 2 - inset, 0],
        [x + inset, y + 2 - inset, 0],
      ]);
    }
    const [cx, cy] = p.at(x + 1.8, y + 1.8);
    p.line(C.timber, 1.6, [
      [cx, cy],
      [cx, cy - 26],
    ]);
    p.line(C.timber, 1.6, [
      [cx, cy - 24],
      [cx - 14, cy - 18],
    ]);
    p.line(C.dark, 0.8, [
      [cx - 12, cy - 19],
      [cx - 12, cy - 11],
    ]);
    p.rect(C.stoneLight, cx - 15, cy - 11, 6, 5);
    for (const [bx, by, bz] of [
      [x + 0.1, y + 1.6, 0],
      [x + 0.4, y + 1.6, 0],
      [x + 0.25, y + 1.6, 0.2],
    ] as const) {
      block(p, bx, by, bx + 0.25, by + 0.25, 0.2, C.stoneLight, C.stoneLight, C.stoneShade, bz);
    }
  },
  goldMine(p, x, y) {
    const [cx, cy] = p.at(x + 1, y + 1);
    p.ellipse(C.shadow, cx + 6, cy + 2, 26, 13);
    p.ellipse(C.soilDark, cx, cy - 2, 26, 13);
    p.ellipse(C.soil, cx - 2, cy - 4, 22, 10);
    p.rect(C.timber, cx - 8, cy - 8, 16, 12);
    p.rect(C.dark, cx - 5.5, cy - 5, 11, 9);
    p.rect(C.plank, cx - 9, cy - 10, 18, 3);
    // The headframe over the shaft.
    p.poly(C.timber, [
      [cx - 11, cy + 4],
      [cx - 2.5, cy - 26],
      [cx + 2.5, cy - 26],
      [cx + 11, cy + 4],
      [cx + 8, cy + 4],
      [cx + 1, cy - 22],
      [cx - 1, cy - 22],
      [cx - 8, cy + 4],
    ]);
    p.circle(C.timber, cx, cy - 28, 3.6);
    p.circle(C.plank, cx, cy - 28, 1.4);
    for (const [gx, gy] of [
      [cx + 16, cy + 3],
      [cx - 18, cy + 1],
      [cx + 20, cy - 2],
    ] as const) {
      p.circle(C.gold, gx, gy, 2);
    }
  },
};

/** Strips of wheat on tilled earth. */
function field(p: Painter, x: number, y: number): void {
  p.face(C.soilDark, [
    [x, y, 0],
    [x + 2, y, 0],
    [x + 2, y + 2, 0],
    [x, y + 2, 0],
  ]);
  p.face(C.soil, [
    [x, y, 0.08],
    [x + 2, y, 0.08],
    [x + 2, y + 2, 0.08],
    [x, y + 2, 0.08],
  ]);
  for (let i = 0; i < 5; i++) {
    p.face(i % 2 ? C.wheat : C.wheatDark, [
      [x + 0.15, y + 0.15 + i * 0.36, 0.1],
      [x + 1.85, y + 0.15 + i * 0.36, 0.1],
      [x + 1.85, y + 0.4 + i * 0.36, 0.1],
      [x + 0.15, y + 0.4 + i * 0.36, 0.1],
    ]);
  }
}

/** The keep: a paved terrace, the curtain with four turrets, the hall and the donjon with the lord's banner. */
function drawKeep(p: Painter, x: number, y: number): void {
  const x1 = x + 4;
  const y1 = y + 4;
  p.face(C.stoneLight, [
    [x - 0.4, y - 0.4, 0],
    [x1 + 0.4, y - 0.4, 0],
    [x1 + 0.4, y1 + 0.4, 0],
    [x - 0.4, y1 + 0.4, 0],
  ]);
  shadowOf(p, x, y, x1, y1, 1);
  block(p, x, y, x1, y1, 1, C.cobbleDark, C.stone, C.stoneShade);
  for (let i = 0; i < 8; i++) {
    const px = x + 0.2 + i * 0.5;
    p.face(C.stone, [
      [px, y1, 1],
      [px + 0.25, y1, 1],
      [px + 0.25, y1, 1.18],
      [px, y1, 1.18],
    ]);
    p.face(C.stoneShade, [
      [x1, px, 1],
      [x1, px + 0.25, 1],
      [x1, px + 0.25, 1.18],
      [x1, px, 1.18],
    ]);
  }
  tower(p, x + 0.3, y + 0.3, 0.4, 1.5);
  tower(p, x1 - 0.3, y + 0.3, 0.4, 1.5);
  tower(p, x + 0.3, y1 - 0.3, 0.4, 1.5);
  // The hall at the back of the court.
  block(p, x + 0.6, y + 0.4, x1 - 0.6, y + 1.4, 1.0, C.stoneLight, C.stoneLight, C.stoneShade, 1);
  roofX(p, x + 0.6, y + 0.4, x1 - 0.6, y + 1.4, 2.0, 0.45, C.slate, C.slateDark, C.stoneLight, 0.1);
  // The donjon.
  const dx0 = x + 1.35;
  const dy0 = y + 1.6;
  const dx1 = x + 2.65;
  const dy1 = y + 2.9;
  block(p, dx0, dy0, dx1, dy1, 2.3, C.stoneLight, C.stoneLight, C.stoneShade, 1);
  for (let i = 0; i < 4; i++) {
    const px = dx0 + 0.05 + i * 0.35;
    p.face(C.stoneLight, [
      [px, dy1, 3.3],
      [px + 0.2, dy1, 3.3],
      [px + 0.2, dy1, 3.48],
      [px, dy1, 3.48],
    ]);
    p.face(C.stoneShade, [
      [dx1, px - dx0 + dy0, 3.3],
      [dx1, px - dx0 + dy0 + 0.2, 3.3],
      [dx1, px - dx0 + dy0 + 0.2, 3.48],
      [dx1, px - dx0 + dy0, 3.48],
    ]);
  }
  const [ax, ay] = p.at(x + 2, y + 2.25, 3.3);
  const l0 = p.at(dx0 - 0.15, dy1 + 0.15, 3.3);
  const r0 = p.at(dx1 + 0.15, dy0 - 0.15, 3.3);
  const b0 = p.at(dx1 + 0.15, dy1 + 0.15, 3.3);
  const t0 = p.at(dx0 - 0.15, dy0 - 0.15, 3.3);
  const apex: Pt = [ax, ay - 46];
  p.poly(C.slateDark, [l0, t0, apex]);
  p.poly(C.slate, [l0, b0, apex]);
  p.poly(C.slateDark, [b0, r0, apex], 0.7);
  p.rect(C.gold, ax - 1, ay - 60, 2, 14);
  banner(p, ax, ay - 76, 20, C.gold, 1.1);
  windowL(p, x + 1.7, dy1, 2.0, 0.2, 0.4);
  windowL(p, x + 2.3, dy1, 2.0, 0.2, 0.4);
  windowL(p, x + 2, dy1, 1.4, 0.22, 0.45);
  windowR(p, dx1, y + 2.25, 2.0, 0.2, 0.4);
  doorL(p, x + 2, y1, 0.5, 0.7);
  tower(p, x1 - 0.3, y1 - 0.3, 0.4, 1.5);
  const [p1x, p1y] = p.at(x + 1.2, y1 + 0.05, 1.1);
  banner(p, p1x, p1y - 20, 20, C.crimson);
  const [p2x, p2y] = p.at(x + 2.8, y1 + 0.05, 1.1);
  banner(p, p2x, p2y - 20, 20, C.crimson);
  // The stair down to the lane.
  p.face(C.stoneLight, [
    [x + 1.8, y1, 0],
    [x + 2.2, y1, 0],
    [x + 2.2, y1 + 0.7, 0],
    [x + 1.8, y1 + 0.7, 0],
  ]);
}

function drawAt(p: Painter, id: BuildingId, spot: Spot): void {
  if (id === 'castle') {
    drawKeep(p, spot.x, spot.y);
    return;
  }
  // A building this page does not know (the server is newer): a plain house.
  (B[id] ?? B.warehouse)(p, spot.x, spot.y);
}

/** A building that stands. */
export function drawBuilding(ctx: Ctx, id: BuildingId, spot: Spot, picture: Picture): void {
  sketch(ctx, picture, (p) => drawAt(p, id, spot));
}

/** The diamond of a place on the ground. */
function footprint(p: Painter, spot: Spot, fill: string, inset = 0, alpha = 1): void {
  const { x, y, size } = spot;
  p.face(
    fill,
    [
      [x + inset, y + inset, 0],
      [x + size - inset, y + inset, 0],
      [x + size - inset, y + size - inset, 0],
      [x + inset, y + size - inset, 0],
    ],
    alpha,
  );
}

/** Stakes at the corners of a cleared place. */
function stakes(p: Painter, spot: Spot): void {
  const { x, y, size } = spot;
  for (const [px, py] of [
    [x + 0.15, y + 0.15],
    [x + size - 0.15, y + 0.15],
    [x + size - 0.15, y + size - 0.15],
    [x + 0.15, y + size - 0.15],
  ] as const) {
    const [ax, ay] = p.at(px, py);
    p.rect(C.plankDark, ax - 1, ay - 7, 2, 8);
  }
}

/** The building as a pale shape: what the place is kept for. */
function ghost(p: Painter, id: BuildingId, spot: Spot, alpha: number): void {
  p.ctx.save();
  p.ctx.globalAlpha *= alpha;
  drawAt(p, id, spot);
  p.ctx.restore();
}

/** A place reserved for a building that is not built yet: a cleared patch with corner stakes. */
export function drawSite(ctx: Ctx, id: BuildingId, spot: Spot, picture: Picture): void {
  sketch(ctx, picture, (p) => {
    footprint(p, spot, C.sandDark, 0.05);
    footprint(p, spot, C.sand, 0.15);
    stakes(p, spot);
    ghost(p, id, spot, 0.45);
  });
}

/** A place whose building the castle has not opened yet: only a faint mark on the ground. */
export function drawLockedSite(ctx: Ctx, id: BuildingId, spot: Spot, picture: Picture): void {
  sketch(ctx, picture, (p) => {
    footprint(p, spot, 'rgba(90, 74, 44, 0.18)', 0.05);
    ghost(p, id, spot, 0.22);
  });
}

/** An empty plot of the yard: tilled earth waiting for a building. */
export function drawEmptyPlot(ctx: Ctx, spot: Spot, picture: Picture): void {
  sketch(ctx, picture, (p) => {
    const { x, y } = spot;
    footprint(p, spot, C.soil);
    for (let i = 0; i < 5; i++) {
      p.face(C.soilDark, [
        [x + 0.2, y + 0.25 + i * 0.36, 0],
        [x + 1.8, y + 0.25 + i * 0.36, 0],
        [x + 1.8, y + 0.35 + i * 0.36, 0],
        [x + 0.2, y + 0.35 + i * 0.36, 0],
      ]);
    }
  });
}

/** A plot the castle level has not opened yet: grass with a fence around it. */
export function drawLockedPlot(ctx: Ctx, spot: Spot, picture: Picture): void {
  sketch(ctx, picture, (p) => {
    footprint(p, spot, C.grassDark);
    const { x, y, size } = spot;
    const corners: Pt[] = [
      [x, y],
      [x + size, y],
      [x + size, y + size],
      [x, y + size],
    ].map(([px, py]) => p.at(px!, py!));
    for (const [ax, ay] of corners) p.rect(C.plankDark, ax - 0.9, ay - 6, 1.8, 6);
    p.line(
      C.plankDark,
      1.2,
      [...corners, corners[0]!].map(([ax, ay]) => [ax, ay - 4] as const),
    );
  });
}

/** The gate before the wall is built: two posts at the corner of the palisade. */
export function drawOpenGate(ctx: Ctx, spot: Spot, picture: Picture): void {
  sketch(ctx, picture, (p) => {
    const c = spot.x + 2;
    for (const [px, py] of [
      [c - 0.6, c + 0.1],
      [c + 0.1, c - 0.6],
    ] as const) {
      const [ax, ay] = p.at(px, py);
      p.rect(C.plankDark, ax - 2, ay - 22, 4, 22);
      p.poly(C.plankDark, [
        [ax - 2, ay - 22],
        [ax, ay - 26],
        [ax + 2, ay - 22],
      ]);
    }
  });
}

/** A ring on the ground around a place: the tapped one, or the one the quest asks for. */
export function drawRing(ctx: Ctx, spot: Spot, picture: Picture, color: string, dashed: boolean): void {
  const pts = spotFootprint({ ...spot, size: spot.size + 0.2, x: spot.x - 0.1, y: spot.y - 0.1 }, picture);
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
  ctx.closePath();
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.9;
  ctx.lineJoin = 'round';
  if (dashed) ctx.setLineDash([2.2, 1.6]);
  ctx.stroke();
  ctx.setLineDash([]);
}

// ---------- the wall ----------

/** A piece of the city to draw in its turn with the buildings. */
export interface WallPiece {
  standing: Standing;
  draw(ctx: Ctx): void;
}

function stoneSegment(p: Painter, x0: number, y0: number, x1: number, y1: number): void {
  block(p, x0, y0, x1, y1, 0.7, C.stoneLight, C.stone, C.stoneShade);
  const alongX = x1 - x0 > y1 - y0;
  const len = alongX ? x1 - x0 : y1 - y0;
  for (let i = 0.15; i < len - 0.2; i += 0.5) {
    if (alongX) block(p, x0 + i, y0, x0 + i + 0.22, y1, 0.2, C.stoneLight, C.stone, C.stoneShade, 0.7);
    else block(p, x0, y0 + i, x1, y0 + i + 0.22, 0.2, C.stoneLight, C.stone, C.stoneShade, 0.7);
  }
}

/** A palisade: a low bank with pointed stakes. */
function stakeSegment(p: Painter, x0: number, y0: number, x1: number, y1: number): void {
  block(p, x0, y0, x1, y1, 0.15, C.soil, C.soilDark, C.soilDark);
  const alongX = x1 - x0 > y1 - y0;
  const len = alongX ? x1 - x0 : y1 - y0;
  for (let i = 0.1; i < len - 0.05; i += 0.25) {
    const [ax, ay] = alongX ? p.at(x0 + i + 0.1, (y0 + y1) / 2, 0.15) : p.at((x0 + x1) / 2, y0 + i + 0.1, 0.15);
    p.rect(C.plankDark, ax - 1.3, ay - 11, 2.6, 11);
    p.poly(C.plank, [
      [ax - 1.3, ay - 11],
      [ax, ay - 14],
      [ax + 1.3, ay - 11],
    ]);
  }
}

/**
 * The wall around the city as pieces, one per tile, so each takes its turn among the buildings:
 * the back faces come before what stands inside, the front faces after. Level 0 is a palisade.
 */
export function wallPieces(wallLevel: number, picture: Picture): WallPiece[] {
  const stone = wallLevel > 0;
  const segment = stone ? stoneSegment : stakeSegment;
  const pieces: WallPiece[] = [];
  const t = WALL_THICK;
  const piece = (x0: number, y0: number, x1: number, y1: number, height: number, draw: (p: Painter) => void): void => {
    pieces.push({ standing: { x0, y0, x1, y1, height }, draw: (ctx) => sketch(ctx, picture, draw) });
  };
  // The gate takes the corner: the front faces stop short of it.
  const gateFrom = 8.9;
  for (let i = 0; i < CITY; i++) {
    piece(i, -t, i + 1, 0, 0.9, (p) => segment(p, i, -t, i + 1, 0));
    piece(-t, i, 0, i + 1, 0.9, (p) => segment(p, -t, i, 0, i + 1));
    const to = Math.min(i + 1, gateFrom);
    if (i < gateFrom) {
      piece(i, CITY, to, CITY + t, 0.9, (p) => segment(p, i, CITY, to, CITY + t));
      piece(CITY, i, CITY + t, to, 0.9, (p) => segment(p, CITY, i, CITY + t, to));
    }
  }
  // Corner towers: a flat one at the top, two with roofs and banners at the sides.
  if (stone) {
    piece(-t, -t, t, t, 1.4, (p) => tower(p, 0, 0, 0.5, 1.2, { cone: false }));
    piece(CITY - t, -t, CITY + t, t, 2.6, (p) => tower(p, CITY + 0.25, -0.25, 0.5, 1.2, { flag: C.crimson }));
    piece(-t, CITY - t, t, CITY + t, 2.6, (p) => tower(p, -0.25, CITY + 0.25, 0.5, 1.2, { flag: C.crimson }));
  } else {
    const platform = (p: Painter, x: number, y: number): void => {
      block(p, x - 0.4, y - 0.4, x + 0.4, y + 0.4, 0.7, C.plank, C.plankDark, C.timber);
      block(p, x - 0.4, y - 0.4, x + 0.4, y + 0.4, 0.12, C.plank, C.plankDark, C.timber, 0.7);
    };
    piece(-t, -t, t, t, 1, (p) => platform(p, 0, 0));
    piece(CITY - t, -t, CITY + t, t, 1, (p) => platform(p, CITY, 0));
    piece(-t, CITY - t, t, CITY + t, 1, (p) => platform(p, 0, CITY));
  }
  return pieces;
}

// ---------- the ground ----------

/** The paved inner city: cobbles, the lane from the gate to the keep and the ring lane. */
export function drawGround(ctx: Ctx, picture: Picture): void {
  sketch(ctx, picture, (p) => {
    p.face(C.cobble, [
      [0, 0, 0],
      [CITY, 0, 0],
      [CITY, CITY, 0],
      [0, CITY, 0],
    ]);
    for (let i = 0; i < 120; i++) {
      const [px, py] = p.at(0.3 + cellNoise(i, 1, 11) * (CITY - 0.6), 0.3 + cellNoise(i, 2, 77) * (CITY - 0.6));
      p.rect(i % 3 ? C.cobbleDark : C.cobbleLight, px, py, 3 + cellNoise(i, 3, 5) * 4, 2, 1);
    }
    const h = CITY / 2;
    p.face(C.path, [
      [h + 2.3, h + 2.3, 0],
      [h + 2.9, h + 2.3, 0],
      [CITY + 0.3, CITY - 0.3, 0],
      [CITY - 0.3, CITY + 0.3, 0],
      [h + 2.3, h + 2.9, 0],
    ]);
    for (const [a, b, c, d] of [
      [2.3, 2.3, 7.7, 2.6],
      [2.3, 7.4, 7.7, 7.7],
      [2.3, 2.3, 2.6, 7.7],
      [7.4, 2.3, 7.7, 7.7],
    ] as const) {
      p.face(C.path, [
        [a, b, 0],
        [c, b, 0],
        [c, d, 0],
        [a, d, 0],
      ]);
    }
    // A well on the free corner.
    const [wx, wy] = p.at(5, 8.6);
    p.ellipse(C.shadow, wx + 3, wy + 1, 8, 4);
    p.ellipse(C.stoneShade, wx, wy, 7, 3.5);
    p.rect(C.stone, wx - 7, wy - 7, 14, 7);
    p.ellipse(C.stone, wx, wy - 7, 7, 3.5);
    p.ellipse(C.dark, wx, wy - 7, 4.5, 2.2);
  });
}

/** What the screen shows of the picture, in units. */
export interface View {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** How many plots the yard has: the trees keep clear of it. */
  plots: number;
}

const TREE_CELL = 42;

function tree(p: Painter, x: number, y: number, r: number): void {
  p.ellipse(C.shadow, x + r * 0.25, y + r * 0.95, r * 0.95, r * 0.32);
  p.circle(C.treeDark, x, y + r * 0.1, r);
  p.circle(C.tree, x - r * 0.08, y - r * 0.05, r * 0.86);
  p.circle(C.treeLight, x - r * 0.3, y - r * 0.32, r * 0.42);
}

/** A pine: the north woods of the human realm. */
function pine(p: Painter, x: number, y: number, r: number): void {
  p.ellipse(C.shadow, x + r * 0.2, y + r * 0.9, r * 0.8, r * 0.28);
  p.poly(C.treeDark, [
    [x - r, y + r * 0.8],
    [x, y - r * 1.3],
    [x + r, y + r * 0.8],
  ]);
  p.poly(C.tree, [
    [x - r * 0.72, y + r * 0.1],
    [x, y - r * 1.3],
    [x + r * 0.72, y + r * 0.1],
  ]);
  p.poly(C.treeLight, [
    [x - r * 0.42, y - r * 0.5],
    [x, y - r * 1.3],
    [x + r * 0.42, y - r * 0.5],
  ]);
}

/**
 * The land around the city: grass, the road from the gate down the screen, and woods that
 * thicken away from the wall. Drawn under everything, wherever the screen looks.
 */
export function drawSurroundings(ctx: Ctx, view: View, picture: Picture): void {
  const extent = tileExtent(view.plots);
  sketch(ctx, picture, (p) => {
    const left = view.left / K;
    const top = view.top / K;
    const right = view.right / K;
    const bottom = view.bottom / K;
    p.rect(C.grass, left, top, right - left, bottom - top);
    // The road: from the corner of the gate straight down.
    const [gx, gy] = p.at(CITY + WALL_THICK, CITY + WALL_THICK);
    if (bottom > gy - 6) {
      p.poly(C.path, [
        [gx - 10, gy - 6],
        [gx + 10, gy - 6],
        [gx + 10 + (bottom - gy) * 0.02, bottom],
        [gx - 10 - (bottom - gy) * 0.02, bottom],
      ]);
    }
    const fromX = Math.floor(left / TREE_CELL) - 1;
    const toX = Math.ceil(right / TREE_CELL) + 1;
    const fromY = Math.floor(top / TREE_CELL) - 1;
    const toY = Math.ceil(bottom / TREE_CELL) + 1;
    const trees: [number, number, number, boolean][] = [];
    for (let cy = fromY; cy <= toY; cy++) {
      for (let cx = fromX; cx <= toX; cx++) {
        const x = (cx + 0.5) * TREE_CELL + (cellNoise(cx, cy, 1) - 0.5) * TREE_CELL * 0.8;
        const y = (cy + 0.5) * TREE_CELL + (cellNoise(cx, cy, 2) - 0.5) * TREE_CELL * 0.8;
        const tile = unproject(x * K, y * K, picture);
        // How far the cell is from the city and its yard, in tiles: grass next to them, woods further off.
        const inYard = tile.x > -1.2 && tile.y > -1.2 && tile.x < extent + 1 && tile.y < extent + 1;
        const betweenYards = tile.x > CITY + 1 && tile.y > CITY + 1;
        if (inYard && !betweenYards) continue;
        if (Math.abs(x - gx) < 16 && y > gy - 10) continue;
        const out = inYard ? 0.5 : Math.max(-1.2 - tile.x, -1.2 - tile.y, tile.x - extent - 1, tile.y - extent - 1);
        const tuft = cellNoise(cx, cy, 3);
        if (tuft < 0.5) p.rect(tuft < 0.25 ? C.grassDark : C.grassLight, x - 3, y + 6, 6, 1.8, 0.9);
        const chance = Math.min(0.85, 0.15 + out / 5);
        if (cellNoise(cx, cy, 5) < chance) trees.push([x, y, 7 + cellNoise(cx, cy, 6) * 6, tile.x + tile.y < 4 && cellNoise(cx, cy, 7) < 0.6]);
      }
    }
    // Trees further down the screen stand in front of the ones above them.
    trees.sort((a, b) => a[1] - b[1]);
    for (const [x, y, r, isPine] of trees) (isPine ? pine : tree)(p, x, y, r);
  });
}
