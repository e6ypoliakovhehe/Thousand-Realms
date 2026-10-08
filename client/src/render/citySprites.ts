import type { BuildingId } from '../../../shared/src/balance/types.ts';
import { COLORS, GRASS, drawCastle } from './sprites.ts';

/**
 * Art of the castle seen from inside: the same flat vector shapes as on the world map.
 * Every drawing fits a square whose top-left corner is (x, y) and whose side is s.
 */

type Ctx = CanvasRenderingContext2D;

const C = {
  ...COLORS,
  roofRed: '#a8483a',
  roofBlue: '#4a6fa5',
  roofGreen: '#4f7d4a',
  roofGold: '#c79a2e',
  plank: '#b08355',
  plankDark: '#80593a',
  cloth: '#efe9da',
  clothShade: '#d6cdb8',
  earth: '#9b7a52',
  earthDark: '#7d5f3e',
  straw: '#e0bc55',
  door: '#3b2e24',
  shadow: 'rgba(30, 24, 12, 0.22)',
  sand: '#d6c79c',
  sandDark: '#c4b487',
  red: '#c0392b',
  blue: '#3f6fb5',
  white: '#f6f3ea',
} as const;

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

function rect(ctx: Ctx, fill: string, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
}

function line(ctx: Ctx, color: string, width: number, points: number[]): void {
  ctx.beginPath();
  ctx.moveTo(points[0]!, points[1]!);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i]!, points[i + 1]!);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
}

function shadow(ctx: Ctx, x: number, y: number, s: number): void {
  ctx.beginPath();
  ctx.ellipse(x + s * 0.5, y + s * 0.88, s * 0.42, s * 0.09, 0, 0, Math.PI * 2);
  ctx.fillStyle = C.shadow;
  ctx.fill();
}

/** A house: walls, a gabled roof with eaves, a door. All sizes are shares of s. */
function house(ctx: Ctx, x: number, y: number, s: number, o: { left: number; top: number; w: number; h: number; wall: string; roof: string; door?: boolean }): void {
  const left = x + s * o.left;
  const top = y + s * o.top;
  const w = s * o.w;
  const h = s * o.h;
  rect(ctx, o.wall, left, top, w, h);
  poly(ctx, o.roof, [left - s * 0.05, top + s * 0.02, left + w / 2, top - s * 0.24, left + w + s * 0.05, top + s * 0.02]);
  if (o.door !== false) rect(ctx, C.door, left + w / 2 - s * 0.06, top + h - s * 0.2, s * 0.12, s * 0.2);
}

function flag(ctx: Ctx, color: string, x: number, top: number, bottom: number, s: number): void {
  rect(ctx, C.door, x - s * 0.012, top, s * 0.024, bottom - top);
  poly(ctx, color, [x + s * 0.012, top, x + s * 0.2, top + s * 0.06, x + s * 0.012, top + s * 0.12]);
}

function tower(ctx: Ctx, x: number, y: number, w: number, h: number, wall: string): void {
  rect(ctx, wall, x, y, w, h);
  const tooth = w / 5;
  for (let i = 0; i < 3; i++) rect(ctx, wall, x + i * 2 * tooth, y - tooth, tooth, tooth);
}

function drawFarm(ctx: Ctx, x: number, y: number, s: number): void {
  rect(ctx, C.earth, x + s * 0.06, y + s * 0.44, s * 0.88, s * 0.46);
  for (let i = 0; i < 4; i++) rect(ctx, C.straw, x + s * 0.1, y + s * (0.49 + i * 0.105), s * 0.8, s * 0.055);
  house(ctx, x, y, s, { left: 0.1, top: 0.24, w: 0.36, h: 0.26, wall: C.plank, roof: C.roofRed });
  // A sheaf beside the barn.
  poly(ctx, C.straw, [x + s * 0.62, y + s * 0.46, x + s * 0.7, y + s * 0.2, x + s * 0.78, y + s * 0.46]);
  rect(ctx, C.foodDark, x + s * 0.64, y + s * 0.36, s * 0.12, s * 0.03);
}

