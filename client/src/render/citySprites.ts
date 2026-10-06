import type { BuildingId } from '../../../shared/src/balance/types.ts';
import type { ZoneId } from '../../../shared/src/map/zones.ts';
import { CITY, CITY_CORNERS, CUT, GATE_Y, HALF_W, MOAT_FROM, MOAT_TO, WALL_THICK, YARD_FROM, cityLanes, insideCity, plotSpot, project, unproject, spotFootprint, tileExtent } from '../cityLayout.ts';
import type { Picture, Spot, Standing } from '../cityLayout.ts';
import type { Cart, Puff, Walker } from './cityLife.ts';
import type { Look, Tier } from './cityLook.ts';

/** The land around the city, by the zone of the map the castle stands in (Р-131). */
export type Biome = 'meadow' | 'forest' | 'foothills';

/** How much of a corner the wall cuts, for the pieces that follow the octagon. */
const CORNER_CUT = CUT;
void CORNER_CUT;

export function biomeOfZone(zone: ZoneId): Biome {
  if (zone === 'outskirts') return 'meadow';
  if (zone === 'midlands') return 'forest';
  return 'foothills';
}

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
  ao: 'rgba(24,26,20,0.16)',
  mortar: 'rgba(60,45,25,0.12)',
  roofLine: 'rgba(60,20,10,0.16)',
  ridgeLight: 'rgba(255,255,255,0.22)',
  sand: '#D6C79C',
  sandDark: '#C4B487',
  water: '#4C8FBF',
  waterLight: '#6FB0D9',
  foam: '#BFDFF2',
  rock: '#8E8475',
  rockDark: '#6B6256',
  rockLight: '#A99F8E',
  cloak: ['#9C2F27', '#4A6FA5', '#6B8E4E', '#8A6546'],
  skin: '#E8C39E',
} as const;

/** Grass and trees of each biome. */
const BIOMES: Record<Biome, { grass: string; grassDark: string; grassLight: string; tree: string; treeLight: string; treeDark: string; pines: number; density: number; rocks: boolean }> = {
  meadow: { grass: '#8FB85F', grassDark: '#82AA55', grassLight: '#9DC46B', tree: '#4E914B', treeLight: '#62A95B', treeDark: '#3D7B3D', pines: 0.1, density: 0.35, rocks: false },
  forest: { grass: '#7AA24E', grassDark: '#6D9346', grassLight: '#86AE58', tree: '#3E7F3B', treeLight: '#4F8E4A', treeDark: '#2E6330', pines: 0.45, density: 0.8, rocks: false },
  foothills: { grass: '#A3B27A', grassDark: '#95A46E', grassLight: '#B1BF88', tree: '#5E8A4E', treeLight: '#73A05F', treeDark: '#476E3C', pines: 0.8, density: 0.4, rocks: true },
};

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
  // The ground is darker where the wall meets it.
  if (h > 0.3) {
    leftFace(p, C.ao, x0, x1, y1, z0, 0.07);
    rightFace(p, C.ao, x1, y0, y1, z0, 0.07);
  }
}

