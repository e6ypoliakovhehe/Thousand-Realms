import { TRAINING_BUILDINGS } from '../../shared/src/balance/types.ts';
import type { Balance, TeleportKind, TrainingBuilding } from '../../shared/src/balance/types.ts';
import { FOREVER, advance } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { formatAmount, formatCoords, formatDuration } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import { EXTRA_TARGETS, boostItems, crystalItems, extraQueuesUntil, itemCount, itemDef, packItems, speedupFits, speedupItems, speedupPlan, teleportItems } from '../../shared/src/items.ts';
import type { BoostDef, ItemTarget, ItemUse } from '../../shared/src/items.ts';
import { shieldLeftMs } from '../../shared/src/siege.ts';
import { identityItems, nextIdentityAt } from '../../shared/src/identity.ts';
import type { CityResponse } from '../../shared/src/protocol.ts';
import type { Api } from './api.ts';
import { ApiError } from './api.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { IconId } from './icons.ts';
import { QUEUE_ICONS, SHIELD_ICONS, SPEEDUP_ICONS, TELEPORT_ICONS, boostIcon, gainText, itemName } from './itemText.ts';
import type { GameStore } from './store.ts';

/**
 * The inventory (Р-113): the panel of the tab «Инвентарь» (Р-114). On top the shields and extra
 * queues in force (Р-119) and the running orders, each with a button that spends the speedups that
 * fit it; below, what the player has: speedups, shields and extra queues to use, teleports (Р-146) and
 * resource packs to open. The rules and the counts are the server's.
 */

export interface ItemsSheet {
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
  /** The teleport to a tile: the player picks the tile on the map (Р-146). */
  onPickTile?: () => void;
}

/** Why the server would not use an item, by its code. */
const REFUSALS: Record<string, string> = {
  no_order: 'Этот заказ уже закончился.',
  no_item: 'Таких предметов уже нет.',
  queues_full: 'Все очереди этого вида уже открыты VIP-статусом.',
  wrong_order: 'Это ускорение не подходит к заказу.',
  under_attack: 'На замок идёт войско: щит сейчас поставить нельзя.',
  army_out: 'Ваше войско в походе или стоит у союзника: щит можно, когда оно повернёт домой.',
};

/** Why the server would not give a new identity (Р-148), by its code. */
const IDENTITY_REFUSALS: Record<string, string> = {
  no_item: 'Предмета «Смена личности» уже нет.',
  cooldown: 'Личность меняли недавно: подождите конца паузы.',
  army_out: 'Ваше войско, обоз или разведчик вне замка. Верните всех домой и попробуйте снова.',
  under_attack: 'На замок идёт чужое войско или разведчик. Дождитесь, пока оно дойдёт или повернёт.',
  leader_must_transfer: 'Вы лидер альянса: сначала передайте лидерство.',
  map_full: 'Сейчас нет свободного места для замка. Попробуйте позже.',
};

/** What a change of identity does (Р-148): the description of the item. */
const IDENTITY_TEXT =
  'Начните заново под другим именем. Вы получите новое случайное имя, замок переедет далеко, в случайное место той же земли, вы выйдете из альянса. Ваши сообщения в общем чате и чате альянса сотрутся, личные переписки и блокировки удалятся, аватар станет буквой имени. Ни имя, ни место, ни переписка не приведут к прежней личности. Всё ваше остаётся: здания, войско, герои, ресурсы, предметы, кристаллы и VIP, поэтому могущество и очки мероприятия прежние.';
/** Why the server would not move the castle, by its code (Р-146). */
export const TELEPORT_REFUSALS: Record<string, string> = {
  no_item: 'Таких предметов уже нет.',
  army_out: 'Сначала верните домой все войска, обозы и разведчиков.',
  under_attack: 'На замок идёт войско или разведчик: переехать сейчас нельзя.',
  no_room: 'Свободной клетки не нашлось. Попробуйте ещё раз.',
  fogged: 'Эта клетка под туманом: сначала разведайте её.',
  bad_tile: 'Сюда замок не перенести.',
  not_ground: 'Замок встаёт только на ровную пустую землю.',
  occupied: 'Клетка занята.',
  foreign_land: 'Это земля другого альянса.',
  zone_closed: 'В эту область замок вашего уровня пока не перенести.',
  no_road: 'Все дороги туда закрыты воротами другого альянса.',
};