function drawSawmill(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  house(ctx, x, y, s, { left: 0.1, top: 0.38, w: 0.46, h: 0.44, wall: C.plank, roof: C.roofGreen });
  // The saw.
  disc(ctx, C.stoneLight, x + s * 0.74, y + s * 0.44, s * 0.15);
  disc(ctx, C.stone, x + s * 0.74, y + s * 0.44, s * 0.05);
  // Logs.
  for (const [dx, dy] of [
    [0.64, 0.8],
    [0.78, 0.8],
    [0.71, 0.69],
  ] as const) {
    disc(ctx, C.trunk, x + s * dx, y + s * dy, s * 0.075);
    disc(ctx, C.plank, x + s * dx, y + s * dy, s * 0.04);
  }
}

function drawQuarry(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  poly(ctx, C.mountainDark, [x + s * 0.06, y + s * 0.86, x + s * 0.18, y + s * 0.36, x + s * 0.5, y + s * 0.18, x + s * 0.72, y + s * 0.86]);
  poly(ctx, C.stone, [x + s * 0.1, y + s * 0.86, x + s * 0.22, y + s * 0.46, x + s * 0.48, y + s * 0.34, x + s * 0.62, y + s * 0.86]);
  poly(ctx, C.stoneLight, [x + s * 0.46, y + s * 0.88, x + s * 0.58, y + s * 0.54, x + s * 0.82, y + s * 0.5, x + s * 0.94, y + s * 0.88]);
  // A pickaxe.
  line(ctx, C.trunk, s * 0.04, [x + s * 0.7, y + s * 0.4, x + s * 0.88, y + s * 0.16]);
  line(ctx, C.mountainDark, s * 0.045, [x + s * 0.76, y + s * 0.14, x + s * 0.88, y + s * 0.16, x + s * 0.93, y + s * 0.27]);
}

function drawGoldMine(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  poly(ctx, C.mountain, [x + s * 0.06, y + s * 0.86, x + s * 0.32, y + s * 0.2, x + s * 0.62, y + s * 0.14, x + s * 0.94, y + s * 0.86]);
  // The mouth of the mine in a timber frame.
  rect(ctx, C.plankDark, x + s * 0.3, y + s * 0.44, s * 0.4, s * 0.42);
  rect(ctx, '#1c1712', x + s * 0.35, y + s * 0.5, s * 0.3, s * 0.36);
  rect(ctx, C.plank, x + s * 0.27, y + s * 0.4, s * 0.46, s * 0.07);
  disc(ctx, C.gold, x + s * 0.2, y + s * 0.8, s * 0.07);
  disc(ctx, C.gold, x + s * 0.8, y + s * 0.78, s * 0.08);
  disc(ctx, '#ffe17a', x + s * 0.5, y + s * 0.8, s * 0.06);
}

function drawWarehouse(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  house(ctx, x, y, s, { left: 0.1, top: 0.4, w: 0.8, h: 0.44, wall: C.plankDark, roof: C.roof, door: false });
  rect(ctx, C.door, x + s * 0.38, y + s * 0.56, s * 0.24, s * 0.28);
  line(ctx, C.plank, s * 0.02, [x + s * 0.5, y + s * 0.56, x + s * 0.5, y + s * 0.84]);
  // Crates at the door.
  rect(ctx, C.plank, x + s * 0.14, y + s * 0.68, s * 0.16, s * 0.16);
  rect(ctx, C.straw, x + s * 0.7, y + s * 0.7, s * 0.14, s * 0.14);
}

function drawGate(ctx: Ctx, x: number, y: number, s: number): void {
  tower(ctx, x + s * 0.04, y + s * 0.3, s * 0.26, s * 0.6, C.wallDark);
  tower(ctx, x + s * 0.7, y + s * 0.3, s * 0.26, s * 0.6, C.wallDark);
  rect(ctx, C.wall, x + s * 0.3, y + s * 0.42, s * 0.4, s * 0.48);
  poly(ctx, C.door, [x + s * 0.38, y + s * 0.9, x + s * 0.38, y + s * 0.64, x + s * 0.5, y + s * 0.54, x + s * 0.62, y + s * 0.64, x + s * 0.62, y + s * 0.9]);
}

