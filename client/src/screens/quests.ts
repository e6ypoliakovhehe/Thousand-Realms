import { RESOURCE_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ItemBag, ResourceBag } from '../../../shared/src/balance/types.ts';
import { advance } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import {
  DAY_MS,
  canClaimLogin,
  dailyOf,
  dailyPoints,
  dailyTasks,
  loginStep,
  openableChests,
  productionReward,
  utcDay,
} from '../../../shared/src/daily.ts';
import { featProgress, featsReady } from '../../../shared/src/feats.ts';
import { formatCompact, formatDuration } from '../../../shared/src/format.ts';
import { t } from '../../../shared/src/i18n.ts';
import type { CityResponse } from '../../../shared/src/protocol.ts';
import { currentQuest, isQuestDone, questProgress } from '../../../shared/src/quests.ts';
import type { Api } from '../api.ts';
import { el, setText } from '../dom.ts';
import { icon } from '../icons.ts';
import { gainText, itemsText } from '../itemText.ts';
import type { GameStore } from '../store.ts';

/**
 * The quests tab: the reward for coming today and the day's tasks with their chests, the newcomer's
 * quest, and the feats. It is a screen like the mail and the army: a line on top, three tabs, and
 * cards. The rules are the server's (daily.ts, quests.ts, feats.ts); the screen shows them.
 */

export interface QuestsScreenOptions {
  root: HTMLElement;
  balance: Balance;
  api: Api;
  store: GameStore;
  /** Shows the newcomer's quest in the city. */
  onQuest: () => void;
}

export interface QuestsScreen {
  show(): void;
  hide(): void;
}

type Part = 'day' | 'quest' | 'feats';

const PARTS: readonly [Part, string][] = [
  ['day', 'День'],
  ['quest', 'Новичок'],
  ['feats', 'Подвиги'],
];

/** Rewards waiting to be taken in each part: the marks on the tabs and the count on the tab bar. */
export function questsWaiting(city: CityState, balance: Balance, now: number): Record<Part, number> {
  const day = utcDay(now);
  const quest = currentQuest(city, balance);
  return {
    day: (canClaimLogin(city, day) ? 1 : 0) + openableChests(city, balance, day).length,
    quest: quest && isQuestDone(city, quest, balance) ? 1 : 0,
    feats: featsReady(city, balance),
  };
}

