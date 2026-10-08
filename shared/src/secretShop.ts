import { RESOURCE_IDS } from './balance/types.ts';
import type { Balance, ItemBag, ResourceBag, ResourceId, ShopOfferDef } from './balance/types.ts';
import { advance, buildingLevel, castleLevel, productionPerHour } from './city.ts';
import type { CityState } from './city.ts';
import { addItems, packsFor, packsWorth } from './items.ts';
import { createRng } from './rng.ts';

/**
 * The secret shop (Р-139): every player has an assortment of their own, new every few hours (at
 * midnight UTC and every `refreshHours` after). Half the lots are bundles of resources (hours of the
 * city's own production, in packs) paid in another resource; the rest are items (speedups, shields,
 * extra queues) paid in crystals. Everything is below its worth, and every lot sells once. For
 * crystals the player may also ask for new items early; the bundles wait for the next window.
 *
 * The assortment is rolled from a seed the server gives and kept in the city as rolled: a castle that
 * grows later does not change the prices on the shelf. Crystals buy time and safety here as in the
 * shop, never resources. Pure rules: the server takes the crystals and saves the city.
 */

export type ShopCurrency = ResourceId | 'crystals';

export interface ShopLot {
  /** Id of the offer in `secretShop.offers`. */
  offer: string;
  /** What the lot gives: items into the inventory (a bundle is resource packs). */
  items: ItemBag;
  pay: ShopCurrency;
  price: number;
  /** What it would cost without the discount. */
  fullPrice: number;
  discountPct: number;
  bought?: true;
}

export interface SecretShopState {
  /** Which assortment this is: hours since the epoch / `refreshHours`. */
  window: number;
  /** How many early refreshes were bought for this window. */
  refreshes: number;
  lots: ShopLot[];
}

/** The seed of an assortment: the server's, so that a player cannot tell what an early refresh brings. */
export type ShopSeed = (window: number, refreshes: number) => number;

export type SecretShopBlock =
  | 'no_shop'
  /** Not a lot of this assortment, or the lot is not the one the player saw. */
  | 'bad_lot'
  | 'sold'
  /** The shelf is not the one the player saw: a new window came or it was refreshed. */
  | 'refreshed'
  /** The price is higher than the player agreed to. */
  | 'price_changed'
  | 'resources'
  /** No more early refreshes in this window. */
  | 'no_refresh';

const HOUR_MS = 3_600_000;

export function windowMs(balance: Balance): number {
  return balance.secretShop.refreshHours * HOUR_MS;
}

export function shopWindow(balance: Balance, now: number): number {
  return Math.floor(now / windowMs(balance));
}

/** When the free new assortment comes. */
export function nextRefreshAt(balance: Balance, now: number): number {
  return (shopWindow(balance, now) + 1) * windowMs(balance);
}

/** How many lots the shop of this city holds; 0 without the shop. */
export function shopSlots(city: CityState, balance: Balance): number {
  const level = buildingLevel(city, 'secretShop');
  const rows = balance.buildings.secretShop.levels;
  return level > 0 ? (rows[Math.min(level, rows.length) - 1]?.slots ?? 0) : 0;
}

/** Crystals for the next early refresh of this assortment, or null when there is none left. */
export function refreshPrice(balance: Balance, refreshes: number): number | null {
  return balance.secretShop.refreshCrystals[refreshes] ?? null;
}

type Bundle = Extract<ShopOfferDef, { hours: ResourceBag }>;
type ItemLot = Extract<ShopOfferDef, { items: ItemBag }>;

function isBundle(def: ShopOfferDef): def is ShopOfferDef & Bundle {
  return 'hours' in def;
}

function pick<T>(list: readonly T[], rng: () => number): T {
  return list[Math.floor(rng() * list.length)]!;
}

/** Draws up to `count` offers by weight, none twice. */
function draw(pool: [string, ShopOfferDef][], count: number, rng: () => number): [string, ShopOfferDef][] {
  const left = [...pool];
  const out: [string, ShopOfferDef][] = [];
  while (out.length < count && left.length > 0) {
    const total = left.reduce((sum, [, def]) => sum + def.weight, 0);
    let roll = rng() * total;
    let i = 0;
    while (i < left.length - 1 && roll >= left[i]![1].weight) roll -= left[i++]![1].weight;
    out.push(left.splice(i, 1)[0]!);
  }
  return out;
}

function discounted(full: number, pct: number): number {
  return Math.max(1, Math.ceil((full * (100 - pct)) / 100));
}

