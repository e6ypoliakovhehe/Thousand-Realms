import { PRODUCTION_BUILDINGS, RESOURCE_IDS, TRAINING_BUILDINGS, isProductionBuilding } from '../../../shared/src/balance/types.ts';
import type { Balance, BuildingId, BuildingLevel, ProductionBuilding, ResourceBag, ResourceId, TrainingBuilding } from '../../../shared/src/balance/types.ts';
import { productionBonus } from '../../../shared/src/bonus.ts';
import { advance, buildOrders, buildTimeSec, buildingLevel, castleLevel, checkUpgrade, researchOrders } from '../../../shared/src/city.ts';
import { isCaravanMarch } from '../../../shared/src/march.ts';
import type { BuildOrder, BuildSlot, CityState, UpgradeCheck } from '../../../shared/src/city.ts';
import { counted, formatAmount, formatCompact, formatCoords, formatDuration, formatShare } from '../../../shared/src/format.ts';
import { shieldLeftMs } from '../../../shared/src/siege.ts';
import { defaultPlot, maxPlotCount, plotCount, plotUnlockLevel, plotsOf } from '../../../shared/src/plots.ts';
import { levelPower } from '../../../shared/src/power.ts';
import { currentQuest, isQuestDone } from '../../../shared/src/quests.ts';
import { ApiError } from '../api.ts';
import type { Api } from '../api.ts';
import { FIXED_BUILDINGS, spotId } from '../cityLayout.ts';
import type { FixedBuilding, SpotKey } from '../cityLayout.ts';
import { el, setText } from '../dom.ts';
import { icon } from '../icons.ts';
import type { IconId } from '../icons.ts';
import type { GameStore } from '../store.ts';
import { zoneAt } from '../../../shared/src/map/zones.ts';
import { biomeOfZone } from '../render/citySprites.ts';
import { createCityScene } from './cityScene.ts';
import { createBuildersPanel } from './builders.ts';
import { createMarketPanel } from './market.ts';
import { createShipmentPanel } from './shipment.ts';
import { createSecretShopPanel } from './secretShop.ts';
import type { SceneAction, SceneMenu, SceneSpot } from './cityScene.ts';
import { t } from '../../../shared/src/i18n.ts';

/**
 * The city screen: the castle from inside, over the whole screen (cityScene.ts). The server
 * sends the city once; between answers the screen advances it with the same rules the server
 * uses, so numbers tick without requests. Every action still goes to the server, and its answer
 * replaces the local state.
 *
 * As in Rise of Kingdoms and League of Kingdoms, a tap on a building opens its menu: its name
 * over it and round buttons under it — what it is, the next level, and what the building does
 * (train, heal, research…). The details open in a sheet from the bottom of the screen: the
 * upgrade with its requirements, costs and time; the table of levels; the choice of what to
 * build on a free plot of the yard.
 */

/** Where in the army tab a building leads. */
export type ArmyPart = TrainingBuilding | 'hospital' | 'heroes';

export interface CityScreenOptions {
  root: HTMLElement;
  balance: Balance;
  api: Api;
  store: GameStore;
  /** Switches to the map tab. */
  onOpenMap: () => void;
  /** Switches to the research tab. */
  onOpenResearch: () => void;
  /** Opens the army screen (it has no tab, Р-114) and shows that part of it; without a part, its top. */
  onOpenArmy: (part?: ArmyPart) => void;
  /** Switches to the alliance tab. */
  onOpenAlliance: () => void;
  /** Opens the crystal shop: shields are bought there. */
  onOpenShop: () => void;
  /** Opens the inventory: the build is sped up there, with items or crystals. */
  onOpenItems: () => void;
  /** What the open sheet offers costs this much (null: no single action): the HUD marks what falls short. */
  onWanted: (cost: ResourceBag | null) => void;
}

export interface CityScreen {
  show(): void;
  hide(): void;
  /** Opens the menu of the place the builders of this queue work on (the main one by default). */
  focusBuild(slot?: BuildSlot): void;
  /** Opens the menu of the place the current quest asks for. */
  focusQuest(): void;
}

/** What each building is for, in the player's words. `soon` = no gameplay behind it yet. */
const ROLES: Record<BuildingId, { text: string; soon?: boolean }> = {
  castle: { text: 'Открывает новые здания и уровни' },
  farm: { text: 'Даёт провиант' },
  sawmill: { text: 'Даёт дерево' },
  quarry: { text: 'Даёт камень' },
  goldMine: { text: 'Даёт золото' },
  warehouse: { text: 'Поднимает предел хранения' },
  wall: { text: 'Нужна для роста замка. Усиливает защиту воинов, когда на замок нападают' },
  barracks: { text: 'Обучает пехоту. Уровень открывает новых воинов и увеличивает отряд' },
  range: { text: 'Обучает лучников. Уровень открывает новых воинов и увеличивает отряд' },
  stable: { text: 'Обучает кавалерию. Уровень открывает новых воинов и увеличивает отряд' },
  siegeWorkshop: { text: 'Осадные машины', soon: true },
  hospital: { text: 'Часть потерь в бою — раненые: их можно вылечить на вкладке «Войско»' },
  watchtower: { text: 'Показывает, сколько воинов идёт на ваш замок, и замечает разведчиков' },
  academy: { text: 'Открывает исследования на вкладке «Наука»' },
  heroHall: { text: 'Приводит и нанимает героев, куёт им оружие и доспехи; уровень героя не выше уровня таверны. Герой усиливает своих воинов в походе и в обороне замка' },
  secretShop: { text: 'Каждые 8 часов привозит свой товар: наборы ресурсов и предметы со скидкой. Чем выше уровень, тем больше товаров' },
  market: { text: 'Меняет один ресурс на другой. Чем выше уровень, тем меньше рынок берёт за обмен и тем больше можно обменять за день' },
  scoutCamp: { text: 'Отсюда выезжают разведчики. Уровень даёт больше разведчиков в пути разом, быструю езду и обзор дальше вокруг цели' },
  builderHut: { text: 'Здесь живут строители: в хижине видны все очереди стройки и как открыть ещё. Каждый уровень немного ускоряет стройку' },
  embassy: { text: 'Позволяет основать альянс. Каждый уровень — ещё одно нажатие помощи союзников и больше места для их подкреплений в вашем замке' },
};