function drawBarracks(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  house(ctx, x, y, s, { left: 0.12, top: 0.4, w: 0.76, h: 0.44, wall: C.wall, roof: C.roofRed });
  // A shield over the door.
  disc(ctx, C.red, x + s * 0.5, y + s * 0.5, s * 0.1);
  disc(ctx, C.gold, x + s * 0.5, y + s * 0.5, s * 0.04);
  // Spears by the wall.
  line(ctx, C.trunk, s * 0.025, [x + s * 0.2, y + s * 0.84, x + s * 0.2, y + s * 0.5]);
  line(ctx, C.trunk, s * 0.025, [x + s * 0.8, y + s * 0.84, x + s * 0.8, y + s * 0.5]);
}

function drawRange(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  line(ctx, C.trunk, s * 0.05, [x + s * 0.3, y + s * 0.88, x + s * 0.44, y + s * 0.5]);
  line(ctx, C.trunk, s * 0.05, [x + s * 0.7, y + s * 0.88, x + s * 0.56, y + s * 0.5]);
  disc(ctx, C.white, x + s * 0.5, y + s * 0.46, s * 0.32);
  disc(ctx, C.red, x + s * 0.5, y + s * 0.46, s * 0.24);
  disc(ctx, C.white, x + s * 0.5, y + s * 0.46, s * 0.15);
  disc(ctx, C.red, x + s * 0.5, y + s * 0.46, s * 0.07);
  // An arrow in the target.
  line(ctx, C.door, s * 0.025, [x + s * 0.54, y + s * 0.42, x + s * 0.84, y + s * 0.18]);
  poly(ctx, C.woodLight, [x + s * 0.8, y + s * 0.14, x + s * 0.9, y + s * 0.12, x + s * 0.87, y + s * 0.22]);
}

function drawStable(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  house(ctx, x, y, s, { left: 0.1, top: 0.4, w: 0.6, h: 0.44, wall: C.plank, roof: C.roof, door: false });
  // Two stalls.
  rect(ctx, C.door, x + s * 0.17, y + s * 0.56, s * 0.19, s * 0.28);
  rect(ctx, C.door, x + s * 0.44, y + s * 0.56, s * 0.19, s * 0.28);
  // A horseshoe on the gable.
  ctx.beginPath();
  ctx.arc(x + s * 0.4, y + s * 0.37, s * 0.06, Math.PI * 0.85, Math.PI * 0.15, false);
  ctx.strokeStyle = C.gold;
  ctx.lineWidth = s * 0.03;
  ctx.lineCap = 'round';
  ctx.stroke();
  // A paddock fence.
  line(ctx, C.plankDark, s * 0.03, [x + s * 0.72, y + s * 0.7, x + s * 0.94, y + s * 0.7]);
  line(ctx, C.plankDark, s * 0.03, [x + s * 0.72, y + s * 0.8, x + s * 0.94, y + s * 0.8]);
  for (const dx of [0.76, 0.9]) line(ctx, C.plankDark, s * 0.035, [x + s * dx, y + s * 0.62, x + s * dx, y + s * 0.86]);
}

function drawSiegeWorkshop(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  // A catapult: wheels, a frame, a throwing arm.
  rect(ctx, C.plankDark, x + s * 0.14, y + s * 0.68, s * 0.72, s * 0.08);
  poly(ctx, C.plank, [x + s * 0.36, y + s * 0.7, x + s * 0.5, y + s * 0.36, x + s * 0.64, y + s * 0.7, x + s * 0.57, y + s * 0.7, x + s * 0.5, y + s * 0.5, x + s * 0.43, y + s * 0.7]);
  line(ctx, C.trunk, s * 0.05, [x + s * 0.22, y + s * 0.26, x + s * 0.74, y + s * 0.6]);
  disc(ctx, C.stone, x + s * 0.2, y + s * 0.22, s * 0.09);
  for (const dx of [0.26, 0.74]) {
    disc(ctx, C.door, x + s * dx, y + s * 0.8, s * 0.09);
    disc(ctx, C.plank, x + s * dx, y + s * 0.8, s * 0.04);
  }
}