/** A bundle for this city: its production of each resource for the offer's hours, in packs. Null when it comes to nothing. */
function bundleLot(city: CityState, balance: Balance, id: string, def: Bundle & ShopOfferDef, rng: () => number): ShopLot | null {
  const castle = castleLevel(city);
  const open = (res: ResourceId): boolean => castle >= balance.resources[res].unlockCastleLevel;
  const rates = productionPerHour(city, balance);
  const bag: ResourceBag = {};
  for (const res of RESOURCE_IDS) {
    const hours = def.hours[res];
    if (!hours || !open(res)) continue;
    bag[res] = Math.floor(Math.max(rates[res], balance.daily.minPerHour) * hours);
  }
  const items = packsFor(balance, bag);
  const pays = def.pay.filter(open);
  if (Object.keys(items).length === 0 || pays.length === 0) return null;
  const pay = pick(pays, rng);
  const worth = packsWorth(balance, items);
  const value = RESOURCE_IDS.reduce((sum, res) => sum + (worth[res] ?? 0) * balance.market.value[res], 0);
  const fullPrice = Math.ceil(value / balance.market.value[pay]);
  const discountPct = pick(def.discountPct, rng);
  return { offer: id, items, pay, fullPrice, discountPct, price: discounted(fullPrice, discountPct) };
}

function itemLot(id: string, def: ItemLot & ShopOfferDef, rng: () => number): ShopLot {
  const discountPct = pick(def.discountPct, rng);
  return { offer: id, items: { ...def.items }, pay: 'crystals', fullPrice: def.crystals, discountPct, price: discounted(def.crystals, discountPct) };
}

/** The offers this city's castle has opened. */
function poolOf(city: CityState, balance: Balance): [string, ShopOfferDef][] {
  const castle = castleLevel(city);
  return Object.entries(balance.secretShop.offers).filter(([, def]) => castle >= (def.minCastle ?? 1));
}

function rollItems(city: CityState, balance: Balance, count: number, rng: () => number): ShopLot[] {
  const pool = poolOf(city, balance).filter(([, d]) => !isBundle(d));
  return draw(pool, count, rng).map(([id, def]) => itemLot(id, def as ItemLot & ShopOfferDef, rng));
}

/** A new assortment for this city from this seed: bundles first (half the shelf, rounded up), then items. */
export function rollLots(city: CityState, balance: Balance, seed: number): ShopLot[] {
  const slots = shopSlots(city, balance);
  if (slots === 0) return [];
  const rng = createRng(seed);
  const bundles: ShopLot[] = [];
  const pool = poolOf(city, balance).filter(([, d]) => isBundle(d));
  for (const [id, def] of draw(pool, pool.length, rng)) {
    if (bundles.length >= Math.ceil(slots / 2)) break;
    const lot = bundleLot(city, balance, id, def as Bundle & ShopOfferDef, rng);
    if (lot) bundles.push(lot);
  }
  return [...bundles, ...rollItems(city, balance, slots - bundles.length, rng)];
}

/**
 * The assortment of this city at this moment: the kept one while its window lasts, else a new one.
 * Null without the shop. `rolled` says the city must be saved to keep it.
 */
export function currentShop(city: CityState, balance: Balance, now: number, seed: ShopSeed): { shop: SecretShopState; rolled: boolean } | null {
  if (shopSlots(city, balance) === 0) return null;
  const window = shopWindow(balance, now);
  const kept = city.secretShop;
  if (kept && kept.window === window && Array.isArray(kept.lots)) return { shop: kept, rolled: false };
  return { shop: { window, refreshes: 0, lots: rollLots(city, balance, seed(window, 0)) }, rolled: true };
}

/** The city advanced to now with its current assortment in it. */
export function openShop(city: CityState, balance: Balance, now: number, seed: ShopSeed): { ok: true; city: CityState; shop: SecretShopState } | { ok: false; reason: 'no_shop' } {
  const current = advance(city, balance, now);
  const found = currentShop(current, balance, now, seed);
  if (!found) return { ok: false, reason: 'no_shop' };
  return { ok: true, city: found.rolled ? { ...current, secretShop: found.shop } : current, shop: found.shop };
}

export type BuyResult =
  | { ok: true; city: CityState; lot: ShopLot; /** Crystals the server must take; 0 for a lot paid in resources. */ crystals: number }
  | { ok: false; reason: SecretShopBlock };

