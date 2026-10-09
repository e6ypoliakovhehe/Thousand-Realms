import type { Balance, FortDef, TroopBag } from './balance/types.ts';
import { resolveBattle, survivors } from './battle.ts';
import type { BattleResult } from './battle.ts';
import { armyGroups, battleXp } from './heroes.ts';
import type { BattleHero } from './heroes.ts';
import type { TroopBoost } from './bonus.ts';
import type { ReportHero } from './hunt.ts';
import { GATE_SITES } from './map/borders.ts';
import { STRONGHOLDS } from './map/generator.ts';
import type { RingId } from './map/zones.ts';
import { shareSurvivors } from './reinforce.ts';
import { garrisonGroups } from './siege.ts';
import type { Flag } from './territory.ts';
import { addTroops, armySize } from './troops.ts';

/**
 * Forts and fortresses (Б-7, Р-088), and the gates in the ridges between the zones (Р-128). They stand on their places from the first day of the world.
 * One nobody holds is guarded by monsters; an alliance takes it with a rally that wipes out the
 * garrison, and holds it with reinforcements of its members. While it holds forts, its members
 * produce more, and the forts paint its land like banners. Citadels and the Throne are for seasons.
 * A gate is taken and held the same way; it gives no production, but the armies and caravans of
 * other alliances may not pass a gate an alliance holds.
 *
 * Pure rules; the server keeps who holds what (one row per fort that has been fought).
 */

export const FORT_TYPES = ['fort', 'fortress', 'outerGate', 'innerGate', 'throneGate'] as const;
export type FortType = (typeof FORT_TYPES)[number];

/** The gates of each ring: of the Midlands, of the Heart, of the Throne lands. */
export const GATE_TYPES: Record<RingId, FortType> = { midlands: 'outerGate', heart: 'innerGate', throne: 'throneGate' };

export function isGateType(type: FortType): boolean {
  return type === 'outerGate' || type === 'innerGate' || type === 'throneGate';
}

/** Names in Russian, as they are written in code; `t` translates them where shown. */
export const FORT_NAMES: Record<FortType, string> = {
  fort: 'Форт',
  fortress: 'Крепость',
  outerGate: 'Ворота Срединных земель',
  innerGate: 'Ворота Сердца королевства',
  throneGate: 'Ворота Тронных земель',
};

export interface FortSite {
  x: number;
  y: number;
  type: FortType;
}

/**
 * The places an alliance can take now: forts and fortresses, not citadels and the Throne, and then
 * the gates. The order is kept: the land of a held fort is known by its place in the list.
 */
export const FORT_SITES: readonly FortSite[] = [
  ...STRONGHOLDS.flatMap((s) => (s.type === 'fort' || s.type === 'fortress' ? [{ x: s.x, y: s.y, type: s.type }] : [])),
  ...GATE_SITES.map((gate) => ({ x: gate.x, y: gate.y, type: GATE_TYPES[gate.zone] })),
];

/** The fort, fortress or gate standing on the tile (a gate on the middle of its way), or null. */
export function fortSiteAt(x: unknown, y: unknown): FortSite | null {
  return FORT_SITES.find((site) => site.x === x && site.y === y) ?? null;
}

export function fortDef(balance: Balance, type: FortType): FortDef {
  return balance.forts[type];
}

/**
 * What the server keeps about a fort that has been fought. A fort nobody has touched has no record:
 * it is nobody's, with its whole garrison.
 */
export interface FortRecord {
  /** The alliance that holds it, or null while it is nobody's. */
  allianceId: number | null;
  /** When it was taken by its holder. */
  takenAt: number | null;
  /** While it is nobody's: the monsters left after the last battle. They do not heal. */
  guards: TroopBag | null;
}

/** The monsters that guard the fort: none once an alliance holds it. */
export function fortGuards(balance: Balance, type: FortType, record: FortRecord | null): TroopBag {
  if (record?.allianceId != null) return {};
  return record?.guards ?? fortDef(balance, type).guards;
}

