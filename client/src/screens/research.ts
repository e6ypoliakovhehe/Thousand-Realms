import { RESOURCE_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ResearchBranch, ResearchDef, ResearchEffect, ResearchId, ResourceId } from '../../../shared/src/balance/types.ts';
import { researchLevel } from '../../../shared/src/bonus.ts';
import { EXTRA_QUEUES, FOREVER, RESEARCH_SLOTS, advance, buildOrders, buildingLevel, extraQueueUntil, researchOrders } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { formatCompact, formatDuration } from '../../../shared/src/format.ts';
import { checkResearch, missingRequirements, researchTimeSec } from '../../../shared/src/research.ts';
import type { ResearchCheck } from '../../../shared/src/research.ts';
import { ApiError } from '../api.ts';
import type { Api } from '../api.ts';
import { el, setText } from '../dom.ts';
import { icon, setIcon } from '../icons.ts';
import type { IconId } from '../icons.ts';
import { NODE_H, NODE_W, researchTree } from '../researchTree.ts';
import type { TreeLayout } from '../researchTree.ts';
import type { GameStore } from '../store.ts';
import { t } from '../../../shared/src/i18n.ts';

/**
 * The research screen: the academy's queue and, for each tab, a tree of researches that scrolls sideways (Р-143).
 * A node opens the sheet with its effect, what it requires, its price and the button.
 * Like the city screen, it advances the city locally with the shared rules and sends every action to the server.
 */

export interface ResearchScreenOptions {
  root: HTMLElement;
  balance: Balance;
  api: Api;
  store: GameStore;
  /** Switches to the city tab: the academy is built there. */
  onOpenCity: () => void;
}

export interface ResearchScreen {
  show(): void;
  hide(): void;
}

const ERROR_TEXT: Record<string, string> = {
  no_academy: 'Сначала постройте академию',
  queue_busy: 'Академия уже занята исследованием',
  max_level: 'Это исследование изучено полностью',
  requires: 'Сначала изучите то, что открывает это исследование',
  academy_level: 'Нужна академия выше уровнем',
  resources: 'Не хватает ресурсов',
  network: 'Нет связи с сервером',
  not_in_alliance: 'Вы не в альянсе',
  already_asked: 'Помощь уже запрошена',
  no_order: 'Исследование уже завершено',
  no_help: 'Помощь альянса недоступна',
  rate_limited: 'Слишком часто. Подождите секунду и повторите',
};

interface NodeRefs {
  node: HTMLButtonElement;
  level: HTMLElement;
  fill: HTMLElement;
  mark: SVGSVGElement;
}

const SVG = 'http://www.w3.org/2000/svg';

/** The node's picture: what the research improves, in the HUD's own icons. */
function effectIcon(effect: ResearchEffect): { id: IconId; tone?: ResourceId } {
  switch (effect.kind) {
    case 'production':
      return { id: `i-${effect.resource}`, tone: effect.resource };
    case 'buildSpeed':
      return { id: 'i-build' };
    case 'researchSpeed':
      return { id: 'i-research' };
    case 'caravanCapacity':
      return { id: 'i-trade' };
    case 'marchSpeed':
    case 'marchSize':
      return { id: 'i-march' };
    case 'troopStat':
      return { id: effect.stat === 'attack' ? 'i-troops' : effect.stat === 'defense' ? 'i-shield' : 'i-heal' };
    case 'trainSpeed':
      return { id: 'i-boost' };
    case 'hospitalCapacity':
      return { id: 'i-heal' };
    case 'armyLoad':
      return { id: 'i-bag' };
    case 'troopTier':
      return { id: 'i-crown' };
  }
}

function effectText(def: ResearchDef, level: number): string {
  // A tier opens with its one level: there is no percent to show.
  if (def.effect.kind === 'troopTier') return level > 0 ? t`${def.description}: изучено` : def.description;
  const now = level > 0 ? (def.levels[level - 1]?.bonusPct ?? 0) : 0;
  const next = def.levels[level]?.bonusPct;
  return next === undefined ? `${def.description}: +${now}\u00a0%` : `${def.description}: +${now}\u00a0% → +${next}\u00a0%`;
}