function drawHospital(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  poly(ctx, C.cloth, [x + s * 0.08, y + s * 0.86, x + s * 0.5, y + s * 0.2, x + s * 0.92, y + s * 0.86]);
  poly(ctx, C.clothShade, [x + s * 0.5, y + s * 0.2, x + s * 0.92, y + s * 0.86, x + s * 0.62, y + s * 0.86]);
  poly(ctx, C.door, [x + s * 0.4, y + s * 0.86, x + s * 0.5, y + s * 0.62, x + s * 0.6, y + s * 0.86]);
  rect(ctx, C.red, x + s * 0.455, y + s * 0.36, s * 0.09, s * 0.22);
  rect(ctx, C.red, x + s * 0.39, y + s * 0.425, s * 0.22, s * 0.09);
}

function drawWatchtower(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  rect(ctx, C.wallDark, x + s * 0.36, y + s * 0.4, s * 0.28, s * 0.48);
  tower(ctx, x + s * 0.28, y + s * 0.3, s * 0.44, s * 0.14, C.wall);
  rect(ctx, C.door, x + s * 0.45, y + s * 0.52, s * 0.1, s * 0.12);
  flag(ctx, C.red, x + s * 0.5, y + s * 0.04, y + s * 0.24, s);
}

function drawAcademy(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  rect(ctx, C.white, x + s * 0.12, y + s * 0.44, s * 0.76, s * 0.4);
  poly(ctx, C.roofBlue, [x + s * 0.06, y + s * 0.46, x + s * 0.5, y + s * 0.18, x + s * 0.94, y + s * 0.46]);
  for (const dx of [0.2, 0.36, 0.58, 0.74]) rect(ctx, C.clothShade, x + s * dx, y + s * 0.5, s * 0.06, s * 0.34);
  rect(ctx, C.door, x + s * 0.45, y + s * 0.62, s * 0.1, s * 0.22);
  disc(ctx, C.gold, x + s * 0.5, y + s * 0.35, s * 0.05);
}

function drawHeroHall(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  house(ctx, x, y, s, { left: 0.14, top: 0.42, w: 0.72, h: 0.42, wall: C.wall, roof: C.roofGold });
  // A crown on the gable.
  poly(ctx, '#ffe17a', [x + s * 0.4, y + s * 0.38, x + s * 0.4, y + s * 0.26, x + s * 0.45, y + s * 0.32, x + s * 0.5, y + s * 0.24, x + s * 0.55, y + s * 0.32, x + s * 0.6, y + s * 0.26, x + s * 0.6, y + s * 0.38]);
  // Banners by the door.
  rect(ctx, C.red, x + s * 0.2, y + s * 0.5, s * 0.1, s * 0.24);
  rect(ctx, C.red, x + s * 0.7, y + s * 0.5, s * 0.1, s * 0.24);
}

function drawEmbassy(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  house(ctx, x, y, s, { left: 0.2, top: 0.46, w: 0.6, h: 0.38, wall: C.cloth, roof: C.roofBlue });
  flag(ctx, C.red, x + s * 0.2, y + s * 0.1, y + s * 0.48, s);
  flag(ctx, C.blue, x + s * 0.66, y + s * 0.1, y + s * 0.48, s);
}

/** Two stalls under striped awnings, sacks and a crate between them. */
function stall(ctx: Ctx, x: number, y: number, s: number, left: number, cloth: string): void {
  const l = x + s * left;
  rect(ctx, C.plankDark, l, y + s * 0.6, s * 0.36, s * 0.22);
  rect(ctx, C.plank, l - s * 0.02, y + s * 0.58, s * 0.4, s * 0.05);
  for (let i = 0; i < 4; i++) poly(ctx, i % 2 === 0 ? cloth : C.white, [l - s * 0.04 + i * s * 0.11, y + s * 0.5, l + s * 0.07 + i * s * 0.11, y + s * 0.5, l + s * 0.07 + i * s * 0.11, y + s * 0.36, l + s * 0.02 + i * s * 0.11, y + s * 0.36]);
  line(ctx, C.door, s * 0.02, [l, y + s * 0.5, l, y + s * 0.82]);
  line(ctx, C.door, s * 0.02, [l + s * 0.36, y + s * 0.5, l + s * 0.36, y + s * 0.82]);
}

