import type { BuildingId } from '../../../shared/src/balance/types.ts';
import { CITY, GATE_X, HALF_W, WALL_THICK, project, unproject, spotFootprint, tileExtent } from '../cityLayout.ts';
import type { Picture, Spot, Standing } from '../cityLayout.ts';
import type { Look, Tier } from './cityLook.ts';

/**
 * Art of the castle seen from inside, in isometry (Р-129): the realm of humans. Flat colours, two
 * or three tones a surface, no outlines. The materials come from the tier of the keep (Р-130,
 * cityLook.ts): log walls and thatch in a village, timber-framed plaster and tile in a town,
 * limestone and slate in a city, white stone and gold in a capital. A building's own level adds
 * steps of detail that every building shares: a chimney, the lower course and lanterns, an annex,
 * a banner on the ridge. What a building is for shows in its things: shields, targets, a trebuchet.
 *
 * Every drawing takes its place in tiles (`Spot`) and draws through `Painter`, which works in
 * "sketch pixels": 24 of them to a half tile, so the proportions of the approved sketch are kept.
 */

type Ctx = CanvasRenderingContext2D;

/** Colours that do not change with the tier. */
const C = {
  grass: '#9CC66E',
  grassDark: '#92BC64',
  grassLight: '#A8CF7A',
  path: '#DFD0A6',
  stone: '#D2CBBB',
  stoneShade: '#AFA695',
  stoneDark: '#8B8272',
  stoneLight: '#E2DCCE',
  timber: '#5F4531',
  plank: '#A9825A',
  plankDark: '#7E5C3D',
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
  glow: '#F6D77A',
  smoke: 'rgba(240, 240, 235, 0.55)',
  shadow: 'rgba(28,32,20,0.22)',
  shadowSoft: 'rgba(28,32,20,0.14)',
  eave: 'rgba(28,32,20,0.16)',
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

/** A face on the left (+y) side of a block: a rectangle on the edge y between x0 and x1, from z0 up by h. */
function leftFace(p: Painter, fill: string, x0: number, x1: number, y: number, z0: number, h: number, alpha = 1): void {
  p.face(
    fill,
    [
      [x0, y, z0],
      [x1, y, z0],
      [x1, y, z0 + h],
      [x0, y, z0 + h],
    ],
    alpha,
  );
}

/** A face on the right (+x) side of a block: a rectangle on the edge x between y0 and y1. */
function rightFace(p: Painter, fill: string, x: number, y0: number, y1: number, z0: number, h: number, alpha = 1): void {
  p.face(
    fill,
    [
      [x, y0, z0],
      [x, y1, z0],
      [x, y1, z0 + h],
      [x, y0, z0 + h],
    ],
    alpha,
  );
}

/** A block on the tiles x0…x1 × y0…y1 of height h over z0: its top, its left (+y) and right (+x) faces. */
function block(p: Painter, x0: number, y0: number, x1: number, y1: number, h: number, top: string, left: string, right: string, z0 = 0): void {
  p.face(top, [
    [x0, y0, z0 + h],
    [x1, y0, z0 + h],
    [x1, y1, z0 + h],
    [x0, y1, z0 + h],
  ]);
  leftFace(p, left, x0, x1, y1, z0, h);
  rightFace(p, right, x1, y0, y1, z0, h);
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

/** A gable roof with the ridge along x over a block of height h: both slopes, the gable on the +x end, the ridge. */
function roofX(p: Painter, x0: number, y0: number, x1: number, y1: number, h: number, rise: number, tier: Tier, wall = tier.wall, e = 0.15): void {
  const ym = (y0 + y1) / 2;
  p.face(tier.roofDark, [
    [x0 - e, y0 - e, h],
    [x1 + e, y0 - e, h],
    [x1 + e, ym, h + rise],
    [x0 - e, ym, h + rise],
  ]);
  p.face(tier.roof, [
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
  const [a, b] = [p.at(x0 - e, ym, h + rise), p.at(x1 + e, ym, h + rise)];
  p.line(tier.ridge, 1.2, [a, b]);
}

/** A gable roof with the ridge along y. */
function roofY(p: Painter, x0: number, y0: number, x1: number, y1: number, h: number, rise: number, tier: Tier, wall = tier.wall, e = 0.15): void {
  const xm = (x0 + x1) / 2;
  p.face(tier.roofDark, [
    [x0 - e, y0 - e, h],
    [x0 - e, y1 + e, h],
    [xm, y1 + e, h + rise],
    [xm, y0 - e, h + rise],
  ]);
  p.face(tier.roof, [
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
  const [a, b] = [p.at(xm, y0 - e, h + rise), p.at(xm, y1 + e, h + rise)];
  p.line(tier.ridge, 1.2, [a, b]);
}

/** A window in the left face, with a frame from the second step of detail on. */
function windowL(p: Painter, look: Look, x: number, y: number, z: number, w = 0.16, h = 0.28): void {
  if (look.step >= 2) leftFace(p, look.tier.trim, x - w / 2 - 0.04, x + w / 2 + 0.04, y, z - 0.03, h + 0.07);
  leftFace(p, C.window, x - w / 2, x + w / 2, y, z, h);
  leftFace(p, 'rgba(255,255,255,0.18)', x - w / 2, x + w / 2, y, z + h * 0.55, h * 0.45);
}

function windowR(p: Painter, look: Look, x: number, y: number, z: number, w = 0.16, h = 0.28): void {
  if (look.step >= 2) rightFace(p, look.tier.trim, x, y - w / 2 - 0.04, y + w / 2 + 0.04, z - 0.03, h + 0.07);
  rightFace(p, C.window, x, y - w / 2, y + w / 2, z, h);
  rightFace(p, 'rgba(255,255,255,0.18)', x, y - w / 2, y + w / 2, z + h * 0.55, h * 0.45);
}

/** A door in the left face: square in a village and a town, arched in a city and a capital. */
function doorL(p: Painter, look: Look, x: number, y: number, w = 0.3, h = 0.5): void {
  leftFace(p, look.tier.trim, x - w / 2 - 0.04, x + w / 2 + 0.04, y, 0, h + 0.05);
  leftFace(p, C.window, x - w / 2, x + w / 2, y, 0, h);
  if (look.tier.name === 'city' || look.tier.name === 'capital') {
    const [cx, cy] = p.at(x, y, h);
    p.ellipse(C.window, cx, cy, (w * SKETCH * 1.414) / 2, (w * SKETCH * 1.414) / 3.2);
  }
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

/** Posts and a beam on a plaster wall (a town), or plank lines on a log wall (a village). */
function wallTexture(p: Painter, look: Look, x0: number, y0: number, x1: number, y1: number, h: number): void {
  const { tier } = look;
  if (tier.name === 'town') {
    for (let px = x0 + 0.35; px < x1 - 0.1; px += 0.45) leftFace(p, tier.trim, px - 0.025, px + 0.025, y1, 0, h);
    for (let py = y0 + 0.35; py < y1 - 0.1; py += 0.45) rightFace(p, tier.trim, x1, py - 0.025, py + 0.025, 0, h);
    leftFace(p, tier.trim, x0, x1, y1, h * 0.5, 0.05);
    rightFace(p, tier.trim, x1, y0, y1, h * 0.5, 0.05);
  } else if (tier.name === 'village') {
    for (let z = 0.18; z < h - 0.1; z += 0.2) {
      leftFace(p, tier.base, x0, x1, y1, z, 0.03, 0.7);
      rightFace(p, tier.base, x1, y0, y1, z, 0.03, 0.7);
    }
  } else if (tier.name === 'capital') {
    // A light cornice under the eaves.
    leftFace(p, tier.trim, x0, x1, y1, h - 0.1, 0.05);
    rightFace(p, tier.trim, x1, y0, y1, h - 0.1, 0.05);
  }
}

interface HouseOptions {
  h: number;
  rise: number;
  along: 'x' | 'y';
  /** Where the door stands on the left face (tile x), or none. */
  door?: number | null;
  doorW?: number;
  doorH?: number;
  /** Windows on the left face at these tiles. */
  windows?: readonly number[];
  /** Windows on the right face at these tiles (from the first step of detail on). */
  rightWindows?: readonly number[];
  eave?: number;
  /** The annex of the third step may stand on the +x side (when the city has room there) or the +y side. */
  annex?: 'x' | 'y' | null;
}

/** The chimney of the first step: a short stack on the back slope with a puff of smoke. */
function chimney(p: Painter, look: Look, x: number, y: number, z: number): void {
  block(p, x - 0.08, y - 0.08, x + 0.08, y + 0.08, 0.3, C.dark, look.tier.base, look.tier.wallShade, z);
  const [cx, cy] = p.at(x, y, z + 0.3);
  p.circle(C.smoke, cx + 2, cy - 5, 2.6);
  p.circle(C.smoke, cx + 5, cy - 9, 3.2);
}

/** The lantern of the second step: a post by the door with a warm light. */
function lantern(p: Painter, look: Look, x: number, y: number): void {
  const [ax, ay] = p.at(x, y);
  p.rect(look.tier.trim, ax - 0.7, ay - 13, 1.4, 13);
  p.rect(C.dark, ax - 2.4, ay - 17, 4.8, 4.5, 0.8);
  p.rect(C.glow, ax - 1.6, ay - 16.2, 3.2, 3);
}

/**
 * A house: the block, its roof, its door and windows, and the steps of detail its level earned.
 * The things that say what the house is for are drawn by the caller on top.
 */
function house(p: Painter, look: Look, x0: number, y0: number, x1: number, y1: number, o: HouseOptions): void {
  const { tier, step } = look;
  const { h, rise, along, eave = 0.15 } = o;
  shadowOf(p, x0, y0, x1, y1, h);
  block(p, x0, y0, x1, y1, h, tier.roofDark, tier.wall, tier.wallShade);
  wallTexture(p, look, x0, y0, x1, y1, h);
  // The lower course of the second step; a shadow under the eaves always.
  if (step >= 2) {
    leftFace(p, tier.base, x0, x1, y1, 0, 0.12);
    rightFace(p, tier.base, x1, y0, y1, 0, 0.12);
  }
  leftFace(p, C.eave, x0, x1, y1, h - 0.07, 0.07);
  rightFace(p, C.eave, x1, y0, y1, h - 0.07, 0.07);
  for (const wx of o.windows ?? []) windowL(p, look, wx, y1, h * 0.5);
  if (step >= 1) for (const wy of o.rightWindows ?? []) windowR(p, look, x1, wy, h * 0.5);
  if (o.door !== null) {
    const door = o.door ?? (x0 + x1) / 2;
    doorL(p, look, door, y1, o.doorW ?? 0.3, o.doorH ?? Math.min(0.5, h * 0.6));
    if (step >= 2) lantern(p, look, door + (o.doorW ?? 0.3) / 2 + 0.22, y1 + 0.12);
  }
  // The annex of the third step: a lean-to with a single slope.
  if (step >= 3 && o.annex) {
    const ah = h * 0.55;
    if (o.annex === 'x') {
      block(p, x1, y0 + 0.3, x1 + 0.45, y1 - 0.15, ah, tier.roofDark, tier.wall, tier.wallShade);
      p.face(tier.roof, [
        [x1 - 0.05, y0 + 0.25, ah + 0.22],
        [x1 + 0.5, y0 + 0.25, ah],
        [x1 + 0.5, y1 - 0.1, ah],
        [x1 - 0.05, y1 - 0.1, ah + 0.22],
      ]);
      windowR(p, look, x1 + 0.45, (y0 + y1) / 2, ah * 0.4);
    } else {
      block(p, x0 + 0.3, y1, x1 - 0.15, y1 + 0.45, ah, tier.roofDark, tier.wall, tier.wallShade);
      p.face(tier.roof, [
        [x0 + 0.25, y1 - 0.05, ah + 0.22],
        [x1 - 0.1, y1 - 0.05, ah + 0.22],
        [x1 - 0.1, y1 + 0.5, ah],
        [x0 + 0.25, y1 + 0.5, ah],
      ]);
      windowL(p, look, (x0 + x1) / 2, y1 + 0.45, ah * 0.4);
    }
  }
  if (along === 'x') roofX(p, x0, y0, x1, y1, h, rise, tier, tier.wall, eave);
  else roofY(p, x0, y0, x1, y1, h, rise, tier, tier.wall, eave);
  if (step >= 1) {
    // The chimney stands on the back slope, away from the ridge.
    if (along === 'x') chimney(p, look, x0 + (x1 - x0) * 0.75, y0 + (y1 - y0) * 0.22, h + rise * 0.5);
    else chimney(p, look, x0 + (x1 - x0) * 0.22, y0 + (y1 - y0) * 0.3, h + rise * 0.5);
  }
  if (step >= 4) {
    const top = along === 'x' ? p.at(x0, (y0 + y1) / 2, h + rise) : p.at((x0 + x1) / 2, y1, h + rise);
    banner(p, top[0], top[1] - 16, 16, tier.banner, 0.8);
  }
}

interface TowerOptions {
  cone?: boolean;
  flag?: string | null;
  wall?: string;
  shade?: string;
  roof?: string;
  roofDark?: string;
  merlons?: string;
}

/** A round tower of radius r tiles and height h, standing at tile (x, y). */
function tower(p: Painter, x: number, y: number, r: number, h: number, o: TowerOptions = {}): void {
  const { cone = true, flag = null, wall = C.stone, shade = C.stoneShade, roof = '#5C6E88', roofDark = '#47566C', merlons = wall } = o;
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
      p.rect(merlons, cx + Math.cos(a) * rx - 1.2, top + Math.sin(a) * ry - 3, 2.4, 3.5);
    }
    if (flag) banner(p, cx, top - 16, 16, flag, 0.8);
  }
  p.rect(C.window, cx - 1, cy - h * HZ * 0.6, 2, 4);
}

// ---------- buildings ----------

type Draw = (p: Painter, look: Look, x: number, y: number) => void;

/** Where a 2×2 house at (x, y) may put its annex: inside the city, never onto the wall. */
function annexSide(x: number, y: number): 'x' | 'y' | null {
  if (x + 2.5 <= CITY - 0.1) return 'x';
  if (y + 2.5 <= CITY - 0.1) return 'y';
  return null;
}

const B: Record<Exclude<BuildingId, 'castle'>, Draw> = {
  academy(p, look, x, y) {
    house(p, look, x, y, x + 2, y + 2, { h: 1, rise: 0.9, along: 'y', windows: [x + 0.45, x + 1.55], rightWindows: [y + 0.6, y + 1.4], annex: annexSide(x, y) });
    // Bell turret on the ridge.
    const [bx, by] = p.at(x + 1, y + 1, 1.9);
    p.rect(look.tier.wall, bx - 3, by - 8, 6, 8);
    p.rect(look.tier.wallShade, bx, by - 8, 3, 8);
    p.poly(look.tier.roofDark, [
      [bx - 5, by - 8],
      [bx, by - 15],
      [bx + 5, by - 8],
    ]);
    p.circle(C.gold, bx, by - 4, 1.4);
    // A round window in the gable.
    const [gx, gy] = p.at(x + 1, y + 2, 1.35);
    p.circle(look.tier.trim, gx, gy, 2.6);
    p.circle(C.glow, gx, gy, 1.7);
  },
  embassy(p, look, x, y) {
    house(p, look, x, y, x + 2, y + 2, { h: 0.9, rise: 0.5, along: 'x', doorW: 0.4, doorH: 0.55, windows: [x + 0.4, x + 1.6], rightWindows: [y + 1], annex: annexSide(x, y) });
    // Two banners before the door: the realm and the alliance.
    const [p1x, p1y] = p.at(x + 0.15, y + 2.05, 0.9);
    banner(p, p1x, p1y - 22, 22, look.tier.banner);
    const [p2x, p2y] = p.at(x + 1.85, y + 2.05, 0.9);
    banner(p, p2x, p2y - 22, 22, C.gold);
  },
  heroHall(p, look, x, y) {
    house(p, look, x, y, x + 2, y + 2, { h: 1, rise: 0.55, along: 'x', door: null, rightWindows: [y + 0.7, y + 1.3], annex: null });
    // A loggia of three arches, the shield of the realm over it.
    for (const dx of [0.4, 1, 1.6]) doorL(p, look, x + dx, y + 2, 0.34, 0.5);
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
  watchtower(p, look, x, y) {
    const { tier, step } = look;
    tower(p, x + 0.75, y + 0.75, 0.45, 2.4 + step * 0.15, { flag: C.crimson, wall: tier.wall, shade: tier.wallShade, roof: tier.roof, roofDark: tier.roofDark });
    // A timber hoarding near the top.
    const [cx, cy] = p.at(x + 0.75, y + 0.75);
    const ring = cy - (2.4 + step * 0.15) * HZ + 10;
    p.rect(tier.trim, cx - 18, ring, 36, 3.2, 1);
    for (const dx of [-15, -8, -1, 6, 13]) p.rect(tier.base, cx + dx, ring + 3, 1.4, 4);
  },
  warehouse(p, look, x, y) {
    house(p, look, x, y, x + 2, y + 2, { h: 0.8, rise: 0.6, along: 'x', doorW: 0.7, doorH: 0.6, windows: [], rightWindows: [y + 1], eave: 0.25, annex: annexSide(x, y) });
    // Barrels and a sack by the door.
    const [bx, by] = p.at(x + 0.3, y + 2.3);
    p.rect(C.plank, bx - 3, by - 7, 6, 7);
    p.rect(C.timber, bx - 3, by - 5, 6, 0.8);
    p.ellipse(C.plankDark, bx, by - 7, 3, 1.4);
    p.rect(C.plank, bx + 4, by - 6, 6, 6);
    p.ellipse(C.plankDark, bx + 7, by - 6, 3, 1.4);
    const [sx, sy] = p.at(x + 1.75, y + 2.25);
    p.ellipse(C.wheatDark, sx, sy - 2, 4, 3);
    p.ellipse(C.wheat, sx - 0.6, sy - 3, 3, 2);
  },
  hospital(p, look, x, y) {
    house(p, look, x, y, x + 2, y + 1.4, { h: 0.9, rise: 0.5, along: 'x', windows: [x + 0.4, x + 1.6], rightWindows: [y + 0.7], annex: null });
    const [bx, by] = p.at(x + 1, y + 0.7, 1.4);
    p.rect(C.cream, bx - 2.5, by - 6, 5, 6);
    p.poly(look.tier.roofDark, [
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
    leftFace(p, '#DDD3BC', x + 0.05, x + 1.95, y + 2.0, 0.55, 0.07);
    // Two cots under the awning.
    for (const cx of [x + 0.55, x + 1.45]) {
      p.face(C.plank, [
        [cx - 0.25, y + 1.6, 0.12],
        [cx + 0.25, y + 1.6, 0.12],
        [cx + 0.25, y + 1.9, 0.12],
        [cx - 0.25, y + 1.9, 0.12],
      ]);
      p.face(C.cream, [
        [cx - 0.2, y + 1.63, 0.14],
        [cx + 0.2, y + 1.63, 0.14],
        [cx + 0.2, y + 1.87, 0.14],
        [cx - 0.2, y + 1.87, 0.14],
      ]);
    }
  },
  barracks(p, look, x, y) {
    house(p, look, x, y, x + 2, y + 2, { h: 0.9, rise: 0.55, along: 'x', doorW: 0.34, doorH: 0.45, windows: [], rightWindows: [y + 0.6, y + 1.4], annex: annexSide(x, y) });
    // Round shields hung on the wall; a rack of spears by the corner.
    for (const dx of [0.3, 0.65, 1.35, 1.7]) {
      const [sx, sy] = p.at(x + dx, y + 2.02, 0.62);
      p.circle(C.crimson, sx, sy, 2.8);
      p.circle(C.gold, sx, sy, 1);
    }
    const [rx, ry] = p.at(x + 2.15, y + 2.1);
    for (const dx of [-3, 0, 3]) {
      p.line(C.plank, 1.1, [
        [rx + dx, ry],
        [rx + dx + 1, ry - 16],
      ]);
      p.poly(C.stoneLight, [
        [rx + dx, ry - 16],
        [rx + dx + 2, ry - 16.5],
        [rx + dx + 1, ry - 19.5],
      ]);
    }
  },
  range(p, look, x, y) {
    p.face(C.sand, [
      [x, y, 0],
      [x + 2, y, 0],
      [x + 2, y + 2, 0],
      [x, y + 2, 0],
    ]);
    house(p, look, x + 1.2, y, x + 2, y + 0.8, { h: 0.6, rise: 0.3, along: 'x', door: null, windows: [x + 1.6], annex: null });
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
      p.line(C.timber, 0.8, [
        [bx + 1, by - 10],
        [bx + 6, by - 14],
      ]);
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
  stable(p, look, x, y) {
    house(p, look, x, y, x + 1.3, y + 2, { h: 0.7, rise: 0.4, along: 'x', door: null, windows: [], rightWindows: [y + 1], eave: 0.2, annex: null });
    // Two half-doors.
    for (const dx of [0.4, 0.95]) {
      doorL(p, look, x + dx, y + 2, 0.4, 0.5);
      leftFace(p, look.tier.trim, x + dx - 0.2, x + dx + 0.2, y + 2, 0.24, 0.03);
    }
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
    // A trough.
    const [tx, ty] = p.at(x + 1.5, y + 1.75);
    p.rect(C.timber, tx - 4, ty - 3, 8, 3, 0.8);
    p.rect('#6FB0D9', tx - 3.2, ty - 2.6, 6.4, 1.2);
  },
  siegeWorkshop(p, look, x, y) {
    const { tier } = look;
    p.face(C.sand, [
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
      p.rect(tier.trim, ax - 1, ay - 0.75 * HZ, 2, 0.75 * HZ);
    }
    roofX(p, x + 1.1, y + 0.2, x + 1.9, y + 1.0, 0.75, 0.35, tier, tier.roofDark);
    // Stone shot in a pile.
    for (const [sx, sy, sz] of [
      [x + 1.3, y + 1.5, 0],
      [x + 1.6, y + 1.5, 0],
      [x + 1.45, y + 1.5, 0.15],
    ] as const) {
      const [ax, ay] = p.at(sx, sy, sz);
      p.circle(C.stoneShade, ax, ay - 2.5, 2.6);
      p.circle(C.stoneLight, ax - 0.8, ay - 3.3, 1);
    }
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
  // The gate: a barbican in the middle of the front-left face, two towers and an arch with a portcullis.
  wall(p, look, _x, _y) {
    const { tier } = look;
    const g = GATE_X;
    const front = CITY + WALL_THICK + 0.2;
    block(p, g - 0.6, CITY - 0.4, g + 0.6, front, 1.3, tier.rampartTop, tier.rampart, tier.rampartShade);
    for (let i = 0; i < 4; i++) block(p, g - 0.55 + i * 0.3, front - 0.2, g - 0.4 + i * 0.3, front, 0.2, tier.rampartTop, tier.rampart, tier.rampartShade, 1.3);
    // The arch in the left face with its portcullis, and the shield of the realm over it.
    leftFace(p, C.dark, g - 0.3, g + 0.3, front, 0, 0.75);
    const [ax, ay] = p.at(g, front, 0.75);
    p.ellipse(C.dark, ax, ay, 0.3 * SKETCH * 1.414, 0.3 * SKETCH * 0.9);
    for (const dx of [-0.15, 0, 0.15]) leftFace(p, C.timber, g + dx - 0.02, g + dx + 0.02, front, 0.02, 0.8);
    leftFace(p, C.timber, g - 0.3, g + 0.3, front, 0.4, 0.04);
    const [sx, sy] = p.at(g, front, 1.05);
    p.poly(C.crimson, [
      [sx - 3.5, sy - 2],
      [sx + 3.5, sy - 2],
      [sx + 3.5, sy + 2.5],
      [sx, sy + 5],
      [sx - 3.5, sy + 2.5],
    ]);
    p.rect(C.gold, sx - 0.6, sy - 1, 1.2, 4.5);
    const towerLook = { flag: tier.banner, wall: tier.rampart, shade: tier.rampartShade, roof: tier.roof, roofDark: tier.roofDark };
    tower(p, g - 0.85, CITY + 0.3, 0.4, 1.6, towerLook);
    tower(p, g + 0.85, CITY + 0.3, 0.4, 1.6, towerLook);
  },
  // Yard.
  farm(p, look, x, y) {
    field(p, x, y);
    const { tier } = look;
    const [mx, my] = p.at(x + 1.6, y + 0.4);
    p.rect(tier.wall, mx - 4, my - 16, 8, 16);
    p.rect(tier.wallShade, mx, my - 16, 4, 16);
    p.ellipse(tier.wall, mx, my, 4, 2);
    p.poly(tier.roofDark, [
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
    p.circle(C.gold, mx, my - 19, 1.3);
  },
  sawmill(p, look, x, y) {
    house(p, look, x, y + 0.6, x + 1.2, y + 2, { h: 0.6, rise: 0.3, along: 'x', doorW: 0.4, doorH: 0.45, windows: [], annex: null });
    const [bx, by] = p.at(x + 1.25, y + 1.0, 0.5);
    p.circle(C.stoneShade, bx, by, 5);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      p.rect(C.stoneShade, bx + Math.cos(a) * 5 - 1, by + Math.sin(a) * 5 - 1, 2, 2);
    }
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
  quarry(p, _look, x, y) {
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
  goldMine(p, _look, x, y) {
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
    p.line(C.dark, 0.7, [
      [cx, cy - 28],
      [cx, cy - 8],
    ]);
    // A cart of ore.
    p.rect(C.plankDark, cx + 12, cy + 2, 10, 6, 1);
    p.circle(C.timber, cx + 14, cy + 9, 1.8);
    p.circle(C.timber, cx + 20, cy + 9, 1.8);
    for (const [gx, gy] of [
      [cx + 14.5, cy + 1],
      [cx + 18, cy],
      [cx + 20.5, cy + 1.5],
      [cx - 18, cy + 1],
    ] as const) {
      p.circle(C.gold, gx, gy, 1.9);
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

/**
 * The keep: a paved terrace, the curtain with four turrets, the hall and the donjon with the
 * lord's banner. It grows with its own level: the donjon rises, the turrets get roofs, the hall
 * and the banners appear.
 */
function drawKeep(p: Painter, look: Look, x: number, y: number): void {
  const { tier, step } = look;
  const x1 = x + 4;
  const y1 = y + 4;
  p.face(tier.groundLight, [
    [x - 0.4, y - 0.4, 0],
    [x1 + 0.4, y - 0.4, 0],
    [x1 + 0.4, y1 + 0.4, 0],
    [x - 0.4, y1 + 0.4, 0],
  ]);
  shadowOf(p, x, y, x1, y1, 1);
  block(p, x, y, x1, y1, 1, tier.groundDark, tier.rampart, tier.rampartShade);
  leftFace(p, tier.base, x, x1, y1, 0, 0.12);
  rightFace(p, tier.base, x1, y, y1, 0, 0.12);
  for (let i = 0; i < 8; i++) {
    const px = x + 0.2 + i * 0.5;
    leftFace(p, tier.rampart, px, px + 0.25, y1, 1, 0.18);
    rightFace(p, tier.rampartShade, x1, px, px + 0.25, 1, 0.18);
  }
  const turret = { cone: step >= 2, flag: null, wall: tier.rampart, shade: tier.rampartShade, roof: tier.roof, roofDark: tier.roofDark };
  const turretH = 1.3 + step * 0.1;
  tower(p, x + 0.3, y + 0.3, 0.4, turretH, turret);
  tower(p, x1 - 0.3, y + 0.3, 0.4, turretH, turret);
  tower(p, x + 0.3, y1 - 0.3, 0.4, turretH, turret);
  // The hall at the back of the court, from the first step on.
  if (step >= 1) {
    block(p, x + 0.6, y + 0.4, x1 - 0.6, y + 1.4, 1.0, tier.wall, tier.wall, tier.wallShade, 1);
    roofX(p, x + 0.6, y + 0.4, x1 - 0.6, y + 1.4, 2.0, 0.45, tier, tier.wall, 0.1);
    for (const wx of [x + 1.2, x + 2, x + 2.8]) windowL(p, look, wx, y + 1.4, 1.4, 0.16, 0.3);
  }
  // The donjon.
  const dh = 1.8 + step * 0.3;
  const dx0 = x + 1.35;
  const dy0 = y + 1.6;
  const dx1 = x + 2.65;
  const dy1 = y + 2.9;
  block(p, dx0, dy0, dx1, dy1, dh, tier.wall, tier.wall, tier.wallShade, 1);
  leftFace(p, C.eave, dx0, dx1, dy1, 1 + dh - 0.08, 0.08);
  rightFace(p, C.eave, dx1, dy0, dy1, 1 + dh - 0.08, 0.08);
  for (let i = 0; i < 4; i++) {
    const px = dx0 + 0.05 + i * 0.35;
    leftFace(p, tier.wall, px, px + 0.2, dy1, 1 + dh, 0.18);
    rightFace(p, tier.wallShade, dx1, px - dx0 + dy0, px - dx0 + dy0 + 0.2, 1 + dh, 0.18);
  }
  const [ax, ay] = p.at(x + 2, y + 2.25, 1 + dh);
  const l0 = p.at(dx0 - 0.15, dy1 + 0.15, 1 + dh);
  const r0 = p.at(dx1 + 0.15, dy0 - 0.15, 1 + dh);
  const b0 = p.at(dx1 + 0.15, dy1 + 0.15, 1 + dh);
  const t0 = p.at(dx0 - 0.15, dy0 - 0.15, 1 + dh);
  const apex: Pt = [ax, ay - 40 - step * 4];
  p.poly(tier.roofDark, [l0, t0, apex]);
  p.poly(tier.roof, [l0, b0, apex]);
  p.poly(tier.roofDark, [b0, r0, apex], 0.7);
  p.line(tier.ridge, 1.2, [l0, apex]);
  p.rect(C.gold, ax - 1, apex[1] - 14, 2, 14);
  banner(p, ax, apex[1] - 30, 20, C.gold, 1.1);
  windowL(p, look, x + 1.7, dy1, 1 + dh * 0.62, 0.2, 0.4);
  windowL(p, look, x + 2.3, dy1, 1 + dh * 0.62, 0.2, 0.4);
  windowL(p, look, x + 2, dy1, 1 + dh * 0.25, 0.22, 0.45);
  windowR(p, look, dx1, y + 2.25, 1 + dh * 0.62, 0.2, 0.4);
  doorL(p, look, x + 2, y1, 0.5, 0.7);
  tower(p, x1 - 0.3, y1 - 0.3, 0.4, turretH, turret);
  if (step >= 3) {
    const [p1x, p1y] = p.at(x + 1.2, y1 + 0.05, 1.1);
    banner(p, p1x, p1y - 20, 20, tier.banner);
    const [p2x, p2y] = p.at(x + 2.8, y1 + 0.05, 1.1);
    banner(p, p2x, p2y - 20, 20, tier.banner);
  }
  if (step >= 2) {
    lantern(p, look, x + 1.55, y1 + 0.12);
    lantern(p, look, x + 2.45, y1 + 0.12);
  }
  // The stair down to the lane.
  p.face(tier.groundLight, [
    [x + 1.8, y1, 0],
    [x + 2.2, y1, 0],
    [x + 2.2, y1 + 0.7, 0],
    [x + 1.8, y1 + 0.7, 0],
  ]);
  for (let i = 0; i < 4; i++) {
    p.face(tier.groundDark, [
      [x + 1.8, y1 + 0.1 + i * 0.16, 0],
      [x + 2.2, y1 + 0.1 + i * 0.16, 0],
      [x + 2.2, y1 + 0.14 + i * 0.16, 0],
      [x + 1.8, y1 + 0.14 + i * 0.16, 0],
    ]);
  }
}

function drawAt(p: Painter, id: BuildingId, spot: Spot, look: Look): void {
  if (id === 'castle') {
    drawKeep(p, look, spot.x, spot.y);
    return;
  }
  // A building this page does not know (the server is newer): a plain house.
  (B[id] ?? B.warehouse)(p, look, spot.x, spot.y);
}

/** A building that stands. */
export function drawBuilding(ctx: Ctx, id: BuildingId, spot: Spot, picture: Picture, look: Look): void {
  sketch(ctx, picture, (p) => drawAt(p, id, spot, look));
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
function ghost(p: Painter, id: BuildingId, spot: Spot, look: Look, alpha: number): void {
  p.ctx.save();
  p.ctx.globalAlpha *= alpha;
  drawAt(p, id, spot, { tier: look.tier, step: 0 });
  p.ctx.restore();
}

/** A place reserved for a building that is not built yet: a cleared patch with corner stakes. */
export function drawSite(ctx: Ctx, id: BuildingId, spot: Spot, picture: Picture, look: Look): void {
  sketch(ctx, picture, (p) => {
    footprint(p, spot, C.sandDark, 0.05);
    footprint(p, spot, C.sand, 0.15);
    stakes(p, spot);
    ghost(p, id, spot, look, 0.45);
  });
}

/** A place whose building the castle has not opened yet: only a faint mark on the ground. */
export function drawLockedSite(ctx: Ctx, id: BuildingId, spot: Spot, picture: Picture, look: Look): void {
  sketch(ctx, picture, (p) => {
    footprint(p, spot, 'rgba(90, 74, 44, 0.18)', 0.05);
    ghost(p, id, spot, look, 0.22);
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

/** The gate before the wall is built: two posts in the palisade. */
export function drawOpenGate(ctx: Ctx, spot: Spot, picture: Picture): void {
  sketch(ctx, picture, (p) => {
    const front = CITY + WALL_THICK / 2;
    for (const [px, py] of [
      [spot.x + spot.size / 2 - 0.65, front],
      [spot.x + spot.size / 2 + 0.65, front],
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

function rampartSegment(p: Painter, tier: Tier, x0: number, y0: number, x1: number, y1: number): void {
  block(p, x0, y0, x1, y1, 0.7, tier.rampartTop, tier.rampart, tier.rampartShade);
  const alongX = x1 - x0 > y1 - y0;
  const len = alongX ? x1 - x0 : y1 - y0;
  for (let i = 0.15; i < len - 0.2; i += 0.5) {
    if (alongX) block(p, x0 + i, y0, x0 + i + 0.22, y1, 0.2, tier.rampartTop, tier.rampart, tier.rampartShade, 0.7);
    else block(p, x0, y0 + i, x1, y0 + i + 0.22, 0.2, tier.rampartTop, tier.rampart, tier.rampartShade, 0.7);
  }
}

/** A palisade: a low bank with pointed stakes. */
function stakeSegment(p: Painter, _tier: Tier, x0: number, y0: number, x1: number, y1: number): void {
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
 * the back faces come before what stands inside, the front faces after. Level 0 is a palisade;
 * from level 1 the wall is of the tier's material.
 */
export function wallPieces(wallLevel: number, picture: Picture, tier: Tier): WallPiece[] {
  const built = wallLevel > 0;
  const segment = built ? rampartSegment : stakeSegment;
  const pieces: WallPiece[] = [];
  const t = WALL_THICK;
  const piece = (x0: number, y0: number, x1: number, y1: number, height: number, draw: (p: Painter) => void): void => {
    pieces.push({ standing: { x0, y0, x1, y1, height }, draw: (ctx) => sketch(ctx, picture, draw) });
  };
  // The gate takes the middle of the front-left face: that face stops short of it on both sides.
  const gateFrom = GATE_X - 1.1;
  const gateTo = GATE_X + 1.1;
  for (let i = 0; i < CITY; i++) {
    piece(i, -t, i + 1, 0, 0.9, (p) => segment(p, tier, i, -t, i + 1, 0));
    piece(-t, i, 0, i + 1, 0.9, (p) => segment(p, tier, -t, i, 0, i + 1));
    piece(CITY, i, CITY + t, i + 1, 0.9, (p) => segment(p, tier, CITY, i, CITY + t, i + 1));
    const from = Math.max(i, gateTo);
    const to = Math.min(i + 1, gateFrom);
    if (to > i) piece(i, CITY, to, CITY + t, 0.9, (p) => segment(p, tier, i, CITY, to, CITY + t));
    else if (from < i + 1) piece(from, CITY, i + 1, CITY + t, 0.9, (p) => segment(p, tier, from, CITY, i + 1, CITY + t));
  }
  // Corner towers: a flat one at the top, three with roofs and banners.
  if (built) {
    const look = { wall: tier.rampart, shade: tier.rampartShade, roof: tier.roof, roofDark: tier.roofDark };
    piece(-t, -t, t, t, 1.4, (p) => tower(p, 0, 0, 0.5, 1.2, { ...look, cone: false }));
    piece(CITY - t, -t, CITY + t, t, 2.6, (p) => tower(p, CITY + 0.25, -0.25, 0.5, 1.2, { ...look, flag: tier.banner }));
    piece(-t, CITY - t, t, CITY + t, 2.6, (p) => tower(p, -0.25, CITY + 0.25, 0.5, 1.2, { ...look, flag: tier.banner }));
    piece(CITY - t, CITY - t, CITY + t, CITY + t, 2.6, (p) => tower(p, CITY + 0.25, CITY + 0.25, 0.5, 1.2, { ...look, flag: tier.banner }));
  } else {
    const platform = (p: Painter, x: number, y: number): void => {
      block(p, x - 0.4, y - 0.4, x + 0.4, y + 0.4, 0.7, C.plank, C.plankDark, C.timber);
      block(p, x - 0.4, y - 0.4, x + 0.4, y + 0.4, 0.12, C.plank, C.plankDark, C.timber, 0.7);
    };
    piece(-t, -t, t, t, 1, (p) => platform(p, 0, 0));
    piece(CITY - t, -t, CITY + t, t, 1, (p) => platform(p, CITY, 0));
    piece(-t, CITY - t, t, CITY + t, 1, (p) => platform(p, 0, CITY));
    piece(CITY - t, CITY - t, CITY + t, CITY + t, 1, (p) => platform(p, CITY, CITY));
  }
  return pieces;
}

// ---------- the ground ----------

/** The ground inside the wall: packed earth in a village, paving later; the lane from the gate to the keep and the ring lane. */
export function drawGround(ctx: Ctx, picture: Picture, tier: Tier): void {
  sketch(ctx, picture, (p) => {
    p.face(tier.ground, [
      [0, 0, 0],
      [CITY, 0, 0],
      [CITY, CITY, 0],
      [0, CITY, 0],
    ]);
    const village = tier.name === 'village';
    for (let i = 0; i < (village ? 60 : 120); i++) {
      const [px, py] = p.at(0.3 + cellNoise(i, 1, 11) * (CITY - 0.6), 0.3 + cellNoise(i, 2, 77) * (CITY - 0.6));
      if (village) p.ellipse(i % 3 ? tier.groundDark : C.grassLight, px, py, 4 + cellNoise(i, 3, 5) * 4, 1.6);
      else p.rect(i % 3 ? tier.groundDark : tier.groundLight, px, py, 3 + cellNoise(i, 3, 5) * 4, 2, 1);
    }
    p.face(C.path, [
      [GATE_X - 0.35, CITY / 2 + 2.2, 0],
      [GATE_X + 0.35, CITY / 2 + 2.2, 0],
      [GATE_X + 0.35, CITY + 0.3, 0],
      [GATE_X - 0.35, CITY + 0.3, 0],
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
    // A well on the free corner, a flower bed by the gate.
    const [wx, wy] = p.at(9.1, 9.1);
    p.ellipse(C.shadow, wx + 3, wy + 1, 8, 4);
    p.ellipse(C.stoneShade, wx, wy, 7, 3.5);
    p.rect(C.stone, wx - 7, wy - 7, 14, 7);
    p.ellipse(C.stone, wx, wy - 7, 7, 3.5);
    p.ellipse(C.dark, wx, wy - 7, 4.5, 2.2);
    p.rect(C.timber, wx - 7.5, wy - 20, 1.4, 13);
    p.rect(C.timber, wx + 6.1, wy - 20, 1.4, 13);
    p.poly(tier.roofDark, [
      [wx - 9.5, wy - 19],
      [wx, wy - 25],
      [wx + 9.5, wy - 19],
    ]);
    if (!village) {
      const [fx, fy] = p.at(3.5, 9.3);
      p.ellipse(C.grassLight, fx, fy, 12, 6);
      for (let i = 0; i < 7; i++) p.circle(i % 2 ? C.crimson : C.glow, fx - 8 + i * 2.7, fy - 1 + (i % 3) * 1.2, 1.2);
    }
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
    // The road: out of the gate and away along the +y axis, as far as the eye reaches.
    const far = Math.max(CITY + 2, unproject(view.left, view.bottom, picture).y + 2);
    p.face(C.path, [
      [GATE_X - 0.45, CITY + 0.3, 0],
      [GATE_X + 0.45, CITY + 0.3, 0],
      [GATE_X + 0.5, far, 0],
      [GATE_X - 0.5, far, 0],
    ]);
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
        if (Math.abs(tile.x - GATE_X) < 1 && tile.y > CITY) continue;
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
