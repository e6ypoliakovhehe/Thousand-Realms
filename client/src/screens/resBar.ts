import { RESOURCE_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ResourceId } from '../../../shared/src/balance/types.ts';
import { castleLevel, productionPerHour, storageCap } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { formatCompact } from '../../../shared/src/format.ts';
import { el, setText } from '../dom.ts';
import { t } from '../../../shared/src/i18n.ts';

/** The strip with the four resources at the top of the city and research screens. */

export interface ResBar {
  element: HTMLElement;
  /** Shows the city as it is at this moment (already advanced to now). */
  update(view: CityState): void;
}

export function createResBar(balance: Balance): ResBar {
  const element = el('header', 'res-bar');
  const refs = new Map<ResourceId, { box: HTMLElement; amount: HTMLElement; rate: HTMLElement }>();
  for (const id of RESOURCE_IDS) {
    const box = el('div', `res res-${id}`);
    const amount = el('b', 'res-amount', '0');
    const rate = el('small', 'res-rate', '');
    box.append(el('span', 'res-name', balance.resources[id].name), amount, rate);
    element.append(box);
    refs.set(id, { box, amount, rate });
  }

  return {
    element,
    update(view) {
      const rates = productionPerHour(view, balance);
      const cap = storageCap(view, balance);
      const castle = castleLevel(view);
      for (const id of RESOURCE_IDS) {
        const ref = refs.get(id)!;
        const unlockAt = balance.resources[id].unlockCastleLevel;
        const amount = view.resources[id];
        const locked = castle < unlockAt && amount <= 0;
        const full = rates[id] > 0 && amount >= cap;
        setText(ref.amount, formatCompact(amount));
        ref.box.classList.toggle('res-locked', locked);
        ref.box.classList.toggle('res-full', full);
        if (locked) setText(ref.rate, t`с ${unlockAt} ур.`);
        else if (full) setText(ref.rate, t('склад полон'));
        else setText(ref.rate, t`+${formatCompact(rates[id])}/ч`);
      }
    },
  };
}