function drawMarket(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  stall(ctx, x, y - s * 0.1, s, 0.1, C.red);
  stall(ctx, x, y + s * 0.02, s, 0.54, C.blue);
  disc(ctx, C.straw, x + s * 0.2, y + s * 0.86, s * 0.07);
  disc(ctx, C.clothShade, x + s * 0.34, y + s * 0.84, s * 0.06);
  rect(ctx, C.plank, x + s * 0.44, y + s * 0.72, s * 0.12, s * 0.12);
}

/** Two tents and a campfire, a pennant on a pole: scouts sleep light. */
function drawScoutCamp(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  poly(ctx, C.roofGreen, [x + s * 0.06, y + s * 0.78, x + s * 0.28, y + s * 0.4, x + s * 0.5, y + s * 0.78]);
  poly(ctx, C.door, [x + s * 0.22, y + s * 0.78, x + s * 0.28, y + s * 0.6, x + s * 0.34, y + s * 0.78]);
  poly(ctx, C.clothShade, [x + s * 0.46, y + s * 0.84, x + s * 0.68, y + s * 0.46, x + s * 0.9, y + s * 0.84]);
  poly(ctx, C.door, [x + s * 0.62, y + s * 0.84, x + s * 0.68, y + s * 0.66, x + s * 0.74, y + s * 0.84]);
  disc(ctx, C.plankDark, x + s * 0.44, y + s * 0.9, s * 0.06);
  poly(ctx, C.straw, [x + s * 0.4, y + s * 0.9, x + s * 0.44, y + s * 0.78, x + s * 0.48, y + s * 0.9]);
  flag(ctx, C.roofGreen, x + s * 0.8, y + s * 0.08, y + s * 0.46, s);
}

/** The builder's hut: a small plank house, a ladder against it, a heap of boards and a hammer's handle. */
function drawBuilderHut(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  house(ctx, x, y, s, { left: 0.16, top: 0.42, w: 0.44, h: 0.4, wall: C.plank, roof: C.earthDark });
  line(ctx, C.plankDark, s * 0.03, [x + s * 0.64, y + s * 0.84, x + s * 0.54, y + s * 0.3]);
  line(ctx, C.plankDark, s * 0.03, [x + s * 0.74, y + s * 0.84, x + s * 0.64, y + s * 0.3]);
  for (let i = 1; i < 5; i++) line(ctx, C.plankDark, s * 0.02, [x + s * (0.64 - i * 0.02), y + s * (0.84 - i * 0.11), x + s * (0.74 - i * 0.02), y + s * (0.84 - i * 0.11)]);
  rect(ctx, C.plank, x + s * 0.7, y + s * 0.78, s * 0.2, s * 0.04);
  rect(ctx, C.plankDark, x + s * 0.72, y + s * 0.74, s * 0.18, s * 0.04);
}

/** A narrow house with a dark awning, a lantern by the door and chests outside. */
function drawSecretShop(ctx: Ctx, x: number, y: number, s: number): void {
  shadow(ctx, x, y, s);
  house(ctx, x, y, s, { left: 0.2, top: 0.3, w: 0.6, h: 0.5, wall: C.plankDark, roof: C.roofBlue, door: true });
  poly(ctx, C.door, [x + s * 0.16, y + s * 0.56, x + s * 0.84, y + s * 0.56, x + s * 0.78, y + s * 0.64, x + s * 0.22, y + s * 0.64]);
  disc(ctx, C.straw, x + s * 0.3, y + s * 0.7, s * 0.04);
  rect(ctx, C.plank, x + s * 0.6, y + s * 0.74, s * 0.16, s * 0.1);
  rect(ctx, C.roofGold, x + s * 0.6, y + s * 0.77, s * 0.16, s * 0.02);
}

