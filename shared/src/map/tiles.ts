import { t } from '../i18n.ts';
/**
 * A static map tile packed into 13 bits (fits Uint16):
 *   bits 0-1  terrain
 *   bits 2-4  object kind
 *   bits 5-7  object subtype
 *   bits 8-12 level (0..31)
 * Dynamic things (castles, marches, depleted nodes) are not part of this value:
 * they live in the world service and are layered on top.
 */

/** A wall stands on the borders between the zones (borders.ts); the way through a gate is open ground. */
export const TERRAIN = { plain: 0, mountain: 1, water: 2, wall: 3 } as const;
/** A gate's subtype: bit 0 is the way its wall runs (0 east to west), bits 1-2 the part of the gate (borders.ts). */
export const OBJECT = { none: 0, resource: 1, monster: 2, crystalMine: 3, stronghold: 4, boss: 5, gate: 6 } as const;

/** Kinds of monster camps: the subtype of a monster tile is one of 0..MONSTER_KINDS-1 (see `monsters.kinds`). */
export const MONSTER_KINDS = 3;
/** Bosses have levels 1..BOSS_LEVELS (see `bosses.levels`). */
export const BOSS_LEVELS = 5;

export const RESOURCE_NODE_TYPES = ['food', 'wood', 'stone', 'gold'] as const;
export type ResourceNodeType = (typeof RESOURCE_NODE_TYPES)[number];

export const STRONGHOLD_TYPES = ['fort', 'fortress', 'citadel', 'throne'] as const;
export type StrongholdType = (typeof STRONGHOLD_TYPES)[number];

export function packTile(terrain: number, object = 0, subtype = 0, level = 0): number {
  return (terrain & 3) | ((object & 7) << 2) | ((subtype & 7) << 5) | ((level & 31) << 8);
}

export function tileTerrain(tile: number): number {
  return tile & 3;
}
export function tileObject(tile: number): number {
  return (tile >> 2) & 7;
}
export function tileSubtype(tile: number): number {
  return (tile >> 5) & 7;
}
export function tileLevel(tile: number): number {
  return (tile >> 8) & 31;
}

/** Marches cross any tile, but castles and map objects stand only on plain ground. */
export function isBuildable(tile: number): boolean {
  return tileTerrain(tile) === TERRAIN.plain && tileObject(tile) === OBJECT.none;
}

export const RESOURCE_NODE_NAMES: Record<ResourceNodeType, string> = {
  food: 'Поле провианта',
  wood: 'Лесная вырубка',
  stone: 'Каменоломня',
  gold: 'Золотая жила',
};

/** Names of strongholds in Russian, as they are written in code; `t` translates them where shown. */
export const STRONGHOLD_NAMES: Record<StrongholdType, string> = {
  fort: 'Форт',
  fortress: 'Крепость',
  citadel: 'Цитадель',
  throne: 'Трон',
};

/** Human-readable tile name for the UI (Russian is the launch language). */
export function describeTile(tile: number): string {
  const terrain = tileTerrain(tile);
  if (tileObject(tile) === OBJECT.gate) return t('Ворота');
  if (terrain === TERRAIN.mountain) return t('Горы');
  if (terrain === TERRAIN.water) return t('Вода');
  if (terrain === TERRAIN.wall) return t('Стена');
  const level = tileLevel(tile);
  switch (tileObject(tile)) {
    case OBJECT.resource: {
      const type = RESOURCE_NODE_TYPES[tileSubtype(tile)] ?? 'food';
      return t`${t(RESOURCE_NODE_NAMES[type])}, ур. ${level}`;
    }
    case OBJECT.monster:
      return t`Чудовище, ур. ${level}`;
    case OBJECT.boss:
      return t`Логово босса, ур. ${level}`;
    case OBJECT.crystalMine:
      return t`Кристальная шахта, ур. ${level}`;
    case OBJECT.stronghold: {
      const type = STRONGHOLD_TYPES[tileSubtype(tile)] ?? 'fort';
      return t(STRONGHOLD_NAMES[type]);
    }
    default:
      return t('Свободная земля');
  }
}