function agreed(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** The shelf the player saw, as the page names it: its window and how many refreshes it had. */
export interface ShelfSeen {
  window: unknown;
  refreshes: unknown;
}

function sameShelf(shop: SecretShopState, seen: ShelfSeen): boolean {
  return seen.window === shop.window && seen.refreshes === shop.refreshes;
}

/**
 * Buys lot `index` of the shelf the player saw, offer `offer` for at most `maxPrice`. The inputs come
 * from the player: anything odd is refused, and so is a shelf that changed since (a lot of the new
 * one may cost another resource). A lot paid in crystals comes back with its price, which the caller
 * takes before saving the city.
 */
export function buyLot(city: CityState, balance: Balance, seen: ShelfSeen, index: unknown, offer: unknown, maxPrice: unknown, now: number, seed: ShopSeed): BuyResult {
  const opened = openShop(city, balance, now, seed);
  if (!opened.ok) return opened;
  const { shop } = opened;
  if (!sameShelf(shop, seen)) return { ok: false, reason: 'refreshed' };
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= shop.lots.length) return { ok: false, reason: 'bad_lot' };
  const lot = shop.lots[index]!;
  if (lot.offer !== offer) return { ok: false, reason: 'bad_lot' };
  if (lot.bought) return { ok: false, reason: 'sold' };
  const limit = agreed(maxPrice);
  if (limit === null || lot.price > limit) return { ok: false, reason: 'price_changed' };
  let next = opened.city;
  if (lot.pay !== 'crystals') {
    if (next.resources[lot.pay] < lot.price) return { ok: false, reason: 'resources' };
    next = { ...next, resources: { ...next.resources, [lot.pay]: next.resources[lot.pay] - lot.price } };
  }
  const lots = shop.lots.map((l, i): ShopLot => (i === index ? { ...l, bought: true } : l));
  next = addItems({ ...next, secretShop: { ...shop, lots } }, lot.items);
  return { ok: true, city: next, lot, crystals: lot.pay === 'crystals' ? lot.price : 0 };
}

/**
 * New items on the shelf now, for crystals; the caller takes `price` before saving. The bundles stay
 * as they are, bought or not: crystals buy no resources, not even another chance at cheap ones.
 */
export function refreshShop(
  city: CityState,
  balance: Balance,
  seen: ShelfSeen,
  maxPrice: unknown,
  now: number,
  seed: ShopSeed,
): { ok: true; city: CityState; price: number } | { ok: false; reason: SecretShopBlock } {
  const opened = openShop(city, balance, now, seed);
  if (!opened.ok) return opened;
  const { shop } = opened;
  if (!sameShelf(shop, seen)) return { ok: false, reason: 'refreshed' };
  const price = refreshPrice(balance, shop.refreshes);
  if (price === null) return { ok: false, reason: 'no_refresh' };
  const limit = agreed(maxPrice);
  if (limit === null || price > limit) return { ok: false, reason: 'price_changed' };
  const refreshes = shop.refreshes + 1;
  const bundles = shop.lots.filter((lot) => lot.pay !== 'crystals');
  const items = rollItems(opened.city, balance, shop.lots.length - bundles.length, createRng(seed(shop.window, refreshes)));
  const fresh: SecretShopState = { window: shop.window, refreshes, lots: [...bundles, ...items] };
  return { ok: true, city: { ...opened.city, secretShop: fresh }, price };
}

/** A lot always on the shelf (Р-145): at its list price, no discount, as often as the player likes. */
export interface FixedLot {
  offer: string;
  items: ItemBag;
  price: number;
}

/** The lots always on the shelf of this city's shop; none without the shop. */
export function fixedLots(city: CityState, balance: Balance): FixedLot[] {
  if (shopSlots(city, balance) === 0) return [];
  return Object.entries(balance.secretShop.fixed).map(([offer, def]) => ({ offer, items: { ...def.items }, price: def.crystals }));
}

/**
 * Buys the lot `offer` that is always on the shelf, for at most `maxPrice` crystals. The caller takes
 * `crystals` before saving the city.
 */
export function buyFixed(
  city: CityState,
  balance: Balance,
  offer: unknown,
  maxPrice: unknown,
  now: number,
): { ok: true; city: CityState; lot: FixedLot; crystals: number } | { ok: false; reason: SecretShopBlock } {
  const current = advance(city, balance, now);
  if (shopSlots(current, balance) === 0) return { ok: false, reason: 'no_shop' };
  const lot = fixedLots(current, balance).find((l) => l.offer === offer);
  if (!lot) return { ok: false, reason: 'bad_lot' };
  const limit = agreed(maxPrice);
  if (limit === null || lot.price > limit) return { ok: false, reason: 'price_changed' };
  return { ok: true, city: addItems(current, lot.items), lot, crystals: lot.price };
}
