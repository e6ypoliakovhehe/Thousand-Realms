import { PRODUCTION_BUILDINGS, RESOURCE_IDS, isProductionBuilding } from '../../../shared/src/balance/types.ts';
import type { Balance, BuildingId, ProductionBuilding, ResourceBag, ResourceId } from '../../../shared/src/balance/types.ts';
import { productionBonus } from '../../../shared/src/bonus.ts';
import { advance, buildTimeSec, buildingLevel, castleLevel, checkUpgrade } from '../../../shared/src/city.ts';
import type { CityState, UpgradeCheck } from '../../../shared/src/city.ts';
import { counted, formatAmount, formatCompact, formatCoords, formatDuration } from '../../../shared/src/format.ts';
import { shieldLeftMs } from '../../../shared/src/siege.ts';
import { RESOURCE_NODE_NAMES } from '../../../shared/src/map/tiles.ts';
import type { ResourceNodeType } from '../../../shared/src/map/tiles.ts';
import { caravanSlots, loadedAt } from '../../../shared/src/march.ts';
import { defaultPlot, maxPlotCount, plotCount, plotUnlockLevel, plotsOf } from '../../../shared/src/plots.ts';
import type { MarchView } from '../../../shared/src/protocol.ts';
import { currentQuest, isQuestDone, questProgress } from '../../../shared/src/quests.ts';
import { ApiError } from '../api.ts';
import type { Api } from '../api.ts';
import { FIXED_BUILDINGS, spotId } from '../cityLayout.ts';
import type { SpotKey } from '../cityLayout.ts';
import { el, setText } from '../dom.ts';
import type { GameStore } from '../store.ts';
import { createCityScene } from './cityScene.ts';
import type { SceneSpot } from './cityScene.ts';
import { t } from '../../../shared/src/i18n.ts';

/**
 * The city screen. The server sends the city once; between answers the screen
 * advances it with the same rules the server uses, so numbers tick without requests.
 * Every action still goes to the server, and its answer replaces the local state.
 *
 * The castle is shown from inside (cityScene.ts): every building has its place on the
 * picture, the production buildings stand on the plots of the yard. A tap on a place
 * opens its card under the picture: what stands there and what can be built.
 */

export interface CityScreenOptions {
  root: HTMLElement;
  balance: Balance;
  api: Api;
  store: GameStore;
  /** Switches to the map tab: caravans are sent from there. */
  onOpenMap: () => void;
  /** Switches to the research tab. */
  onOpenResearch: () => void;
  /** What the open card offers costs this much (null: no single action): the HUD marks what falls short. */
  onWanted: (cost: ResourceBag | null) => void;
}

export interface CityScreen {
  show(): void;
  hide(): void;
  /** The place at the top of the screen where the HUD puts the queues and the quick buttons. */
  hudSlot: HTMLElement;
  /** Opens the card of the place the builders work on. */
  focusBuild(): void;
  /** Brings the quest card into view. */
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
  heroHall: { text: 'Приводит и нанимает героев, куёт им оружие и доспехи; уровень героя не выше уровня зала. Герой усиливает своих воинов в походе и в обороне замка' },
  embassy: { text: 'Позволяет основать альянс. Каждый уровень — ещё одно нажатие помощи союзников и больше места для их подкреплений в вашем замке' },
};

const SOLDIERS = ['воин', 'воина', 'воинов'] as const;

const ERROR_TEXT: Record<string, string> = {
  not_done: 'Задание ещё не выполнено',
  no_such_march: 'Этот обоз уже дома',
  already_returning: 'Обоз уже возвращается',
  no_quest: 'Заданий больше нет',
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
};

