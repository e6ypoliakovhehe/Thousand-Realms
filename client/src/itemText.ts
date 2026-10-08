import { RESOURCE_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ItemBag, ItemDef, QueueKind, ResourceBag, ShieldKind, SpeedupKind, TeleportKind } from '../../shared/src/balance/types.ts';
import { formatAmount, formatCompact, formatDuration } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import { isBoost, isCrystalPack, isSpeedup, isTeleport, packsWorth } from '../../shared/src/items.ts';
import type { BoostDef } from '../../shared/src/items.ts';
import { isIdentityItem } from '../../shared/src/identity.ts';
import type { IconId } from './icons.ts';

/** Items in words: their names and a bag of them in one line (Р-113). */

export const SPEEDUP_ICONS: Record<SpeedupKind, IconId> = {
  any: 'i-boost',
  build: 'i-build',
  research: 'i-research',
  train: 'i-troops',
  heal: 'i-heal',
};

export const SHIELD_ICONS: Record<ShieldKind, IconId> = { attack: 'i-shield', scout: 'i-eye' };
export const QUEUE_ICONS: Record<QueueKind, IconId> = { build: 'i-build', research: 'i-research' };

export const TELEPORT_ICONS: Record<TeleportKind, IconId> = { random: 'i-teleport', target: 'i-pin' };

/** The icon of any item: what the inventory, the mail and the shops show beside its name. */
export function itemIcon(def: ItemDef): IconId {
  if (isSpeedup(def)) return SPEEDUP_ICONS[def.speedup];
  if (isBoost(def)) return boostIcon(def);
  if (isCrystalPack(def)) return 'i-gem';
  if (isIdentityItem(def)) return 'i-mask';
  if (isTeleport(def)) return TELEPORT_ICONS[def.teleport];
  return `i-${def.resource}`;
}

export function boostIcon(def: BoostDef): IconId {
  return 'shield' in def ? SHIELD_ICONS[def.shield] : QUEUE_ICONS[def.queue];
}

/** "24 ч" for a day and less, "7 д" for whole days beyond it: as the items are called. */
function hoursText(hours: number): string {
  return hours > 24 && hours % 24 === 0 ? formatDuration(hours * 3_600_000) : t`${hours} ч`;
}

export function itemName(balance: Balance, def: ItemDef): string {
  if (isSpeedup(def)) {
    const time = formatDuration(def.minutes * 60_000);
    if (def.speedup === 'any') return t`Ускорение ${time}`;
    if (def.speedup === 'build') return t`Ускорение стройки ${time}`;
    if (def.speedup === 'research') return t`Ускорение науки ${time}`;
    if (def.speedup === 'heal') return t`Ускорение лечения ${time}`;
    return t`Ускорение обучения ${time}`;
  }
  if (isBoost(def)) {
    const time = hoursText(def.hours);
    if ('shield' in def) return def.shield === 'attack' ? t`Щит от нападений ${time}` : t`Щит от разведки ${time}`;
    return def.queue === 'build' ? t`Доп. очередь стройки ${time}` : t`Доп. очередь науки ${time}`;
  }
  if (isCrystalPack(def)) return t`Кристаллы ${formatAmount(def.crystals)}`;
  if (isIdentityItem(def)) return t('Смена личности');
  if (isTeleport(def)) return def.teleport === 'random' ? t('Телепорт на случайные координаты') : t('Телепорт на указанные координаты');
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
    if (count > 0 && !('resource' in def)) parts.push(`${itemName(balance, def).toLowerCase()} ×${count}`);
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
