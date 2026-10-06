import { RESEARCH_IDS, RESOURCE_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ResearchBranch, ResearchDef, ResearchId, ResourceId } from '../../../shared/src/balance/types.ts';
import { researchLevel } from '../../../shared/src/bonus.ts';
import { EXTRA_QUEUES, FOREVER, RESEARCH_SLOTS, advance, buildOrders, buildingLevel, extraQueueUntil, researchOrders } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { formatCompact, formatDuration } from '../../../shared/src/format.ts';
import { checkResearch } from '../../../shared/src/research.ts';
import type { ResearchCheck } from '../../../shared/src/research.ts';
import { ApiError } from '../api.ts';
import type { Api } from '../api.ts';
import { el, setText } from '../dom.ts';
import type { GameStore } from '../store.ts';
import { t } from '../../../shared/src/i18n.ts';

/**
 * The research screen: the academy's queue and the list of researches.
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
  academy_level: 'Нужна академия выше уровнем',
  resources: 'Не хватает ресурсов',
  network: 'Нет связи с сервером',
  not_in_alliance: 'Вы не в альянсе',
  already_asked: 'Помощь уже запрошена',
  no_order: 'Исследование уже завершено',
  no_help: 'Помощь альянса недоступна',
  rate_limited: 'Слишком часто. Подождите секунду и повторите',
};

interface RowRefs {
  row: HTMLElement;
  level: HTMLElement;
  effect: HTMLElement;
  cost: HTMLElement;
  button: HTMLButtonElement;
  note: HTMLElement;
  /** Research level the row was built for; a different level means the price chips must be rebuilt. */
  builtLevel: number;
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
      tick();
    });
    tabButtons.set(id, button);
    tabs.append(button);
  }

  const list = el('section', 'b-list');
  scroll.append(title, emptyCard, queueCard, tabs, list);
  const toast = el('div', 'toast');
  toast.hidden = true;
  root.append(scroll, toast);

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function showToast(text: string): void {
    toast.textContent = text;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3000);
  }

  // ---- Research rows
  const rows = new Map<ResearchId, RowRefs>();
  for (const id of RESEARCH_IDS) {
    const def = balance.research[id];
    const row = el('article', 'b-row');
    const head = el('div', 'b-head');
    const level = el('span', 'b-level');
    head.append(el('h3', '', def.name), level);
    const effect = el('p', 'b-effect');
    const cost = el('div', 'b-cost');
    const action = el('div', 'b-action');
    const button = el('button', 'b-button');
    button.type = 'button';
    button.addEventListener('click', () => void start(id));
    const note = el('span', 'b-note');
    action.append(button, note);
    row.append(head, effect, cost, action);
    list.append(row);
    rows.set(id, { row, level, effect, cost, button, note, builtLevel: -1 });
  }

  function buildCost(refs: RowRefs, def: ResearchDef, level: number): void {
    refs.builtLevel = level;
    refs.cost.textContent = '';
    const next = def.levels[level];
    if (!next) return;
    for (const res of RESOURCE_IDS) {
      const amount = next.cost[res] ?? 0;
      if (amount <= 0) continue;
      const chip = el('span', `chip chip-${res}`, `${balance.resources[res].name.toLowerCase()} ${formatCompact(amount)}`);
      chip.dataset.res = res;
      chip.dataset.amount = String(amount);
      refs.cost.append(chip);
    }
    refs.cost.append(el('span', 'chip chip-time', formatDuration(next.timeSec * 1000)));
  }

  function noteFor(id: ResearchId, check: ResearchCheck, view: CityState): string {
    if (check.ok) return '';
    switch (check.reason) {
      case 'queue_busy':
        return researchOrders(view).some((order) => order.research === id) ? t('Изучается') : t('Академия занята');
      case 'already_researching':
        return t('Изучается');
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
    list.hidden = academy < 1;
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

    for (const [id, refs] of rows) {
      const def = balance.research[id];
      refs.row.hidden = def.branch !== branch;
      if (refs.row.hidden) continue;
      const level = researchLevel(view, id);
      if (refs.builtLevel !== level) buildCost(refs, def, level);
      setText(refs.level, t`ур. ${level} из ${def.levels.length}`);
      setText(refs.effect, effectText(def, level));
      const check = checkResearch(view, balance, id);
      const maxed = level >= def.levels.length;
      refs.button.hidden = maxed;
      refs.button.disabled = busy || !check.ok;
      setText(refs.button, level === 0 ? t('Изучить') : t`Изучить ур. ${level + 1}`);
      setText(refs.note, noteFor(id, check, view));
      for (const chip of refs.cost.children as HTMLCollectionOf<HTMLElement>) {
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
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