/** A row of the open card: one building that can be built or raised on the selected place. */
interface RowRefs {
  building: BuildingId;
  /** Production buildings: the plot the row is about. */
  plot: number | undefined;
  effect: HTMLElement;
  cost: HTMLElement;
  /** The chip with the build time, and the time of the table it was made from. */
  time: HTMLElement | null;
  tableSec: number;
  button: HTMLButtonElement;
  note: HTMLElement;
  /** Level the row was built for. */
  builtLevel: number;
}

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

  // ---- Static frame
  root.textContent = '';
  const hudSlot = el('div', 'hud-slot');

  const scroll = el('main', 'city-scroll');
  const title = el('div', 'city-title');
  const queueCard = el('section', 'queue');
  const queueText = el('div', 'queue-text');
  const queueTrack = el('div', 'queue-track');
  const queueFill = el('div', 'queue-fill');
  queueTrack.append(queueFill);
  const queueHelp = el('button', 'link-button', t('Попросить помощи альянса'));
  queueHelp.type = 'button';
  queueHelp.hidden = true;
  queueCard.append(queueText, queueTrack, queueHelp);
  const questCard = el('section', 'quest');
  const questTitle = el('div', 'quest-title');
  const questMeta = el('div', 'quest-meta');
  const questButton = el('button', 'b-button', t('Забрать награду'));
  questButton.type = 'button';
  questCard.append(questTitle, questMeta, questButton);
  const researchCard = el('section', 'queue research-line');
  const researchText = el('div', 'queue-text');
  const researchButton = el('button', 'link-button', t('Наука'));
  researchButton.type = 'button';
  researchButton.addEventListener('click', options.onOpenResearch);
  researchCard.append(researchText, researchButton);
  const caravanCard = el('section', 'caravans');
  const caravanHead = el('div', 'caravans-head');
  const caravanList = el('div', 'caravans-list');
  const caravanButton = el('button', 'link-button', t('Открыть карту'));
  caravanButton.type = 'button';
  caravanButton.addEventListener('click', options.onOpenMap);
  caravanCard.append(caravanHead, caravanList, caravanButton);
  // The yard is drawn with every plot the tables describe; a city that somehow has more shows them all.
  const scenePlots = Math.max(maxPlotCount(balance), plotsOf(city).length);
  let selected: SpotKey = { kind: 'building', building: 'castle' };
  const scene = createCityScene({
    plots: scenePlots,
    onSelect: (key) => {
      selected = key;
      tick();
    },
  });
  const card = el('section', 'b-list spot-card');
  const alarmCard = el('section', 'alarm');
  alarmCard.hidden = true;
  scroll.append(hudSlot, title, alarmCard, scene.element, card, questCard, queueCard, researchCard, caravanCard);
  const toast = el('div', 'toast');
  toast.hidden = true;
  root.append(scroll, toast);

  const first = store.view();
  const titleBase = t`${first.player.name} · замок на клетке ${formatCoords(first.position.x, first.position.y)}`;
  title.textContent = titleBase;

  // ---- Shield and alarm: who is marching on the castle
  function renderDefence(view: CityState, now: number): void {
    const left = shieldLeftMs(view, balance, now);
    setText(title, left > 0 ? t`${titleBase} · щит ещё ${formatDuration(left)}` : t`${titleBase} · щита нет`);
    const threats = store.view().incoming;
    alarmCard.hidden = threats.length === 0;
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
    setText(alarmCard, lines.join('\n'));
  }

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function showToast(text: string): void {
    toast.textContent = text;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3000);
  }

  // ---- The card of the selected place
  const rows: RowRefs[] = [];
  /** What the open card was built for; a different string means it must be built again. */
  let cardSignature = '';
  /** The plot whose "pull it down?" question is waiting for the second tap. */
  let demolishAsked: { plot: number; until: number } | null = null;
  let demolishRefs: { button: HTMLButtonElement; note: HTMLElement; plot: number } | null = null;

  function effectText(id: BuildingId, level: number, view: CityState): string {
    const def = balance.buildings[id];
    const current = level > 0 ? def.levels[level - 1] : undefined;
    const next = level < balance.maxLevel ? def.levels[level] : undefined;
    if (def.produces) {
      // Research raises what the building gives; the row shows the real numbers.
      const k = 1 + productionBonus(view, balance, def.produces);
      const now = Math.round((current?.productionPerHour ?? 0) * k);
      const then = Math.round((next?.productionPerHour ?? 0) * k);
      if (!current) return t`${t(ROLES[id].text)}: +${formatAmount(then)} в час`;
      return next ? t`+${formatAmount(now)} в час → +${formatAmount(then)}` : t`+${formatAmount(now)} в час`;
    }
    if (id === 'warehouse') {
      const now = current?.capacity ?? balance.baseStorage;
      return next ? t`Предел ${formatCompact(now)} → ${formatCompact(next.capacity ?? 0)}` : t`Предел ${formatCompact(now)}`;
    }
    return t(ROLES[id].text);
  }

  /** One building on the card: what it gives, what the next level costs, the button. */
  function buildRow(id: BuildingId, level: number, view: CityState, plot?: number): HTMLElement {
    const def = balance.buildings[id];
    const row = el('article', id === 'castle' ? 'b-row b-castle' : 'b-row');
    row.dataset.row = id;
    const head = el('div', 'b-head');
    const name = el('h3', '', def.name);
    if (ROLES[id].soon) name.append(el('span', 'soon', t('скоро')));
    const levelEl = el('span', 'b-level', level > 0 ? t`ур. ${level}` : t('не построено'));
    head.append(name, levelEl);
    const effect = el('p', 'b-effect', effectText(id, level, view));
    const cost = el('div', 'b-cost');
    const action = el('div', 'b-action');
    const button = el('button', 'b-button');
    button.type = 'button';
    const note = el('span', 'b-note');
    action.append(button, note);
    row.append(head, effect, cost, action);

    const next = level < balance.maxLevel ? def.levels[level] : undefined;
    let time: HTMLElement | null = null;
    if (next) {
      for (const res of RESOURCE_IDS) {
        const amount = next.cost[res] ?? 0;
        if (amount <= 0) continue;
        const chip = el('span', `chip chip-${res}`, `${balance.resources[res].name.toLowerCase()} ${formatCompact(amount)}`);
        chip.dataset.res = res;
        chip.dataset.amount = String(amount);
        cost.append(chip);
      }
      time = el('span', 'chip chip-time', formatDuration(buildTimeSec(view, balance, next.timeSec) * 1000));
      cost.append(time);
      button.textContent = level === 0 ? t('Построить') : t`Улучшить до ${level + 1}`;
      button.addEventListener('click', () => void upgrade(id, plot));
    } else {
      button.hidden = true;
      note.textContent = t('Максимальный уровень');
    }
    rows.push({ building: id, plot, effect, cost, time, tableSec: next?.timeSec ?? 0, button, note, builtLevel: level });
    return row;
  }

  function plainRow(titleText: string, text: string): HTMLElement {
    const row = el('article', 'b-row row-locked');
    const head = el('div', 'b-head');
    head.append(el('h3', '', titleText));
    row.append(head, el('p', 'b-effect', text));
    return row;
  }

  /** What the card of the selected place depends on, besides the numbers the tick updates. */
  function cardSignatureOf(view: CityState): string {
    const castle = castleLevel(view);
    const order = view.buildQueue;
    if (selected.kind === 'building') return `${spotId(selected)}|${castle}|${buildingLevel(view, selected.building)}`;
    const standing = plotsOf(view)[selected.plot] ?? null;
    const raising = !standing && order?.plot === selected.plot ? order.building : '';
    return `${spotId(selected)}|${castle}|${standing ? `${standing.building}${standing.level}` : ''}|${raising}`;
  }

  /** Builds the card anew. Called when the place or what stands on it changes; the tick only updates numbers. */
  function renderCard(view: CityState): void {
    rows.length = 0;
    demolishRefs = null;
    card.textContent = '';
    const castle = castleLevel(view);
    if (selected.kind === 'building') {
      const id = selected.building;
      const def = balance.buildings[id];
      if (id !== 'castle' && def.unlockCastleLevel > castle) {
        card.append(plainRow(def.name, t`Место отведено заранее. Здание откроется на уровне замка ${def.unlockCastleLevel}. ${t(ROLES[id].text)}`));
      } else {
        card.append(buildRow(id, buildingLevel(view, id), view));
      }
      return;
    }

    const plot = selected.plot;
    const number = plot + 1;
    const standing = plotsOf(view)[plot] ?? null;
    const head = el('div', 'spot-card-head');
    card.append(head);
    if (standing) {
      head.textContent = t`Участок ${number}`;
      card.append(buildRow(standing.building, standing.level, view, plot));
      // Pulling down takes two taps: the first one asks.
      const line = el('div', 'spot-card-demolish');
      const button = el('button', 'link-button danger-button', t('Снести'));
      button.type = 'button';
      const note = el('span', 'b-note');
      button.addEventListener('click', () => {
        const now = api.now();
        if (demolishAsked && demolishAsked.plot === plot && demolishAsked.until > now) {
          if (now < demolishAsked.until - DEMOLISH_CONFIRM_MS + DEMOLISH_GUARD_MS) return;
          demolishAsked = null;
          void act(() => store.run(() => api.demolish(plot)));
        } else {
          demolishAsked = { plot, until: now + DEMOLISH_CONFIRM_MS };
          tick();
        }
      });
      line.append(button, note);
      card.append(line);
      demolishRefs = { button, note, plot };
      return;
    }
    const order = view.buildQueue;
    if (order?.plot === plot) {
      // The first level is being built: the plot is taken, the choice is made.
      head.textContent = t`Участок ${number}`;
      card.append(buildRow(order.building, 0, view, plot));
      return;
    }
    if (plot >= plotCount(balance, castle)) {
      const at = plotUnlockLevel(balance, plot);
      head.textContent = t`Участок ${number}`;
      card.append(
        plainRow(
          t('Участок закрыт'),
          at === null ? t('Этот участок пока не открывается.') : t`Откроется на уровне замка ${at}. На участке можно будет поставить любую добывающую постройку.`,
        ),
      );
      return;
    }
    head.textContent = t`Участок ${number} свободен — выберите, что построить`;
    for (const id of PRODUCTION_BUILDINGS) {
      const def = balance.buildings[id];
      if (def.unlockCastleLevel > castle) card.append(plainRow(def.name, t`Откроется на уровне замка ${def.unlockCastleLevel}. ${t(ROLES[id].text)}`));
      else card.append(buildRow(id, 0, view, plot));
    }
  }

  function noteFor(row: RowRefs, check: UpgradeCheck, view: CityState): string {
    if (check.ok) return '';
    switch (check.reason) {
      case 'queue_busy': {
        const order = view.buildQueue;
        return order?.building === row.building && order.plot === row.plot ? t('Строится') : t('Очередь занята');
      }
      case 'castle_level':
        return t`Нужен замок ${row.builtLevel + 1} уровня`;
      case 'requirements':
        return t`Нужны: ${Object.entries(check.missing ?? {})
          .map(([need, level]) => `${balance.buildings[need as BuildingId].name} ${level}`)
          .join(', ')}`;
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
  function questSpot(view: CityState): string {
    const quest = currentQuest(view, balance);
    if (!quest || !('building' in quest.goal) || isQuestDone(view, quest)) return '';
    const building = quest.goal.building;
    if (!isProductionBuilding(building)) return spotId({ kind: 'building', building });
    // The builders are on it already: nothing more to tap.
    if (view.buildQueue?.building === building) return '';
    return spotId({ kind: 'plot', plot: defaultPlot(view, building) });
  }

  function sceneSpots(view: CityState, now: number): SceneSpot[] {
    const castle = castleLevel(view);
    const order = view.buildQueue;
    const done = order ? (now - order.startedAt) / Math.max(1, order.finishAt - order.startedAt) : 0;
    const hint = questSpot(view);
    const spots: SceneSpot[] = [];
    for (const id of FIXED_BUILDINGS) {
      const key: SpotKey = { kind: 'building', building: id };
      const def = balance.buildings[id];
      const level = buildingLevel(view, id);
      const locked = id !== 'castle' && def.unlockCastleLevel > castle;
      spots.push({
        key,
        art: locked ? { kind: 'lockedSite', id } : level > 0 ? { kind: 'building', id } : { kind: 'site', id },
        badge: locked ? t`ур. ${def.unlockCastleLevel}` : level > 0 ? String(level) : '+',
        badgeKind: locked ? 'locked' : level > 0 ? 'level' : 'build',
        ready: !locked && checkUpgrade(view, balance, id).ok,
        progress: order && order.building === id && order.plot === undefined ? done : null,
        quest: hint === spotId(key),
        title: locked ? t`${def.name} — на уровне замка ${def.unlockCastleLevel}` : level > 0 ? t`${def.name}, ур. ${level}` : t`${def.name} — не построено`,
      });
    }
    const plots = plotsOf(view);
    const open = plotCount(balance, castle);
    for (let plot = 0; plot < scenePlots; plot++) {
      const key: SpotKey = { kind: 'plot', plot };
      const standing = plots[plot] ?? null;
      const raising = !standing && order?.plot === plot ? order.building : null;
      const locked = !standing && !raising && plot >= open;
      const at = plotUnlockLevel(balance, plot);
      let ready = false;
      if (standing) ready = checkUpgrade(view, balance, standing.building, plot).ok;
      else if (!locked && !raising) ready = PRODUCTION_BUILDINGS.some((id: ProductionBuilding) => checkUpgrade(view, balance, id, plot).ok);
      spots.push({
        key,
        art: standing ? { kind: 'building', id: standing.building } : locked ? { kind: 'lockedPlot' } : raising ? { kind: 'site', id: raising } : { kind: 'emptyPlot' },
        badge: standing ? String(standing.level) : locked ? (at === null ? '' : t`ур. ${at}`) : raising ? '' : '+',
        badgeKind: standing ? 'level' : locked ? 'locked' : 'build',
        ready,
        progress: order?.plot === plot ? done : null,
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

  // ---- Tick: numbers, timers, button states
  function tick(): void {
    const now = api.now();
    const view = advance(city, balance, now);
    if ((city.buildQueue && !view.buildQueue) || (city.researchQueue && !view.researchQueue)) {
      // A build or a research finished on the local clock: show it now, then confirm with the server.
      city = view;
      void refresh();
    }

    const signature = cardSignatureOf(view);
    if (signature !== cardSignature) {
      cardSignature = signature;
      renderCard(view);
    }
    scene.update(sceneSpots(view, now), buildingLevel(view, 'wall'), spotId(selected));


    renderDefence(view, now);
    renderQuest(view);
    renderResearch(view, now);
    renderCaravans(view, now);
    store.poll();

    const order = view.buildQueue;
    if (order) {
      const total = Math.max(1, order.finishAt - order.startedAt);
      const left = Math.max(0, order.finishAt - now);
      const helped = order.help ? t` · помощь альянса: ${order.help.count} из ${order.help.max}${order.help.closed ? t(', больше не придёт') : ''}` : '';
      queueText.textContent = t`Строится: ${balance.buildings[order.building].name} → ур. ${order.toLevel} · осталось ${formatDuration(left)}${helped}`;
      queueFill.style.width = `${Math.min(100, ((total - left) / total) * 100).toFixed(1)}%`;
      queueCard.classList.add('queue-busy');
    } else {
      queueText.textContent = t('Очередь стройки свободна');
      queueFill.style.width = '0%';
      queueCard.classList.remove('queue-busy');
    }
    // Allies can shorten the wait: the button is there while the order runs and nobody was asked yet.
    queueHelp.hidden = !order || !!order.help || store.view().alliance === null;
    queueHelp.disabled = busy;

    for (const refs of rows) {
      // Research changes what a building gives and how long it is built.
      setText(refs.effect, effectText(refs.building, refs.builtLevel, view));
      if (refs.time) setText(refs.time, formatDuration(buildTimeSec(view, balance, refs.tableSec) * 1000));
      if (refs.button.hidden) continue;
      const check = checkUpgrade(view, balance, refs.building, refs.plot);
      refs.button.disabled = busy || !check.ok;
      refs.note.textContent = noteFor(refs, check, view);
      for (const chip of refs.cost.children as HTMLCollectionOf<HTMLElement>) {
        const res = chip.dataset.res as ResourceId | undefined;
        if (res) chip.classList.toggle('chip-lack', view.resources[res] < Number(chip.dataset.amount));
      }
    }
    options.onWanted(wantedCost());

    if (demolishRefs) {
      const asked = demolishAsked !== null && demolishAsked.plot === demolishRefs.plot && demolishAsked.until > now;
      if (!asked && demolishAsked && demolishAsked.until <= now) demolishAsked = null;
      const working = order?.plot === demolishRefs.plot;
      demolishRefs.button.disabled = busy || working;
      setText(demolishRefs.button, asked ? t('Да, снести') : t('Снести'));
      demolishRefs.button.classList.toggle('danger-armed', asked);
      setText(
        demolishRefs.note,
        working ? t('Пока идёт стройка, снести нельзя') : asked ? t('Участок освободится сразу. Потраченные ресурсы не вернутся') : t('Освободит участок под другую постройку'),
      );
    }
  }

  /** The cost of the one thing the open card offers, read from its chips; null when it offers a choice or nothing. */
  function wantedCost(): ResourceBag | null {
    const row = rows.length === 1 ? rows[0]! : null;
    if (!row || row.button.hidden) return null;
    const cost: ResourceBag = {};
    for (const chip of row.cost.children as HTMLCollectionOf<HTMLElement>) {
      const res = chip.dataset.res as ResourceId | undefined;
      if (res) cost[res] = Number(chip.dataset.amount);
    }
    return cost;
  }

  function refresh(): Promise<void> {
    return store.refresh();
  }

  /** Runs a server action; a refusal is shown as a message and the state is re-read. */
  async function act(action: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    tick();
    try {
      await action();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'network';
      showToast(t(ERROR_TEXT[code] ?? 'Не получилось. Попробуйте ещё раз'));
      await refresh();
    } finally {
      busy = false;
      tick();
    }
  }

  function upgrade(id: BuildingId, plot?: number): Promise<void> {
    return act(() => store.run(() => api.upgrade(id, plot)));
  }

  // The queue card leads to the place the builders work on.
  function focusBuild(): void {
    const order = advance(city, balance, api.now()).buildQueue;
    if (!order) return;
    selected = order.plot !== undefined ? { kind: 'plot', plot: order.plot } : { kind: 'building', building: order.building as (typeof FIXED_BUILDINGS)[number] };
    tick();
    card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  queueText.addEventListener('click', focusBuild);

  queueHelp.addEventListener(
    'click',
    () =>
      void act(async () => {
        await api.allianceAct('help/ask', { kind: 'build' });
        showToast(t('Альянс получил просьбу о помощи'));
        await store.refresh();
      }),
  );

  // ---- Quest card
  questButton.addEventListener('click', () => void act(() => store.run(() => api.claimQuest())));
  function renderQuest(view: CityState): void {
    const quest = currentQuest(view, balance);
    questCard.hidden = !quest;
    if (!quest) return;
    const done = isQuestDone(view, quest);
    setText(questTitle, quest.title);
    const progress = questProgress(view, quest);
    const reward = RESOURCE_IDS.filter((id) => (quest.reward[id] ?? 0) > 0)
      .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(quest.reward[id] ?? 0)}`)
      .join(', ');
    setText(questMeta, t`${done ? t('Выполнено') : t`${progress.have} из ${progress.need}`} · награда: ${reward}`);
    questCard.classList.toggle('quest-done', done);
    questButton.hidden = !done;
    questButton.disabled = busy;
  }

  // ---- Research line: the second queue, managed on its own tab
  function renderResearch(view: CityState, now: number): void {
    researchCard.hidden = buildingLevel(view, 'academy') < 1;
    const order = view.researchQueue;
    researchCard.classList.toggle('queue-busy', Boolean(order));
    setText(
      researchText,
      order
        ? t`Изучается: ${balance.research[order.research].name} → ур. ${order.toLevel} · осталось ${formatDuration(Math.max(0, order.finishAt - now))}`
        : t('Академия свободна'),
    );
  }

  // ---- Caravans card
  function caravanLine(march: MarchView, now: number): string {
    const place = `${t(RESOURCE_NODE_NAMES[march.resource as ResourceNodeType])} ${formatCoords(march.toX, march.toY)}`;
    const left = formatDuration(Math.max(0, march.nextEventAt - now));
    const resource = balance.resources[march.resource].name.toLowerCase();
    const load = `${resource} ${formatCompact(march.amount)}`;
    if (march.state === 'going') return t`${place} — в пути, ещё ${left}`;
    if (march.state === 'gathering') {
      const loaded = formatCompact(loadedAt(balance, march, now));
      return t`${place} — погрузка: ${resource} ${loaded} из ${formatCompact(march.amount)}, ещё ${left}`;
    }
    return march.amount > 0 ? t`Везёт домой: ${load}, ещё ${left}` : t`Возвращается пустым, ещё ${left}`;
  }

  function renderCaravans(view: CityState, now: number): void {
    const marches = store.view().marches.filter((march) => march.kind === 'gather');
    const slots = caravanSlots(balance, castleLevel(view));
    caravanHead.textContent = t`Обозы: в пути ${marches.length} из ${slots}`;
    const lines: { text: string; recallId: number | null }[] = marches.map((march) => ({
      text: caravanLine(march, now),
      recallId: march.state === 'returning' ? null : march.id,
    }));
    if (lines.length === 0) {
      lines.push({ text: t('Обоз свободен. Отправьте его с карты за провиантом или деревом.'), recallId: null });
    }
    while (caravanList.childElementCount > lines.length) caravanList.lastElementChild!.remove();
    while (caravanList.childElementCount < lines.length) {
      const line = el('div', 'caravans-line');
      const recall = el('button', 'link-button caravans-recall', t('Вернуть'));
      recall.type = 'button';
      recall.addEventListener('click', () => {
        const id = Number(recall.dataset.march);
        if (id > 0) void act(() => store.run(() => api.recall(id)));
      });
      line.append(el('span'), recall);
      caravanList.append(line);
    }
    lines.forEach((line, i) => {
      const node = caravanList.children[i]!;
      const recall = node.lastElementChild as HTMLButtonElement;
      setText(node.firstElementChild!, line.text);
      recall.hidden = line.recallId === null;
      recall.disabled = busy;
      recall.dataset.march = String(line.recallId ?? 0);
    });
    caravanButton.hidden = marches.length >= slots;
  }

  return {
    hudSlot,
    focusBuild,
    focusQuest() {
      if (!questCard.hidden) questCard.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    show() {
      root.hidden = false;
      tick();
      void refresh().then(tick);
      if (!timer) timer = setInterval(tick, 500);
    },
    hide() {
      root.hidden = true;
      options.onWanted(null);
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
