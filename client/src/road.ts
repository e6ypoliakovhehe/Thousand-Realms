import { roadLength } from '../../shared/src/march.ts';
import type { Point } from '../../shared/src/march.ts';
import { gateWay } from '../../shared/src/map/ways.ts';

/** Roads already measured: ends and shut gates -> length, null when every way is shut. */
const known = new Map<string, number | null>();

/**
 * The length of the road an army or a caravan takes from `from` to `to` (Р-128): through the gates,
 * round those in `shut` (the gates another alliance holds). Null when every way is shut. The server
 * lays the same road when the march sets out; the panels only show it beforehand.
 */
export function roadBetween(from: Point, to: Point, shut: readonly Point[] = []): number | null {
  const key = `${from.x}:${from.y}>${to.x}:${to.y}|${shut.map((g) => `${g.x}:${g.y}`).join(',')}`;
  if (known.has(key)) return known.get(key)!;
  const closed = new Set(shut.map((g) => `${g.x}:${g.y}`));
  const via = gateWay(from.x, from.y, to.x, to.y, closed.size > 0 ? (x, y) => closed.has(`${x}:${y}`) : undefined);
  const length = via ? roadLength(from, to, via) : null;
  if (known.size > 200) known.clear();
  known.set(key, length);
  return length;
}