/** What a teleport does, under its name. */
const TELEPORT_TEXT: Record<TeleportKind, string> = {
  random: 'Переносит замок на случайную свободную клетку вашей области.',
  target: 'Переносит замок на клетку, которую вы выберете на карте.',
};

/** What a shield or an extra queue does, under its name. */
const BOOST_TEXT = {
  attack: 'Замок нельзя атаковать и разведать. Спадёт, если вы нападёте сами.',
  scout: 'Разведчики не увидят ничего. Атаковать замок можно.',
  build: 'Ещё одна очередь стройки: вторая, а если она открыта, третья.',
  research: 'Ещё одна очередь науки: вторая, а если она открыта, третья.',
} as const;

/** A second tap confirms the random teleport only this soon after the first. */
const CONFIRM_MS = 4000;

interface Order {
  target: ItemTarget;
  icon: IconId;
  name: string;
  finishAt: number;
}

export function createItems(options: ItemsOptions): ItemsSheet {
  const { balance, api, store } = options;

  const sheet = el('div', 'hud-plate hud-sheet shop items');
  sheet.hidden = true;
  const head = el('div', 'shop-head');
  head.append(icon('i-bag'), el('b', '', t('Предметы')));
  const message = el('p', 'hud-sheet-text shop-message');
  message.hidden = true;
  const activeTitle = el('h3', 'shop-title', t('Действует'));
  const activeList = el('div', 'shop-list');
  const ordersTitle = el('h3', 'shop-title', t('Ускорить'));
  const orderList = el('div', 'shop-list');
  const speedTitle = el('h3', 'shop-title', t('Ускорения'));
  const speedList = el('div', 'items-grid');
  const boostTitle = el('h3', 'shop-title', t('Щиты и очереди'));
  const boostList = el('div', 'shop-list');
  const specialTitle = el('h3', 'shop-title', t('Особые'));
  const specialList = el('div', 'shop-list');
  const teleportTitle = el('h3', 'shop-title', t('Перемещение замка'));
  const teleportList = el('div', 'shop-list');
  const gemTitle = el('h3', 'shop-title', t('Кристаллы'));
  const gemList = el('div', 'shop-list');
  const packTitle = el('h3', 'shop-title', t('Ресурсы'));
  const packList = el('div', 'shop-list');
  const empty = el('p', 'hud-sheet-text shop-note', t('Предметов пока нет. Их дают награда за вход, сундуки дня, мероприятия, чудовища и боссы.'));
  const note = el('p', 'hud-sheet-text shop-note', t('Предметы лежат отдельно от склада: при грабеже их не забирают.'));
  sheet.append(head, message, activeTitle, activeList, ordersTitle, orderList, speedTitle, speedList, boostTitle, boostList, teleportTitle, teleportList, specialTitle, specialList, gemTitle, gemList, packTitle, packList, empty, note);

  let busy = false;
  /** The random teleport asks twice: the castle moves at the second tap, if it comes soon. */
  let confirmUntil = 0;
  /** How far the player went in confirming a change of identity: 0 none, 1 warned, 2 asked the last time. */
  let identityStep = 0;
  /** What the lists show, so they are rebuilt only when it changes; timers update every tick. */
  let shown = '';
  const timers: { finishAt: number; text: HTMLElement; extra: string }[] = [];

  function open(): void {
    if (sheet.hidden) options.onOpen();
    sheet.hidden = false;
    message.hidden = true;
    shown = '';
    tick();
  }

  function close(): void {
    sheet.hidden = true;
    identityStep = 0;
  }

  function say(text: string): void {
    setText(message, text);
    message.hidden = false;
  }

  function run(action: () => Promise<CityResponse>, done: (before: CityState) => string, refusals: Record<string, string> = REFUSALS): void {
    if (busy) return;
    busy = true;
    message.hidden = true;
    const before = store.view().city;
    store
      .run(action)
      .then(() => say(done(before)))
      .catch((error: unknown) => {
        const code = error instanceof ApiError ? error.code : '';
        say(t(refusals[code] ?? 'Не получилось. Попробуйте ещё раз.'));
      })
      .finally(() => {
        busy = false;
        shown = '';
        tick();
      });
  }

  function ordersOf(city: CityState, now: number): Order[] {
    const orders: Order[] = [];
    const add = (target: ItemTarget, iconId: IconId, name: string, finishAt: number): void => {
      if (finishAt > now) orders.push({ target, icon: iconId, name, finishAt });
    };
    for (const [target, order] of [['build', city.buildQueue], ['build2', city.buildQueue2], ['build3', city.buildQueue3]] as const) {
      if (order) add(target, 'i-build', t`${balance.buildings[order.building].name}, ур. ${order.toLevel}`, order.finishAt);
    }
    for (const [target, order] of [['research', city.researchQueue], ['research2', city.researchQueue2], ['research3', city.researchQueue3]] as const) {
      if (order) add(target, 'i-research', t`${balance.research[order.research].name}, ур. ${order.toLevel}`, order.finishAt);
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
    row.append(square, text, use);
    // Crystals finish only the orders of the main queues; the extra ones are sped up by items alone.
    if (!Object.hasOwn(EXTRA_TARGETS, order.target)) row.append(gems);
    return row;
  }

  /** Shields and extra queues in force, each with the time it has left. */
  function activeRows(city: CityState, now: number): HTMLElement[] {
    const rows: HTMLElement[] = [];
    const add = (iconId: IconId, name: string, until: number): void => {
      const row = el('div', 'shop-row');
      const square = el('span', 'shop-row-icon');
      square.append(icon(iconId));
      const text = el('span', 'shop-row-text');
      const detail = el('span', 'shop-row-detail hud-num');
      text.append(el('span', 'shop-row-name', name), detail);
      timers.push({ finishAt: until, text: detail, extra: '' });
      row.append(square, text);
      rows.push(row);
    };
    const shield = shieldLeftMs(city, balance, now);
    if (shield > 0) add(SHIELD_ICONS.attack, city.shieldNewbie ? t('Щит новичка') : t('Щит от нападений'), now + shield);
    if ((city.scoutShieldUntil ?? 0) > now) add(SHIELD_ICONS.scout, t('Щит от разведки'), city.scoutShieldUntil!);
    // VIP's queues never close: only the ones items keep open are listed with their time.
    extraQueuesUntil(city, balance, 'build', now).forEach((until, i) => {
      if (until !== null && until !== FOREVER) add(QUEUE_ICONS.build, t`Очередь стройки ${i + 2}`, until);
    });
    extraQueuesUntil(city, balance, 'research', now).forEach((until, i) => {
      if (until !== null && until !== FOREVER) add(QUEUE_ICONS.research, t`Очередь науки ${i + 2}`, until);
    });
    return rows;
  }

  function boostRow(city: CityState, id: string, def: BoostDef): HTMLElement | null {
    const count = itemCount(city, id);
    if (count === 0) return null;
    const row = el('div', 'shop-row items-boost');
    const square = el('span', 'shop-row-icon');
    square.append(icon(boostIcon(def)));
    const text = el('span', 'shop-row-text');
    const what = t(BOOST_TEXT['shield' in def ? def.shield : def.queue]);
    text.append(el('span', 'shop-row-name', `${itemName(balance, def)} ×${count}`), el('span', 'shop-row-detail items-boost-text', what));
    const use = el('button', 'shop-buy', t('Применить'));
    use.type = 'button';
    use.disabled = busy;
    use.addEventListener('click', () =>
      run(
        () => api.useBoost(id),
        () => t`Применено: ${itemName(balance, def).toLowerCase()}.`,
      ),
    );
    row.append(square, text, use);
    return row;
  }

  /** The change of identity (Р-148): two confirmations, then a new name and place; the page starts over. */
  function identityRow(city: CityState, id: string, now: number): HTMLElement | null {
    const count = itemCount(city, id);
    if (count === 0) return null;
    const def = itemDef(balance, id)!;
    const row = el('div', 'shop-row items-boost items-identity');
    const square = el('span', 'shop-row-icon');
    square.append(icon('i-mask'));
    const text = el('span', 'shop-row-text');
    text.append(el('span', 'shop-row-name', `${itemName(balance, def)} ×${count}`), el('span', 'shop-row-detail items-boost-text', t(IDENTITY_TEXT)));
    const wait = nextIdentityAt(city, balance) - now;
    const use = el('button', 'shop-buy', wait > 0 ? t`Через ${formatDuration(wait)}` : identityStep === 0 ? t('Использовать') : identityStep === 1 ? t('Сменить личность') : t('Да, навсегда'));
    use.type = 'button';
    use.disabled = busy || wait > 0;
    if (identityStep > 0) use.classList.add('shop-confirm');
    if (identityStep === 2) use.classList.add('identity-final');
    use.addEventListener('click', () => {
      if (identityStep === 0) {
        identityStep = 1;
        say(t('Старое имя, место и переписки исчезнут для всех игроков, вернуть их нельзя. Нажмите «Сменить личность», чтобы продолжить.'));
      } else if (identityStep === 1) {
        identityStep = 2;
        say(t('Последний вопрос: сменить личность навсегда?'));
      } else {
        identityStep = 0;
        changeIdentity(id);
        return;
      }
      shown = '';
      tick();
    });
    row.append(square, text, use);
    if (identityStep > 0) {
      const cancel = el('button', 'shop-buy items-all', t('Отмена'));
      cancel.type = 'button';
      cancel.addEventListener('click', () => {
        identityStep = 0;
        message.hidden = true;
        shown = '';
        tick();
      });
      row.append(cancel);
    }
    return row;
  }

  function changeIdentity(id: string): void {
    if (busy) return;
    busy = true;
    message.hidden = true;
    store
      .run(() => api.changeIdentity(id))
      .then(() => {
        say(t`Теперь вас зовут «${store.view().player.name}». Замок на новом месте.`);
        // Everything the page holds about the old name (the map, the chats) starts over.
        setTimeout(() => location.reload(), 2500);
      })
      .catch((error: unknown) => {
        const code = error instanceof ApiError ? error.code : '';
        say(t(IDENTITY_REFUSALS[code] ?? 'Не получилось. Попробуйте ещё раз.'));
      })
      .finally(() => {
        busy = false;
        shown = '';
        tick();
      });
  }


  /** A teleport: the random one moves the castle at the second tap, the other opens the map to pick a tile. */
  function teleportRow(city: CityState, id: string, kind: TeleportKind): HTMLElement | null {
    const count = itemCount(city, id);
    if (count === 0) return null;
    const row = el('div', 'shop-row items-boost');
    const square = el('span', 'shop-row-icon');
    square.append(icon(TELEPORT_ICONS[kind]));
    const text = el('span', 'shop-row-text');
    const def = balance.items[id]!;
    text.append(el('span', 'shop-row-name', `${itemName(balance, def)} ×${count}`), el('span', 'shop-row-detail items-boost-text', t(TELEPORT_TEXT[kind])));
    const asking = kind === 'random' && confirmUntil > api.now();
    const use = el('button', 'shop-buy', kind === 'target' ? t('На карте') : asking ? t('Точно?') : t('Применить'));
    use.type = 'button';
    use.disabled = busy;
    use.addEventListener('click', () => {
      if (kind === 'target') {
        options.onPickTile?.();
        return;
      }
      if (confirmUntil <= api.now()) {
        confirmUntil = api.now() + CONFIRM_MS;
        shown = '';
        tick();
        return;
      }
      confirmUntil = 0;
      run(
        () => api.teleport(id),
        () => {
          const at = store.view().position;
          return t`Замок перенесён на ${formatCoords(at.x, at.y)}.`;
        },
        TELEPORT_REFUSALS,
      );
    });
    row.append(square, text, use);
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

  /** A pack of resources or of crystals, with buttons to open one or all. */
  function packRow(city: CityState, id: string): HTMLElement | null {
    const def = itemDef(balance, id);
    const count = itemCount(city, id);
    if (!def || !('resource' in def || 'crystals' in def) || count === 0) return null;
    const row = el('div', 'shop-row');
    const square = el('span', 'resource' in def ? `shop-row-icon res-${def.resource}` : 'shop-row-icon');
    square.append('resource' in def ? icon(`i-${def.resource}` as IconId) : icon('i-gem', 'hud-gems-icon'));
    const text = el('span', 'shop-row-text');
    text.append(el('span', 'shop-row-name', itemName(balance, def)), el('span', 'shop-row-detail hud-num', `×${count}`));
    row.append(square, text);
    const openOne = el('button', 'shop-buy', t('Открыть'));
    openOne.type = 'button';
    openOne.disabled = busy;
    const got = (opened: number) => (before: CityState): string =>
      'crystals' in def ? t`Получено кристаллов: ${formatAmount(def.crystals * opened)}.` : t`Получено: ${gainText(balance, before, store.view().city)}.`;
    openOne.addEventListener('click', () => run(() => api.openPacks(id, 1), got(1)));
    row.append(openOne);
    if (count > 1) {
      const openAll = el('button', 'shop-buy items-all', t('Все'));
      openAll.type = 'button';
      openAll.disabled = busy;
      openAll.addEventListener('click', () => run(() => api.openPacks(id, count), got(count)));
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
    // What is in force: a shield or queue that runs out drops out of the list.
    const active = [
      shieldLeftMs(city, balance, now) > 0 ? city.shieldUntil : 0,
      city.shieldNewbie,
      (city.scoutShieldUntil ?? 0) > now ? city.scoutShieldUntil : 0,
      extraQueuesUntil(city, balance, 'build', now),
      extraQueuesUntil(city, balance, 'research', now),
    ];
    const state = JSON.stringify([orders.map((o) => [o.target, o.finishAt]), city.items ?? {}, busy, active, confirmUntil > now, identityStep, nextIdentityAt(city, balance) > now]);
    if (state !== shown) {
      shown = state;
      timers.length = 0;
      activeList.replaceChildren(...activeRows(city, now));
      activeTitle.hidden = activeList.childElementCount === 0;
      orderList.replaceChildren(...orders.map((order) => orderRow(city, order, now)));
      boostList.replaceChildren(...boostItems(balance).flatMap(({ id, ...def }) => boostRow(city, id, def) ?? []));
      boostTitle.hidden = boostList.childElementCount === 0;
      teleportList.replaceChildren(...teleportItems(balance).flatMap((item) => teleportRow(city, item.id, item.teleport) ?? []));
      teleportTitle.hidden = teleportList.childElementCount === 0;
      speedList.replaceChildren(...speedupItems(balance).flatMap((item) => speedupTile(city, item.id) ?? []));
      specialList.replaceChildren(...identityItems(balance).flatMap((id) => identityRow(city, id, now) ?? []));
      specialTitle.hidden = specialList.childElementCount === 0;
      gemList.replaceChildren(...crystalItems(balance).flatMap((item) => packRow(city, item.id) ?? []));
      gemTitle.hidden = gemList.childElementCount === 0;
      packList.replaceChildren(...packItems(balance).flatMap((item) => packRow(city, item.id) ?? []));
      ordersTitle.hidden = orders.length === 0;
      speedTitle.hidden = speedList.childElementCount === 0;
      packTitle.hidden = packList.childElementCount === 0;
      empty.hidden = [speedList, boostList, teleportList, specialList, gemList, packList].some((list) => list.childElementCount > 0);
    }
    for (const timer of timers) setText(timer.text, formatDuration(Math.max(0, timer.finishAt - now)) + timer.extra);
  }

  return { sheet, open, close, tick };
}
