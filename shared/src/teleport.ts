import { isBuildable } from './map/tiles.ts';
import { ZONES, inBounds, zoneAt } from './map/zones.ts';

/**
 * Where a teleport may put the castle (Р-146). The same rule for the random teleport, which looks
 * for a tile in the castle's own zone, and for the one to a tile the player picks: the server asks
 * it before moving, the map before offering the button. Pure rules: the caller knows the map.
 */

export type TeleportTileBlock =
  /** No tile of the map, or the castle's own. */
  | 'bad_tile'
  /** Not plain empty ground: water, mountains, a forest, a camp, a node, a ridge. */
  | 'not_ground'
  /** A castle or a banner stands there. */
  | 'occupied'
  /** The land of another alliance. */
  | 'foreign_land'
  /** A zone where castles do not stand, or not yet castles of this level. */
  | 'zone_closed'
  /** Every road there passes a gate another alliance holds. */
  | 'no_road';

export interface TeleportTile {
  x: number;
  y: number;
  /** The castle now. */
  from: { x: number; y: number };
  /** The static tile there (generator.ts). */
  tile: number;
  occupied: boolean;
  /** The alliance whose land the tile is, or null. */
  landOwner: number | null;
  /** The player's alliance, or null. */
  allianceId: number | null;
  castleLevel: number;
  /** An army of the player could get there: no gate another alliance holds stands on every road. */
  reachable: boolean;
}

/** Why the castle may not move to the tile, or null when it may. */
export function teleportTileBlock(t: TeleportTile): TeleportTileBlock | null {
  if (!Number.isInteger(t.x) || !Number.isInteger(t.y) || !inBounds(t.x, t.y)) return 'bad_tile';
  if (t.x === t.from.x && t.y === t.from.y) return 'bad_tile';
  if (!isBuildable(t.tile)) return 'not_ground';
  if (t.occupied) return 'occupied';
  if (t.landOwner !== null && t.landOwner !== t.allianceId) return 'foreign_land';
  const need = ZONES[zoneAt(t.x, t.y)].minCastleLevel;
  if (need === null || t.castleLevel < need) return 'zone_closed';
  if (!t.reachable) return 'no_road';
  return null;
}