const RESOURCE_ICONS: Record<ResourceId, IconId> = { food: 'i-food', wood: 'i-wood', stone: 'i-stone', gold: 'i-gold' };

const SOLDIERS = ['воин', 'воина', 'воинов'] as const;
const PLOTS = ['участок двора', 'участка двора', 'участков двора'] as const;

const ERROR_TEXT: Record<string, string> = {
  queue_busy: 'Очередь стройки занята',
  max_level: 'Это максимальный уровень',
  locked: 'Здание ещё не открыто',
  castle_level: 'Сначала улучшите замок',
  requirements: 'Не выполнены условия для замка',
  resources: 'Не хватает ресурсов',
  bad_plot: 'Нет такого участка',
  plot_locked: 'Участок ещё не открыт',
  plot_taken: 'Участок занят другой постройкой',
  plot_empty: 'На участке ничего нет',
  plot_busy: 'На участке идёт стройка',
  network: 'Нет связи с сервером',
  not_in_alliance: 'Вы не в альянсе',
  already_asked: 'Помощь уже запрошена',
  no_order: 'Заказ уже завершён',
  no_help: 'Помощь альянса недоступна',
  rate_limited: 'Слишком часто. Подождите секунду и повторите',
  no_market: 'Сначала постройте рынок',
  bad_cargo: 'Такую отправку не собрать',
  not_ally: 'Это уже не ваш союзник',
  not_a_castle: 'На этой клетке нет замка',
  own_castle: 'Это ваш замок',
  no_free_caravan: 'Все обозы в пути',
  gates_shut: 'Все дороги туда закрыты',
  fogged: 'Эта клетка под туманом',
  limit: 'Рынок больше не берёт сегодня',
  too_little: 'Слишком мало для обмена',
  bad_trade: 'Такой обмен невозможен',
  no_shop: 'Сначала постройте секретную лавку',
  bad_lot: 'Товар уже сменился',
  refreshed: 'Товар уже сменился',
  sold: 'Этот товар уже куплен',
  no_refresh: 'Больше обновлять нельзя до следующего привоза',
  price_changed: 'Цена изменилась. Посмотрите новую',
  not_enough_crystals: 'Не хватает кристаллов',
};

/** A building that can be built or raised in the open sheet. */
interface RowRefs {
  building: BuildingId;
  /** Production buildings: the plot the row is about. */
  plot: number | undefined;
  effect: HTMLElement;
  /** Resources of the cost: what the city has is written next to what is needed. */
  costs: { res: ResourceId; amount: number; item: HTMLElement; have: HTMLElement | null }[];
  /** The build time, and the time of the table it was made from. */
  time: HTMLElement | null;
  tableSec: number;
  button: HTMLButtonElement;
  note: HTMLElement;
  /** Level the row was built for. */
  builtLevel: number;
}

/** A line of the requirements of an upgrade: met or not, with a way to the building that is missing. */
interface NeedRefs {
  item: HTMLElement;
  mark: HTMLElement;
  go: HTMLButtonElement | null;
  met: (view: CityState) => boolean;
}

type SheetKind = 'upgrade' | 'info' | 'build' | 'market' | 'shipment' | 'builders' | 'secretShop';

/** How long the "pull it down?" question waits for the second tap. */
const DEMOLISH_CONFIRM_MS = 4000;
/** The second tap counts only after this pause: a double tap by accident pulls nothing down. */
const DEMOLISH_GUARD_MS = 500;