const DRAW: Record<Exclude<BuildingId, 'castle'>, (ctx: Ctx, x: number, y: number, s: number) => void> = {
  farm: drawFarm,
  sawmill: drawSawmill,
  quarry: drawQuarry,
  goldMine: drawGoldMine,
  warehouse: drawWarehouse,
  wall: drawGate,
  barracks: drawBarracks,
  range: drawRange,
  stable: drawStable,
  siegeWorkshop: drawSiegeWorkshop,
  hospital: drawHospital,
  watchtower: drawWatchtower,
  academy: drawAcademy,
  heroHall: drawHeroHall,
  embassy: drawEmbassy,
  market: drawMarket,
  scoutCamp: drawScoutCamp,
  builderHut: drawBuilderHut,
  secretShop: drawSecretShop,
};

/** A building that stands. */
export function drawBuilding(ctx: Ctx, id: BuildingId, x: number, y: number, s: number): void {
  if (id === 'castle') {
    shadow(ctx, x, y, s);
    drawCastle(ctx, x, y - s * 0.04, s, C.gold);
    return;
  }
  // A building this page does not know (the server is newer): a plain house.
  (DRAW[id] ?? drawWarehouse)(ctx, x, y, s);
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The building as a pale shape: what the place is kept for. */
function ghost(ctx: Ctx, id: BuildingId, x: number, y: number, s: number, alpha: number): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  drawBuilding(ctx, id, x + s * 0.12, y + s * 0.14, s * 0.76);
  ctx.restore();
}

/** A place reserved for a building that is not built yet: a cleared patch with corner stakes. */
export function drawSite(ctx: Ctx, id: BuildingId, x: number, y: number, s: number): void {
  roundRect(ctx, x + s * 0.08, y + s * 0.14, s * 0.84, s * 0.76, s * 0.1);
  ctx.fillStyle = C.sandDark;
  ctx.fill();
  // The outline is stroked before the pale building is drawn: its shapes start paths of their own.
  ctx.setLineDash([s * 0.08, s * 0.06]);
  ctx.strokeStyle = C.earthDark;
  ctx.lineWidth = Math.max(1, s * 0.025);
  ctx.stroke();
  ctx.setLineDash([]);
  ghost(ctx, id, x, y, s, 0.45);
  for (const [dx, dy] of [
    [0.14, 0.2],
    [0.86, 0.2],
    [0.14, 0.84],
    [0.86, 0.84],
  ] as const) rect(ctx, C.plankDark, x + s * dx - s * 0.02, y + s * dy - s * 0.07, s * 0.04, s * 0.1);
}

/** A place whose building the castle has not opened yet: only a faint mark on the ground. */
export function drawLockedSite(ctx: Ctx, id: BuildingId, x: number, y: number, s: number): void {
  roundRect(ctx, x + s * 0.08, y + s * 0.14, s * 0.84, s * 0.76, s * 0.1);
  ctx.fillStyle = 'rgba(90, 74, 44, 0.2)';
  ctx.fill();
  ghost(ctx, id, x, y, s, 0.22);
}

/** An empty plot of the yard: tilled earth waiting for a building. */
export function drawEmptyPlot(ctx: Ctx, x: number, y: number, s: number): void {
  roundRect(ctx, x + s * 0.06, y + s * 0.12, s * 0.88, s * 0.8, s * 0.1);
  ctx.fillStyle = C.earth;
  ctx.fill();
  for (let i = 0; i < 4; i++) rect(ctx, C.earthDark, x + s * 0.14, y + s * (0.26 + i * 0.16), s * 0.72, s * 0.035);
}

/** A plot the castle level has not opened yet: grass with a fence line around it. */
export function drawLockedPlot(ctx: Ctx, x: number, y: number, s: number): void {
  roundRect(ctx, x + s * 0.06, y + s * 0.12, s * 0.88, s * 0.8, s * 0.1);
  ctx.fillStyle = 'rgba(40, 70, 30, 0.28)';
  ctx.fill();
  ctx.setLineDash([s * 0.07, s * 0.07]);
  ctx.strokeStyle = 'rgba(40, 32, 20, 0.45)';
  ctx.lineWidth = Math.max(1, s * 0.025);
  ctx.stroke();
  ctx.setLineDash([]);
}

