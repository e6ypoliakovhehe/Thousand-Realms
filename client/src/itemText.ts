import { RESOURCE_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ItemBag, ItemDef, ResourceBag, SpeedupKind } from '../../shared/src/balance/types.ts';
import { formatAmount, formatCompact, formatDuration } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import { isSpeedup, packsWorth } from '../../shared/src/items.ts';
import type { IconId } from './icons.ts';

/** Items in words: their names and a bag of them in one line (Р-113). */

export const SPEEDUP_ICONS: Record<SpeedupKind, IconId> = {
  any: 'i-boost',
  build: 'i-build',
  research: 'i-research',
  train: 'i-troops',
};

export function itemName(balance: Balance, def: ItemDef): string {
  if (isSpeedup(def)) {
    const time = formatDuration(def.minutes * 60_000);
    if (def.speedup === 'any') return t`Ускорение ${time}`;
    if (def.speedup === 'build') return t`Ускорение стройки ${time}`;
    if (def.speedup === 'research') return t`Ускорение науки ${time}`;
    return t`Ускорение обучения ${time}`;
  }
  return `${balance.resources[def.resource].name} ${formatAmount(def.amount)}`;
}

function resourcesText(balance: Balance, bag: ResourceBag): string {
  return RESOURCE_IDS.filter((id) => (bag[id] ?? 0) > 0)
    .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(bag[id] ?? 0)}`)
    .join(', ');
}

/** "паки ресурсов: провиант 1 230; ускорение 5 мин ×2". Empty for an empty bag. */
export function itemsText(balance: Balance, bag: ItemBag | undefined): string {
  if (!bag) return '';
  const parts: string[] = [];
  const packs = resourcesText(balance, packsWorth(balance, bag));
  if (packs) parts.push(t`паки ресурсов: ${packs}`);
  for (const [id, def] of Object.entries(balance.items)) {
    const count = bag[id] ?? 0;
    if (count > 0 && isSpeedup(def)) parts.push(`${itemName(balance, def).toLowerCase()} ×${count}`);
  }
  return parts.join('; ');
}

/** What the inventory gained between two of its states. */
export function itemsGained(before: ItemBag | undefined, after: ItemBag | undefined): ItemBag {
  const out: ItemBag = {};
  for (const [id, count] of Object.entries(after ?? {})) {
    const more = count - (before?.[id] ?? 0);
    if (more > 0) out[id] = more;
  }
  return out;
}

/** Resources and items a reward gave, from the city before and after it: for the line "Получено: …". */
export function gainText(
  balance: Balance,
  before: { resources: ResourceBag; items?: ItemBag },
  after: { resources: ResourceBag; items?: ItemBag },
): string {
  const got: ResourceBag = {};
  for (const id of RESOURCE_IDS) {
    const more = (after.resources[id] ?? 0) - (before.resources[id] ?? 0);
    if (more >= 1) got[id] = Math.floor(more);
  }
  return [resourcesText(balance, got), itemsText(balance, itemsGained(before.items, after.items))].filter(Boolean).join('; ');
}
