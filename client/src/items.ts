import { TRAINING_BUILDINGS } from '../../shared/src/balance/types.ts';
import type { Balance, TrainingBuilding } from '../../shared/src/balance/types.ts';
import { advance } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import type { SpeedupTarget } from '../../shared/src/crystals.ts';
import { formatDuration } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import { itemCount, itemDef, packItems, speedupFits, speedupItems, speedupPlan } from '../../shared/src/items.ts';
import type { ItemUse } from '../../shared/src/items.ts';
import type { CityResponse } from '../../shared/src/protocol.ts';
import type { Api } from './api.ts';
import { ApiError } from './api.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { IconId } from './icons.ts';
import { SPEEDUP_ICONS, gainText, itemName } from './itemText.ts';
import type { GameStore } from './store.ts';

/**
 * The inventory (Р-113): a round button on the city's quick column and the sheet it opens. On top the
 * running orders, each with a button that spends the speedups that fit it; below, what the player
 * has: speedups, and resource packs to open. The rules and the counts are the server's.
 */

export interface ItemsSheet {
  button: HTMLButtonElement;
  sheet: HTMLElement;
  /** Opens the sheet (the city's "speed up" does). */
  open(): void;
  close(): void;
  /** Numbers and timers: call as often as the HUD ticks. */
  tick(): void;
}

export interface ItemsOptions {
  balance: Balance;
  api: Api;
  store: GameStore;
  /** The sheet is about to open: other sheets close. */
  onOpen: () => void;
  /** Speeding up for crystals: the shop. */
  onOpenShop: () => void;
}

/** Why the server would not use an item, by its code. */
const REFUSALS: Record<string, string> = {
  no_order: 'Этот заказ уже закончился.',
  no_item: 'Таких предметов уже нет.',
  wrong_order: 'Это ускорение не подходит к заказу.',
};

interface Order {
  target: SpeedupTarget;
  icon: IconId;
  name: string;
  finishAt: number;
}