/** Until when nobody may attack the fort: its new holder brings his guards. Null when it may be attacked. */
export function fortPeaceUntil(balance: Balance, record: FortRecord | null, at: number): number | null {
  if (record?.allianceId == null || record.takenAt === null) return null;
  const until = record.takenAt + balance.forts.peaceSec * 1000;
  return at < until ? until : null;
}

/**
 * How much more every member of an alliance produces, in percent, while the alliance holds forts of
 * these types: the sum of their bonuses, never above the cap.
 */
export function holdPct(balance: Balance, types: readonly FortType[]): number {
  const sum = types.reduce((pct, type) => pct + fortDef(balance, type).productionPct, 0);
  return Math.min(balance.forts.productionCapPct, sum);
}

/**
 * A held fort paints the land like a banner built when it was taken. The id is negative: it never
 * meets the id of a real banner.
 */
export function fortFlag(balance: Balance, site: FortSite, record: FortRecord): Flag | null {
  if (record.allianceId === null) return null;
  return {
    id: -1 - FORT_SITES.indexOf(site),
    allianceId: record.allianceId,
    x: site.x,
    y: site.y,
    readyAt: record.takenAt ?? 0,
    radius: fortDef(balance, site.type).radius,
    fort: true,
  };
}

export interface FortFight {
  battle: BattleResult;
  /** What is left of the rally. */
  left: TroopBag;
  /** What is left of each defender, in the order given: the garrison, or each army of the holder's members. */
  defendersLeft: TroopBag[];
  /** Nobody of the defenders is left and somebody of the rally is: the fort is the rally's. */
  taken: boolean;
  /** Experience of the hero who led the rally. */
  xp: number;
}

/**
 * The rally's armies, all together and led by the caller's hero, fight the defenders of the fort: all
 * of them as one side, with no walls and no heroes. The rally fights as the research of its caller
 * makes it (`boost`); the holder's armies as the research of the one who came to stand guard first
 * (`guard`, Р-166), the way the guests of a castle fight with its host's. The monsters of a fort
 * have no research. A fort with nobody in it falls without a battle round.
 */
export function fightFort(
  balance: Balance,
  troops: TroopBag,
  hero: BattleHero | null | undefined,
  defenders: readonly TroopBag[],
  seed: number,
  boost?: TroopBoost,
  guard?: TroopBoost,
): FortFight {
  const together = defenders.reduce<TroopBag>((sum, part) => addTroops(sum, part), {});
  const battle = resolveBattle(balance.battle, armyGroups(balance, troops, hero, boost), garrisonGroups(balance, together, 0, [], guard), seed);
  const left = survivors(battle.attacker);
  const standing = survivors(battle.defender);
  return {
    battle,
    left,
    defendersLeft: shareSurvivors(defenders, standing),
    taken: armySize(standing) === 0 && armySize(left) > 0,
    xp: battleXp(balance, battle.defender),
  };
}

/**
 * `won`: the attackers took the fort, or the defenders held it. `lost`: the other way round. `draw`:
 * both sides fell, and the fort stays whose it was. `gone`: the rally found nothing to fight (the fort
 * is its own alliance's by now, or under peace) and walks home.
 */
export type FortOutcome = 'won' | 'lost' | 'draw' | 'gone';

/** What every member of a rally on a fort, and every member who stood guard in it, reads. */
export interface FortReport {
  kind: 'fort';
  x: number;
  y: number;
  fortType: FortType;
  side: 'attack' | 'defence';
  outcome: FortOutcome;
  /** Tag of the alliance that held the fort before the battle; null when it was nobody's. */
  holderTag: string | null;
  /** Tag of the alliance of the rally. */
  attackerTag: string;
  /** The fort changed hands in this battle. */
  taken: boolean;
  battle: BattleResult | null;
  /** This member's soldiers before the battle; those of them who did not come back; the wounded of them. */
  troops: TroopBag;
  lost: TroopBag;
  wounded: TroopBag;
  rally: { leaderName: string; members: number; soldiers: number };
  /** The hero who led the rally. */
  hero?: ReportHero;
}