export function createQuestsScreen(options: QuestsScreenOptions): QuestsScreen {
  const { root, balance, api, store } = options;
  let visible = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let part: Part = 'day';
  let busy = false;
  /** The line that counts down to the next day: the only thing that changes every second. */
  let countdown: HTMLElement | null = null;
  let renderedDay = -1;

  root.textContent = '';
  root.classList.add('screen-column');
  const scroll = el('main', 'city-scroll');
  const title = el('div', 'city-title', t('Задания: награда за вход, задания дня, задания новичка и подвиги.'));
  const tabs = el('div', 'research-tabs quests-tabs');
  const tabButtons = new Map<Part, { button: HTMLButtonElement; mark: HTMLElement }>();
  for (const [id, label] of PARTS) {
    const button = el('button', 'research-tab', t(label));
    button.type = 'button';
    const mark = el('span', 'quests-tab-mark');
    mark.hidden = true;
    button.append(mark);
    button.addEventListener('click', () => {
      part = id;
      message.hidden = true;
      render();
    });
    tabButtons.set(id, { button, mark });
    tabs.append(button);
  }
  const message = el('div', 'city-title quests-message');
  message.hidden = true;
  const list = el('section', 'b-list');
  scroll.append(title, tabs, message, list);
  root.append(scroll);

  function rewardText(bag: ResourceBag, items?: ItemBag): string {
    const resources = RESOURCE_IDS.filter((id) => (bag[id] ?? 0) > 0)
      .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(bag[id] ?? 0)}`)
      .join(', ');
    return [resources, itemsText(balance, items)].filter(Boolean).join('; ');
  }

  function say(text: string): void {
    setText(message, text);
    message.hidden = false;
  }

  function run(action: () => Promise<CityResponse>): void {
    if (busy) return;
    busy = true;
    message.hidden = true;
    const before = store.view().city;
    store
      .run(action)
      .then(() => say(t`Получено: ${gainText(balance, before, store.view().city) || t('ничего')}.`))
      .catch(() => say(t('Не получилось. Попробуйте ещё раз.')))
      .finally(() => {
        busy = false;
        render();
      });
  }

  /** A card: the title on the left, a short state on the right. */
  function card(heading: string, level: string, extra = ''): HTMLElement {
    const box = el('article', `b-row${extra ? ` ${extra}` : ''}`);
    const head = el('div', 'b-head');
    head.append(el('h3', '', heading), el('span', 'b-level', level));
    box.append(head);
    return box;
  }

  function claimButton(label: string, action: () => Promise<CityResponse>): HTMLButtonElement {
    const button = el('button', 'b-button', label);
    button.type = 'button';
    button.disabled = busy;
    button.addEventListener('click', () => run(action));
    return button;
  }

  function bar(share: number): HTMLElement {
    const track = el('div', 'quests-bar');
    const fill = el('div', 'quests-bar-fill');
    fill.style.width = `${Math.max(0, Math.min(100, share * 100))}%`;
    track.append(fill);
    return track;
  }

  function renderDay(city: CityState, now: number): void {
    const day = utcDay(now);
    const days = balance.login.hoursByDay.length;
    const step = loginStep(city, balance);
    const ready = canClaimLogin(city, day);
    const login = card(t('Награда за вход'), t`День ${step + 1} из ${days}`);
    const reward = rewardText(productionReward(city, balance, balance.login.hoursByDay[step] ?? 0), balance.login.itemsByDay[step]);
    const vip = balance.vip.loginPointsByDay[step] ?? 0;
    login.append(el('p', 'b-effect', reward + (vip > 0 ? `, +${vip} VIP` : '')));
    const loginAction = el('div', 'b-action');
    if (ready) loginAction.append(claimButton(t('Забрать'), () => api.claimLogin()));
    else loginAction.append(el('span', 'b-note', t`Взято сегодня. Завтра — день ${step + 1} из ${days}.`));
    login.append(loginAction);
    list.append(login);

    const points = dailyPoints(city, balance, day);
    const max = balance.daily.chests[balance.daily.chests.length - 1]!.points;
    const daily = card(t('Задания дня'), t`Очки: ${points} из ${max}`);
    countdown = el('p', 'b-effect');
    daily.append(countdown, bar(points / max));
    tick();
    const openable = openableChests(city, balance, day);
    const opened = dailyOf(city, balance, day).chests ?? [];
    const chests = el('div', 'quests-chests');
    balance.daily.chests.forEach((chest, i) => {
      const button = el('button', 'quests-chest');
      button.type = 'button';
      button.append(icon('i-gift'), el('span', '', String(chest.points)));
      const isReady = openable.includes(i);
      button.classList.toggle('quests-chest-ready', isReady);
      button.classList.toggle('quests-chest-open', opened.includes(i));
      button.disabled = busy || !isReady;
      button.title = rewardText(productionReward(city, balance, chest.hours), chest.items);
      button.addEventListener('click', () => run(() => api.openChest(i)));
      chests.append(button);
    });
    daily.append(chests);
    const rows = el('ul', 'quests-rows');
    for (const progress of dailyTasks(city, balance, day)) {
      const row = el('li', `quests-row${progress.done ? ' quests-row-done' : ''}`);
      const mark = el('span', 'quests-row-mark');
      if (progress.done) mark.append(icon('i-quest'));
      row.append(
        mark,
        el('span', 'quests-row-name', progress.task.title),
        el('span', 'quests-row-count', progress.done ? `+${progress.task.points}` : `${progress.have}/${progress.task.need}`),
      );
      rows.append(row);
    }
    daily.append(rows);
    list.append(daily);
  }

  function renderQuest(city: CityState): void {
    const quest = currentQuest(city, balance);
    if (!quest) {
      list.append(el('div', 'locked-row', t('Все задания новичка выполнены.')));
      return;
    }
    const done = isQuestDone(city, quest, balance);
    const progress = questProgress(city, quest, balance);
    const number = balance.quests.indexOf(quest) + 1;
    const box = card(quest.title, done ? t('Выполнено') : `${formatCompact(progress.have)}/${formatCompact(progress.need)}`, done ? 'quests-ready' : '');
    box.append(el('p', 'b-effect', t`Награда: ${rewardText(quest.reward, quest.items)}.`));
    if (!done) box.append(bar(progress.have / progress.need));
    const action = el('div', 'b-action');
    if (done) action.append(claimButton(t('Забрать'), () => api.claimQuest()));
    else {
      const show = el('button', 'link-button', t('Показать'));
      show.type = 'button';
      show.addEventListener('click', options.onQuest);
      action.append(show);
    }
    action.append(el('span', 'b-note', t`Задание ${number} из ${balance.quests.length}`));
    box.append(action);
    list.append(box);
    const next = balance.quests.slice(number, number + 3);
    if (next.length > 0) {
      list.append(el('h4', 'locked-title', t('Дальше')));
      const rest = el('div', 'locked-list');
      for (const quest of next) rest.append(el('div', 'locked-row', quest.title));
      list.append(rest);
    }
  }

  function renderFeats(city: CityState): void {
    for (const feat of balance.feats) {
      const progress = featProgress(city, feat);
      const steps = feat.steps.length;
      if (!progress.step) {
        const box = card(feat.title, t('Пройдено'), 'quests-climbed');
        box.append(el('p', 'b-effect', t('Все ступени пройдены')));
        list.append(box);
        continue;
      }
      const box = card(feat.title, t`Ступень ${progress.taken + 1} из ${steps}`, progress.done ? 'quests-ready' : '');
      const have = Math.min(progress.have, progress.step.need);
      box.append(
        el('p', 'b-effect', t`${formatCompact(have)} из ${formatCompact(progress.step.need)} · награда: ${rewardText(productionReward(city, balance, progress.step.hours))}`),
      );
      if (progress.done) {
        const action = el('div', 'b-action');
        action.append(claimButton(t('Забрать'), () => api.claimFeat(feat.id)));
        box.append(action);
      } else box.append(bar(have / progress.step.need));
      list.append(box);
    }
  }

  function tick(): void {
    const now = api.now();
    // A new day brings new tasks: the whole screen is drawn again.
    if (visible && renderedDay !== -1 && utcDay(now) !== renderedDay) return render();
    if (countdown) setText(countdown, t`Новые задания через ${formatDuration((utcDay(now) + 1) * DAY_MS - now)}.`);
  }

  function render(): void {
    if (!visible) return;
    const now = api.now();
    renderedDay = utcDay(now);
    countdown = null;
    const city = advance(store.view().city, balance, now);
    const waiting = questsWaiting(city, balance, now);
    for (const [id, { button, mark }] of tabButtons) {
      button.classList.toggle('research-tab-on', id === part);
      mark.hidden = waiting[id] === 0;
    }
    list.textContent = '';
    if (part === 'day') renderDay(city, now);
    else if (part === 'quest') renderQuest(city);
    else renderFeats(city);
  }

  store.subscribe(() => render());

  return {
    show() {
      visible = true;
      root.hidden = false;
      // The part with something to take opens first.
      const city = advance(store.view().city, balance, api.now());
      const waiting = questsWaiting(city, balance, api.now());
      if (waiting[part] === 0) part = PARTS.find(([id]) => waiting[id] > 0)?.[0] ?? part;
      message.hidden = true;
      render();
      if (!timer) timer = setInterval(tick, 1000);
    },
    hide() {
      visible = false;
      root.hidden = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