export function createItems(options: ItemsOptions): ItemsSheet {
  const { balance, api, store } = options;

  const button = el('button', 'hud-round');
  button.type = 'button';
  button.setAttribute('aria-label', t('Предметы'));
  button.title = t('Предметы');
  button.append(icon('i-bag'));

  const sheet = el('div', 'hud-plate hud-sheet shop items');
  sheet.hidden = true;
  const head = el('div', 'shop-head');
  head.append(icon('i-bag'), el('b', '', t('Предметы')));
  const message = el('p', 'hud-sheet-text shop-message');
  message.hidden = true;
  const ordersTitle = el('h3', 'shop-title', t('Ускорить'));
  const orderList = el('div', 'shop-list');
  const speedTitle = el('h3', 'shop-title', t('Ускорения'));
  const speedList = el('div', 'items-grid');
  const packTitle = el('h3', 'shop-title', t('Ресурсы'));
  const packList = el('div', 'shop-list');
  const empty = el('p', 'hud-sheet-text shop-note', t('Предметов пока нет. Их дают награда за вход, сундуки дня, мероприятия, чудовища и боссы.'));
  const note = el('p', 'hud-sheet-text shop-note', t('Предметы лежат отдельно от склада: при грабеже их не забирают.'));
  sheet.append(head, message, ordersTitle, orderList, speedTitle, speedList, packTitle, packList, empty, note);

  let busy = false;
  /** What the lists show, so they are rebuilt only when it changes; timers update every tick. */
  let shown = '';
  const timers: { finishAt: number; text: HTMLElement; extra: string }[] = [];

  button.addEventListener('click', () => (sheet.hidden ? open() : close()));

  function open(): void {
    if (sheet.hidden) options.onOpen();
    sheet.hidden = false;
    message.hidden = true;
    shown = '';
    tick();
  }

  function close(): void {
    sheet.hidden = true;
  }

  function say(text: string): void {
    setText(message, text);
    message.hidden = false;
  }

  function run(action: () => Promise<CityResponse>, done: (before: CityState) => string): void {
    if (busy) return;
    busy = true;
    message.hidden = true;
    const before = store.view().city;
    store
      .run(action)
      .then(() => say(done(before)))
      .catch((error: unknown) => {
        const code = error instanceof ApiError ? error.code : '';
        say(t(REFUSALS[code] ?? 'Не получилось. Попробуйте ещё раз.'));
      })
      .finally(() => {
        busy = false;
        shown = '';
        tick();
      });
  }

  function ordersOf(city: CityState, now: number): Order[] {
    const orders: Order[] = [];
    const add = (target: SpeedupTarget, iconId: IconId, name: string, finishAt: number): void => {
      if (finishAt > now) orders.push({ target, icon: iconId, name, finishAt });
    };
    if (city.buildQueue) add('build', 'i-build', t`${balance.buildings[city.buildQueue.building].name}, ур. ${city.buildQueue.toLevel}`, city.buildQueue.finishAt);
    if (city.researchQueue) {
      add('research', 'i-research', t`${balance.research[city.researchQueue.research].name}, ур. ${city.researchQueue.toLevel}`, city.researchQueue.finishAt);
    }
    for (const building of TRAINING_BUILDINGS as readonly TrainingBuilding[]) {
      const order = city.training?.[building];
      if (order) add(building, 'i-troops', t`${balance.troops[order.troop].name} × ${order.count}`, order.finishAt);
    }
    if (city.healing) add('heal', 'i-heal', t('Лечение раненых'), city.healing.finishAt);
    return orders;
  }

  function minutesOf(plan: ItemUse[]): number {
    return plan.reduce((sum, use) => {
      const def = itemDef(balance, use.item);
      return sum + (def && 'minutes' in def ? def.minutes * use.count : 0);
    }, 0);
  }

  function orderRow(city: CityState, order: Order, now: number): HTMLElement {
    const row = el('div', 'shop-row');
    const square = el('span', 'shop-row-icon');
    square.append(icon(order.icon));
    const text = el('span', 'shop-row-text');
    const detail = el('span', 'shop-row-detail hud-num');
    text.append(el('span', 'shop-row-name', order.name), detail);
    const plan = speedupPlan(city, balance, order.target, order.finishAt - now);
    const minutes = minutesOf(plan);
    const fits = speedupItems(balance).some((item) => speedupFits(item.speedup, order.target) && itemCount(city, item.id) > 0);
    timers.push({ finishAt: order.finishAt, text: detail, extra: minutes > 0 ? ` · ${t`предметы: −${formatDuration(minutes * 60_000)}`}` : '' });
    const use = el('button', 'shop-buy', t('Ускорить'));
    use.type = 'button';
    use.disabled = busy || plan.length === 0;
    use.addEventListener('click', () => {
      // The plan of the moment: the order may have moved on since the row was drawn.
      const fresh = advance(store.view().city, balance, api.now());
      const left = (ordersOf(fresh, api.now()).find((o) => o.target === order.target)?.finishAt ?? 0) - api.now();
      const uses = speedupPlan(fresh, balance, order.target, left);
      if (uses.length === 0) return say(t('Этот заказ уже закончился.'));
      run(
        () => api.useSpeedups(order.target, uses),
        () => t`Потрачено ускорений на ${formatDuration(minutesOf(uses) * 60_000)}.`,
      );
    });
    const gems = el('button', 'shop-buy items-gems');
    gems.type = 'button';
    gems.setAttribute('aria-label', t('За кристаллы'));
    gems.title = t('За кристаллы');
    gems.append(icon('i-gem', 'hud-gems-icon'));
    gems.addEventListener('click', () => options.onOpenShop());
    if (!fits) use.hidden = true;
    row.append(square, text, use, gems);
    return row;
  }

  function speedupTile(city: CityState, id: string): HTMLElement | null {
    const def = itemDef(balance, id);
    const count = itemCount(city, id);
    if (!def || !('speedup' in def) || count === 0) return null;
    const tile = el('div', 'items-tile');
    const square = el('span', 'shop-row-icon');
    square.append(icon(SPEEDUP_ICONS[def.speedup]));
    const text = el('span', 'shop-row-text');
    text.append(el('span', 'items-tile-name', itemName(balance, def)), el('span', 'shop-row-detail hud-num', `×${count}`));
    tile.append(square, text);
    return tile;
  }

  function packRow(city: CityState, id: string): HTMLElement | null {
    const def = itemDef(balance, id);
    const count = itemCount(city, id);
    if (!def || !('resource' in def) || count === 0) return null;
    const row = el('div', 'shop-row');
    const square = el('span', `shop-row-icon res-${def.resource}`);
    square.append(icon(`i-${def.resource}` as IconId));
    const text = el('span', 'shop-row-text');
    text.append(el('span', 'shop-row-name', itemName(balance, def)), el('span', 'shop-row-detail hud-num', `×${count}`));
    row.append(square, text);
    const openOne = el('button', 'shop-buy', t('Открыть'));
    openOne.type = 'button';
    openOne.disabled = busy;
    openOne.addEventListener('click', () => run(() => api.openPacks(id, 1), (before) => t`Получено: ${gainText(balance, before, store.view().city)}.`));
    row.append(openOne);
    if (count > 1) {
      const openAll = el('button', 'shop-buy items-all', t('Все'));
      openAll.type = 'button';
      openAll.disabled = busy;
      openAll.addEventListener('click', () => run(() => api.openPacks(id, count), (before) => t`Получено: ${gainText(balance, before, store.view().city)}.`));
      row.append(openAll);
    }
    return row;
  }

  function tick(): void {
    if (sheet.hidden) return;
    const now = api.now();
    const city = advance(store.view().city, balance, now);
    const orders = ordersOf(city, now);
    // Rebuilt when the orders, the items or the busy state change; a timer alone only rewrites its line.
    const state = JSON.stringify([orders.map((o) => [o.target, o.finishAt]), city.items ?? {}, busy]);
    if (state !== shown) {
      shown = state;
      timers.length = 0;
      orderList.replaceChildren(...orders.map((order) => orderRow(city, order, now)));
      speedList.replaceChildren(...speedupItems(balance).flatMap((item) => speedupTile(city, item.id) ?? []));
      packList.replaceChildren(...packItems(balance).flatMap((item) => packRow(city, item.id) ?? []));
      ordersTitle.hidden = orders.length === 0;
      speedTitle.hidden = speedList.childElementCount === 0;
      packTitle.hidden = packList.childElementCount === 0;
      empty.hidden = speedList.childElementCount > 0 || packList.childElementCount > 0;
    }
    for (const timer of timers) setText(timer.text, formatDuration(Math.max(0, timer.finishAt - now)) + timer.extra);
  }

  return { button, sheet, open, close, tick };
}