/** Courses of stone over both faces of a block. */
function courses(p: Painter, x0: number, y0: number, x1: number, y1: number, h: number, z0 = 0, step = 0.16): void {
  for (let z = z0 + step; z < z0 + h - 0.05; z += step) {
    leftFace(p, C.mortar, x0, x1, y1, z, 0.02);
    rightFace(p, C.mortar, x1, y0, y1, z, 0.02);
  }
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
  for (let k = 0.25; k < 1; k += 0.25) {
    const yy = y1 + e - (y1 + e - ym) * k;
    p.face(C.roofLine, [
      [x0 - e, yy, h + rise * k],
      [x1 + e, yy, h + rise * k],
      [x1 + e, yy - 0.015, h + rise * k - 0.008],
      [x0 - e, yy - 0.015, h + rise * k - 0.008],
    ]);
  }
  const [a, b] = [p.at(x0 - e, ym, h + rise), p.at(x1 + e, ym, h + rise)];
  p.line(tier.ridge, 1.2, [a, b]);
  p.line(C.ridgeLight, 0.6, [a, b]);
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
  for (let k = 0.25; k < 1; k += 0.25) {
    const xx = x1 + e - (x1 + e - xm) * k;
    p.face(C.roofLine, [
      [xx, y0 - e, h + rise * k],
      [xx, y1 + e, h + rise * k],
      [xx - 0.015, y1 + e, h + rise * k - 0.008],
      [xx - 0.015, y0 - e, h + rise * k - 0.008],
    ]);
  }
  const [a, b] = [p.at(xm, y0 - e, h + rise), p.at(xm, y1 + e, h + rise)];
  p.line(tier.ridge, 1.2, [a, b]);
  p.line(C.ridgeLight, 0.6, [a, b]);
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
    // A light cornice under the eaves, and courses of ashlar.
    leftFace(p, tier.trim, x0, x1, y1, h - 0.1, 0.05);
    rightFace(p, tier.trim, x1, y0, y1, h - 0.1, 0.05);
    courses(p, x0, y0, x1, y1, h - 0.12, 0, 0.2);
  } else courses(p, x0, y0, x1, y1, h, 0, 0.18);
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
  p.rect(shade, cx + rx * 0.2, top, rx * 0.8, h * HZ);
  p.rect(C.ao, cx + rx * 0.7, top, rx * 0.3, h * HZ);
  p.rect('rgba(255,255,255,0.12)', cx - rx, top, rx * 0.3, h * HZ);
  p.ellipse(wall, cx, cy, rx, ry);
  for (let yy = top + 4.5; yy < cy - 1; yy += 4.5) p.rect(C.mortar, cx - rx, yy, rx * 2, 0.9);
  // The machicolation under the top.
  p.rect(shade, cx - rx * 1.1, top - 2.5, rx * 2.2, 3);
  for (let xx = cx - rx * 1.05; xx < cx + rx; xx += 4) p.rect(C.ao, xx, top - 1.6, 2, 1.8);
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
    // The tower stands in the middle of its small footprint (1.2 tiles).
    tower(p, x + 0.6, y + 0.6, 0.4, 2.6 + step * 0.15, { flag: C.crimson, wall: tier.wall, shade: tier.wallShade, roof: tier.roof, roofDark: tier.roofDark });
    // A timber hoarding near the top.
    const [cx, cy] = p.at(x + 0.6, y + 0.6);
    const ring = cy - (2.6 + step * 0.15) * HZ + 10;
    p.rect(tier.trim, cx - 16, ring, 32, 3.2, 1);
    for (const dx of [-13, -7, -1, 5, 11]) p.rect(tier.base, cx + dx, ring + 3, 1.4, 4);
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
  // The gate: a barbican in the middle of the front-right face, two towers, an arch with a portcullis, a bridge over the moat.
  wall(p, look, _x, _y) {
    const { tier } = look;
    const g = GATE_Y;
    const front = CITY + WALL_THICK + 0.15;
    // The bridge first: planks on stone piers across the moat.
    const bridgeFrom = CITY + WALL_THICK;
    const bridgeTo = CITY + MOAT_TO + 0.25;
    for (const px of [bridgeFrom + 0.5, bridgeFrom + 1.2]) {
      block(p, px - 0.1, g - 0.42, px + 0.1, g - 0.3, 0.2, tier.rampartTop, tier.rampart, tier.rampartShade, -0.1);
      block(p, px - 0.1, g + 0.3, px + 0.1, g + 0.42, 0.2, tier.rampartTop, tier.rampart, tier.rampartShade, -0.1);
    }
    p.face(C.plankDark, [
      [bridgeFrom, g - 0.45, 0.1],
      [bridgeTo, g - 0.45, 0.1],
      [bridgeTo, g + 0.45, 0.1],
      [bridgeFrom, g + 0.45, 0.1],
    ]);
    for (let px = bridgeFrom + 0.08; px < bridgeTo; px += 0.16) {
      p.face(C.plank, [
        [px, g - 0.43, 0.11],
        [px + 0.09, g - 0.43, 0.11],
        [px + 0.09, g + 0.43, 0.11],
        [px, g + 0.43, 0.11],
      ]);
    }
    for (const side of [-0.45, 0.45]) {
      for (let px = bridgeFrom + 0.1; px < bridgeTo; px += 0.3) {
        const [ax, ay] = p.at(px, g + side, 0.1);
        p.rect(C.timber, ax - 0.8, ay - 6, 1.6, 6);
      }
      const a = p.at(bridgeFrom, g + side, 0.38);
      const b = p.at(bridgeTo, g + side, 0.38);
      p.line(C.timber, 1.1, [a, b]);
    }
    // The gatehouse.
    block(p, CITY - 0.4, g - 0.6, front, g + 0.6, 1.3, tier.rampartTop, tier.rampart, tier.rampartShade);
    courses(p, CITY - 0.4, g - 0.6, front, g + 0.6, 1.3, 0, 0.18);
    rightFace(p, tier.rampartShade, front + 0.05, g - 0.65, g + 0.65, 1.18, 0.12);
    for (let i = 0; i < 4; i++) block(p, front - 0.2, g - 0.55 + i * 0.3, front, g - 0.4 + i * 0.3, 0.2, tier.rampartTop, tier.rampart, tier.rampartShade, 1.3);
    // The arch in the right face with its portcullis, and the shield of the realm over it.
    rightFace(p, C.dark, front, g - 0.3, g + 0.3, 0, 0.75);
    const [ax, ay] = p.at(front, g, 0.75);
    p.ellipse(C.dark, ax, ay, 0.3 * SKETCH * 1.414, 0.3 * SKETCH * 0.9);
    for (const dy of [-0.15, 0, 0.15]) rightFace(p, C.timber, front, g + dy - 0.02, g + dy + 0.02, 0.02, 0.8);
    rightFace(p, C.timber, front, g - 0.3, g + 0.3, 0.4, 0.04);
    const [sx, sy] = p.at(front, g, 1.05);
    p.poly(C.crimson, [
      [sx - 3.5, sy - 2],
      [sx + 3.5, sy - 2],
      [sx + 3.5, sy + 2.5],
      [sx, sy + 5],
      [sx - 3.5, sy + 2.5],
    ]);
    p.rect(C.gold, sx - 0.6, sy - 1, 1.2, 4.5);
    const towerLook = { flag: tier.banner, wall: tier.rampart, shade: tier.rampartShade, roof: tier.roof, roofDark: tier.roofDark };
    tower(p, CITY + 0.3, g - 0.85, 0.34, 1.7, towerLook);
    tower(p, CITY + 0.3, g + 0.85, 0.34, 1.7, towerLook);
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
 * The keep: a curtain on a paved terrace with square bastions, a great hall with tall windows and
 * a donjon with buttresses, machicolations and a hipped roof under the lord's banner; a slender
 * tower at the front corner. It grows with its own level: the donjon rises, the turrets get roofs,
 * the hall and the banners appear.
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
  block(p, x, y, x1, y1, 0.9, tier.groundDark, tier.rampart, tier.rampartShade);
  courses(p, x, y, x1, y1, 0.9, 0, 0.18);
  leftFace(p, tier.base, x, x1, y1, 0, 0.12);
  rightFace(p, tier.base, x1, y, y1, 0, 0.12);
  // Machicolation and merlons along the curtain.
  leftFace(p, tier.rampartShade, x - 0.05, x1 + 0.05, y1 + 0.05, 0.78, 0.12);
  rightFace(p, tier.rampartShade, x1 + 0.05, y - 0.05, y1 + 0.05, 0.78, 0.12);
  for (let i = 0; i < 9; i++) {
    const px = x + 0.1 + i * 0.45;
    leftFace(p, tier.rampartTop, px, px + 0.22, y1, 0.9, 0.18);
    rightFace(p, tier.rampartShade, x1, px, px + 0.22, 0.9, 0.18);
  }
  const turret = { cone: step >= 2, flag: null, wall: tier.rampart, shade: tier.rampartShade, roof: tier.roof, roofDark: tier.roofDark };
  const turretH = 1.3 + step * 0.1;
  tower(p, x + 0.3, y + 0.3, 0.32, turretH, turret);
  tower(p, x1 - 0.3, y + 0.3, 0.32, turretH, turret);
  tower(p, x + 0.3, y1 - 0.3, 0.32, turretH, turret);
  // The great hall at the back of the court, from the first step on.
  if (step >= 1) {
    block(p, x + 0.5, y + 0.4, x1 - 1.3, y + 1.3, 1.3, tier.wall, tier.wall, tier.wallShade, 0.9);
    courses(p, x + 0.5, y + 0.4, x1 - 1.3, y + 1.3, 1.3, 0.9, 0.2);
    for (const wx of [x + 0.9, x + 1.4, x + 1.9]) windowL(p, look, wx, y + 1.3, 1.3, 0.14, 0.5);
    roofX(p, x + 0.5, y + 0.4, x1 - 1.3, y + 1.3, 2.2, 0.5, tier, tier.wall, 0.1);
  }
  // The donjon: tall, with buttresses on both faces and a machicolation under the roof.
  const dh = 2.2 + step * 0.3;
  const dx0 = x + 1.2;
  const dy0 = y + 1.7;
  const dx1 = x + 3.0;
  const dy1 = y + 3.5;
  block(p, dx0, dy0, dx1, dy1, dh, tier.wall, tier.wall, tier.wallShade, 0.9);
  courses(p, dx0, dy0, dx1, dy1, dh, 0.9, 0.2);
  for (const bx of [dx0 + 0.05, (dx0 + dx1) / 2 - 0.06, dx1 - 0.17]) leftFace(p, tier.wallShade, bx, bx + 0.12, dy1, 0.9, dh - 0.3);
  for (const by of [dy0 + 0.05, (dy0 + dy1) / 2 - 0.06, dy1 - 0.17]) rightFace(p, tier.base, dx1, by, by + 0.12, 0.9, dh - 0.3);
  for (let z = 1.6; z < 0.9 + dh - 0.5; z += 0.8) {
    windowL(p, look, dx0 + 0.42, dy1, z, 0.1, 0.3);
    windowL(p, look, dx1 - 0.42, dy1, z, 0.1, 0.3);
    windowR(p, look, dx1, dy0 + 0.7, z, 0.1, 0.3);
  }
  const mz = 0.9 + dh;
  leftFace(p, tier.wallShade, dx0 - 0.1, dx1 + 0.1, dy1 + 0.1, mz - 0.1, 0.2);
  rightFace(p, tier.base, dx1 + 0.1, dy0 - 0.1, dy1 + 0.1, mz - 0.1, 0.2);
  for (let i = 0; i < 5; i++) {
    const px = dx0 + 0.02 + i * 0.37;
    leftFace(p, tier.wallShade, px, px + 0.18, dy1 + 0.1, mz + 0.1, 0.16);
    rightFace(p, tier.base, dx1 + 0.1, px - dx0 + dy0, px - dx0 + dy0 + 0.18, mz + 0.1, 0.16);
  }
  // A hipped roof with a lantern and the lord's banner.
  const rz = mz + 0.1;
  const cx = (dx0 + dx1) / 2;
  const cy = (dy0 + dy1) / 2;
  const e = 0.18;
  p.face(tier.roofDark, [
    [dx0 - e, dy0 - e, rz],
    [dx1 + e, dy0 - e, rz],
    [cx + 0.3, cy - 0.3, rz + 0.75],
    [cx - 0.3, cy - 0.3, rz + 0.75],
  ]);
  p.face(
    tier.roofDark,
    [
      [dx1 + e, dy0 - e, rz],
      [dx1 + e, dy1 + e, rz],
      [cx + 0.3, cy + 0.3, rz + 0.75],
      [cx + 0.3, cy - 0.3, rz + 0.75],
    ],
    0.85,
  );
  p.face(tier.roof, [
    [dx0 - e, dy1 + e, rz],
    [dx1 + e, dy1 + e, rz],
    [cx + 0.3, cy + 0.3, rz + 0.75],
    [cx - 0.3, cy + 0.3, rz + 0.75],
  ]);
  for (let k = 0.3; k < 1; k += 0.3) {
    p.face(C.roofLine, [
      [dx0 - e + (dx0 - e - (cx - 0.3)) * -k, dy1 + e - (dy1 + e - (cy + 0.3)) * k, rz + 0.75 * k],
      [dx1 + e - (dx1 + e - (cx + 0.3)) * k, dy1 + e - (dy1 + e - (cy + 0.3)) * k, rz + 0.75 * k],
      [dx1 + e - (dx1 + e - (cx + 0.3)) * k, dy1 + e - (dy1 + e - (cy + 0.3)) * k - 0.015, rz + 0.75 * k - 0.01],
      [dx0 - e + (dx0 - e - (cx - 0.3)) * -k, dy1 + e - (dy1 + e - (cy + 0.3)) * k - 0.015, rz + 0.75 * k - 0.01],
    ]);
  }
  p.face(
    tier.roofDark,
    [
      [dx0 - e, dy0 - e, rz],
      [dx0 - e, dy1 + e, rz],
      [cx - 0.3, cy + 0.3, rz + 0.75],
      [cx - 0.3, cy - 0.3, rz + 0.75],
    ],
    0.7,
  );
  block(p, cx - 0.14, cy - 0.14, cx + 0.14, cy + 0.14, 0.28, tier.roofDark, tier.wall, tier.wallShade, rz + 0.75);
  const [ax, ay] = p.at(cx, cy, rz + 1.03);
  p.poly(tier.roofDark, [
    [ax - 6, ay],
    [ax, ay - 9],
    [ax + 6, ay],
  ]);
  p.rect(C.gold, ax - 0.8, ay - 24, 1.6, 15);
  banner(p, ax, ay - 38, 16, C.gold, 1.0);
  // The slender tower at the front corner, the gate of the ward and the stair.
  tower(p, x1 - 0.35, y1 - 0.35, 0.3, 2.3 + step * 0.15, { cone: true, flag: tier.banner, wall: tier.rampart, shade: tier.rampartShade, roof: tier.roof, roofDark: tier.roofDark });
  doorL(p, look, x + 2, y1, 0.5, 0.7);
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
  p.face(tier.groundLight, [
    [x + 1.8, y1, 0],
    [x + 2.2, y1, 0],
    [x + 2.2, y1 + 0.6, 0],
    [x + 1.8, y1 + 0.6, 0],
  ]);
  for (let i = 0; i < 4; i++) {
    p.face(tier.groundDark, [
      [x + 1.8, y1 + 0.08 + i * 0.14, 0],
      [x + 2.2, y1 + 0.08 + i * 0.14, 0],
      [x + 2.2, y1 + 0.12 + i * 0.14, 0],
      [x + 1.8, y1 + 0.12 + i * 0.14, 0],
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

/** The gate before the wall is built: two posts in the palisade and a plank bridge over the moat. */
export function drawOpenGate(ctx: Ctx, spot: Spot, picture: Picture): void {
  sketch(ctx, picture, (p) => {
    const g = spot.y + spot.size / 2;
    p.face(C.plankDark, [
      [CITY + WALL_THICK, g - 0.4, 0.08],
      [CITY + MOAT_TO + 0.25, g - 0.4, 0.08],
      [CITY + MOAT_TO + 0.25, g + 0.4, 0.08],
      [CITY + WALL_THICK, g + 0.4, 0.08],
    ]);
    const front = CITY + WALL_THICK / 2;
    for (const [px, py] of [
      [front, g - 0.65],
      [front, g + 0.65],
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

/** A piece of wall between two tile points, `t` thick, with merlons on top; diagonal edges too. */
function rampartRun(p: Painter, tier: Tier, a: readonly [number, number], b: readonly [number, number], t = WALL_THICK, h = 0.8): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const nx = (-dy / len) * (t / 2);
  const ny = (dx / len) * (t / 2);
  const q = (k: number, side: number, z: number): Pt3 => [a[0] + dx * k + nx * side, a[1] + dy * k + ny * side, z];
  p.face(tier.rampartTop, [q(0, -1, h), q(1, -1, h), q(1, 1, h), q(0, 1, h)]);
  p.face(tier.rampart, [q(0, 1, 0), q(1, 1, 0), q(1, 1, h), q(0, 1, h)]);
  p.face(tier.rampartShade, [q(0, -1, 0), q(1, -1, 0), q(1, -1, h), q(0, -1, h)]);
  p.face(C.ao, [q(0, 1, 0), q(1, 1, 0), q(1, 1, 0.07), q(0, 1, 0.07)]);
  for (let z = 0.18; z < h - 0.05; z += 0.18) {
    p.face(C.mortar, [q(0, 1, z), q(1, 1, z), q(1, 1, z + 0.02), q(0, 1, z + 0.02)]);
    p.face(C.mortar, [q(0, -1, z), q(1, -1, z), q(1, -1, z + 0.02), q(0, -1, z + 0.02)]);
  }
  for (let k = 0.06; k < 0.97; k += 0.5 / len) {
    const k2 = Math.min(0.98, k + 0.22 / len);
    p.face(tier.rampartTop, [q(k, -1, h + 0.2), q(k2, -1, h + 0.2), q(k2, 1, h + 0.2), q(k, 1, h + 0.2)]);
    p.face(tier.rampart, [q(k, 1, h), q(k2, 1, h), q(k2, 1, h + 0.2), q(k, 1, h + 0.2)]);
    p.face(tier.rampartShade, [q(k, -1, h), q(k2, -1, h), q(k2, -1, h + 0.2), q(k, -1, h + 0.2)]);
  }
}

/** A palisade run: a low bank with pointed stakes. */
function stakeRun(p: Painter, a: readonly [number, number], b: readonly [number, number]): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const nx = (-dy / len) * 0.2;
  const ny = (dx / len) * 0.2;
  p.face(C.soilDark, [
    [a[0] + nx, a[1] + ny, 0],
    [b[0] + nx, b[1] + ny, 0],
    [b[0] - nx, b[1] - ny, 0],
    [a[0] - nx, a[1] - ny, 0],
  ]);
  for (let k = 0.1 / len; k < 1; k += 0.25 / len) {
    const [ax, ay] = p.at(a[0] + dx * k, a[1] + dy * k, 0.1);
    p.rect(C.plankDark, ax - 1.3, ay - 11, 2.6, 11);
    p.poly(C.plank, [
      [ax - 1.3, ay - 11],
      [ax, ay - 14],
      [ax + 1.3, ay - 11],
    ]);
  }
}

/** The wall line: the octagon pushed out by half the wall's thickness, so the wall stands on the edge of the city. */
function wallLine(): (readonly [number, number])[] {
  const c = CITY / 2;
  return CITY_CORNERS.map(([x, y]) => {
    const dx = x - c;
    const dy = y - c;
    const k = (Math.max(Math.abs(dx), Math.abs(dy)) + WALL_THICK / 2) / Math.max(Math.abs(dx), Math.abs(dy));
    return [c + dx * k, c + dy * k] as const;
  });
}

/**
 * The wall around the city as pieces, one per tile or so, so each takes its turn among the
 * buildings: the back faces come before what stands inside, the front faces after. Level 0 is a
 * palisade; from level 1 the wall is of the tier's material. Towers stand on the eight corners.
 */
export function wallPieces(wallLevel: number, picture: Picture, tier: Tier): WallPiece[] {
  const built = wallLevel > 0;
  const pieces: WallPiece[] = [];
  const line = wallLine();
  const piece = (standing: Standing, draw: (p: Painter) => void): void => {
    pieces.push({ standing, draw: (ctx) => sketch(ctx, picture, draw) });
  };
  const gateFrom = GATE_Y - 1.25;
  const gateTo = GATE_Y + 1.25;
  for (let i = 0; i < line.length; i++) {
    const a = line[i]!;
    const b = line[(i + 1) % line.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.round(len));
    for (let k = 0; k < steps; k++) {
      let from: readonly [number, number] = [a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps];
      let to: readonly [number, number] = [a[0] + ((b[0] - a[0]) * (k + 1)) / steps, a[1] + ((b[1] - a[1]) * (k + 1)) / steps];
      // The front-right face leaves room for the gate.
      if (Math.abs(a[0] - b[0]) < 1e-6 && a[0] > CITY) {
        const lo = Math.min(from[1], to[1]);
        const hi = Math.max(from[1], to[1]);
        if (hi <= gateFrom || lo >= gateTo) {
          // whole piece
        } else if (lo < gateFrom && hi > gateTo) continue;
        else if (lo < gateFrom) {
          from = [a[0], gateFrom];
          to = [a[0], lo];
        } else if (hi > gateTo) {
          from = [a[0], gateTo];
          to = [a[0], hi];
        } else continue;
      }
      const x0 = Math.min(from[0], to[0]) - WALL_THICK / 2;
      const x1 = Math.max(from[0], to[0]) + WALL_THICK / 2;
      const y0 = Math.min(from[1], to[1]) - WALL_THICK / 2;
      const y1 = Math.max(from[1], to[1]) + WALL_THICK / 2;
      const f = from;
      const t = to;
      piece({ x0, y0, x1, y1, height: 1 }, (p) => (built ? rampartRun(p, tier, f, t) : stakeRun(p, f, t)));
    }
  }
  // Corner towers: flat ones at the back, roofed ones with banners in front.
  line.forEach(([tx, ty], i) => {
    const front = tx + ty > CITY;
    const standing: Standing = { x0: tx - 0.5, y0: ty - 0.5, x1: tx + 0.5, y1: ty + 0.5, height: front ? 2.6 : 1.4 };
    if (built) {
      const look = { wall: tier.rampart, shade: tier.rampartShade, roof: tier.roof, roofDark: tier.roofDark };
      piece(standing, (p) => tower(p, tx, ty, 0.4, 1.2, { ...look, cone: front, flag: front ? tier.banner : null }));
    } else {
      piece(standing, (p) => {
        block(p, tx - 0.35, ty - 0.35, tx + 0.35, ty + 0.35, 0.7, C.plank, C.plankDark, C.timber);
        block(p, tx - 0.35, ty - 0.35, tx + 0.35, ty + 0.35, 0.12, C.plank, C.plankDark, C.timber, 0.7);
      });
    }
    void i;
  });
  return pieces;
}

// ---------- the ground ----------

/** A straight piece of lane between two tile points, `w` wide, with worn edges. */
function lanePiece(p: Painter, a: readonly [number, number], b: readonly [number, number], w: number): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return;
  const nx = (-dy / len) * (w / 2);
  const ny = (dx / len) * (w / 2);
  p.face(C.path, [
    [a[0] + nx, a[1] + ny, 0],
    [b[0] + nx, b[1] + ny, 0],
    [b[0] - nx, b[1] - ny, 0],
    [a[0] - nx, a[1] - ny, 0],
  ]);
  p.face('rgba(255,255,255,0.18)', [
    [a[0] + nx * 0.4, a[1] + ny * 0.4, 0],
    [b[0] + nx * 0.4, b[1] + ny * 0.4, 0],
    [b[0] - nx * 0.4, b[1] - ny * 0.4, 0],
    [a[0] - nx * 0.4, a[1] - ny * 0.4, 0],
  ]);
}

/** The ground inside the wall: packed earth in a village, paving later; the lane from the gate to the keep and the ring lane. */
export function drawGround(ctx: Ctx, picture: Picture, tier: Tier): void {
  sketch(ctx, picture, (p) => {
    p.face(
      tier.ground,
      CITY_CORNERS.map(([x, y]) => [x, y, 0] as Pt3),
    );
    const village = tier.name === 'village';
    for (let i = 0; i < (village ? 80 : 170); i++) {
      const tx = 0.3 + cellNoise(i, 1, 11) * (CITY - 0.6);
      const ty = 0.3 + cellNoise(i, 2, 77) * (CITY - 0.6);
      if (!insideCity(tx, ty, 0.3)) continue;
      const [px, py] = p.at(tx, ty);
      if (village) p.ellipse(i % 3 ? tier.groundDark : C.grassLight, px, py, 4 + cellNoise(i, 3, 5) * 4, 1.6);
      else p.rect(i % 3 ? tier.groundDark : tier.groundLight, px, py, 3 + cellNoise(i, 3, 5) * 4, 2, 1);
    }
    // Lanes: the ring around the keep, the lane to the gate, and a lane from every building to the ring.
    for (const lane of cityLanes()) {
      for (let i = 1; i < lane.length; i++) lanePiece(p, lane[i - 1]!, lane[i]!, i === 1 && lane.length === 2 ? 0.26 : 0.32);
    }
    // A small square before the gate, worn by the carts.
    p.face(C.path, [
      [CITY - 1.3, GATE_Y - 0.9, 0],
      [CITY - 0.2, GATE_Y - 0.9, 0],
      [CITY - 0.2, GATE_Y + 0.9, 0],
      [CITY - 1.3, GATE_Y + 0.9, 0],
    ], 0.9);
    // A well by the gate lane, a flower bed on the other side.
    const [wx, wy] = p.at(9.0, 4.6);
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
      const [fx, fy] = p.at(9.0, 7.6);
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

function tree(p: Painter, x: number, y: number, r: number, b: (typeof BIOMES)[Biome]): void {
  p.ellipse(C.shadow, x + r * 0.25, y + r * 0.95, r * 0.95, r * 0.32);
  p.rect(C.timber, x - 1, y + r * 0.4, 2, r * 0.6);
  p.circle(b.treeDark, x, y + r * 0.1, r);
  p.circle(b.tree, x - r * 0.08, y - r * 0.05, r * 0.86);
  p.circle(b.treeLight, x - r * 0.3, y - r * 0.32, r * 0.42);
}

/** A pine: the north woods of the human realm. */
function pine(p: Painter, x: number, y: number, r: number, b: (typeof BIOMES)[Biome]): void {
  p.ellipse(C.shadow, x + r * 0.2, y + r * 0.9, r * 0.8, r * 0.28);
  p.poly(b.treeDark, [
    [x - r, y + r * 0.8],
    [x, y - r * 1.4],
    [x + r, y + r * 0.8],
  ]);
  p.poly(b.tree, [
    [x - r * 0.72, y + r * 0.1],
    [x, y - r * 1.4],
    [x + r * 0.72, y + r * 0.1],
  ]);
  p.poly(b.treeLight, [
    [x - r * 0.42, y - r * 0.5],
    [x, y - r * 1.4],
    [x + r * 0.42, y - r * 0.5],
  ]);
}

/** A rock outcrop of the foothills. */
function rock(p: Painter, x: number, y: number, r: number): void {
  p.ellipse(C.shadow, x + r * 0.3, y + r * 0.5, r * 1.1, r * 0.4);
  p.poly(C.rockDark, [
    [x - r, y + r * 0.4],
    [x - r * 0.6, y - r * 0.5],
    [x + r * 0.2, y - r * 0.8],
    [x + r, y + r * 0.1],
    [x + r * 0.8, y + r * 0.5],
  ]);
  p.poly(C.rock, [
    [x - r * 0.9, y + r * 0.35],
    [x - r * 0.55, y - r * 0.4],
    [x + r * 0.15, y - r * 0.7],
    [x + r * 0.6, y - r * 0.1],
    [x + r * 0.3, y + r * 0.45],
  ]);
  p.poly(C.rockLight, [
    [x - r * 0.5, y - r * 0.35],
    [x + r * 0.1, y - r * 0.62],
    [x + r * 0.3, y - r * 0.2],
    [x - r * 0.2, y - r * 0.05],
  ]);
}

/** The outline of the city pushed out by `d` tiles: where the moat and the road around it run. */
function ring(d: number): Pt3[] {
  const c = CITY / 2;
  return CITY_CORNERS.map(([x, y]) => {
    const dx = x - c;
    const dy = y - c;
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    const k = (m + d) / m;
    return [c + dx * k, c + dy * k, 0] as Pt3;
  });
}

/**
 * The land around the city: grass and woods of the biome, the moat around the wall, the road
 * from the gate between the fields, and roads along the belts of plots. Drawn under everything,
 * wherever the screen looks.
 */
export function drawSurroundings(ctx: Ctx, view: View, picture: Picture, biome: Biome): void {
  const extent = tileExtent(view.plots);
  const b = BIOMES[biome];
  sketch(ctx, picture, (p) => {
    const left = view.left / K;
    const top = view.top / K;
    const right = view.right / K;
    const bottom = view.bottom / K;
    p.rect(b.grass, left, top, right - left, bottom - top);
    // The moat: a ring of water with a lighter rim, outside the wall.
    p.face(C.waterLight, ring(MOAT_TO));
    p.face(C.water, ring(MOAT_TO - 0.12));
    p.face(C.waterLight, ring(MOAT_FROM + 0.1), 0.6);
    p.face(b.grass, ring(MOAT_FROM));
    for (let i = 0; i < 24; i++) {
      const corner = CITY_CORNERS[i % 8]!;
      const next = CITY_CORNERS[(i + 1) % 8]!;
      const k = ((i * 0.37) % 1) * 0.8 + 0.1;
      const tx = corner[0] + (next[0] - corner[0]) * k;
      const ty = corner[1] + (next[1] - corner[1]) * k;
      const c = CITY / 2;
      const m = Math.max(Math.abs(tx - c), Math.abs(ty - c));
      const d = (m + (MOAT_FROM + MOAT_TO) / 2 + ((i * 0.53) % 1 - 0.5) * 0.6) / m;
      const [px, py] = p.at(c + (tx - c) * d, c + (ty - c) * d);
      p.rect(C.foam, px, py, 6 + (i % 3) * 3, 1.4, 0.7, 0.8);
    }
    // Roads: from the gate across the bridge and on between the fields; a second road along the moat
    // round the front corner to the fields on the other side; footpaths from the road to every plot.
    const far = Math.max(YARD_FROM + 3, unproject(view.right, view.bottom, picture).x + 2);
    p.face(C.path, [
      [CITY + MOAT_TO, GATE_Y - 0.45, 0],
      [far, GATE_Y - 0.5, 0],
      [far, GATE_Y + 0.5, 0],
      [CITY + MOAT_TO, GATE_Y + 0.45, 0],
    ]);
    const outer = ring(MOAT_TO + 0.55).map(([x, y]) => [x, y] as const);
    // Corners 3 → 4 → 5 of the octagon: from the +x face down round the corner to the +y face.
    const branch: (readonly [number, number])[] = [[CITY + MOAT_TO + 0.3, GATE_Y], outer[3]!, outer[4]!, outer[5]!, [GATE_Y, CITY + MOAT_TO + 0.3]];
    for (let i = 1; i < branch.length; i++) lanePiece(p, branch[i - 1]!, branch[i]!, 0.55);
    for (let i = 0; i < view.plots; i++) {
      const s = plotSpot(i);
      const cx = s.x + s.size / 2;
      const cy = s.y + s.size / 2;
      if (s.x >= YARD_FROM) {
        // A plot by the main road: a footpath down to the road, bending a little.
        const mid: readonly [number, number] = [cx + 0.35, (cy + GATE_Y) / 2];
        lanePiece(p, [cx, cy > GATE_Y ? s.y : s.y + s.size], mid, 0.3);
        lanePiece(p, mid, [cx + 0.5, GATE_Y + (cy > GATE_Y ? 0.5 : -0.5)], 0.3);
      } else {
        // A plot beyond the other face: a footpath up to the road along the moat.
        const mid: readonly [number, number] = [(cx + GATE_Y) / 2 + 0.2, cy - 0.2];
        lanePiece(p, [s.x + (cx > GATE_Y ? 0 : s.size), cy], mid, 0.3);
        lanePiece(p, mid, [GATE_Y + (cx > GATE_Y ? 0.5 : -0.5), CITY + MOAT_TO + 0.5], 0.3);
      }
    }
    // Patches of other grass: the meadow is not one colour.
    for (let i = 0; i < 40; i++) {
      const x = left + cellNoise(i, 9, 3) * (right - left);
      const y = top + cellNoise(i, 8, 4) * (bottom - top);
      const tile = unproject(x * K, y * K, picture);
      if (insideCity(tile.x, tile.y, -MOAT_TO - 0.3)) continue;
      p.ellipse(i % 2 ? b.grassDark : b.grassLight, x, y, 18 + cellNoise(i, 7, 5) * 26, 7 + cellNoise(i, 6, 6) * 10);
    }
    const fromX = Math.floor(left / TREE_CELL) - 1;
    const toX = Math.ceil(right / TREE_CELL) + 1;
    const fromY = Math.floor(top / TREE_CELL) - 1;
    const toY = Math.ceil(bottom / TREE_CELL) + 1;
    const trees: [number, number, number, number][] = [];
    for (let cy = fromY; cy <= toY; cy++) {
      for (let cx = fromX; cx <= toX; cx++) {
        const x = (cx + 0.5) * TREE_CELL + (cellNoise(cx, cy, 1) - 0.5) * TREE_CELL * 0.8;
        const y = (cy + 0.5) * TREE_CELL + (cellNoise(cx, cy, 2) - 0.5) * TREE_CELL * 0.8;
        const tile = unproject(x * K, y * K, picture);
        // Nothing grows in the city, the moat, the yard or on the road.
        if (insideCity(tile.x, tile.y, -MOAT_TO - 0.4)) continue;
        const inYard = tile.x > -1 && tile.y > -1 && tile.x < extent + 1 && tile.y < extent + 1 && !(tile.x > CITY + 1 && tile.y > CITY + 1);
        if (inYard) continue;
        if (Math.abs(tile.y - GATE_Y) < 1 && tile.x > CITY) continue;
        const out = Math.max(-1 - tile.x, -1 - tile.y, tile.x - extent - 1, tile.y - extent - 1, 0.3);
        const tuft = cellNoise(cx, cy, 3);
        if (tuft < 0.5) p.rect(tuft < 0.25 ? b.grassDark : b.grassLight, x - 3, y + 6, 6, 1.8, 0.9);
        const chance = Math.min(0.9, b.density * 0.4 + out / 6);
        const roll = cellNoise(cx, cy, 5);
        const near = out < 2.5;
        if (roll < chance) trees.push([x, y, 7 + cellNoise(cx, cy, 6) * 6, cellNoise(cx, cy, 7) < b.pines ? 1 : 0]);
        else if (b.rocks && roll > 0.93) trees.push([x, y, 6 + cellNoise(cx, cy, 6) * 5, 2]);
        else if (roll > 0.86) trees.push([x, y, 4 + cellNoise(cx, cy, 6) * 3, 3]); // a bush
        else if (roll > 0.82 && biome === 'meadow') trees.push([x, y, 6 + cellNoise(cx, cy, 6) * 4, 4]); // flowers
        else if (roll > 0.8 && biome === 'forest') trees.push([x, y, 4 + cellNoise(cx, cy, 6) * 2, 5]); // a stump
        else if (roll > 0.79 && near && biome !== 'forest') trees.push([x, y, 5, 6]); // a haystack by the fields
        else if (roll > 0.785 && !near) trees.push([x, y, 12 + cellNoise(cx, cy, 6) * 8, 7]); // a pond
      }
    }
    // Trees further down the screen stand in front of the ones above them.
    trees.sort((a, c) => a[1] - c[1]);
    for (const [x, y, r, kind] of trees) {
      if (kind === 2) rock(p, x, y, r);
      else if (kind === 1) pine(p, x, y, r, b);
      else if (kind === 3) bush(p, x, y, r, b);
      else if (kind === 4) flowers(p, x, y, r, b);
      else if (kind === 5) stump(p, x, y, r);
      else if (kind === 6) haystack(p, x, y, r);
      else if (kind === 7) pond(p, x, y, r, b);
      else tree(p, x, y, r, b);
    }
  });
}

function bush(p: Painter, x: number, y: number, r: number, b: (typeof BIOMES)[Biome]): void {
  p.ellipse(C.shadow, x + 1, y + r * 0.6, r * 1.3, r * 0.4);
  p.circle(b.treeDark, x - r * 0.5, y, r * 0.8);
  p.circle(b.tree, x + r * 0.4, y - r * 0.1, r * 0.9);
  p.circle(b.treeLight, x - r * 0.1, y - r * 0.5, r * 0.6);
}

function flowers(p: Painter, x: number, y: number, r: number, b: (typeof BIOMES)[Biome]): void {
  p.ellipse(b.grassLight, x, y, r * 1.6, r * 0.8);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    p.circle(i % 3 === 0 ? '#F2D06B' : i % 3 === 1 ? '#E8E4EC' : '#D9707C', x + Math.cos(a) * r * 0.9, y + Math.sin(a) * r * 0.4, 1.1);
  }
}

function stump(p: Painter, x: number, y: number, r: number): void {
  p.ellipse(C.shadow, x + 1, y + 2, r * 1.2, r * 0.5);
  p.rect(C.timber, x - r * 0.6, y - r * 0.8, r * 1.2, r * 0.9);
  p.ellipse(C.plank, x, y - r * 0.8, r * 0.6, r * 0.3);
  p.ellipse(C.plankDark, x, y - r * 0.8, r * 0.3, r * 0.14);
}

function haystack(p: Painter, x: number, y: number, r: number): void {
  p.ellipse(C.shadow, x + 2, y + 1, r * 1.1, r * 0.45);
  p.poly(C.wheatDark, [
    [x - r, y],
    [x - r * 0.5, y - r * 1.4],
    [x + r * 0.5, y - r * 1.4],
    [x + r, y],
  ]);
  p.poly(C.wheat, [
    [x - r, y],
    [x - r * 0.5, y - r * 1.4],
    [x + r * 0.1, y - r * 1.4],
    [x - r * 0.2, y],
  ]);
  p.rect(C.timber, x - 0.6, y - r * 1.9, 1.2, r * 0.6);
}

function pond(p: Painter, x: number, y: number, r: number, b: (typeof BIOMES)[Biome]): void {
  p.ellipse(b.grassDark, x, y, r * 1.25, r * 0.65);
  p.ellipse(C.waterLight, x, y, r, r * 0.5);
  p.ellipse(C.water, x + 1, y + 1, r * 0.8, r * 0.36);
  p.rect(C.foam, x - r * 0.5, y - r * 0.1, r * 0.5, 1.2, 0.6, 0.8);
  for (const dx of [-r * 0.9, r * 0.8]) {
    p.rect(b.treeDark, x + dx, y - 6, 1, 6);
    p.rect(b.treeDark, x + dx + 2, y - 4.5, 1, 4.5);
  }
}

// ---------- fillers and life ----------

/** A small house that fills a free corner of the city: decoration, in the tier's materials. */
export function drawFiller(ctx: Ctx, f: { x: number; y: number; w: number; d: number; along: 'x' | 'y' }, picture: Picture, look: Look): void {
  sketch(ctx, picture, (p) => {
    const h = 0.5 + ((f.x * 7 + f.y * 3) % 1) * 0.15;
    house(p, { tier: look.tier, step: Math.min(look.step, 1) }, f.x, f.y, f.x + f.w, f.y + f.d, { h, rise: 0.3, along: f.along, windows: [f.x + f.w / 2], doorW: 0.2, annex: null });
  });
}

/** Where the chimneys of the city stand: on the houses the level has given one. */
export function chimneysOf(fillers: readonly { x: number; y: number; w: number; d: number; along: 'x' | 'y' }[], houses: readonly { spot: Spot; look: Look }[]): { x: number; y: number; z: number }[] {
  const out: { x: number; y: number; z: number }[] = [];
  for (const f of fillers) {
    const h = 0.5 + ((f.x * 7 + f.y * 3) % 1) * 0.15;
    if (f.along === 'x') out.push({ x: f.x + f.w * 0.75, y: f.y + f.d * 0.22, z: h + 0.15 + 0.3 });
    else out.push({ x: f.x + f.w * 0.22, y: f.y + f.d * 0.3, z: h + 0.15 + 0.3 });
  }
  for (const { spot, look } of houses) {
    if (look.step < 1) continue;
    out.push({ x: spot.x + spot.size * 0.75, y: spot.y + spot.size * 0.22, z: 1.6 });
  }
  return out;
}

/** The living things: walkers, carts and smoke, drawn over the city in order of depth. */
export function drawLife(ctx: Ctx, picture: Picture, walkers: readonly Walker[], carts: readonly Cart[], puffs: readonly Puff[]): void {
  sketch(ctx, picture, (p) => {
    const items: { depth: number; draw(): void }[] = [];
    for (const w of walkers) {
      items.push({
        depth: w.x + w.y,
        draw: () => {
          const [cx, cy] = p.at(w.x, w.y);
          p.ellipse(C.shadow, cx + 0.5, cy, 2.4, 1);
          p.rect(C.cloak[w.tint] ?? C.crimson, cx - 1.4, cy - 6.5, 2.8, 5, 1);
          p.circle(C.skin, cx, cy - 7.6, 1.5);
          // A step: the figure leans the way it goes.
          p.rect(C.dark, cx - 1.2 + (w.dx + w.dy) * 0.4, cy - 1.6, 1, 1.8);
          p.rect(C.dark, cx + 0.2 - (w.dx + w.dy) * 0.4, cy - 1.6, 1, 1.8);
        },
      });
    }
    for (const c of carts) {
      items.push({
        depth: c.x + c.y,
        draw: () => {
          const [cx, cy] = p.at(c.x, c.y);
          p.ellipse(C.shadow, cx + 2, cy + 1, 7, 2.6);
          // The horse ahead of the cart, the way it goes.
          const ahead = c.dy > 0 || c.dx > 0 ? -1 : 1;
          const hx = cx + ahead * -9 * (c.dy !== 0 ? -1 : 1);
          p.ellipse(C.plankDark, hx, cy - 5, 4.5, 2.4);
          p.rect(C.plankDark, hx + (c.dy > 0 ? -4 : 2), cy - 10, 2, 5);
          for (const lx of [hx - 3, hx + 2]) p.rect(C.plankDark, lx, cy - 3, 1.1, 3.2);
          p.rect(C.timber, cx - 6, cy - 7, 12, 5, 1);
          p.circle(C.dark, cx - 4, cy - 2, 2.2);
          p.circle(C.dark, cx + 4, cy - 2, 2.2);
          p.circle(C.plank, cx - 4, cy - 2, 0.8);
          p.circle(C.plank, cx + 4, cy - 2, 0.8);
          if (c.loaded) {
            p.ellipse(C.wheatDark, cx, cy - 8, 5.5, 2.6);
            p.ellipse(C.wheat, cx - 0.5, cy - 8.8, 4.5, 2);
          }
        },
      });
    }
    for (const s of puffs) {
      items.push({
        depth: s.x + s.y + 100,
        draw: () => {
          const [cx, cy] = p.at(s.x, s.y, s.z);
          p.ctx.globalAlpha *= s.alpha;
          p.circle('#EEEEE8', cx, cy, s.r * SKETCH * 1.6);
          p.ctx.globalAlpha /= s.alpha;
        },
      });
    }
    items.sort((a, c) => a.depth - c.depth);
    for (const item of items) item.draw();
  });
}
