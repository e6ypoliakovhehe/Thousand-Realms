import { RESOURCE_IDS, TROOP_IDS } from './balance/types.ts';
import type { Balance, ItemBag, ResourceBag, ResourceId, TroopBag, TroopId } from './balance/types.ts';
import type { CityState } from './city.ts';
import { addItems } from './items.ts';
import { addTroops } from './troops.ts';

/**
 * Gifts in the mail (Р-144): a letter may carry resources, items, soldiers and crystals. The
 * player takes them once, with «Забрать». The owner sends them (a compensation, a prize), and any
 * rule of the game may send one too. Crystals live beside the city: the server credits them.
 */

export interface GiftBag {
  resources?: ResourceBag;
  items?: ItemBag;
  troops?: TroopBag;
  crystals?: number;
}

/**
 * The most of one thing a letter carries. Not balance: a slip of the owner's finger must not
 * print a billion of anything.
 */
export const GIFT_LIMITS = { resource: 100_000_000, item: 10_000, troop: 1_000_000, crystals: 100_000 } as const;

function amount(raw: unknown, max: number): number | null {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 && raw <= max ? raw : null;
}

/**
 * A gift made only of what the game knows, in sane amounts; null when anything in it is wrong
 * or it carries nothing. The keys come out in a fixed order: equal gifts are equal JSON.
 */
export function cleanGift(balance: Balance, raw: unknown): GiftBag | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!['resources', 'items', 'troops', 'crystals'].includes(key)) return null;
  const gift: GiftBag = {};

  const part = (value: unknown): Record<string, unknown> | null =>
    value === undefined ? {} : typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  const resources = part(input.resources);
  const items = part(input.items);
  const troops = part(input.troops);
  if (!resources || !items || !troops) return null;

  const bagOf = <K extends string>(given: Record<string, unknown>, known: readonly string[], max: number): Partial<Record<K, number>> | null => {
    const out: Partial<Record<K, number>> = {};
    for (const key of Object.keys(given)) if (!known.includes(key)) return null;
    for (const key of known) {
      if (given[key] === undefined) continue;
      const count = amount(given[key], max);
      if (count === null) return null;
      out[key as K] = count;
    }
    return out;
  };
  const r = bagOf<ResourceId>(resources, RESOURCE_IDS, GIFT_LIMITS.resource);
  const i = bagOf<string>(items, Object.keys(balance.items), GIFT_LIMITS.item);
  const s = bagOf<TroopId>(troops, TROOP_IDS, GIFT_LIMITS.troop);
  if (!r || !i || !s) return null;
  if (Object.keys(r).length > 0) gift.resources = r;
  if (Object.keys(i).length > 0) gift.items = i as ItemBag;
  if (Object.keys(s).length > 0) gift.troops = s;
  if (input.crystals !== undefined) {
    const crystals = amount(input.crystals, GIFT_LIMITS.crystals);
    if (crystals === null) return null;
    gift.crystals = crystals;
  }
  return isEmptyGift(gift) ? null : gift;
}

export function isEmptyGift(gift: GiftBag): boolean {
  return !gift.resources && !gift.items && !gift.troops && !gift.crystals;
}

/**
 * The city with the gift taken: resources (above the storage cap, like loot), soldiers at home
 * and items in the inventory. The crystals are the server's to credit.
 */
export function takeGift(city: CityState, gift: GiftBag): CityState {
  const resources = { ...city.resources };
  for (const id of RESOURCE_IDS) resources[id] += gift.resources?.[id] ?? 0;
  const troops = gift.troops ? addTroops(city.troops, gift.troops) : city.troops;
  return addItems({ ...city, resources, troops }, gift.items);
}
