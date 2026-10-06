import { hashCoords, hashUnit } from '../../../shared/src/rng.ts';
import { OBJECT, TERRAIN, tileLevel, tileObject, tileSubtype, tileTerrain } from '../../../shared/src/map/tiles.ts';
import type { ZoneId } from '../../../shared/src/map/zones.ts';

/**
 * Tile art drawn with plain canvas paths: flat shapes, few details.
 * Everything is vector, so there are no image files to load.
 */

type Ctx = CanvasRenderingContext2D;

/** Grass by zone: the castle scene keeps the Outskirts grass it was drawn with. */
export const GRASS: Record<ZoneId, readonly [string, string, string]> = {
  outskirts: ['#a6d17a', '#9dca70', '#afd784'],
  midlands: ['#8cc36a', '#84bb61', '#96ca75'],
  heart: ['#c5cd6c', '#bcc563', '#cfd57a'],
  throne: ['#e2d8a4', '#dbd09a', '#e8dfb2'],
};

/**
 * The ground of the world map: the fairest land in the middle, duller the further out, a wasteland
 * at the edge. The colour follows the distance from the centre square by square, like the zones.
 */
const GROUND_STOPS: readonly (readonly [number, number, number, number])[] = [
  // [share of the way from the throne lands to the edge, r, g, b]
  [0, 0x63, 0xc0, 0x5a],
  [0.32, 0x86, 0xb8, 0x5e],
  [0.66, 0xa8, 0xaa, 0x72],
  [1, 0xbc, 0xac, 0x8e],
];
const GROUND_STEPS = 48;
/** Inner edge of the gradient: the throne lands are all the fairest green. */
const GROUND_FROM = 60;
const GROUND_TO = 500;

function groundRgb(share: number, light: number): [number, number, number] {
  let i = 1;
  while (i < GROUND_STOPS.length - 1 && share > GROUND_STOPS[i]![0]) i++;
  const a = GROUND_STOPS[i - 1]!;
  const b = GROUND_STOPS[i]!;
  const k = Math.min(1, Math.max(0, (share - a[0]) / (b[0] - a[0])));
  const mix = (j: number): number => Math.round(Math.min(255, Math.max(0, (a[j]! + (b[j]! - a[j]!) * k) * light)));
  return [mix(1), mix(2), mix(3)];
}

