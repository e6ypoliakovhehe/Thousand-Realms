import type { Balance, ItemDef } from './balance/types.ts';
import type { CityState } from './city.ts';
import { t } from './i18n.ts';
import { itemCount, itemDef } from './items.ts';

/**
 * The change of identity (Р-147): an item bought only in the secret shop, for crystals. Using it the
 * player starts over under another name: the castle moves far away, he leaves his alliance, his words
 * in the shared chats and his private conversations are erased. Other players lose every link between
 * the old name and the new one; the owner of the game keeps it (payments, refunds, moderation).
 *
 * The city keeps everything it had: buildings, army, heroes, items, resources. Here are the rules of
 * the city's side: the item, the cooldown and the new name. The server does the rest (game.ts).
 */

export type IdentityBlock =
  /** Not an item of this kind, or the city has none. */
  | 'no_item'
  /** The last change was too recent. */
  | 'cooldown';

const DAY_MS = 86_400_000;

export function isIdentityItem(def: ItemDef): def is Extract<ItemDef, { identity: true }> {
  return 'identity' in def;
}

/** Ids of the items of the table that change an identity, in its order. */
export function identityItems(balance: Balance): string[] {
  return Object.entries(balance.items).flatMap(([id, def]) => (isIdentityItem(def) ? [id] : []));
}

/** When the city may change its identity again; 0 when it may now. */
export function nextIdentityAt(city: CityState, balance: Balance): number {
  const last = city.identityChangedAt;
  return typeof last === 'number' && Number.isFinite(last) ? last + balance.identity.cooldownDays * DAY_MS : 0;
}

/** Why the city cannot use this item for a new identity now, or null when it can. */
export function identityBlock(city: CityState, balance: Balance, item: unknown, now: number): IdentityBlock | null {
  const def = itemDef(balance, item);
  if (!def || !isIdentityItem(def) || itemCount(city, item as string) === 0) return 'no_item';
  if (nextIdentityAt(city, balance) > now) return 'cooldown';
  return null;
}

/** The city after a change of identity: one item fewer, and the time of the change for the cooldown. */
export function takeIdentity(city: CityState, balance: Balance, item: unknown, now: number): { ok: true; city: CityState } | { ok: false; reason: IdentityBlock } {
  const blocked = identityBlock(city, balance, item, now);
  if (blocked) return { ok: false, reason: blocked };
  const id = item as string;
  const items = { ...city.items };
  const left = itemCount(city, id) - 1;
  if (left > 0) items[id] = left;
  else delete items[id];
  return { ok: true, city: { ...city, items, identityChangedAt: now } };
}

/** Who a player is called after a change: a nameless wanderer of the realms and a number. */
const NAMES = ['Странник', 'Скиталец', 'Пилигрим', 'Путник', 'Изгнанник', 'Отшельник', 'Бродяга', 'Чужеземец', 'Наёмник', 'Следопыт'] as const;

/**
 * A new name in the language of the moment (call it inside `withLang`). `roll` gives numbers in [0, 1):
 * a word of the list and a number from 1000 to 99999, so that two wanderers rarely share a name.
 */
export function identityName(roll: () => number): string {
  const word = NAMES[Math.floor(roll() * NAMES.length)]!;
  const number = 1000 + Math.floor(roll() * 99_000);
  return `${t(word)} ${number}`;
}
