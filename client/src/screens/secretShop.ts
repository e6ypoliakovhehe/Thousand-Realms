import { RESOURCE_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ResourceId } from '../../../shared/src/balance/types.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { counted, formatAmount, formatCompact, formatDuration } from '../../../shared/src/format.ts';
import { t } from '../../../shared/src/i18n.ts';
import { isBoost, isSpeedup, packsWorth } from '../../../shared/src/items.ts';
import { fixedLots, nextRefreshAt, refreshPrice, shopWindow } from '../../../shared/src/secretShop.ts';
import type { FixedLot, ShopLot } from '../../../shared/src/secretShop.ts';
import { el, setText } from '../dom.ts';
import { icon } from '../icons.ts';
import type { IconId } from '../icons.ts';
import { SPEEDUP_ICONS, boostIcon, itemIcon, itemName } from '../itemText.ts';
import { isIdentityItem } from '../../../shared/src/identity.ts';

/**
 * The secret shop's sheet (Р-139): the lots of the current assortment, each with its discount, the
 * old price and the new one; when the next assortment comes, and the early refresh for crystals.
 * The assortment itself is the server's, kept in the city: the sheet asks for a new one when the
 * old one's time is over. A purchase for crystals takes two taps.
 */

export interface SecretShopPanel {
  element: HTMLElement;
  update(city: CityState, crystals: number, now: number, busy: boolean): void;
}

export interface SecretShopOptions {
  balance: Balance;
  /** The kept assortment is out of date: ask the server for the current one. */
  onStale: () => void;
  onBuy: (shelf: Shelf, index: number, lot: ShopLot) => Promise<boolean>;
  onRefresh: (shelf: Shelf, price: number) => Promise<boolean>;
  /** A lot always on the shelf (Р-145), for crystals. */
  onBuyFixed: (lot: FixedLot) => Promise<boolean>;
  /** Not enough crystals: the crystal shop. */
  onOpenShop: () => void;
}

/** The shelf the player sees: the server refuses a purchase from one that has changed since. */
export interface Shelf {
  window: number;
  refreshes: number;
}

const RESOURCE_ICONS: Record<ResourceId, IconId> = { food: 'i-food', wood: 'i-wood', stone: 'i-stone', gold: 'i-gold' };

const DAYS = ['день', 'дня', 'дней'] as const;

/** How long a first tap on a crystal price waits for the second. */
const CONFIRM_MS = 4000;

