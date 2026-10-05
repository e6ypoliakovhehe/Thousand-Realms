import { RESOURCE_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ItemBag, ResourceBag } from '../../shared/src/balance/types.ts';
import { advance } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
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
} from '../../shared/src/daily.ts';
import { formatCompact, formatDuration } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import { currentQuest, isQuestDone, questProgress } from '../../shared/src/quests.ts';
import { featProgress, featsReady } from '../../shared/src/feats.ts';
import type { CityResponse } from '../../shared/src/protocol.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';
import { gainText, itemsText } from './itemText.ts';
import type { GameStore } from './store.ts';

/**
 * The tasks sheet the quests cell of the tab bar opens: the reward for coming today, the day's
 * tasks with their chests, the newcomer's quest and the feats. It counts what may be taken now, for the
 * mark on the cell. The rules are the server's (shared/src/daily.ts); the sheet shows them.
 */

export interface TasksSheet {
  sheet: HTMLElement;
  toggle(): void;
  close(): void;
  /** Redraws, and says how many rewards wait to be taken. */
  tick(now: number): number;
}

export interface TasksOptions {
  balance: Balance;
  api: Api;
  store: GameStore;
  /** The sheet is about to open: other sheets close. */
  onOpen: () => void;
  /** Shows the newcomer's quest card in the city. */
  onQuest: () => void;
}

/** The VIP points of the login reward: ", +10 VIP". */
function vipText(points: number): string {
  return points > 0 ? `, +${points} VIP` : '';
}