export function createCityScreen(options: CityScreenOptions): CityScreen {
  const { root, balance, api, store } = options;
  let city: CityState = store.view().city;
  store.subscribe(() => {
    city = store.view().city;
  });
  let busy = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  // ---- Frame: the picture over the whole screen, the line of the castle's state under it, the sheet
  root.textContent = '';
  // The yard is drawn with every plot the tables describe; a city that somehow has more shows them all.
  const scenePlots = Math.max(maxPlotCount(balance), plotsOf(city).length);
  let selected: SpotKey | null = null;
  let sheetKind: SheetKind | null = null;
  const scene = createCityScene({ plots: scenePlots, onSelect: (key) => select(key) });

  const status = el('div', 'city-status');
  const shieldPlate = el('div', 'hud-plate city-shield');
  const shieldText = el('span', 'hud-num');
  shieldPlate.append(icon('i-shield'), shieldText);
  const alarm = el('div', 'hud-plate city-alarm');
  alarm.hidden = true;
  status.append(alarm, shieldPlate);

  const sheet = el('section', 'city-sheet');
  sheet.hidden = true;
  const sheetHead = el('div', 'city-sheet-head');
  const sheetTitle = el('h2', 'city-sheet-title');
  const sheetLevel = el('span', 'city-sheet-level hud-num');
  const sheetClose = el('button', 'city-sheet-close');
  sheetClose.type = 'button';
  sheetClose.setAttribute('aria-label', t('Закрыть'));
  sheetClose.append(icon('i-close'));
  sheetClose.addEventListener('click', () => closeSheet());
  sheetHead.append(sheetTitle, sheetLevel, sheetClose);
  const sheetBody = el('div', 'city-sheet-body');
  sheet.append(sheetHead, sheetBody);

  const builders = createBuildersPanel({ balance, onOpenShop: options.onOpenShop, onOpenItems: options.onOpenItems });

  const market = createMarketPanel({
    balance,
    onTrade: async (give, get, amount) => {
      let got = 0;
      const ok = await act(() =>
        store.run(async () => {
          const answer = await api.trade(give, get, amount);
          got = answer.got;
          return answer;
        }),
      );
      return ok ? got : null;
    },
  });

  const shipment = createShipmentPanel({
    balance,
    loadAllies: async () => (await api.alliance()).alliance?.roster ?? null,
    onShip: (x, y, cargo) => act(() => store.run(() => api.ship(x, y, cargo))),
  });

  const secretShop = createSecretShopPanel({
    balance,
    onStale: () => void act(() => store.run(() => api.openSecretShop())),
    onBuy: (shelf, index, lot) => act(() => store.run(() => api.buySecretLot(shelf, index, lot.offer, lot.price))),
    onRefresh: (shelf, price) => act(() => store.run(() => api.refreshSecretShop(shelf, price))),
    onBuyFixed: (lot) => act(() => store.run(() => api.buySecretFixed(lot.offer, lot.price))),
    onOpenShop: options.onOpenShop,
  });

  const toast = el('div', 'toast');
  toast.hidden = true;
  root.append(scene.element, status, sheet, toast);

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function showToast(text: string): void {
    toast.textContent = text;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3000);
  }

  // ---- What stands on a place
  function isFixed(id: BuildingId): id is FixedBuilding {
    return !isProductionBuilding(id);
  }

  /** The building on the place and its level; for a free or closed plot, null. */
  function standingOn(view: CityState, key: SpotKey): { id: BuildingId; level: number; plot?: number } | null {
    if (key.kind === 'building') return { id: key.building, level: buildingLevel(view, key.building) };
    const standing = plotsOf(view)[key.plot] ?? null;
    if (standing) return { id: standing.building, level: standing.level, plot: key.plot };
    const order = buildOrders(view).find((o) => o.plot === key.plot);
    if (order) return { id: order.building, level: 0, plot: key.plot };
    return null;
  }

  function isLocked(view: CityState, id: BuildingId): boolean {
    return id !== 'castle' && balance.buildings[id].unlockCastleLevel > castleLevel(view);
  }

  /** The builders work on this place now. */
  function orderOn(view: CityState, key: SpotKey): BuildOrder | null {
    const on = (order: BuildOrder): boolean =>
      key.kind === 'plot' ? order.plot === key.plot : order.plot === undefined && order.building === key.building;
    return buildOrders(view).find(on) ?? null;
  }

  // ---- Selection and the menu under the tapped place
  function select(key: SpotKey | null): void {
    // A second tap on the same place closes its menu.
    selected = key && selected && spotId(key) === spotId(selected) && !sheetKind ? null : key;
    demolishAsked = null;
    closeSheet(false);
    if (selected) scene.focus(selected);
    tick();
  }

  let demolishAsked: { plot: number; until: number } | null = null;

  function menuOf(view: CityState, now: number): SceneMenu | null {
    if (!selected) return null;
    const key = selected;
    const castle = castleLevel(view);
    const order = orderOn(view, key);
    const standing = standingOn(view, key);
    const actions: SceneAction[] = [];
    const info = (): SceneAction => ({ id: 'info', icon: 'i-info', label: t('Сведения'), run: () => openSheet('info') });

    if (!standing) {
      // A plot of the yard with nothing on it.
      const plot = (key as { plot: number }).plot;
      const number = plot + 1;
      if (plot >= plotCount(balance, castle)) {
        const at = plotUnlockLevel(balance, plot);
        return { title: t`Участок ${number}`, note: at === null ? t('Пока не открывается') : t`Откроется на уровне замка ${at}`, actions };
      }
      actions.push({ id: 'build', icon: 'i-build', label: t('Построить'), tone: 'main', run: () => openSheet('build') });
      return { title: t`Участок ${number}`, note: t('Свободен'), actions };
    }

    const def = balance.buildings[standing.id];
    const title = standing.level > 0 ? t`${def.name} · ур. ${standing.level}` : def.name;
    if (isLocked(view, standing.id)) {
      actions.push(info());
      return { title, note: t`Откроется на уровне замка ${def.unlockCastleLevel}`, actions };
    }
    actions.push(info());
    let note = '';
    if (order) {
      note = t`Строится ур. ${order.toLevel} · ${formatDuration(Math.max(0, order.finishAt - now))}`;
      actions.push({ id: 'speedup', icon: 'i-boost', label: t('Ускорить'), tone: 'free', run: options.onOpenItems });
      if (!order.help && store.view().alliance !== null) {
        actions.push({ id: 'help', icon: 'i-alliance', label: t('Помощь'), disabled: busy, run: askHelp });
      }
    } else if (standing.level < balance.maxLevel) {
      const label = standing.level === 0 ? t('Построить') : t('Улучшить');
      actions.push({ id: 'upgrade', icon: standing.level === 0 ? 'i-build' : 'i-upgrade', label, tone: 'main', run: () => openSheet('upgrade') });
    }
    if (standing.level > 0) actions.push(...buildingActions(standing.id));
    if (key.kind === 'plot' && standing.level > 0 && !order) {
      const asked = demolishAsked !== null && demolishAsked.plot === key.plot && demolishAsked.until > now;
      if (!asked && demolishAsked && demolishAsked.until <= now) demolishAsked = null;
      actions.push({
        id: 'demolish',
        icon: 'i-demolish',
        label: asked ? t('Точно снести?') : t('Снести'),
        tone: 'danger',
        disabled: busy,
        run: () => demolish(key.plot),
      });
      if (asked) note = t('Участок освободится сразу. Потраченные ресурсы не вернутся');
    }
    return { title, note, actions };
  }

  /** What a built building does besides growing, as in Rise of Kingdoms: train, heal, research… */
  function buildingActions(id: BuildingId): SceneAction[] {
    if ((TRAINING_BUILDINGS as readonly BuildingId[]).includes(id)) {
      return [{ id: 'train', icon: 'i-troops', label: t('Обучить'), run: () => options.onOpenArmy(id as TrainingBuilding) }];
    }
    switch (id) {
      case 'hospital':
        return [{ id: 'heal', icon: 'i-heal', label: t('Лечить'), run: () => options.onOpenArmy('hospital') }];
      case 'academy':
        return [{ id: 'research', icon: 'i-research', label: t('Наука'), run: options.onOpenResearch }];
      case 'heroHall':
        return [{ id: 'heroes', icon: 'i-star', label: t('Герои'), run: () => options.onOpenArmy('heroes') }];
      case 'market':
        return [
          { id: 'trade', icon: 'i-trade', label: t('Обмен'), run: () => openSheet('market') },
          { id: 'ship', icon: 'i-cart', label: t('Отправить'), run: () => openSheet('shipment') },
        ];
      case 'scoutCamp':
        return [{ id: 'scout', icon: 'i-map', label: t('Разведать'), run: options.onOpenMap }];
      case 'builderHut':
        return [{ id: 'queues', icon: 'i-build', label: t('Очереди'), run: () => openSheet('builders') }];
      case 'secretShop':
        return [{ id: 'lots', icon: 'i-key', label: t('Товары'), run: () => openSheet('secretShop') }];
      case 'embassy':
        return [{ id: 'alliance', icon: 'i-alliance', label: t('Альянс'), run: options.onOpenAlliance }];
      case 'castle':
        return [
          { id: 'army', icon: 'i-troops', label: t('Войско'), run: () => options.onOpenArmy() },
          { id: 'shield', icon: 'i-shield', label: t('Щит'), run: options.onOpenShop },
          { id: 'map', icon: 'i-map', label: t('На карте'), run: options.onOpenMap },
        ];
      default:
        return [];
    }
  }

  function demolish(plot: number): void {
    const now = api.now();
    if (demolishAsked && demolishAsked.plot === plot && demolishAsked.until > now) {
      if (now < demolishAsked.until - DEMOLISH_CONFIRM_MS + DEMOLISH_GUARD_MS) return;
      demolishAsked = null;
      void act(() => store.run(() => api.demolish(plot)));
    } else {
      demolishAsked = { plot, until: now + DEMOLISH_CONFIRM_MS };
      tick();
    }
  }

  function askHelp(): void {
    void act(async () => {
      await api.allianceAct('help/ask', { kind: 'build' });
      showToast(t('Альянс получил просьбу о помощи'));
      await store.refresh();
    });
  }

  // ---- The sheet: upgrade, information, the choice for a free plot
  const rows: RowRefs[] = [];
  const needs: NeedRefs[] = [];
  /** What the open sheet was built for; a different string means it must be built again. */
  let sheetSignature = '';

  function openSheet(kind: SheetKind): void {
    sheetKind = kind;
    if (kind === 'shipment') shipment.open();
    sheetSignature = '';
    tick();
  }

  function closeSheet(redraw = true): void {
    if (sheetKind === null) return;
    sheetKind = null;
    sheetSignature = '';
    rows.length = 0;
    needs.length = 0;
    if (redraw) tick();
  }

  function effectText(id: BuildingId, level: number, view: CityState): string {
    const def = balance.buildings[id];
    const current = level > 0 ? def.levels[level - 1] : undefined;
    const next = level < balance.maxLevel ? def.levels[level] : undefined;
    if (def.produces) {
      // Research raises what the building gives; the sheet shows the real numbers.
      const k = 1 + productionBonus(view, balance, def.produces);
      const now = Math.round((current?.productionPerHour ?? 0) * k);
      const then = Math.round((next?.productionPerHour ?? 0) * k);
      if (!current) return t`${t(ROLES[id].text)}: +${formatAmount(then)} в час`;
      return next ? t`+${formatAmount(now)} в час → +${formatAmount(then)}` : t`+${formatAmount(now)} в час`;
    }
    if (id === 'market') {
      const now = current ? t`за обмен ${formatShare((current.feePct ?? 0) / 100)}, ${formatAmount(current.dailyLimit ?? 0)} в день` : '';
      const then = next ? t`за обмен ${formatShare((next.feePct ?? 0) / 100)}, ${formatAmount(next.dailyLimit ?? 0)} в день` : '';
      if (!current) return t`${t(ROLES[id].text)}. ${then}`;
      return next ? `${now} → ${then}` : now;
    }
    if (id === 'scoutCamp') {
      if (!current) return t`${t(ROLES[id].text)}. ${scoutText(next)}`;
      return next ? `${scoutText(current)} → ${scoutText(next)}` : scoutText(current);
    }
    if (id === 'builderHut') {
      const now = current ? t`стройка быстрее на ${formatShare((current.buildSpeedPct ?? 0) / 100)}` : '';
      const then = next ? t`стройка быстрее на ${formatShare((next.buildSpeedPct ?? 0) / 100)}` : '';
      if (!current) return t`${t(ROLES[id].text)}. ${then}`;
      return next ? `${now} → ${then}` : now;
    }
    if (id === 'secretShop') {
      const now = current ? t`товаров: ${current.slots ?? 0}` : '';
      const then = next ? t`товаров: ${next.slots ?? 0}` : '';
      if (!current) return t`${t(ROLES[id].text)}. ${then}`;
      return next && next.slots !== current.slots ? `${now} → ${then}` : now;
    }
    if (id === 'warehouse') {
      const now = current?.capacity ?? balance.baseStorage;
      return next ? t`Предел ${formatCompact(now)} → ${formatCompact(next.capacity ?? 0)}` : t`Предел ${formatCompact(now)}`;
    }
    return t(ROLES[id].text);
  }

  /** What a level of the scout camp gives: scouts out at once, their speed, how far they see. */
  function scoutText(row: BuildingLevel | undefined): string {
    const scouts = Math.max(balance.pvp.scoutSlots, row?.scouts ?? 0);
    return t`Разведчиков ${scouts}, скорость +${row?.scoutSpeedPct ?? 0} %, обзор +${row?.scoutSight ?? 0}`;
  }

  /** One building that can be built or raised: what it gives, what the next level costs, the button. */
  function buildRow(id: BuildingId, level: number, view: CityState, plot: number | undefined, compact: boolean): HTMLElement {
    const def = balance.buildings[id];
    const row = el('article', compact ? 'up-row up-compact' : 'up-row');
    row.dataset.row = id;
    if (compact) {
      const head = el('div', 'up-row-head');
      head.append(el('h3', '', def.name));
      row.append(head);
    }
    const effect = el('p', 'up-effect', effectText(id, level, view));
    row.append(effect);
    const next = level < balance.maxLevel ? def.levels[level] : undefined;
    const costs: RowRefs['costs'] = [];
    let time: HTMLElement | null = null;
    const action = el('div', 'up-action');
    const button = el('button', 'up-go');
    button.type = 'button';
    const note = el('span', 'b-note');
    if (next) {
      const list = el('div', compact ? 'up-costs up-costs-compact' : 'up-costs');
      for (const res of RESOURCE_IDS) {
        const amount = next.cost[res] ?? 0;
        if (amount <= 0) continue;
        const item = el('div', `up-cost res-${res}`);
        item.append(icon(RESOURCE_ICONS[res]));
        const have = compact ? null : el('span', 'up-have hud-num');
        if (have) item.append(have);
        item.append(el('b', 'hud-num', compact ? formatCompact(amount) : `${have ? '/ ' : ''}${formatAmount(amount)}`));
        list.append(item);
        costs.push({ res, amount, item, have });
      }
      const timeItem = el('div', 'up-cost up-time');
      time = el('b', 'hud-num');
      timeItem.append(icon('i-timer'), time);
      list.append(timeItem);
      row.append(list);
      button.textContent = level === 0 ? t('Построить') : t`Улучшить до ${level + 1}`;
      button.addEventListener('click', () => void upgrade(id, plot));
    } else {
      button.hidden = true;
      note.textContent = t('Максимальный уровень');
    }
    action.append(button, note);
    row.append(action);
    rows.push({ building: id, plot, effect, costs, time, tableSec: next?.timeSec ?? 0, button, note, builtLevel: level });
    return row;
  }

  /** The requirements of the next level, each with its mark; a missing building has a way to it. */
  function needsList(id: BuildingId, toLevel: number): HTMLElement | null {
    const list = el('ul', 'up-needs');
    const add = (text: string, met: (view: CityState) => boolean, goTo: FixedBuilding | null): void => {
      const item = el('li', 'up-need');
      const mark = el('span', 'up-need-mark');
      item.append(mark, el('span', 'up-need-text', text));
      let go: HTMLButtonElement | null = null;
      if (goTo) {
        go = el('button', 'link-button up-need-go', t('Перейти'));
        go.type = 'button';
        go.addEventListener('click', () => select({ kind: 'building', building: goTo }));
        item.append(go);
      }
      list.append(item);
      needs.push({ item, mark, go, met });
    };
    if (id === 'castle') {
      const required = balance.castleRequirements[String(toLevel)] ?? {};
      for (const [need, level] of Object.entries(required) as [BuildingId, number][]) {
        add(t`${balance.buildings[need].name}, ур. ${level}`, (view) => buildingLevel(view, need) >= level, isFixed(need) ? need : null);
      }
    } else if (toLevel > 1) {
      add(t`Замок, ур. ${toLevel}`, (view) => castleLevel(view) >= toLevel, 'castle');
    }
    return list.childElementCount > 0 ? list : null;
  }

  function sheetSignatureOf(view: CityState): string {
    if (!sheetKind || !selected) return '';
    const standing = standingOn(view, selected);
    return `${sheetKind}|${spotId(selected)}|${castleLevel(view)}|${standing ? `${standing.id}${standing.level}` : ''}`;
  }

  function renderSheet(view: CityState): void {
    rows.length = 0;
    needs.length = 0;
    sheetBody.textContent = '';
    if (!sheetKind || !selected) return;
    const standing = standingOn(view, selected);
    if (sheetKind === 'build' || !standing) {
      // The choice for a free plot: every production building, the closed ones say when they open.
      const plot = selected.kind === 'plot' ? selected.plot : 0;
      setText(sheetTitle, t`Участок ${plot + 1}`);
      setText(sheetLevel, t('что построить'));
      for (const id of PRODUCTION_BUILDINGS) {
        const def = balance.buildings[id];
        if (isLocked(view, id)) {
          const row = el('article', 'up-row up-compact up-locked');
          const head = el('div', 'up-row-head');
          head.append(el('h3', '', def.name));
          row.append(head, el('p', 'up-effect', t`Откроется на уровне замка ${def.unlockCastleLevel}. ${t(ROLES[id].text)}`));
          sheetBody.append(row);
        } else {
          sheetBody.append(buildRow(id, 0, view, plot, true));
        }
      }
      return;
    }
    const def = balance.buildings[standing.id];
    setText(sheetTitle, def.name);
    if (sheetKind === 'market') {
      setText(sheetLevel, t`ур. ${standing.level}`);
      sheetBody.append(market.element);
      return;
    }
    if (sheetKind === 'shipment') {
      setText(sheetTitle, t('Отправка союзнику'));
      setText(sheetLevel, t`ур. ${standing.level}`);
      sheetBody.append(shipment.element);
      return;
    }
    if (sheetKind === 'builders') {
      setText(sheetLevel, t`ур. ${standing.level}`);
      sheetBody.append(builders.element);
      return;
    }
    if (sheetKind === 'secretShop') {
      setText(sheetLevel, t`ур. ${standing.level}`);
      sheetBody.append(secretShop.element);
      return;
    }
    if (sheetKind === 'upgrade') {
      setText(sheetLevel, standing.level === 0 ? t('постройка') : t`ур. ${standing.level} → ${Math.min(balance.maxLevel, standing.level + 1)}`);
      const needList = needsList(standing.id, standing.level + 1);
      if (needList) sheetBody.append(el('h3', 'up-part', t('Условия')), needList);
      const opens = standing.id === 'castle' ? opensAt(standing.level + 1) : '';
      if (opens) sheetBody.append(el('h3', 'up-part', t('Откроется')), el('p', 'up-effect up-now', opens));
      sheetBody.append(el('h3', 'up-part', standing.level === 0 ? t('Постройка') : t('Следующий уровень')));
      sheetBody.append(buildRow(standing.id, standing.level, view, standing.plot, false));
      return;
    }
    // Information: what the building is for and what every level gives.
    setText(sheetLevel, standing.level > 0 ? t`ур. ${standing.level}` : t('не построено'));
    const role = el('p', 'up-role', t(ROLES[standing.id].text));
    if (ROLES[standing.id].soon) role.append(el('span', 'soon', t('скоро')));
    sheetBody.append(role);
    if (standing.id === 'castle') {
      const position = store.view().position;
      sheetBody.append(el('p', 'up-effect', t`Замок на клетке ${formatCoords(position.x, position.y)}`));
    }
    const numeric = balance.buildings[standing.id].produces !== undefined || ['warehouse', 'market', 'scoutCamp', 'builderHut', 'secretShop'].includes(standing.id);
    if (standing.level > 0 && numeric) sheetBody.append(el('p', 'up-effect up-now', effectText(standing.id, standing.level, view).split(' → ')[0]!));
    sheetBody.append(levelTable(standing.id, standing.level, view));
  }

  /** What the castle of this level opens: new buildings and plots of the yard. */
  function opensAt(level: number): string {
    const names = FIXED_BUILDINGS.filter((id) => id !== 'castle' && balance.buildings[id].unlockCastleLevel === level).map((id) => balance.buildings[id].name);
    names.push(...PRODUCTION_BUILDINGS.filter((id) => balance.buildings[id].unlockCastleLevel === level).map((id) => balance.buildings[id].name));
    const plots = plotCount(balance, level) - plotCount(balance, level - 1);
    if (plots > 0) names.push(counted(plots, PLOTS));
    return names.join(', ');
  }

  /** The table of levels, as in the information window of Rise of Kingdoms: the current level is marked. */
  function levelTable(id: BuildingId, level: number, view: CityState): HTMLElement {
    const def = balance.buildings[id];
    const k = def.produces ? 1 + productionBonus(view, balance, def.produces) : 1;
    const effectHead =
      def.produces ? t('В час') : id === 'warehouse' ? t('Предел') : id === 'market' ? t('Обмен') : id === 'builderHut' ? t('Стройка') : id === 'scoutCamp' ? t('Разведчики · скорость · обзор') : id === 'secretShop' ? t('Товаров') : '';
    const table = el('table', 'up-table');
    const head = el('tr');
    head.append(el('th', '', t('Ур.')));
    if (effectHead) head.append(el('th', '', effectHead));
    head.append(el('th', '', t('Сила')), el('th', '', t('Время')));
    table.append(head);
    def.levels.forEach((row, i) => {
      const line = el('tr', i + 1 === level ? 'up-table-now' : '');
      line.append(el('td', 'hud-num', String(i + 1)));
      if (def.produces) line.append(el('td', 'hud-num', `+${formatCompact(Math.round((row.productionPerHour ?? 0) * k))}`));
      else if (id === 'warehouse') line.append(el('td', 'hud-num', formatCompact(row.capacity ?? 0)));
      else if (id === 'market') line.append(el('td', 'hud-num', `${formatShare((row.feePct ?? 0) / 100)} · ${formatCompact(row.dailyLimit ?? 0)}`));
      else if (id === 'scoutCamp') line.append(el('td', 'hud-num', `${row.scouts ?? 0} · +${row.scoutSpeedPct ?? 0} % · +${row.scoutSight ?? 0}`));
      else if (id === 'builderHut') line.append(el('td', 'hud-num', `+${formatShare((row.buildSpeedPct ?? 0) / 100)}`));
      else if (id === 'secretShop') line.append(el('td', 'hud-num', String(row.slots ?? 0)));
      line.append(el('td', 'hud-num', `+${formatCompact(Math.round(levelPower(balance, row)))}`));
      line.append(el('td', 'hud-num', formatDuration(buildTimeSec(view, balance, row.timeSec) * 1000)));
      table.append(line);
    });
    const box = el('div', 'up-table-box');
    box.append(table);
    return box;
  }

  function noteFor(row: RowRefs, check: UpgradeCheck, view: CityState): string {
    if (check.ok) return '';
    switch (check.reason) {
      case 'queue_busy': {
        const orders = buildOrders(view);
        if (orders.some((order) => order.building === row.building && order.plot === row.plot)) return t('Строится');
        if (orders.length > 1) return t('Все очереди заняты');
        return orders[0] ? t`Очередь занята: ${balance.buildings[orders[0].building].name}` : t('Очередь занята');
      }
      case 'already_building':
        return t('Строится');
      case 'castle_level':
        return t`Нужен замок ${row.builtLevel + 1} уровня`;
      case 'requirements':
        return t('Не выполнены условия');
      case 'resources':
        return t('Не хватает ресурсов');
      case 'max_level':
        return t('Максимальный уровень');
      default:
        return '';
    }
  }

  // ---- The picture: what stands on every place
  /** The place the current quest asks the player to tap, if it asks for a building. */
  function questSpot(view: CityState): SpotKey | null {
    const quest = currentQuest(view, balance);
    if (!quest || !('building' in quest.goal) || isQuestDone(view, quest, balance)) return null;
    const building = quest.goal.building;
    if (!isProductionBuilding(building)) return { kind: 'building', building };
    // The builders are on it already: nothing more to tap.
    if (buildOrders(view).some((order) => order.building === building)) return null;
    return { kind: 'plot', plot: defaultPlot(view, building) };
  }

  function sceneSpots(view: CityState, now: number): SceneSpot[] {
    const castle = castleLevel(view);
    const orders = buildOrders(view);
    const progress = (order: BuildOrder | undefined): number | null =>
      order ? (now - order.startedAt) / Math.max(1, order.finishAt - order.startedAt) : null;
    const quest = questSpot(view);
    const hint = quest ? spotId(quest) : '';
    const spots: SceneSpot[] = [];
    for (const id of FIXED_BUILDINGS) {
      const key: SpotKey = { kind: 'building', building: id };
      const def = balance.buildings[id];
      const level = buildingLevel(view, id);
      const locked = isLocked(view, id);
      spots.push({
        key,
        level,
        art: locked ? { kind: 'lockedSite', id } : level > 0 ? { kind: 'building', id } : { kind: 'site', id },
        badge: locked ? t`ур. ${def.unlockCastleLevel}` : level > 0 ? String(level) : '+',
        badgeKind: locked ? 'locked' : level > 0 ? 'level' : 'build',
        ready: !locked && checkUpgrade(view, balance, id).ok,
        progress: progress(orders.find((order) => order.building === id && order.plot === undefined)),
        quest: hint === spotId(key),
        title: locked ? t`${def.name} — на уровне замка ${def.unlockCastleLevel}` : level > 0 ? t`${def.name}, ур. ${level}` : t`${def.name} — не построено`,
      });
    }
    const plots = plotsOf(view);
    const open = plotCount(balance, castle);
    for (let plot = 0; plot < scenePlots; plot++) {
      const key: SpotKey = { kind: 'plot', plot };
      const standing = plots[plot] ?? null;
      const order = orders.find((o) => o.plot === plot);
      const raising = !standing && order ? order.building : null;
      const locked = !standing && !raising && plot >= open;
      const at = plotUnlockLevel(balance, plot);
      let ready = false;
      if (standing) ready = checkUpgrade(view, balance, standing.building, plot).ok;
      else if (!locked && !raising) ready = PRODUCTION_BUILDINGS.some((id: ProductionBuilding) => checkUpgrade(view, balance, id, plot).ok);
      spots.push({
        key,
        level: standing?.level ?? 0,
        art: standing ? { kind: 'building', id: standing.building } : locked ? { kind: 'lockedPlot' } : raising ? { kind: 'site', id: raising } : { kind: 'emptyPlot' },
        badge: standing ? String(standing.level) : locked ? (at === null ? '' : t`ур. ${at}`) : raising ? '' : '+',
        badgeKind: standing ? 'level' : locked ? 'locked' : 'build',
        ready,
        progress: progress(order),
        quest: hint === spotId(key),
        title: standing
          ? t`Участок ${plot + 1}: ${balance.buildings[standing.building].name}, ур. ${standing.level}`
          : locked
            ? t`Участок ${plot + 1} — на уровне замка ${at ?? '?'}`
            : raising
              ? t`Участок ${plot + 1}: строится ${balance.buildings[raising].name}`
              : t`Участок ${plot + 1} свободен`,
      });
    }
    return spots;
  }

  // ---- Shield and alarm: the line at the bottom of the picture
  function renderDefence(view: CityState, now: number): void {
    const left = shieldLeftMs(view, balance, now);
    shieldPlate.hidden = left <= 0;
    if (left > 0) setText(shieldText, t`Щит · ${formatDuration(left)}`);
    const threats = store.view().incoming;
    alarm.hidden = threats.length === 0;
    if (threats.length === 0) return;
    const lines = threats.map((threat) => {
      if (threat.kind === 'scout') {
        const arrives = formatDuration(Math.max(0, threat.arriveAt - now));
        return t`К замку едет разведчик игрока ${threat.attackerName} (${formatCoords(threat.fromX, threat.fromY)}). Будет через ${arrives}`;
      }
      const size = threat.soldiers === null ? t('сколько воинов — неизвестно, нужна сторожевая башня') : counted(threat.soldiers, SOLDIERS);
      const arrives = formatDuration(Math.max(0, threat.arriveAt - now));
      return threat.rally
        ? t`На замок идёт сбор игрока ${threat.attackerName} (${formatCoords(threat.fromX, threat.fromY)}): ${size}. Будет через ${arrives}`
        : t`На замок идёт войско игрока ${threat.attackerName} (${formatCoords(threat.fromX, threat.fromY)}): ${size}. Будет через ${arrives}`;
    });
    setText(alarm, lines.join('\n'));
  }

  // ---- Tick: numbers, timers, button states
  function tick(): void {
    const now = api.now();
    const view = advance(city, balance, now);
    if (buildOrders(view).length < buildOrders(city).length || researchOrders(view).length < researchOrders(city).length) {
      // A build or a research finished on the local clock: show it now, then confirm with the server.
      city = view;
      void refresh();
    }

    const at = store.view().position;
    scene.update(sceneSpots(view, now), buildingLevel(view, 'wall'), castleLevel(view), biomeOfZone(zoneAt(at.x, at.y)), selected ? spotId(selected) : '');
    scene.setMenu(sheetKind ? null : menuOf(view, now));

    const signature = sheetSignatureOf(view);
    if (signature !== sheetSignature) {
      sheetSignature = signature;
      renderSheet(view);
    }
    sheet.hidden = sheetKind === null;
    root.classList.toggle('city-sheet-open', sheetKind !== null);
    // The sheet covers the picture; the queues and the quick buttons step aside while it is open.
    document.body.classList.toggle('city-sheet-open', sheetKind !== null && !root.hidden);

    if (sheetKind === 'market') market.update(view, now, busy);
    if (sheetKind === 'shipment') {
      const game = store.view();
      shipment.update(view, { now, busy, position: game.position, shutGates: game.shutGates ?? [], caravansOut: game.marches.filter(isCaravanMarch).length });
    }
    if (sheetKind === 'builders') builders.update(view, now);
    if (sheetKind === 'secretShop') secretShop.update(view, store.view().crystals, now, busy);
    renderDefence(view, now);
    store.poll();

    for (const refs of rows) {
      // Research changes what a building gives and how long it is built.
      setText(refs.effect, effectText(refs.building, refs.builtLevel, view));
      if (refs.time) setText(refs.time, formatDuration(buildTimeSec(view, balance, refs.tableSec) * 1000));
      if (refs.button.hidden) continue;
      const check = checkUpgrade(view, balance, refs.building, refs.plot);
      refs.button.disabled = busy || !check.ok;
      refs.note.textContent = noteFor(refs, check, view);
      for (const cost of refs.costs) {
        const lack = view.resources[cost.res] < cost.amount;
        cost.item.classList.toggle('up-lack', lack);
        if (cost.have) setText(cost.have, formatAmount(Math.floor(view.resources[cost.res])));
      }
    }
    for (const need of needs) {
      const met = need.met(view);
      need.item.classList.toggle('up-need-met', met);
      need.mark.textContent = '';
      need.mark.append(icon(met ? 'i-quest' : 'i-close'));
      if (need.go) need.go.hidden = met;
    }
    options.onWanted(wantedCost());
  }

  /** The cost of the one thing the open sheet offers; null when it offers a choice or nothing. */
  function wantedCost(): ResourceBag | null {
    const row = rows.length === 1 ? rows[0]! : null;
    if (!row || row.button.hidden) return null;
    const cost: ResourceBag = {};
    for (const item of row.costs) cost[item.res] = item.amount;
    return cost;
  }

  function refresh(): Promise<void> {
    return store.refresh();
  }

  /** Runs a server action; a refusal is shown as a message and the state is re-read. */
  async function act(action: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    tick();
    let ok = true;
    try {
      await action();
    } catch (error) {
      ok = false;
      const code = error instanceof ApiError ? error.code : 'network';
      showToast(t(ERROR_TEXT[code] ?? 'Не получилось. Попробуйте ещё раз'));
      await refresh();
    } finally {
      busy = false;
      tick();
    }
    return ok;
  }

  async function upgrade(id: BuildingId, plot?: number): Promise<void> {
    // As in Rise of Kingdoms, the sheet closes when the builders start: the timer is over the building.
    if (await act(() => store.run(() => api.upgrade(id, plot)))) closeSheet();
  }

  function focusOn(key: SpotKey): void {
    selected = null;
    select(key);
  }

  return {
    focusBuild(slot: BuildSlot = 'buildQueue') {
      const order = advance(city, balance, api.now())[slot];
      if (!order) return;
      focusOn(order.plot !== undefined ? { kind: 'plot', plot: order.plot } : { kind: 'building', building: order.building as FixedBuilding });
    },
    focusQuest() {
      const key = questSpot(advance(city, balance, api.now()));
      if (key) focusOn(key);
    },
    show() {
      root.hidden = false;
      scene.shown();
      tick();
      void refresh().then(tick);
      if (!timer) timer = setInterval(tick, 500);
    },
    hide() {
      root.hidden = true;
      scene.hidden();
      // The building's sheet does not wait for the player's return from another tab.
      closeSheet(false);
      document.body.classList.remove('city-sheet-open');
      options.onWanted(null);
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