export interface GroundOptions {
  /** Picture size in units and the size of a unit in pixels. */
  width: number;
  height: number;
  unit: number;
  wall: { left: number; top: number; right: number; bottom: number };
  /** Where the gate stands on the south wall, and how wide it is. */
  gateX: number;
  gateWidth: number;
  /** Where the road from the gate ends, in units from the top. */
  roadBottom: number;
  /** Level of the wall: 0 draws a palisade of stakes instead of stone. */
  wallLevel: number;
}

/** The ground: grass outside, the paved inner city, the wall around it, the road through the gate. */
export function drawGround(ctx: Ctx, o: GroundOptions): void {
  const u = o.unit;
  const [grass, grassDark, grassLight] = GRASS.outskirts;
  rect(ctx, grass, 0, 0, o.width * u, o.height * u);
  // Tufts, always the same: a deterministic scatter.
  for (let i = 0; i < 90; i++) {
    const gx = ((i * 37) % 100) / 100;
    const gy = ((i * 61 + 13) % 100) / 100;
    rect(ctx, i % 2 ? grassDark : grassLight, gx * o.width * u, gy * o.height * u, u * 1.6, u * 0.5);
  }
  const { left, top, right, bottom } = o.wall;
  // The inner city.
  rect(ctx, C.sand, left * u, top * u, (right - left) * u, (bottom - top) * u);
  for (let i = 0; i < 40; i++) {
    const gx = left + (((i * 53) % 97) / 97) * (right - left - 2);
    const gy = top + (((i * 29 + 7) % 89) / 89) * (bottom - top - 1);
    rect(ctx, C.sandDark, gx * u, gy * u, u * 1.4, u * 0.4);
  }
  // The road: from the gate down through the yard.
  rect(ctx, C.sand, (o.gateX - o.gateWidth * 0.22) * u, bottom * u, o.gateWidth * 0.44 * u, Math.max(0, o.roadBottom - bottom) * u);

  const stone = o.wallLevel > 0;
  const thick = (stone ? 1.5 : 0.8) * u;
  const color = stone ? C.wall : C.plankDark;
  const dark = stone ? C.wallDark : C.trunk;
  const gateLeft = (o.gateX - o.gateWidth / 2) * u;
  const gateRight = (o.gateX + o.gateWidth / 2) * u;
  rect(ctx, color, left * u - thick / 2, top * u - thick / 2, (right - left) * u + thick, thick);
  rect(ctx, color, left * u - thick / 2, top * u - thick / 2, thick, (bottom - top) * u + thick);
  rect(ctx, color, right * u - thick / 2, top * u - thick / 2, thick, (bottom - top) * u + thick);
  rect(ctx, color, left * u - thick / 2, bottom * u - thick / 2, gateLeft - left * u + thick / 2, thick);
  rect(ctx, color, gateRight, bottom * u - thick / 2, right * u - gateRight + thick / 2, thick);
  // Teeth of stone, or the tops of stakes.
  const step = stone ? 2.4 : 1.6;
  for (let gx = left; gx <= right; gx += step) {
    rect(ctx, dark, gx * u - u * 0.3, top * u - thick / 2, u * 0.6, thick * 0.45);
    if (gx * u < gateLeft - u || gx * u > gateRight + u) rect(ctx, dark, gx * u - u * 0.3, bottom * u - thick / 2, u * 0.6, thick * 0.45);
  }
  for (let gy = top; gy <= bottom; gy += step) {
    rect(ctx, dark, left * u - thick / 2, gy * u - u * 0.3, thick * 0.45, u * 0.6);
    rect(ctx, dark, right * u + thick * 0.05, gy * u - u * 0.3, thick * 0.45, u * 0.6);
  }
  if (stone) {
    // Corner towers.
    const t = 3.4 * u;
    for (const [cx, cy] of [
      [left, top],
      [right, top],
      [left, bottom],
      [right, bottom],
    ] as const) {
      rect(ctx, C.wallDark, cx * u - t / 2, cy * u - t / 2, t, t);
      rect(ctx, C.wall, cx * u - t * 0.3, cy * u - t * 0.3, t * 0.6, t * 0.6);
    }
  }
}