const toHex = ([r, g, b]: [number, number, number]): string => `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;

/** Per step of the way out: three shades for the tiles of the close view and the overview colour. */
const GROUND: readonly { shades: readonly [string, string, string]; rgb: [number, number, number] }[] = Array.from(
  { length: GROUND_STEPS },
  (_, step) => {
    const share = step / (GROUND_STEPS - 1);
    return {
      shades: [toHex(groundRgb(share, 1)), toHex(groundRgb(share, 0.95)), toHex(groundRgb(share, 1.05))],
      rgb: groundRgb(share, 1),
    };
  },
);

function groundAt(wx: number, wy: number): (typeof GROUND)[number] {
  const away = Math.max(Math.abs(wx - 499.5), Math.abs(wy - 499.5));
  const share = Math.min(1, Math.max(0, (away - GROUND_FROM) / (GROUND_TO - GROUND_FROM)));
  return GROUND[Math.round(share * (GROUND_STEPS - 1))]!;
}

export const COLORS = {
  mountain: '#9a9488',
  mountainDark: '#7b756a',
  snow: '#f3f3ee',
  water: '#5aa9d6',
  waterLight: '#8fc9ea',
  food: '#e2c35a',
  foodDark: '#c4a43c',
  wood: '#2f7d3b',
  woodLight: '#3f9a4c',
  trunk: '#6b4a2b',
  stone: '#8d9199',
  stoneLight: '#b0b4bb',
  gold: '#f1c232',
  crystal: '#8e5bd6',
  crystalLight: '#c4a4f5',
  monster: '#7a2e2e',
  monsterFlag: '#d64545',
  archerTent: '#4f5a2a',
  den: '#5a3a26',
  denDark: '#2e1d12',
  boss: '#3a2230',
  bossHorn: '#e8dcc8',
  bossEye: '#ff5a3c',
  scout: '#8ec5ff',
  wall: '#b9b3a6',
  wallDark: '#8f897c',
  road: '#d8cdb4',
  roof: '#5b4636',
  outline: 'rgba(40, 32, 20, 0.35)',
} as const;

/** Banner colors of the placeholder alliances used by the density test. */
export const ALLIANCE_COLORS = ['#d9534f', '#4a90d9', '#e8a33d', '#7b61c9', '#3fae8a'] as const;

export const STRONGHOLD_COLORS = ['#c0392b', '#8e44ad', '#2c5aa0', '#d4a017'] as const;

/** Share of free tiles that get a placeholder castle: about 150 000 on the whole map. */
const CASTLE_DENSITY = 0.18;
const CASTLE_SALT = 999;

/** Placeholder castle for the density test: deterministic, so every zoom level agrees. */
export function fakeCastleAt(x: number, y: number, tile: number, zone: ZoneId): { color: number; level: number } | null {
  if (zone === 'throne' || tile !== 0) return null;
  if (hashUnit(CASTLE_SALT, x, y) >= CASTLE_DENSITY) return null;
  const h = hashCoords(CASTLE_SALT, x, y, 1);
  const base = zone === 'outskirts' ? 1 : zone === 'midlands' ? 10 : 17;
  const span = zone === 'outskirts' ? 9 : zone === 'midlands' ? 7 : 9;
  return { color: h % ALLIANCE_COLORS.length, level: base + ((h >>> 8) % span) };
}

function poly(ctx: Ctx, fill: string, points: number[]): void {
  ctx.beginPath();
  ctx.moveTo(points[0]!, points[1]!);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i]!, points[i + 1]!);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function disc(ctx: Ctx, fill: string, cx: number, cy: number, r: number): void {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawMountain(ctx: Ctx, x: number, y: number, s: number): void {
  ctx.fillStyle = COLORS.mountain;
  ctx.fillRect(x, y, s, s);
  poly(ctx, COLORS.mountainDark, [x + s * 0.05, y + s * 0.92, x + s * 0.38, y + s * 0.22, x + s * 0.7, y + s * 0.92]);
  poly(ctx, COLORS.snow, [x + s * 0.3, y + s * 0.4, x + s * 0.38, y + s * 0.22, x + s * 0.46, y + s * 0.4]);
  poly(ctx, '#6c665c', [x + s * 0.45, y + s * 0.92, x + s * 0.72, y + s * 0.42, x + s * 0.97, y + s * 0.92]);
}

/** A stretch of the border wall: dressed stone in courses. */
function drawWall(ctx: Ctx, x: number, y: number, s: number): void {
  ctx.fillStyle = COLORS.wall;
  ctx.fillRect(x, y, s, s);
  ctx.fillStyle = COLORS.wallDark;
  for (let row = 0; row < 3; row++) {
    const top = y + (s * row) / 3;
    ctx.fillRect(x, top, s, Math.max(1, s * 0.04));
    const shift = row % 2 === 0 ? 0.25 : 0.75;
    ctx.fillRect(x + s * shift, top, Math.max(1, s * 0.04), s / 3);
  }
}

/** A gate in the border wall: towers on its sides, a paved way with an open gate between them. */
function drawGate(ctx: Ctx, x: number, y: number, s: number, subtype: number): void {
  const part = subtype >> 1;
  if (part !== 0) {
    ctx.fillStyle = COLORS.wallDark;
    ctx.fillRect(x, y, s, s);
    ctx.fillStyle = COLORS.wall;
    ctx.fillRect(x + s * 0.18, y + s * 0.18, s * 0.64, s * 0.64);
    return;
  }
  ctx.fillStyle = COLORS.road;
  ctx.fillRect(x, y, s, s);
  ctx.fillStyle = COLORS.trunk;
  // The gate leaves stand open along the way through.
  if ((subtype & 1) === 0) {
    ctx.fillRect(x, y + s * 0.1, s * 0.08, s * 0.8);
    ctx.fillRect(x + s * 0.92, y + s * 0.1, s * 0.08, s * 0.8);
  } else {
    ctx.fillRect(x + s * 0.1, y, s * 0.8, s * 0.08);
    ctx.fillRect(x + s * 0.1, y + s * 0.92, s * 0.8, s * 0.08);
  }
}

function drawWater(ctx: Ctx, x: number, y: number, s: number): void {
  ctx.fillStyle = COLORS.water;
  ctx.fillRect(x, y, s, s);
  ctx.fillStyle = COLORS.waterLight;
  ctx.fillRect(x + s * 0.15, y + s * 0.3, s * 0.3, s * 0.06);
  ctx.fillRect(x + s * 0.55, y + s * 0.62, s * 0.3, s * 0.06);
}

function drawFood(ctx: Ctx, x: number, y: number, s: number): void {
  ctx.fillStyle = COLORS.food;
  ctx.fillRect(x + s * 0.12, y + s * 0.18, s * 0.76, s * 0.64);
  ctx.fillStyle = COLORS.foodDark;
  for (let i = 0; i < 4; i++) ctx.fillRect(x + s * 0.12, y + s * (0.26 + i * 0.15), s * 0.76, s * 0.05);
}

function drawTree(ctx: Ctx, cx: number, base: number, s: number, fill: string): void {
  ctx.fillStyle = COLORS.trunk;
  ctx.fillRect(cx - s * 0.03, base - s * 0.12, s * 0.06, s * 0.12);
  poly(ctx, fill, [cx - s * 0.16, base - s * 0.1, cx, base - s * 0.48, cx + s * 0.16, base - s * 0.1]);
}

function drawWood(ctx: Ctx, x: number, y: number, s: number): void {
  drawTree(ctx, x + s * 0.3, y + s * 0.62, s, COLORS.wood);
  drawTree(ctx, x + s * 0.7, y + s * 0.66, s, COLORS.wood);
  drawTree(ctx, x + s * 0.5, y + s * 0.9, s, COLORS.woodLight);
}

function drawRocks(ctx: Ctx, x: number, y: number, s: number): void {
  poly(ctx, COLORS.stone, [x + s * 0.12, y + s * 0.8, x + s * 0.22, y + s * 0.42, x + s * 0.5, y + s * 0.34, x + s * 0.62, y + s * 0.8]);
  poly(ctx, COLORS.stoneLight, [x + s * 0.45, y + s * 0.82, x + s * 0.58, y + s * 0.5, x + s * 0.8, y + s * 0.48, x + s * 0.9, y + s * 0.82]);
}

function drawGold(ctx: Ctx, x: number, y: number, s: number): void {
  drawRocks(ctx, x, y, s);
  disc(ctx, COLORS.gold, x + s * 0.34, y + s * 0.58, s * 0.07);
  disc(ctx, COLORS.gold, x + s * 0.66, y + s * 0.66, s * 0.07);
  disc(ctx, COLORS.gold, x + s * 0.5, y + s * 0.48, s * 0.05);
}

function drawCrystalMine(ctx: Ctx, x: number, y: number, s: number): void {
  disc(ctx, 'rgba(142, 91, 214, 0.25)', x + s * 0.5, y + s * 0.55, s * 0.42);
  poly(ctx, COLORS.crystal, [x + s * 0.5, y + s * 0.1, x + s * 0.66, y + s * 0.5, x + s * 0.5, y + s * 0.86, x + s * 0.34, y + s * 0.5]);
  poly(ctx, COLORS.crystalLight, [x + s * 0.5, y + s * 0.1, x + s * 0.58, y + s * 0.5, x + s * 0.5, y + s * 0.86]);
  poly(ctx, COLORS.crystal, [x + s * 0.24, y + s * 0.42, x + s * 0.34, y + s * 0.66, x + s * 0.24, y + s * 0.86, x + s * 0.14, y + s * 0.66]);
  poly(ctx, COLORS.crystal, [x + s * 0.76, y + s * 0.46, x + s * 0.86, y + s * 0.68, x + s * 0.76, y + s * 0.86, x + s * 0.66, y + s * 0.68]);
}

/** Infantry: a war tent under a red flag. */
function drawWarCamp(ctx: Ctx, x: number, y: number, s: number): void {
  poly(ctx, COLORS.monster, [x + s * 0.14, y + s * 0.84, x + s * 0.5, y + s * 0.24, x + s * 0.86, y + s * 0.84]);
  poly(ctx, '#2a1414', [x + s * 0.42, y + s * 0.84, x + s * 0.5, y + s * 0.56, x + s * 0.58, y + s * 0.84]);
  ctx.fillStyle = '#3a2a1a';
  ctx.fillRect(x + s * 0.49, y + s * 0.08, s * 0.03, s * 0.2);
  poly(ctx, COLORS.monsterFlag, [x + s * 0.52, y + s * 0.08, x + s * 0.74, y + s * 0.14, x + s * 0.52, y + s * 0.2]);
}

/** Archers: a low green tent with a bow standing by it. */
function drawArcherCamp(ctx: Ctx, x: number, y: number, s: number): void {
  poly(ctx, COLORS.archerTent, [x + s * 0.1, y + s * 0.84, x + s * 0.4, y + s * 0.36, x + s * 0.7, y + s * 0.84]);
  poly(ctx, '#232a12', [x + s * 0.34, y + s * 0.84, x + s * 0.4, y + s * 0.62, x + s * 0.46, y + s * 0.84]);
  // The bow: an arc and its string.
  ctx.beginPath();
  ctx.arc(x + s * 0.66, y + s * 0.5, s * 0.26, -Math.PI * 0.42, Math.PI * 0.42);
  ctx.lineWidth = Math.max(1.2, s * 0.06);
  ctx.strokeStyle = '#6b4a2b';
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + s * 0.66 + s * 0.26 * Math.cos(Math.PI * 0.42), y + s * 0.5 - s * 0.26 * Math.sin(Math.PI * 0.42));
  ctx.lineTo(x + s * 0.66 + s * 0.26 * Math.cos(Math.PI * 0.42), y + s * 0.5 + s * 0.26 * Math.sin(Math.PI * 0.42));
  ctx.lineWidth = Math.max(0.8, s * 0.02);
  ctx.strokeStyle = '#efe6cf';
  ctx.stroke();
  poly(ctx, COLORS.monsterFlag, [x + s * 0.4, y + s * 0.22, x + s * 0.56, y + s * 0.28, x + s * 0.4, y + s * 0.34]);
}

/** Beasts that ride or run: a den in a mound, two ears over it. */
function drawDen(ctx: Ctx, x: number, y: number, s: number): void {
  ctx.beginPath();
  ctx.moveTo(x + s * 0.1, y + s * 0.86);
  ctx.arc(x + s * 0.5, y + s * 0.86, s * 0.4, Math.PI, 0);
  ctx.closePath();
  ctx.fillStyle = COLORS.den;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x + s * 0.36, y + s * 0.86);
  ctx.arc(x + s * 0.5, y + s * 0.86, s * 0.14, Math.PI, 0);
  ctx.closePath();
  ctx.fillStyle = COLORS.denDark;
  ctx.fill();
  poly(ctx, COLORS.den, [x + s * 0.3, y + s * 0.56, x + s * 0.36, y + s * 0.3, x + s * 0.46, y + s * 0.5]);
  poly(ctx, COLORS.den, [x + s * 0.54, y + s * 0.5, x + s * 0.64, y + s * 0.3, x + s * 0.7, y + s * 0.56]);
  disc(ctx, COLORS.monsterFlag, x + s * 0.44, y + s * 0.78, s * 0.025);
  disc(ctx, COLORS.monsterFlag, x + s * 0.56, y + s * 0.78, s * 0.025);
}

/** A camp of monsters: what it looks like depends on its kind (the subtype of the tile). */
function drawMonster(ctx: Ctx, x: number, y: number, s: number, kind: number): void {
  if (kind === 1) drawArcherCamp(ctx, x, y, s);
  else if (kind === 2) drawDen(ctx, x, y, s);
  else drawWarCamp(ctx, x, y, s);
}

/** A boss's lair: a dark horned mound with burning eyes on a scorched patch, bigger than any camp. */
function drawBoss(ctx: Ctx, x: number, y: number, s: number): void {
  disc(ctx, 'rgba(58, 34, 48, 0.28)', x + s * 0.5, y + s * 0.6, s * 0.48);
  ctx.beginPath();
  ctx.moveTo(x + s * 0.06, y + s * 0.9);
  ctx.arc(x + s * 0.5, y + s * 0.9, s * 0.44, Math.PI, 0);
  ctx.closePath();
  ctx.fillStyle = COLORS.boss;
  ctx.fill();
  poly(ctx, COLORS.bossHorn, [x + s * 0.2, y + s * 0.56, x + s * 0.08, y + s * 0.14, x + s * 0.32, y + s * 0.48]);
  poly(ctx, COLORS.bossHorn, [x + s * 0.68, y + s * 0.48, x + s * 0.92, y + s * 0.14, x + s * 0.8, y + s * 0.56]);
  poly(ctx, COLORS.bossEye, [x + s * 0.3, y + s * 0.6, x + s * 0.44, y + s * 0.64, x + s * 0.32, y + s * 0.68]);
  poly(ctx, COLORS.bossEye, [x + s * 0.7, y + s * 0.6, x + s * 0.56, y + s * 0.64, x + s * 0.68, y + s * 0.68]);
  poly(ctx, '#160c12', [x + s * 0.4, y + s * 0.9, x + s * 0.44, y + s * 0.78, x + s * 0.56, y + s * 0.78, x + s * 0.6, y + s * 0.9]);
}

function drawTower(ctx: Ctx, x: number, y: number, w: number, h: number, wall: string): void {
  ctx.fillStyle = wall;
  ctx.fillRect(x, y, w, h);
  const tooth = w / 5;
  for (let i = 0; i < 3; i++) ctx.fillRect(x + i * 2 * tooth, y - tooth, tooth, tooth);
}

/** A player's castle with a banner in the given color. */
export function drawCastle(ctx: Ctx, x: number, y: number, s: number, banner: string): void {
  drawTower(ctx, x + s * 0.14, y + s * 0.42, s * 0.2, s * 0.42, COLORS.wallDark);
  drawTower(ctx, x + s * 0.66, y + s * 0.42, s * 0.2, s * 0.42, COLORS.wallDark);
  ctx.fillStyle = COLORS.wall;
  ctx.fillRect(x + s * 0.28, y + s * 0.52, s * 0.44, s * 0.32);
  poly(ctx, COLORS.roof, [x + s * 0.44, y + s * 0.84, x + s * 0.44, y + s * 0.68, x + s * 0.5, y + s * 0.62, x + s * 0.56, y + s * 0.68, x + s * 0.56, y + s * 0.84]);
  ctx.fillStyle = '#3a2a1a';
  ctx.fillRect(x + s * 0.49, y + s * 0.14, s * 0.03, s * 0.4);
  poly(ctx, banner, [x + s * 0.52, y + s * 0.14, x + s * 0.8, y + s * 0.22, x + s * 0.52, y + s * 0.3]);
}

/** A banner of an alliance (Р-087): a tall pole on a stone foot with a swallow-tailed flag. */
export function drawFlag(ctx: Ctx, x: number, y: number, s: number, color: string): void {
  ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
  ctx.fillRect(x + s * 0.3, y + s * 0.82, s * 0.4, s * 0.1);
  ctx.fillStyle = COLORS.wallDark;
  ctx.fillRect(x + s * 0.36, y + s * 0.74, s * 0.28, s * 0.12);
  ctx.fillStyle = '#3a2a1a';
  ctx.fillRect(x + s * 0.47, y + s * 0.1, s * 0.05, s * 0.66);
  poly(ctx, color, [x + s * 0.52, y + s * 0.12, x + s * 0.86, y + s * 0.12, x + s * 0.74, y + s * 0.26, x + s * 0.86, y + s * 0.4, x + s * 0.52, y + s * 0.4]);
  ctx.lineWidth = Math.max(1, s * 0.03);
  ctx.strokeStyle = COLORS.outline;
  ctx.stroke();
}

function drawStronghold(ctx: Ctx, x: number, y: number, s: number, type: number): void {
  const color = STRONGHOLD_COLORS[type] ?? STRONGHOLD_COLORS[0];
  ctx.fillStyle = 'rgba(0, 0, 0, 0.12)';
  ctx.fillRect(x + s * 0.04, y + s * 0.8, s * 0.92, s * 0.14);
  drawTower(ctx, x + s * 0.06, y + s * 0.3, s * 0.24, s * 0.56, '#77716a');
  drawTower(ctx, x + s * 0.7, y + s * 0.3, s * 0.24, s * 0.56, '#77716a');
  drawTower(ctx, x + s * 0.32, y + s * 0.2, s * 0.36, s * 0.66, '#a39d92');
  poly(ctx, '#3b2e24', [x + s * 0.43, y + s * 0.86, x + s * 0.43, y + s * 0.62, x + s * 0.5, y + s * 0.54, x + s * 0.57, y + s * 0.62, x + s * 0.57, y + s * 0.86]);
  poly(ctx, color, [x + s * 0.5, y + s * 0.0, x + s * 0.82, y + s * 0.07, x + s * 0.5, y + s * 0.14]);
  if (type === 3) {
    // The Throne wears a crown.
    poly(ctx, COLORS.gold, [x + s * 0.36, y + s * 0.4, x + s * 0.36, y + s * 0.26, x + s * 0.43, y + s * 0.33, x + s * 0.5, y + s * 0.24, x + s * 0.57, y + s * 0.33, x + s * 0.64, y + s * 0.26, x + s * 0.64, y + s * 0.4]);
  }
}

/** A small number in the bottom-right corner of a tile: the level. */
export function drawLabel(ctx: Ctx, text: string, x: number, y: number, s: number): void {
  const size = Math.round(s * 0.3);
  ctx.font = `bold ${size}px sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.lineWidth = Math.max(2, s * 0.08);
  ctx.strokeStyle = 'rgba(20, 16, 10, 0.75)';
  ctx.lineJoin = 'round';
  ctx.strokeText(text, x + s * 0.96, y + s * 0.96);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, x + s * 0.96, y + s * 0.96);
}

