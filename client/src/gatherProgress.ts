import type { Balance } from '../../shared/src/balance/types.ts';
import { counted, formatCompact, formatDuration } from '../../shared/src/format.ts';
import { isGatherMarch, loadedAt } from '../../shared/src/march.ts';
import type { MarchView } from '../../shared/src/protocol.ts';
import { armySize } from '../../shared/src/troops.ts';
import { t } from '../../shared/src/i18n.ts';

const SOLDIERS = ['воин', 'воина', 'воинов'] as const;

/** The player's own caravan or gathering army that is at the node or on the way to it, if any. */
export function ownGatherAt(marches: readonly MarchView[], x: number, y: number): MarchView | null {
  return marches.find((m) => isGatherMarch(m) && m.toX === x && m.toY === y && m.state !== 'returning') ?? null;
}

/**
 * What the node panel says about the player's own march on the node: whose it is, how much is on
 * board out of how much, and how long until it is loaded (or until it arrives).
 */
export function gatherProgressLines(balance: Balance, march: MarchView, now: number): string[] {
  const resource = balance.resources[march.resource].name.toLowerCase();
  const who =
    march.kind === 'forage'
      ? t`Ваше войско (${counted(armySize(march.troops ?? {}), SOLDIERS)})`
      : t('Ваш обоз');
  if (march.state === 'going') {
    return [t`${who} в пути сюда: прибудет через ${formatDuration(Math.max(0, march.arriveAt - now))}`];
  }
  const loaded = loadedAt(balance, march, now);
  const left = Math.max(0, (march.gatherUntil ?? march.nextEventAt) - now);
  return [
    t`${who}: ${resource} ${formatCompact(loaded)} из ${formatCompact(march.amount)}`,
    t`Собирает ещё ${formatDuration(left)}, потом домой`,
  ];
}

/** Changes whenever the progress lines would read differently: the panel is redrawn on a change. */
export function gatherProgressKey(balance: Balance, march: MarchView | null, now: number): string {
  if (!march) return '';
  const left = march.state === 'going' ? march.arriveAt - now : (march.gatherUntil ?? march.nextEventAt) - now;
  return `${march.id}:${march.state}:${loadedAt(balance, march, now)}:${Math.ceil(left / 1000)}`;
}
