import { RESOURCE_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ResourceBag, ResourceId } from '../../../shared/src/balance/types.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { DAY_MS } from '../../../shared/src/daily.ts';
import { formatAmount, formatCoords, formatDuration, formatShare } from '../../../shared/src/format.ts';
import { t } from '../../../shared/src/i18n.ts';
import { marketTerms } from '../../../shared/src/market.ts';
import { caravanSlots, cityTravelMs, tileDistance } from '../../../shared/src/march.ts';
import type { Point } from '../../../shared/src/march.ts';
import type { AllianceMemberView } from '../../../shared/src/protocol.ts';
import { bagTotal, shipLeftToday, shipNet } from '../../../shared/src/shipment.ts';
import { castleLevel } from '../../../shared/src/city.ts';
import { el, setText } from '../dom.ts';
import { icon } from '../icons.ts';
import type { IconId } from '../icons.ts';
import { bagText } from '../reportText.ts';
import { roadBetween } from '../road.ts';

/**
 * The market's sheet for sending resources to an ally (Р-150): to whom, how much of each resource, what
 * arrives after the market's fee, how long the caravan rides and what is left of the day's limit. The
 * numbers are the rules' own (shared/src/shipment.ts); the sending is the server's.
 */

export interface ShipmentPanel {
  element: HTMLElement;
  /** The sheet has just been opened: the alliance's roster is asked for again. */
  open(): void;
  /** Numbers and buttons for the city at this moment. */
  update(view: CityState, state: ShipmentState): void;
}

export interface ShipmentState {
  now: number;
  busy: boolean;
  /** Where the castle stands. */
  position: Point;
  /** Gates other alliances hold: the road goes round them. */
  shutGates: readonly Point[];
  /** Caravans out now, those that gather and those that carry. */
  caravansOut: number;
}

const RESOURCE_ICONS: Record<ResourceId, IconId> = { food: 'i-food', wood: 'i-wood', stone: 'i-stone', gold: 'i-gold' };

