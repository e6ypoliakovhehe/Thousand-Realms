import type { Balance } from '../../shared/src/balance/types.ts';
import type { RankedAlliance, RankedPlayer } from '../../shared/src/protocol.ts';
import type { March } from '../../shared/src/march.ts';
import { armyPower } from '../../shared/src/troops.ts';

/**
 * The rankings: the strongest players and alliances of the world. A player's power is everything he
 * has (power.ts), as the HUD shows it; an alliance's is its members' together.
 * Counted for the whole world at once and kept for a while: the lists are for looking at, not for
 * rules, so a few minutes old is fine.
 */

/** How many players and alliances the lists show. Everyone still learns his own place. */
export const RANKED_PLAYERS = 100;
export const RANKED_ALLIANCES = 50;

/** A castle as the rankings count it: the power of everything at home (power.ts) is counted by the caller. */
export interface RankedCity {
  playerId: number;
  name: string;
  castleLevel: number;
  /** `cityPower(...).total` of the city with no army away: the marches add theirs here. */
  homePower: number;
}

export interface Rankings {
  at: number;
  /** Every player, strongest first. */
  players: (RankedPlayer & { playerId: number })[];
  /** Every alliance, strongest first. */
  alliances: RankedAlliance[];
  /** player id -> his place in `players`, from 1. */
  playerRank: Map<number, number>;
  /** player id -> his alliance's place in `alliances`, from 1. */
  allianceOf: Map<number, number>;
}

/**
 * Ranks everyone. Equal power goes to the higher castle, then to the older account (smaller id),
 * so the order never jumps between two counts of the same world.
 */
export function buildRankings(
  balance: Balance,
  cities: readonly RankedCity[],
  marches: readonly March[],
  alliances: readonly { id: number; name: string; tag: string; members: number[] }[],
  at: number,
): Rankings {
  // The army away is the player's too: a march's soldiers count like the ones at home (power.ts).
  const away = new Map<number, number>();
  for (const march of marches) {
    if (!march.troops) continue;
    away.set(march.playerId, (away.get(march.playerId) ?? 0) + armyPower(balance, march.troops));
  }
  const tagOf = new Map<number, string>();
  for (const alliance of alliances) for (const member of alliance.members) tagOf.set(member, alliance.tag);

  const scored = cities.map((city) => ({
    playerId: city.playerId,
    name: city.name,
    tag: tagOf.get(city.playerId) ?? null,
    castle: city.castleLevel,
    power: Math.floor(city.homePower + (away.get(city.playerId) ?? 0)),
  }));
  scored.sort((a, b) => b.power - a.power || b.castle - a.castle || a.playerId - b.playerId);
  const players = scored.map((p, i) => ({ ...p, rank: i + 1 }));
  const playerRank = new Map(players.map((p) => [p.playerId, p.rank]));
  const powerOf = new Map(players.map((p) => [p.playerId, p.power]));

  const groups = alliances.map((a) => ({
    id: a.id,
    name: a.name,
    tag: a.tag,
    members: a.members.length,
    power: a.members.reduce((sum, id) => sum + (powerOf.get(id) ?? 0), 0),
    ids: a.members,
  }));
  groups.sort((a, b) => b.power - a.power || b.members - a.members || a.id - b.id);
  const allianceOf = new Map<number, number>();
  const ranked = groups.map(({ ids, ...a }, i) => {
    for (const id of ids) allianceOf.set(id, i + 1);
    return { ...a, rank: i + 1 };
  });
  return { at, players, alliances: ranked, playerRank, allianceOf };
}