/** Full-detail tile for close zoom. */
export function drawTileDetail(
  ctx: Ctx,
  tile: number,
  wx: number,
  wy: number,
  zone: ZoneId,
  x: number,
  y: number,
  s: number,
  showCastles: boolean,
): void {
  const terrain = tileTerrain(tile);
  if (tileObject(tile) === OBJECT.gate) return drawGate(ctx, x, y, s, tileSubtype(tile));
  if (terrain === TERRAIN.mountain) return drawMountain(ctx, x, y, s);
  if (terrain === TERRAIN.water) return drawWater(ctx, x, y, s);
  if (terrain === TERRAIN.wall) return drawWall(ctx, x, y, s);

  ctx.fillStyle = groundAt(wx, wy).shades[hashCoords(7, wx, wy) % 3]!;
  ctx.fillRect(x, y, s, s);

  switch (tileObject(tile)) {
    case OBJECT.resource: {
      const type = tileSubtype(tile);
      if (type === 0) drawFood(ctx, x, y, s);
      else if (type === 1) drawWood(ctx, x, y, s);
      else if (type === 2) drawRocks(ctx, x, y, s);
      else drawGold(ctx, x, y, s);
      drawLabel(ctx, String(tileLevel(tile)), x, y, s);
      return;
    }
    case OBJECT.monster:
      drawMonster(ctx, x, y, s, tileSubtype(tile));
      drawLabel(ctx, String(tileLevel(tile)), x, y, s);
      return;
    case OBJECT.boss:
      drawBoss(ctx, x, y, s);
      drawLabel(ctx, String(tileLevel(tile)), x, y, s);
      return;
    case OBJECT.crystalMine:
      drawCrystalMine(ctx, x, y, s);
      drawLabel(ctx, String(tileLevel(tile)), x, y, s);
      return;
    case OBJECT.stronghold:
      drawStronghold(ctx, x, y, s, tileSubtype(tile));
      return;
    default: {
      if (!showCastles) return;
      const castle = fakeCastleAt(wx, wy, tile, zone);
      if (!castle) return;
      drawCastle(ctx, x, y, s, ALLIANCE_COLORS[castle.color]!);
      drawLabel(ctx, String(castle.level), x, y, s);
    }
  }
}