export function createShipmentPanel(options: {
  balance: Balance;
  /** The members of the player's alliance, or null when he is in none. */
  loadAllies: () => Promise<AllianceMemberView[] | null>;
  /** Sends the cargo; true when the server took it. */
  onShip: (x: number, y: number, cargo: ResourceBag) => Promise<boolean>;
}): ShipmentPanel {
  const { balance } = options;
  /** The roster: undefined while it loads, null without an alliance. */
  let allies: AllianceMemberView[] | null | undefined;
  /** The roster could not be loaded. */
  let failed = false;
  let chosen: Point | null = null;
  const cargo: Record<ResourceId, number> = { food: 0, wood: 0, stone: 0, gold: 0 };
  let done = '';

  const element = el('div', 'market');
  const terms = el('p', 'up-role');
  const list = el('div', 'ship-allies');
  const rows = new Map<ResourceId, { input: HTMLInputElement; have: HTMLElement }>();
  const goods = el('div', 'ship-goods');
  for (const res of RESOURCE_IDS) {
    const row = el('label', `ship-good res-${res}`);
    const have = el('span', 'ship-have hud-num');
    const input = el('input', 'market-input hud-num');
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = '0';
    input.step = '1';
    input.placeholder = '0';
    input.setAttribute('aria-label', balance.resources[res].name);
    input.addEventListener('input', () => {
      const value = Math.floor(Number(input.value));
      cargo[res] = Number.isFinite(value) && value > 0 ? value : 0;
      done = '';
      render(false);
    });
    const mark = el('span', 'ship-res');
    mark.append(icon(RESOURCE_ICONS[res]), have);
    row.append(mark, input);
    rows.set(res, { input, have });
    goods.append(row);
  }

  const result = el('div', 'up-action');
  const arrives = el('div', 'up-cost market-gets ship-arrives');
  const go = el('button', 'up-go', t('Отправить'));
  go.type = 'button';
  go.addEventListener('click', () => {
    if (!chosen || bagTotal(cargo) <= 0) return;
    const to = chosen;
    const bag: ResourceBag = {};
    for (const res of RESOURCE_IDS) if (cargo[res] > 0) bag[res] = cargo[res];
    const name = allies?.find((m) => m.x === to.x && m.y === to.y)?.name ?? '';
    void options.onShip(to.x, to.y, bag).then((ok) => {
      if (!ok) return;
      for (const res of RESOURCE_IDS) cargo[res] = 0;
      done = t`Обоз выехал к игроку ${name}`;
      render(true);
    });
  });
  result.append(arrives, go);
  const travel = el('p', 'up-effect hud-num');
  const left = el('p', 'up-effect up-now');
  const note = el('p', 'up-effect');

  element.append(terms, el('h3', 'up-part', t('Кому')), list, el('h3', 'up-part', t('Что отправить')), goods, result, travel, left, note);

  let lastView: CityState | null = null;
  let lastState: ShipmentState | null = null;
  let listKey = '';

  function drawAllies(): void {
    const key = failed ? 'failed' : allies === undefined ? 'loading' : allies === null ? 'none' : `${allies.map((m) => `${m.name}${m.x}:${m.y}`).join('|')}#${chosen ? `${chosen.x}:${chosen.y}` : ''}`;
    if (key === listKey) return;
    listKey = key;
    list.textContent = '';
    if (failed) {
      list.append(el('p', 'up-effect', t('Не удалось загрузить список альянса. Откройте лист ещё раз')));
      return;
    }
    if (allies === undefined) {
      list.append(el('p', 'up-effect', t('Загружаем список альянса…')));
      return;
    }
    const others = (allies ?? []).filter((m) => !m.me);
    if (allies === null || others.length === 0) {
      list.append(el('p', 'up-effect', allies === null ? t('Отправлять ресурсы можно только союзникам. Вступите в альянс.') : t('В альянсе пока никого, кроме вас.')));
      return;
    }
    for (const member of others) {
      const button = el('button', 'ship-ally');
      button.type = 'button';
      button.classList.toggle('active', chosen !== null && chosen.x === member.x && chosen.y === member.y);
      button.append(el('span', 'ship-ally-name', member.name), el('span', 'ship-ally-at hud-num', `${t`ур. ${member.castleLevel}`} · ${formatCoords(member.x, member.y)}`));
      button.addEventListener('click', () => {
        chosen = { x: member.x, y: member.y };
        done = '';
        render(true);
      });
      list.append(button);
    }
  }

  /** Draws the state; `fillFields` puts the amounts back into the fields (not while the player types in one). */
  function render(fillFields: boolean): void {
    const view = lastView;
    const state = lastState;
    if (!view || !state) return;
    // An ally who has left the alliance is no longer offered.
    if (chosen && allies && !allies.some((m) => !m.me && m.x === chosen!.x && m.y === chosen!.y)) chosen = null;
    drawAllies();
    const market = marketTerms(view, balance);
    const fee = market?.feePct ?? 0;
    const rest = shipLeftToday(view, balance, state.now);
    for (const [res, refs] of rows) {
      const have = Math.floor(view.resources[res]);
      cargo[res] = Math.min(cargo[res], have);
      if (fillFields || document.activeElement !== refs.input) refs.input.value = cargo[res] > 0 ? String(cargo[res]) : '';
      setText(refs.have, formatAmount(have));
      refs.input.disabled = state.busy;
    }
    setText(terms, t`Обоз рынка отвезёт ресурсы союзнику по альянсу. Рынок берёт налог ${formatShare(fee / 100)}: столько не доедет.`);
    const total = bagTotal(cargo);
    const net = shipNet(cargo, fee);
    setText(arrives, total > 0 ? t`Дойдёт: ${bagText(balance, net) || t('ничего')}` : t('Дойдёт: —'));
    let way = '';
    if (chosen) {
      const length = roadBetween(state.position, chosen, state.shutGates);
      way = length === null
        ? t('Все дороги туда закрыты: ворота на пути держит другой альянс')
        : t`В пути: ${formatDuration(cityTravelMs(balance, view, length || tileDistance(state.position.x, state.position.y, chosen.x, chosen.y)))}`;
    }
    setText(travel, way);
    const free = caravanSlots(balance, castleLevel(view)) - state.caravansOut;
    setText(left, t`Сегодня можно отправить ещё ${formatAmount(rest)} из ${formatAmount(market?.dailyLimit ?? 0)}. Свободных обозов: ${Math.max(0, free)}`);
    let warning = '';
    if (rest <= 0) {
      const nextDay = (Math.floor(state.now / DAY_MS) + 1) * DAY_MS;
      warning = t`Лимит на сегодня исчерпан. Новый — через ${formatDuration(nextDay - state.now)}`;
    } else if (total > rest) {
      warning = t`Сегодня можно отправить не больше ${formatAmount(rest)}`;
    } else if (total > 0 && bagTotal(net) < 1) {
      warning = t('Слишком мало: после налога ничего не дойдёт');
    } else if (free <= 0) {
      warning = t('Все обозы в пути');
    } else if (total > 0 && !chosen) {
      warning = t('Выберите, кому отправить');
    }
    go.disabled = state.busy || !chosen || total <= 0 || total > rest || bagTotal(net) < 1 || free <= 0;
    setText(note, [done, warning].filter(Boolean).join('. '));
  }

  return {
    element,
    open() {
      allies = undefined;
      failed = false;
      done = '';
      void options.loadAllies().then(
        (roster) => {
          allies = roster;
          render(false);
        },
        () => {
          failed = true;
          render(false);
        },
      );
    },
    update(view, state) {
      lastView = view;
      lastState = state;
      render(false);
    },
  };
}
