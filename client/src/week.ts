import type { Balance } from '../../shared/src/balance/types.ts';
import { applyWeek } from '../../shared/src/weeks.ts';
import type { GameStore } from './store.ts';

/**
 * Keeps the balance tables the screens read in step with the week of the astrologers: during a
 * week of builders a building shows the time the server will give it. The screens hold one balance
 * object; its parts are swapped for the week's ones in place, the base tables stay aside untouched.
 */
export function followWeek(balance: Balance, store: GameStore): void {
  const base: Balance = { ...balance };
  let applied = '';
  const sync = (): void => {
    const kind = store.view().week?.kind ?? '';
    if (kind === applied) return;
    applied = kind;
    Object.assign(balance, kind ? applyWeek(base, kind) : base);
  };
  sync();
  store.subscribe(sync);
}