export function createTasks(options: TasksOptions): TasksSheet {
  const { balance, api, store } = options;
  const sheet = el('div', 'hud-plate hud-sheet tasks');
  sheet.hidden = true;

  const loginTitle = el('h3', 'shop-title', t('Награда за вход'));
  const loginRow = el('div', 'tasks-login');
  const loginText = el('span', 'tasks-login-text');
  const loginButton = el('button', 'tasks-claim', t('Забрать'));
  loginButton.type = 'button';
  loginRow.append(icon('i-gift'), loginText, loginButton);

  const dayTitle = el('h3', 'shop-title', t('Задания дня'));
  const pointsLine = el('p', 'hud-sheet-text tasks-points');
  const bar = el('div', 'tasks-bar');
  const barFill = el('div', 'tasks-bar-fill');
  bar.append(barFill);
  const chests = el('div', 'tasks-chests');
  const chestButtons = balance.daily.chests.map((chest, i) => {
    const button = el('button', 'tasks-chest');
    button.type = 'button';
    button.append(icon('i-gift'), el('span', 'hud-num', String(chest.points)));
    button.addEventListener('click', () => run(() => api.openChest(i)));
    chests.append(button);
    return button;
  });
  const list = el('ul', 'tasks-list');
  const rows = balance.daily.tasks.map((task) => {
    const item = el('li', 'tasks-row');
    const mark = el('span', 'tasks-mark');
    const name = el('span', 'tasks-name', task.title);
    const count = el('span', 'tasks-count hud-num');
    item.append(mark, name, count);
    list.append(item);
    return { item, mark, count };
  });

  const questTitle = el('h3', 'shop-title', t('Задание новичка'));
  const questRow = el('button', 'tasks-quest');
  questRow.type = 'button';
  const questName = el('span', 'tasks-name');
  const questCount = el('span', 'tasks-count');
  questRow.append(questName, questCount);
  questRow.addEventListener('click', () => {
    sheet.hidden = true;
    options.onQuest();
  });

  const featTitle = el('h3', 'shop-title', t('Подвиги'));
  const featList = el('ul', 'tasks-list');
  const featRows = balance.feats.map((feat) => {
    const item = el('li', 'tasks-row');
    const mark = el('span', 'tasks-mark');
    const name = el('span', 'tasks-name', feat.title);
    const count = el('span', 'tasks-count hud-num');
    const claim = el('button', 'tasks-claim tasks-feat-claim', t('Забрать'));
    claim.type = 'button';
    claim.addEventListener('click', () => run(() => api.claimFeat(feat.id)));
    item.append(mark, name, count, claim);
    featList.append(item);
    return { feat, item, mark, count, claim };
  });

  const message = el('p', 'hud-sheet-text shop-message');
  message.hidden = true;
  sheet.append(loginTitle, loginRow, dayTitle, pointsLine, bar, chests, list, questTitle, questRow, featTitle, featList, message);

  let busy = false;
  loginButton.addEventListener('click', () => run(() => api.claimLogin()));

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
        tick(api.now());
      });
  }

  function say(text: string): void {
    setText(message, text);
    message.hidden = false;
  }

  function rewardText(bag: ResourceBag, items?: ItemBag): string {
    const resources = RESOURCE_IDS.filter((id) => (bag[id] ?? 0) > 0)
      .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(bag[id] ?? 0)}`)
      .join(', ');
    return [resources, itemsText(balance, items)].filter(Boolean).join('; ');
  }

  function tick(now: number): number {
    const city: CityState = advance(store.view().city, balance, now);
    const day = utcDay(now);
    let waiting = 0;

    const loginReady = canClaimLogin(city, day);
    const step = loginStep(city, balance);
    const hours = balance.login.hoursByDay[step] ?? 0;
    if (loginReady) waiting++;

    const openable = openableChests(city, balance, day);
    waiting += openable.length;

    const quest = currentQuest(city, balance);
    if (quest && isQuestDone(city, quest, balance)) waiting++;
    waiting += featsReady(city, balance);
    if (sheet.hidden) return waiting;

    const days = balance.login.hoursByDay.length;
    setText(
      loginText,
      loginReady
        ? t`День ${step + 1} из ${days}: ${rewardText(productionReward(city, balance, hours), balance.login.itemsByDay[step])}` + vipText(balance.vip.loginPointsByDay[step] ?? 0)
        : t`Взято сегодня. Завтра — день ${step + 1} из ${days}.`,
    );
    loginButton.hidden = !loginReady;
    loginButton.disabled = busy;

    const points = dailyPoints(city, balance, day);
    const max = balance.daily.chests[balance.daily.chests.length - 1]!.points;
    setText(pointsLine, t`Очки: ${points} из ${max}. Новые задания через ${formatDuration((day + 1) * DAY_MS - now)}.`);
    barFill.style.width = `${Math.min(100, (points / max) * 100)}%`;
    const opened = dailyOf(city, balance, day).chests ?? [];
    chestButtons.forEach((button, i) => {
      const ready = openable.includes(i);
      button.classList.toggle('tasks-chest-ready', ready);
      button.classList.toggle('tasks-chest-open', opened.includes(i));
      button.disabled = busy || !ready;
      button.title = rewardText(productionReward(city, balance, balance.daily.chests[i]!.hours), balance.daily.chests[i]!.items);
    });
    dailyTasks(city, balance, day).forEach((progress, i) => {
      const row = rows[i]!;
      row.item.classList.toggle('tasks-done', progress.done);
      row.mark.textContent = '';
      if (progress.done) row.mark.append(icon('i-quest'));
      setText(row.count, progress.done ? `+${progress.task.points}` : `${progress.have}/${progress.task.need}`);
    });

    questTitle.hidden = !quest;
    questRow.hidden = !quest;
    if (quest) {
      setText(questName, quest.title);
      const progress = questProgress(city, quest, balance);
      setText(questCount, isQuestDone(city, quest, balance) ? t('Выполнено') : `${progress.have}/${progress.need}`);
      questRow.classList.toggle('tasks-done', isQuestDone(city, quest, balance));
    }

    for (const row of featRows) {
      const progress = featProgress(city, row.feat);
      const steps = row.feat.steps.length;
      row.item.classList.toggle('tasks-done', !progress.step);
      row.mark.textContent = '';
      if (!progress.step) row.mark.append(icon('i-quest'));
      row.claim.hidden = !progress.done;
      row.claim.disabled = busy;
      row.count.hidden = progress.done;
      setText(
        row.count,
        progress.step ? `${formatCompact(Math.min(progress.have, progress.step.need))}/${formatCompact(progress.step.need)}` : t('Пройдено'),
      );
      row.item.title = progress.step
        ? t`Ступень ${progress.taken + 1} из ${steps}: ${rewardText(productionReward(city, balance, progress.step.hours))}`
        : t('Все ступени пройдены');
    }
    return waiting;
  }

  return {
    sheet,
    toggle() {
      if (sheet.hidden) options.onOpen();
      sheet.hidden = !sheet.hidden;
      message.hidden = true;
      tick(api.now());
    },
    close() {
      sheet.hidden = true;
    },
    tick,
  };
}