export function createSecretShopPanel(options: SecretShopOptions): SecretShopPanel {
  const { balance } = options;
  const element = el('div', 'secret-shop');
  const intro = el('p', 'up-role', t('Каждые 8 часов у лавки новый товар, свой для каждого игрока. Всё дешевле обычного, каждый лот продаётся один раз. За кристаллы можно сменить предметы раньше, наборы ресурсов ждут нового привоза.'));
  const timer = el('p', 'up-effect up-now hud-num');
  const list = el('div', 'shop-list');
  const fixedTitle = el('h3', 'shop-title', t('Всегда в продаже'));
  const fixedList = el('div', 'shop-list');
  const refresh = el('button', 'shop-buy secret-refresh');
  refresh.type = 'button';
  const note = el('p', 'up-effect');
  const refreshRow = el('div', 'secret-refresh-row');
  refreshRow.append(el('span', 'up-effect', t('Новые предметы сейчас')), refresh);
  element.append(intro, timer, list, refreshRow, fixedTitle, fixedList, note);

  let city: CityState | null = null;
  let gems = 0;
  let now = 0;
  let busy = false;
  /** Which button waits for its second tap: a lot's index, 'refresh' or a fixed lot's offer, and until when. */
  let confirm: { key: number | string; until: number } | null = null;
  /** The window the sheet last asked a new assortment for: asked once, not on every tick. */
  let asked = -1;
  let drawn = '';

  function waiting(key: number | string): boolean {
    return confirm !== null && confirm.key === key && confirm.until > Date.now();
  }

  function priceTag(button: HTMLElement, pay: ShopLot['pay'], price: number): void {
    button.textContent = '';
    if (pay === 'crystals') button.append(icon('i-gem', 'hud-gems-icon'));
    else {
      const res = el('span', `secret-pay res-${pay}`);
      res.append(icon(RESOURCE_ICONS[pay]));
      button.append(res);
    }
    button.append(el('span', 'hud-num', formatAmount(price)));
  }

  function lotTitle(lot: ShopLot): { name: string; detail: string; icon: IconId; tone: string } {
    const worth = packsWorth(balance, lot.items);
    const resources = RESOURCE_IDS.filter((id) => (worth[id] ?? 0) > 0);
    if (resources.length > 0) {
      const detail = resources.map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(worth[id] ?? 0)}`).join(', ');
      return { name: t('Набор ресурсов'), detail, icon: RESOURCE_ICONS[resources[0]!], tone: resources.length === 1 ? `res-${resources[0]}` : '' };
    }
    const [id, count] = Object.entries(lot.items)[0]!;
    const def = balance.items[id]!;
    const name = itemName(balance, def) + (count > 1 ? ` ×${count}` : '');
    const iconId: IconId = isSpeedup(def) ? SPEEDUP_ICONS[def.speedup] : isBoost(def) ? boostIcon(def) : 'i-bag';
    return { name, detail: t('Предмет в инвентарь'), icon: iconId, tone: '' };
  }

  function row(shelf: Shelf, lot: ShopLot, index: number): HTMLElement {
    const line = el('div', `shop-row secret-lot${lot.bought ? ' secret-sold' : ''}`);
    const title = lotTitle(lot);
    const square = el('span', `shop-row-icon ${title.tone}`);
    square.append(icon(title.icon));
    const text = el('span', 'shop-row-text');
    text.append(el('span', 'shop-row-name', title.name), el('span', 'shop-row-detail hud-num', title.detail));
    // The discount, and what the lot would cost without it.
    const deal = el('span', 'secret-deal hud-num');
    deal.append(el('b', 'secret-off', `−${lot.discountPct}%`), el('s', 'secret-old', formatAmount(lot.fullPrice)));
    const buy = el('button', 'shop-buy');
    buy.type = 'button';
    if (lot.bought) {
      buy.textContent = t('Куплено');
      buy.disabled = true;
    } else {
      const crystalsShort = lot.pay === 'crystals' && gems < lot.price;
      const resourcesShort = lot.pay !== 'crystals' && city!.resources[lot.pay] < lot.price;
      priceTag(buy, lot.pay, lot.price);
      if (waiting(index)) {
        buy.classList.add('shop-confirm');
        buy.prepend(el('span', '', t('Купить?')));
      }
      buy.disabled = busy || resourcesShort;
      buy.addEventListener('click', () => {
        if (crystalsShort) return options.onOpenShop();
        if (lot.pay === 'crystals' && !waiting(index)) {
          confirm = { key: index, until: Date.now() + CONFIRM_MS };
          drawn = '';
          return render();
        }
        confirm = null;
        void options.onBuy(shelf, index, lot).then((ok) => {
          if (ok) setText(note, t`Куплено: ${title.name.toLowerCase()}. Ищите в инвентаре.`);
        });
      });
    }
    line.append(square, text, deal, buy);
    return line;
  }

  /** What a lot always on the shelf does, under its name. */
  function fixedDetail(lot: FixedLot): string {
    const [id] = Object.keys(lot.items);
    const def = id === undefined ? undefined : balance.items[id];
    return def && isIdentityItem(def) ? t`Новое имя, новое место, ни одного следа. Не чаще раза в ${counted(balance.identity.cooldownDays, DAYS)}.` : t('Предмет в инвентарь');
  }

  function fixedRow(lot: FixedLot): HTMLElement {
    const line = el('div', 'shop-row secret-lot secret-fixed');
    const [id, count] = Object.entries(lot.items)[0]!;
    const def = balance.items[id]!;
    const square = el('span', 'shop-row-icon');
    square.append(icon(itemIcon(def)));
    const text = el('span', 'shop-row-text');
    text.append(el('span', 'shop-row-name', itemName(balance, def) + (count > 1 ? ` ×${count}` : '')), el('span', 'shop-row-detail', fixedDetail(lot)));
    const key = `fixed:${lot.offer}`;
    const buy = el('button', 'shop-buy');
    buy.type = 'button';
    priceTag(buy, 'crystals', lot.price);
    if (waiting(key)) {
      buy.classList.add('shop-confirm');
      buy.prepend(el('span', '', t('Купить?')));
    }
    buy.disabled = busy;
    buy.addEventListener('click', () => {
      if (gems < lot.price) return options.onOpenShop();
      if (!waiting(key)) {
        confirm = { key, until: Date.now() + CONFIRM_MS };
        drawn = '';
        return render();
      }
      confirm = null;
      void options.onBuyFixed(lot).then((ok) => {
        if (ok) setText(note, t`Куплено: ${itemName(balance, def).toLowerCase()}. Ищите в инвентаре.`);
      });
    });
    line.append(square, text, buy);
    return line;
  }

  function render(): void {
    if (!city) return;
    const shop = city.secretShop;
    const window = shopWindow(balance, now);
    if (!shop || shop.window !== window) {
      if (asked !== window && !busy) {
        asked = window;
        options.onStale();
      }
      return;
    }
    setText(timer, t`Новый товар через ${formatDuration(nextRefreshAt(balance, now) - now)}`);
    const price = refreshPrice(balance, shop.refreshes);
    const key = JSON.stringify([shop, gems, busy, confirm && waiting(confirm.key) ? confirm.key : null, Math.floor(city.resources.food), Math.floor(city.resources.wood), Math.floor(city.resources.stone), Math.floor(city.resources.gold)]);
    if (key === drawn) return;
    drawn = key;
    const shelf = { window: shop.window, refreshes: shop.refreshes };
    list.replaceChildren(...shop.lots.map((lot, i) => row(shelf, lot, i)));
    const fixed = fixedLots(city, balance);
    fixedList.replaceChildren(...fixed.map(fixedRow));
    fixedTitle.hidden = fixed.length === 0;
    refreshRow.hidden = price === null;
    if (price !== null) {
      priceTag(refresh, 'crystals', price);
      if (waiting('refresh')) {
        refresh.classList.add('shop-confirm');
        refresh.prepend(el('span', '', t('Обновить?')));
      } else refresh.classList.remove('shop-confirm');
      refresh.disabled = busy;
    }
  }

  refresh.addEventListener('click', () => {
    const shop = city?.secretShop;
    const price = shop ? refreshPrice(balance, shop.refreshes) : null;
    if (!shop || price === null) return;
    if (gems < price) return options.onOpenShop();
    if (!waiting('refresh')) {
      confirm = { key: 'refresh', until: Date.now() + CONFIRM_MS };
      drawn = '';
      return render();
    }
    confirm = null;
    void options.onRefresh({ window: shop.window, refreshes: shop.refreshes }, price).then((ok) => {
      if (ok) setText(note, t('Предметы обновлены'));
    });
  });

  return {
    element,
    update(nextCity, nextGems, nextNow, nextBusy) {
      city = nextCity;
      gems = nextGems;
      now = nextNow;
      busy = nextBusy;
      render();
    },
  };
}
