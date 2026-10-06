import { hashUnit } from '../rng.ts';
import { CHUNK_SIZE, MAP_SIZE, TILES_PER_CHUNK } from './constants.ts';
import { MONSTER_KINDS, OBJECT, STRONGHOLD_TYPES, TERRAIN, packTile } from './tiles.ts';
import type { StrongholdType } from './tiles.ts';
import { zoneAt } from './zones.ts';
import type { ZoneId } from './zones.ts';

/**
 * Static world generation. tileAt is a pure function of (seed, x, y):
 * the server and the client compute the same tile without storing the map.
 *
 * Tile budget (share of all 1 000 000 tiles):
 *   mountains and water ~10 %, resource nodes ~6 %, monsters ~3 % (bosses among them, about 1 in 40).
 * Castles (up to 15 %) and alliance buildings are dynamic and are not generated here.
 */

const SALT = {
  mountain: 11,
  water: 23,
  object: 37,
  resourceType: 41,
  level: 53,
  crystal: 67,
  monsterKind: 71,
  boss: 79,
} as const;

/** Noise thresholds calibrated so that mountains ≈ 6 % and water ≈ 4 % of the map. */
const MOUNTAIN_THRESHOLD = 0.747;
const WATER_THRESHOLD = 0.778;

/** Per-tile chances on plain ground, scaled so shares of the whole map hit the budget. */
const RESOURCE_CHANCE = 0.068;
const MONSTER_CHANCE = 0.034;
/** Crystal mines exist only in the heart zone and are rare: about 60 on the map. */
const CRYSTAL_MINE_CHANCE = 0.00046;

interface ResourceMix {
  /** Cumulative chances for food, wood, stone, gold. */
  cumulative: readonly [number, number, number, number];
  minLevel: number;
  maxLevel: number;
}

const RESOURCE_MIX: Record<Exclude<ZoneId, 'throne'>, ResourceMix> = {
  // Stone is what the young castle runs short of, so the Outskirts have it too (Р-103).
  outskirts: { cumulative: [0.4, 0.8, 1, 1], minLevel: 1, maxLevel: 3 },
  midlands: { cumulative: [0.3, 0.6, 0.9, 1], minLevel: 3, maxLevel: 6 },
  heart: { cumulative: [0.2, 0.4, 0.7, 1], minLevel: 6, maxLevel: 10 },
};

const MONSTER_LEVELS: Record<Exclude<ZoneId, 'throne'>, readonly [number, number]> = {
  outskirts: [1, 10],
  midlands: [8, 20],
  heart: [18, 30],
};

/**
 * Share of the monster tiles that are boss lairs instead: about 750 bosses on the map. A boss takes
 * a tile that was a monster camp, never free ground, so no castle ever stood where a lair appears.
 */
const BOSS_SHARE = 0.025;

const BOSS_LEVELS_BY_ZONE: Record<Exclude<ZoneId, 'throne'>, readonly [number, number]> = {
  outskirts: [1, 2],
  midlands: [2, 4],
  heart: [4, 5],
};

export interface Stronghold {
  x: number;
  y: number;
  type: StrongholdType;
}

/**
 * Fixed strongholds: the Throne and 4 citadels in the throne lands,
 * 8 fortresses in the heart, 16 forts in the midlands.
 */
export const STRONGHOLDS: readonly Stronghold[] = buildStrongholds();

function buildStrongholds(): Stronghold[] {
  const c = MAP_SIZE / 2;
  const list: Stronghold[] = [{ x: c, y: c, type: 'throne' }];
  for (const dx of [-40, 40]) {
    for (const dy of [-40, 40]) list.push({ x: c + dx, y: c + dy, type: 'citadel' });
  }
  for (const dx of [-130, 0, 130]) {
    for (const dy of [-130, 0, 130]) {
      if (dx !== 0 || dy !== 0) list.push({ x: c + dx, y: c + dy, type: 'fortress' });
    }
  }
  const ring = 275;
  const half = 138;
  for (const dx of [-ring, -half, 0, half, ring]) {
    for (const dy of [-ring, -half, 0, half, ring]) {
      const onRing = Math.max(Math.abs(dx), Math.abs(dy)) === ring;
      if (onRing) list.push({ x: c + dx, y: c + dy, type: 'fort' });
    }
  }
  return list;
}

const tileKey = (x: number, y: number): number => y * MAP_SIZE + x;

const STRONGHOLD_BY_KEY = new Map<number, Stronghold>();
/** Tiles around a stronghold stay empty so it is always reachable and visible. */
const CLEARED_KEYS = new Set<number>();
for (const s of STRONGHOLDS) {
  STRONGHOLD_BY_KEY.set(tileKey(s.x, s.y), s);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) CLEARED_KEYS.add(tileKey(s.x + dx, s.y + dy));
  }
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise(seed: number, x: number, y: number, cell: number, salt: number): number {
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const sx = smooth(x / cell - gx);
  const sy = smooth(y / cell - gy);
  const a = hashUnit(seed, gx, gy, salt);
  const b = hashUnit(seed, gx + 1, gy, salt);
  const c = hashUnit(seed, gx, gy + 1, salt);
  const d = hashUnit(seed, gx + 1, gy + 1, salt);
  const top = a + (b - a) * sx;
  const bottom = c + (d - c) * sx;
  return top + (bottom - top) * sy;
}

