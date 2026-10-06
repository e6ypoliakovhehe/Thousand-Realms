import type { Balance, ResourceBag } from './balance/types.ts';
import type { AllianceRank } from './alliance.ts';
import { canManage } from './alliance.ts';
import { CHUNKS_PER_SIDE, CHUNK_SIZE, MAP_SIZE } from './map/constants.ts';
import { isBuildable } from './map/tiles.ts';
import { zoneAt } from './map/zones.ts';

/**
 * The land of alliances (Р-087). Leaders and officers put up banners on the map; a banner that is
 * built paints the square around it. Where squares of two alliances overlap, the tile belongs to
 * the banner that was built first. Marches over their own land are faster.
 *
 * Pure rules: the server and the map on the client paint the land with the same code.
 */

export interface Flag {
  id: number;
  allianceId: number;
  x: number;
  y: number;
  /** When the banner is built and starts to paint the land. */
  readyAt: number;
  /** A fort the alliance holds paints the land like a banner, with its own radius (Р-088). */
  radius?: number;
  /** Not a banner but a held fort: it does not count against the limit of banners. */
  fort?: true;
}

export type FlagBlock =
  | 'no_alliance'
  | 'not_allowed'
  | 'bad_tile'
  | 'occupied'
  | 'foreign_land'
  | 'too_far'
  | 'too_many'
  | 'not_enough_resources';

/** How many banners an alliance of this many members may have. */
export function flagLimit(balance: Balance, members: number): number {
  return balance.territory.flagsBase + Math.floor(Math.max(members, 0) / balance.territory.membersPerFlag);
}

/** Does the banner paint the land at `now`? */
export function flagReady(flag: Pick<Flag, 'readyAt'>, now: number): boolean {
  return now >= flag.readyAt;
}

/** How far the square of a banner (or of a held fort) reaches to each side of it. */
export function flagRadius(balance: Balance, flag: Pick<Flag, 'radius'>): number {
  return flag.radius ?? balance.territory.flagRadius;
}

/** Does the banner's square cover the tile? */
export function flagCovers(balance: Balance, flag: Pick<Flag, 'x' | 'y' | 'radius'>, x: number, y: number): boolean {
  const r = flagRadius(balance, flag);
  return Math.abs(flag.x - x) <= r && Math.abs(flag.y - y) <= r;
}

/** Which banner comes first where two squares overlap: the one built earlier, then the older one. */
function earlier(a: Flag, b: Flag): boolean {
  return a.readyAt !== b.readyAt ? a.readyAt < b.readyAt : a.id < b.id;
}

/**
 * The land as it is at `now`: the banners that are built, kept by the chunk of the map they
 * stand in, so a tile is answered by looking at the banners of a few chunks only.
 */
export interface Territory {
  /** The alliance whose land the tile is, or null. */
  ownerAt(x: number, y: number): number | null;
  /** The banner that paints the tile, or null. */
  flagAt(x: number, y: number): Flag | null;
}

export function territoryOf(balance: Balance, flags: readonly Flag[], now: number): Territory {
  let r = balance.territory.flagRadius;
  for (const flag of flags) r = Math.max(r, flagRadius(balance, flag));
  const byChunk = new Map<number, Flag[]>();
  const chunksPerSide = CHUNKS_PER_SIDE;
  for (const flag of flags) {
    if (!flagReady(flag, now)) continue;
    const key = Math.floor(flag.y / CHUNK_SIZE) * chunksPerSide + Math.floor(flag.x / CHUNK_SIZE);
    const list = byChunk.get(key);
    if (list) list.push(flag);
    else byChunk.set(key, [flag]);
  }
  // A square reaches into the chunks next to its own when the radius is below a chunk.
  const span = Math.ceil(r / CHUNK_SIZE);
  function flagAt(x: number, y: number): Flag | null {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cy = Math.floor(y / CHUNK_SIZE);
    let best: Flag | null = null;
    for (let dy = -span; dy <= span; dy++) {
      for (let dx = -span; dx <= span; dx++) {
        const kx = cx + dx;
        const ky = cy + dy;
        if (kx < 0 || ky < 0 || kx >= chunksPerSide || ky >= chunksPerSide) continue;
        const list = byChunk.get(ky * chunksPerSide + kx);
        if (!list) continue;
        for (const flag of list) {
          if (flagCovers(balance, flag, x, y) && (best === null || earlier(flag, best))) best = flag;
        }
      }
    }
    return best;
  }
  return {
    flagAt,
    ownerAt: (x, y) => flagAt(x, y)?.allianceId ?? null,
  };
}