const OBJECT_DOT: Record<number, string> = {
  [OBJECT.monster]: COLORS.monsterFlag,
  [OBJECT.boss]: COLORS.boss,
  [OBJECT.crystalMine]: COLORS.crystal,
};
const RESOURCE_DOT = [COLORS.foodDark, COLORS.wood, COLORS.stone, COLORS.gold] as const;

/** Simplified tile for the middle zoom: a colored cell with a dot for the object. */
export function drawTileSimple(
  ctx: Ctx,
  tile: number,
  wx: number,
  wy: number,
  zone: ZoneId,
  x: number,
  y: number,
  s: number,
  showCastles: boolean,
): void {
  const terrain = tileTerrain(tile);
  if (tileObject(tile) === OBJECT.gate) {
    ctx.fillStyle = tileSubtype(tile) >> 1 === 0 ? COLORS.road : COLORS.wallDark;
    ctx.fillRect(x, y, s, s);
    return;
  }
  if (terrain !== TERRAIN.plain) {
    ctx.fillStyle = terrain === TERRAIN.mountain ? COLORS.mountainDark : terrain === TERRAIN.wall ? COLORS.wall : COLORS.water;
    ctx.fillRect(x, y, s, s);
    return;
  }
  ctx.fillStyle = groundAt(wx, wy).shades[0];
  ctx.fillRect(x, y, s, s);
  const object = tileObject(tile);
  let dot: string | undefined;
  if (object === OBJECT.resource) dot = RESOURCE_DOT[tileSubtype(tile)];
  else if (object === OBJECT.stronghold) dot = STRONGHOLD_COLORS[tileSubtype(tile)];
  else if (object !== OBJECT.none) dot = OBJECT_DOT[object];
  else if (showCastles) {
    const castle = fakeCastleAt(wx, wy, tile, zone);
    if (castle) {
      ctx.fillStyle = COLORS.wallDark;
      ctx.fillRect(x + s * 0.2, y + s * 0.2, s * 0.6, s * 0.6);
      ctx.fillStyle = ALLIANCE_COLORS[castle.color]!;
      ctx.fillRect(x + s * 0.35, y + s * 0.35, s * 0.3, s * 0.3);
    }
    return;
  }
  if (dot) {
    ctx.fillStyle = dot;
    const pad = object === OBJECT.stronghold || object === OBJECT.crystalMine || object === OBJECT.boss ? 0 : s * 0.25;
    ctx.fillRect(x + pad, y + pad, s - pad * 2, s - pad * 2);
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const OVERVIEW_MOUNTAIN = hexToRgb(COLORS.mountainDark);
const OVERVIEW_WATER = hexToRgb(COLORS.water);
const OVERVIEW_WALL = hexToRgb(COLORS.wall);
const OVERVIEW_GATE = hexToRgb(COLORS.road);
const OVERVIEW_TOWER = hexToRgb(COLORS.wallDark);

/** One pixel per tile for the whole-map view. */
export function overviewColor(tile: number, wx: number, wy: number): [number, number, number] {
  const terrain = tileTerrain(tile);
  if (tileObject(tile) === OBJECT.gate) return tileSubtype(tile) >> 1 === 0 ? OVERVIEW_GATE : OVERVIEW_TOWER;
  if (terrain === TERRAIN.mountain) return OVERVIEW_MOUNTAIN;
  if (terrain === TERRAIN.water) return OVERVIEW_WATER;
  if (terrain === TERRAIN.wall) return OVERVIEW_WALL;
  return groundAt(wx, wy).rgb;
}