/** Two octaves: large ridges and lakes with a ragged edge. Exported for calibration. */
export function terrainNoise(seed: number, x: number, y: number, salt: number): number {
  return 0.65 * valueNoise(seed, x, y, 14, salt) + 0.35 * valueNoise(seed, x, y, 5, salt + 1);
}

function pickLevel(seed: number, x: number, y: number, min: number, max: number): number {
  return min + Math.floor(hashUnit(seed, x, y, SALT.level) * (max - min + 1));
}

/** The kind of the monster camp on the tile: it does not change the level the camp had before kinds existed. */
function pickKind(seed: number, x: number, y: number): number {
  return Math.floor(hashUnit(seed, x, y, SALT.monsterKind) * MONSTER_KINDS);
}

/** The static tile at (x, y). Coordinates must be inside the map. */
export function tileAt(seed: number, x: number, y: number): number {
  const key = tileKey(x, y);
  const stronghold = STRONGHOLD_BY_KEY.get(key);
  if (stronghold) {
    return packTile(TERRAIN.plain, OBJECT.stronghold, STRONGHOLD_TYPES.indexOf(stronghold.type), 0);
  }
  if (CLEARED_KEYS.has(key)) return packTile(TERRAIN.plain);

  if (terrainNoise(seed, x, y, SALT.mountain) > MOUNTAIN_THRESHOLD) return packTile(TERRAIN.mountain);
  if (terrainNoise(seed, x, y, SALT.water) > WATER_THRESHOLD) return packTile(TERRAIN.water);

  const zone = zoneAt(x, y);
  // Throne lands have mountains and water like the rest of the map, but nothing to gather or hunt.
  if (zone === 'throne') return packTile(TERRAIN.plain);

  if (zone === 'heart' && hashUnit(seed, x, y, SALT.crystal) < CRYSTAL_MINE_CHANCE) {
    return packTile(TERRAIN.plain, OBJECT.crystalMine, 0, pickLevel(seed, x, y, 1, 5));
  }

  const roll = hashUnit(seed, x, y, SALT.object);
  if (roll < RESOURCE_CHANCE) {
    const mix = RESOURCE_MIX[zone];
    const typeRoll = hashUnit(seed, x, y, SALT.resourceType);
    let type = 0;
    while (type < 3 && typeRoll >= mix.cumulative[type]!) type++;
    return packTile(TERRAIN.plain, OBJECT.resource, type, pickLevel(seed, x, y, mix.minLevel, mix.maxLevel));
  }
  if (roll < RESOURCE_CHANCE + MONSTER_CHANCE) {
    if (hashUnit(seed, x, y, SALT.boss) < BOSS_SHARE) {
      const [min, max] = BOSS_LEVELS_BY_ZONE[zone];
      return packTile(TERRAIN.plain, OBJECT.boss, 0, pickLevel(seed, x, y, min, max));
    }
    const [min, max] = MONSTER_LEVELS[zone];
    return packTile(TERRAIN.plain, OBJECT.monster, pickKind(seed, x, y), pickLevel(seed, x, y, min, max));
  }
  return packTile(TERRAIN.plain);
}

/** All 625 tiles of chunk (cx, cy), row by row. */
export function generateChunk(seed: number, cx: number, cy: number): Uint16Array {
  const tiles = new Uint16Array(TILES_PER_CHUNK);
  const x0 = cx * CHUNK_SIZE;
  const y0 = cy * CHUNK_SIZE;
  let i = 0;
  for (let y = 0; y < CHUNK_SIZE; y++) {
    for (let x = 0; x < CHUNK_SIZE; x++) tiles[i++] = tileAt(seed, x0 + x, y0 + y);
  }
  return tiles;
}

/** Chunk as bytes for the wire: little-endian Uint16, 1250 bytes. */
export function chunkToBytes(chunk: Uint16Array): Uint8Array {
  const bytes = new Uint8Array(chunk.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < chunk.length; i++) view.setUint16(i * 2, chunk[i]!, true);
  return bytes;
}

export function chunkFromBytes(bytes: Uint8Array): Uint16Array {
  if (bytes.length !== TILES_PER_CHUNK * 2) {
    throw new Error(`chunk must be ${TILES_PER_CHUNK * 2} bytes, got ${bytes.length}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunk = new Uint16Array(TILES_PER_CHUNK);
  for (let i = 0; i < chunk.length; i++) chunk[i] = view.getUint16(i * 2, true);
  return chunk;
}