/** The gate before the wall is built: an opening in the palisade with two posts. */
export function drawOpenGate(ctx: Ctx, x: number, y: number, s: number): void {
  rect(ctx, C.plankDark, x + s * 0.14, y + s * 0.34, s * 0.1, s * 0.52);
  rect(ctx, C.plankDark, x + s * 0.76, y + s * 0.34, s * 0.1, s * 0.52);
  rect(ctx, C.plank, x + s * 0.1, y + s * 0.3, s * 0.8, s * 0.08);
}

/** What lies around the castle: the part of the world the screen shows, in units of the picture. */
export interface SurroundingsOptions {
  /** The units the screen shows; the picture itself is the rectangle 0…width × 0…height. */
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  unit: number;
  /** The road leaves the yard here and goes on to the edge of the screen. */
  roadX: number;
  roadWidth: number;
}

/** A number in 0…1 that is always the same for a cell: the trees grow in the same places every time. */
function cellNoise(x: number, y: number, salt: number): number {
  let h = (x * 374761393 + y * 668265263 + salt * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const TREE_CELL = 5;

/**
 * The land around the castle: grass, a forest that thickens away from the wall, and the
 * road from the yard to the edge of the world. Drawn under the picture, wherever the screen looks.
 */
export function drawSurroundings(ctx: Ctx, o: SurroundingsOptions): void {
  const u = o.unit;
  const [grass, grassDark, grassLight] = GRASS.outskirts;
  rect(ctx, grass, o.left * u, o.top * u, (o.right - o.left) * u, (o.bottom - o.top) * u);
  // The road goes down from the yard as far as the eye reaches.
  const roadLeft = o.roadX - o.roadWidth / 2;
  if (o.bottom > o.height) rect(ctx, C.sand, roadLeft * u, (o.height - 1) * u, o.roadWidth * u, (o.bottom - o.height + 1) * u);
  const fromX = Math.floor(o.left / TREE_CELL) - 1;
  const toX = Math.ceil(o.right / TREE_CELL) + 1;
  const fromY = Math.floor(o.top / TREE_CELL) - 1;
  const toY = Math.ceil(o.bottom / TREE_CELL) + 1;
  const trees: [number, number, number, number][] = [];
  for (let cy = fromY; cy <= toY; cy++) {
    for (let cx = fromX; cx <= toX; cx++) {
      const x = (cx + 0.5) * TREE_CELL + (cellNoise(cx, cy, 1) - 0.5) * TREE_CELL * 0.8;
      const y = (cy + 0.5) * TREE_CELL + (cellNoise(cx, cy, 2) - 0.5) * TREE_CELL * 0.8;
      // How far the cell is from the picture: right at the wall there is grass, further on a forest.
      const out = Math.max(-x, x - o.width, -y, y - o.height);
      if (out < 1.5) continue;
      if (y > o.height && Math.abs(x - o.roadX) < o.roadWidth / 2 + 3) continue;
      const tuft = cellNoise(cx, cy, 3);
      if (tuft < 0.5) rect(ctx, tuft < 0.25 ? grassDark : grassLight, (x - 0.8) * u, (y + 1.6) * u, u * 1.6, u * 0.5);
      const chance = Math.min(0.85, (out - 1.5) / 9);
      if (cellNoise(cx, cy, 5) < chance) trees.push([x, y, 1.6 + cellNoise(cx, cy, 6) * 1.2, cellNoise(cx, cy, 7)]);
    }
  }
  // Trees further down the screen stand in front of the ones above them.
  trees.sort((a, b) => a[1] - b[1]);
  for (const [x, y, r, shade] of trees) {
    ctx.beginPath();
    ctx.ellipse(x * u, (y + r * 0.75) * u, r * 0.9 * u, r * 0.35 * u, 0, 0, Math.PI * 2);
    ctx.fillStyle = C.shadow;
    ctx.fill();
    disc(ctx, shade < 0.5 ? C.wood : '#3a8a45', x * u, y * u, r * u);
    disc(ctx, C.woodLight, (x - r * 0.25) * u, (y - r * 0.25) * u, r * 0.55 * u);
  }
}