/**
 * May the player put up a banner of his alliance on (x, y)? `flags` are the banners of the world
 * near the tile and every banner of his own alliance, built or not; `tile` is the static tile there
 * and `occupied` says whether a castle or a banner already stands on it. Null when he may.
 */
export function flagBlock(
  balance: Balance,
  input: {
    allianceId: number | null;
    rank: AllianceRank | null;
    members: number;
    x: number;
    y: number;
    tile: number;
    occupied: boolean;
    flags: readonly Flag[];
    resources: ResourceBag;
    now: number;
  },
): FlagBlock | null {
  const { allianceId, x, y } = input;
  if (allianceId === null || input.rank === null) return 'no_alliance';
  if (!canManage(input.rank)) return 'not_allowed';
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= MAP_SIZE || y >= MAP_SIZE) return 'bad_tile';
  if (zoneAt(x, y) === 'throne' || !isBuildable(input.tile)) return 'bad_tile';
  if (input.occupied) return 'occupied';
  const land = territoryOf(balance, input.flags, input.now);
  const owner = land.ownerAt(x, y);
  if (owner !== null && owner !== allianceId) return 'foreign_land';
  const own = input.flags.filter((flag) => flag.allianceId === allianceId);
  if (own.filter((flag) => !flag.fort).length >= flagLimit(balance, input.members)) return 'too_many';
  // The new square must touch the land the alliance already has (built or being built), a held fort's too.
  const touches = (flag: Flag): boolean => {
    const touch = balance.territory.flagRadius + flagRadius(balance, flag) + 1;
    return Math.abs(flag.x - x) <= touch && Math.abs(flag.y - y) <= touch;
  };
  if (own.length > 0 && !own.some(touches)) return 'too_far';
  for (const [id, amount] of Object.entries(balance.territory.flagCost)) {
    if ((input.resources[id as keyof ResourceBag] ?? 0) < (amount ?? 0)) return 'not_enough_resources';
  }
  return null;
}

/**
 * How many tiles the tile is from the nearest square of the alliance's built banners and held forts:
 * 0 inside one, Infinity when it has none. Squares are counted whole, even where another alliance's
 * older banner has the tile: the approaches are measured, not who owns them.
 */
export function landDistance(balance: Balance, flags: readonly Flag[], allianceId: number, x: number, y: number, now: number): number {
  let best = Infinity;
  for (const flag of flags) {
    if (flag.allianceId !== allianceId || !flagReady(flag, now)) continue;
    const r = flagRadius(balance, flag);
    best = Math.min(best, Math.max(0, Math.abs(flag.x - x) - r, Math.abs(flag.y - y) - r));
  }
  return best;
}

/** Steps per tile when the way is measured: a corner of a square is crossed by at least one step. */
const STEPS_PER_TILE = 2;

/**
 * Which share of the straight way from one tile to another lies over the land of the alliance:
 * the way is cut into short steps, and a step counts when the tile under its middle is the
 * alliance's. 0 without an alliance or on a way of no length.
 */
export function landShare(land: Territory, allianceId: number | null, fromX: number, fromY: number, toX: number, toY: number): number {
  if (allianceId === null) return 0;
  const distance = Math.hypot(toX - fromX, toY - fromY);
  if (distance === 0) return 0;
  const steps = Math.max(1, Math.ceil(distance * STEPS_PER_TILE));
  let over = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) / steps;
    // Tile centres are whole numbers: a point belongs to the nearest one.
    const x = Math.round(fromX + (toX - fromX) * t);
    const y = Math.round(fromY + (toY - fromY) * t);
    if (land.ownerAt(x, y) === allianceId) over++;
  }
  return over / steps;
}

/**
 * Which share of a road with turning points (Р-128) lies over the land of the alliance: each
 * straight part counts by its length.
 */
export function roadLandShare(
  land: Territory,
  allianceId: number | null,
  from: { x: number; y: number },
  to: { x: number; y: number },
  via: readonly { x: number; y: number }[] = [],
): number {
  const stops = [from, ...via, to];
  let total = 0;
  let over = 0;
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]!;
    const b = stops[i]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    total += length;
    over += length * landShare(land, allianceId, a.x, a.y, b.x, b.y);
  }
  return total > 0 ? over / total : 0;
}

/**
 * The time of a trip of `travelMs` of which `share` lies over the alliance's own land: that part
 * goes faster by the bonus of the balance table. Never below the shortest trip.
 */
export function landTravelMs(balance: Balance, travelMs: number, share: number): number {
  if (share <= 0) return travelMs;
  const fast = 1 + balance.territory.speedBonusPct / 100;
  const ms = Math.ceil(travelMs * (1 - share + share / fast));
  return Math.max(Math.min(travelMs, balance.march.minTravelSec * 1000), ms);
}