export function createResearchScreen(options: ResearchScreenOptions): ResearchScreen {
  const { root, balance, api, store } = options;
  let city: CityState = store.view().city;
  store.subscribe(() => {
    city = store.view().city;
  });
  let busy = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  root.textContent = '';
  root.classList.add('screen-column');
  const scroll = el('main', 'city-scroll');
  const title = el('div', 'city-title');

  const emptyCard = el('section', 'quest');
  const emptyTitle = el('div', 'quest-title', t('Наука откроется с академией'));
  const emptyMeta = el('div', 'quest-meta');
  const emptyButton = el('button', 'link-button', t('Перейти в город'));
  emptyButton.type = 'button';
  emptyButton.addEventListener('click', options.onOpenCity);
  emptyCard.append(emptyTitle, emptyMeta, emptyButton);

  const queueCard = el('section', 'queue');
  const queueText = el('div', 'queue-text');
  const queueTrack = el('div', 'queue-track');
  const queueFill = el('div', 'queue-fill');
  queueTrack.append(queueFill);
  const queueHelp = el('button', 'link-button', t('Попросить помощи альянса'));
  queueHelp.type = 'button';
  queueHelp.hidden = true;
  // The extra queues items opened (Р-119): each its own line under the main one.
  const extraLines = Array.from({ length: EXTRA_QUEUES }, () => {
    const text = el('div', 'queue-text');
    const track = el('div', 'queue-track');
    const fill = el('div', 'queue-fill');
    track.append(fill);
    return { text, track, fill };
  });
  queueCard.append(queueText, queueTrack, queueHelp, ...extraLines.flatMap((line) => [line.text, line.track]));

  // Two tabs of the academy (Р-108): the economy and the art of war.
  const tabs = el('div', 'research-tabs');
  const tabButtons = new Map<ResearchBranch, HTMLButtonElement>();
  let branch: ResearchBranch = 'economy';
  for (const [id, label] of [
    ['economy', t('Экономика')],
    ['military', t('Военное дело')],
  ] as const) {
    const button = el('button', 'research-tab', label);
    button.type = 'button';
    button.addEventListener('click', () => {
      branch = id;
      if (selected && balance.research[selected].branch !== id) select(null);
      tick();
    });
    tabButtons.set(id, button);
    tabs.append(button);
  }

  // The tree of the tab: wide, so it scrolls sideways; the lines lie under the nodes.
  const treeScroll = el('section', 'rt-scroll');
  const treeBox = el('div', 'rt-box');
  const lines = document.createElementNS(SVG, 'svg');
  lines.setAttribute('class', 'rt-lines');
  treeBox.append(lines);
  treeScroll.append(treeBox);
  const treeHint = el('p', 'city-title', t('Исследования открываются слева направо: линия ведёт от того, что нужно изучить сначала.'));
  scroll.append(title, emptyCard, queueCard, tabs, treeScroll, treeHint);

  // The sheet of one research: opens over the screen's bottom when a node is tapped.
  const sheetShade = el('div', 'rt-shade');
  sheetShade.hidden = true;
  const sheet = el('section', 'rt-sheet');
  const sheetHead = el('div', 'rt-sheet-head');
  const sheetIcon = icon('i-research', 'rt-sheet-icon');
  const sheetName = el('h3', 'rt-sheet-name');
  const sheetLevel = el('span', 'b-level');
  const sheetClose = el('button', 'rt-close');
  sheetClose.type = 'button';
  sheetClose.setAttribute('aria-label', t('Закрыть'));
  sheetClose.append(icon('i-close'));
  sheetHead.append(sheetIcon, sheetName, sheetLevel, sheetClose);
  const sheetEffect = el('p', 'b-effect');
  const sheetNeedsTitle = el('div', 'rt-sheet-sub', t('Нужно изучить'));
  const sheetNeeds = el('div', 'rt-needs');
  const sheetCost = el('div', 'b-cost');
  const sheetAction = el('div', 'b-action');
  const sheetButton = el('button', 'b-button');
  sheetButton.type = 'button';
  const sheetNote = el('span', 'b-note');
  sheetAction.append(sheetButton, sheetNote);
  sheet.append(sheetHead, sheetEffect, sheetNeedsTitle, sheetNeeds, sheetCost, sheetAction);
  sheetShade.append(sheet);
  const toast = el('div', 'toast');
  toast.hidden = true;
  root.append(scroll, sheetShade, toast);

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function showToast(text: string): void {
    toast.textContent = text;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3000);
  }

  // ---- The tree of the open tab. Built again when the tab changes; ticks only repaint its states.
  const nodes = new Map<ResearchId, NodeRefs>();
  let edges: { el: SVGPathElement; from: ResearchId; level: number }[] = [];
  let builtBranch: ResearchBranch | null = null;
  /** Where each tab was scrolled to, so switching tabs back keeps the place. */
  const scrollLeft = new Map<ResearchBranch, number>();
  let selected: ResearchId | null = null;
  /** Research level and city resources the sheet's price chips were built for. */
  let sheetBuilt = '';

  function buildTree(): void {
    if (builtBranch) scrollLeft.set(builtBranch, treeScroll.scrollLeft);
    builtBranch = branch;
    const layout: TreeLayout = researchTree(balance, branch);
    for (const refs of nodes.values()) refs.node.remove();
    nodes.clear();
    lines.textContent = '';
    treeBox.style.width = `${layout.width}px`;
    treeBox.style.height = `${layout.height}px`;
    lines.setAttribute('width', String(layout.width));
    lines.setAttribute('height', String(layout.height));
    lines.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
    edges = layout.edges.map((edge) => {
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', edge.d);
      lines.append(path);
      return { el: path, from: edge.from, level: edge.level };
    });
    for (const place of layout.nodes) {
      const def = balance.research[place.id];
      const node = el('button', 'rt-node');
      node.type = 'button';
      node.style.left = `${place.x}px`;
      node.style.top = `${place.y}px`;
      node.style.width = `${NODE_W}px`;
      node.style.height = `${NODE_H}px`;
      const look = effectIcon(def.effect);
      const pic = el('span', look.tone ? `rt-icon res-${look.tone}` : 'rt-icon');
      pic.append(icon(look.id));
      const name = el('span', 'rt-name', def.name);
      const foot = el('span', 'rt-foot');
      const level = el('span', 'rt-level');
      const mark = icon('i-lock', 'rt-mark');
      foot.append(mark, level);
      const track = el('span', 'rt-track');
      const fill = el('span', 'rt-fill');
      track.append(fill);
      node.append(pic, name, foot, track);
      node.addEventListener('click', () => select(place.id));
      treeBox.append(node);
      nodes.set(place.id, { node, level, fill, mark });
    }
    treeScroll.scrollLeft = scrollLeft.get(branch) ?? 0;
  }

  function select(id: ResearchId | null): void {
    selected = id;
    sheetBuilt = '';
    sheetShade.hidden = id === null;
    if (id) {
      // A requirement in another column may be off screen: bring the node into view.
      const refs = nodes.get(id);
      refs?.node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
    tick();
  }

  sheetClose.addEventListener('click', () => select(null));
  sheetShade.addEventListener('click', (event) => {
    if (event.target === sheetShade) select(null);
  });
  sheetButton.addEventListener('click', () => {
    if (selected) void start(selected);
  });

  function buildCost(def: ResearchDef, level: number, view: CityState): void {
    sheetCost.textContent = '';
    const next = def.levels[level];
    if (!next) return;
    for (const res of RESOURCE_IDS) {
      const amount = next.cost[res] ?? 0;
      if (amount <= 0) continue;
      const chip = el('span', `chip chip-${res}`, `${balance.resources[res].name.toLowerCase()} ${formatCompact(amount)}`);
      chip.dataset.res = res;
      chip.dataset.amount = String(amount);
      sheetCost.append(chip);
    }
    sheetCost.append(el('span', 'chip chip-time', formatDuration(researchTimeSec(view, balance, next.timeSec) * 1000)));
  }

  function buildNeeds(id: ResearchId, view: CityState): void {
    sheetNeeds.textContent = '';
    const requires = balance.research[id].requires ?? [];
    sheetNeedsTitle.hidden = requires.length === 0;
    for (const req of requires) {
      const have = researchLevel(view, req.research);
      const row = el('button', have >= req.level ? 'rt-need rt-need-done' : 'rt-need');
      row.type = 'button';
      row.append(el('span', 'rt-need-name', balance.research[req.research].name), el('span', 'rt-need-level', t`ур. ${Math.min(have, req.level)} из ${req.level}`));
      row.addEventListener('click', () => select(req.research));
      sheetNeeds.append(row);
    }
  }

  function noteFor(id: ResearchId, check: ResearchCheck, view: CityState): string {
    if (check.ok) return '';
    switch (check.reason) {
      case 'queue_busy':
        return researchOrders(view).some((order) => order.research === id) ? t('Изучается') : t('Академия занята');
      case 'already_researching':
        return t('Изучается');
      case 'requires': {
        const first = check.missing?.[0];
        return first ? t`Сначала: ${balance.research[first.research].name}, ур. ${first.level}` : '';
      }
      case 'academy_level':
        return t`Нужна академия ${check.needAcademy} уровня`;
      case 'resources':
        return t('Не хватает ресурсов');
      case 'max_level':
        return t('Изучено полностью');
      default:
        return '';
    }
  }

  function tick(): void {
    const now = api.now();
    const view = advance(city, balance, now);
    if (researchOrders(view).length < researchOrders(city).length || buildOrders(view).length < buildOrders(city).length) {
      // Finished on the local clock: show it now, then confirm with the server.
      city = view;
      void store.refresh();
    }

    const academy = buildingLevel(view, 'academy');
    const unlockAt = balance.buildings.academy.unlockCastleLevel;
    setText(title, academy > 0 ? t`Академия ${academy} уровня. Уровень академии открывает новые исследования.` : '');
    title.hidden = academy < 1;
    emptyCard.hidden = academy > 0;
    queueCard.hidden = academy < 1;
    tabs.hidden = academy < 1;
    treeScroll.hidden = academy < 1;
    treeHint.hidden = academy < 1;
    if (academy < 1 && selected) select(null);
    for (const [id, button] of tabButtons) button.classList.toggle('research-tab-on', id === branch);
    if (academy < 1) {
      const building = buildOrders(view).some((order) => order.building === 'academy');
      setText(
        emptyMeta,
        building
          ? t('Академия уже строится.')
          : buildingLevel(view, 'castle') >= unlockAt
            ? t('Постройте академию в городе: она открывает исследования.')
            : t`Академия строится в городе с ${unlockAt} уровня замка.`,
      );
      store.poll();
      return;
    }

    const order = view.researchQueue;
    if (order) {
      const total = Math.max(1, order.finishAt - order.startedAt);
      const left = Math.max(0, order.finishAt - now);
      setText(
        queueText,
        t`Изучается: ${balance.research[order.research].name} → ур. ${order.toLevel} · осталось ${formatDuration(left)}` +
          (order.help ? t` · помощь альянса: ${order.help.count} из ${order.help.max}${order.help.closed ? t(', больше не придёт') : ''}` : ''),
      );
      queueFill.style.width = `${Math.min(100, ((total - left) / total) * 100).toFixed(1)}%`;
      queueCard.classList.add('queue-busy');
    } else {
      setText(queueText, t('Академия свободна: выберите исследование'));
      queueFill.style.width = '0%';
      queueCard.classList.remove('queue-busy');
    }
    extraLines.forEach((line, i) => {
      const extra = view[RESEARCH_SLOTS[i + 1]!];
      const until = extraQueueUntil(view, balance, 'research', i, now);
      line.text.hidden = line.track.hidden = !extra && until === null;
      if (extra) {
        const total = Math.max(1, extra.finishAt - extra.startedAt);
        const left = Math.max(0, extra.finishAt - now);
        setText(line.text, t`Очередь ${i + 2}: ${balance.research[extra.research].name} → ур. ${extra.toLevel} · осталось ${formatDuration(left)}`);
        line.fill.style.width = `${Math.min(100, ((total - left) / total) * 100).toFixed(1)}%`;
      } else if (until !== null) {
        setText(line.text, until === FOREVER ? t`Очередь ${i + 2} свободна · VIP` : t`Очередь ${i + 2} свободна · открыта ещё ${formatDuration(until - now)}`);
        line.fill.style.width = '0%';
      }
    });
    queueHelp.hidden = !order || !!order.help || store.view().alliance === null;
    queueHelp.disabled = busy;

    if (builtBranch !== branch) buildTree();
    const running = new Map(researchOrders(view).map((o) => [o.research, o]));
    for (const [id, refs] of nodes) {
      const def = balance.research[id];
      const level = researchLevel(view, id);
      const max = def.levels.length;
      const order = running.get(id);
      // Closed until the tree or the academy opens its first level; a started research is never shown closed.
      const locked = level === 0 && (missingRequirements(view, balance, id).length > 0 || academy < (def.levels[0]?.academyLevel ?? 0));
      const maxed = level >= max;
      // The dot: this can be started right now (a free queue, the academy, resources).
      const ready = !order && checkResearch(view, balance, id).ok;
      refs.node.classList.toggle('rt-locked', locked);
      refs.node.classList.toggle('rt-maxed', maxed);
      refs.node.classList.toggle('rt-ready', ready);
      refs.node.classList.toggle('rt-busy', !!order);
      refs.node.classList.toggle('rt-on', id === selected);
      refs.mark.style.display = locked || order ? '' : 'none';
      if (order) setIcon(refs.mark, 'i-timer');
      else if (locked) setIcon(refs.mark, 'i-lock');
      setText(refs.level, maxed ? t('макс.') : `${level}/${max}`);
      // Under way, the bar shows the order; otherwise how much of the research is learned.
      const share = order ? Math.min(1, (now - order.startedAt) / Math.max(1, order.finishAt - order.startedAt)) : level / max;
      refs.fill.style.width = `${(share * 100).toFixed(1)}%`;
    }
    for (const edge of edges) edge.el.classList.toggle('rt-line-done', researchLevel(view, edge.from) >= edge.level);

    if (selected) {
      const id = selected;
      const def = balance.research[id];
      const level = researchLevel(view, id);
      const look = effectIcon(def.effect);
      setIcon(sheetIcon, look.id);
      sheetIcon.setAttribute('class', look.tone ? `icon rt-sheet-icon res-${look.tone}` : 'icon rt-sheet-icon');
      setText(sheetName, def.name);
      setText(sheetLevel, t`ур. ${level} из ${def.levels.length}`);
      setText(sheetEffect, effectText(def, level));
      const key = `${id} ${level} ${researchTimeSec(view, balance, def.levels[level]?.timeSec ?? 0)} ${(def.requires ?? []).map((r) => researchLevel(view, r.research)).join(',')}`;
      if (key !== sheetBuilt) {
        sheetBuilt = key;
        buildCost(def, level, view);
        buildNeeds(id, view);
      }
      const check = checkResearch(view, balance, id);
      const maxed = level >= def.levels.length;
      sheetButton.hidden = maxed;
      sheetButton.disabled = busy || !check.ok;
      setText(sheetButton, level === 0 ? t('Изучить') : t`Изучить ур. ${level + 1}`);
      setText(sheetNote, noteFor(id, check, view));
      for (const chip of sheetCost.children as HTMLCollectionOf<HTMLElement>) {
        const res = chip.dataset.res as ResourceId | undefined;
        if (res) chip.classList.toggle('chip-lack', view.resources[res] < Number(chip.dataset.amount));
      }
    }
    store.poll();
  }

  async function start(id: ResearchId): Promise<void> {
    if (busy) return;
    busy = true;
    tick();
    try {
      await store.run(() => api.research(id));
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'network';
      showToast(t(ERROR_TEXT[code] ?? 'Не получилось. Попробуйте ещё раз'));
      await store.refresh();
    } finally {
      busy = false;
      tick();
    }
  }

  async function askHelp(): Promise<void> {
    if (busy) return;
    busy = true;
    tick();
    try {
      await api.allianceAct('help/ask', { kind: 'research' });
      showToast(t('Альянс получил просьбу о помощи'));
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'network';
      showToast(t(ERROR_TEXT[code] ?? 'Не получилось. Попробуйте ещё раз'));
    } finally {
      await store.refresh().catch(() => undefined);
      busy = false;
      tick();
    }
  }

  queueHelp.addEventListener('click', () => void askHelp());

  return {
    show() {
      root.hidden = false;
      tick();
      void store.refresh().then(tick);
      if (!timer) timer = setInterval(tick, 500);
    },
    hide() {
      root.hidden = true;
      selected = null;
      sheetShade.hidden = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
