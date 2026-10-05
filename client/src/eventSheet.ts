import { RESOURCE_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ResourceBag } from '../../shared/src/balance/types.ts';
import { advance } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { productionReward } from '../../shared/src/daily.ts';
import { eventPoints, lastEvent, nextEvent, takeableGoals } from '../../shared/src/events.ts';
import type { EventTime } from '../../shared/src/events.ts';
import { formatAmount, formatCompact, formatDuration, formatHud } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import type { EventResponse } from '../../shared/src/protocol.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { GameStore } from './store.ts';

/**
 * The sheet of the event: what counts, how long it lasts, the player's goals and the table of the
 * best. The rules are the server's (shared/src/events.ts); the table comes from the server.
 */

export interface EventSheet {
  sheet: HTMLElement;
  toggle(): void;
  close(): void;
  /** Redraws the open sheet. */
  tick(now: number): void;
  /** What the queue card shows: the event going on, or the one that ended with goals to take; null for none. */
  card(now: number): { name: string; time: string; ready: boolean } | null;
}

export interface EventOptions {
  balance: Balance;
  api: Api;
  store: GameStore;
  /** The sheet is about to open: other sheets close. */
  onOpen: () => void;
}

export function createEventSheet(options: EventOptions): EventSheet {
  const { balance, api, store } = options;
  const sheet = el('div', 'hud-plate hud-sheet event');
  sheet.hidden = true;
  const title = el('b', 'hud-week-title');
  const about = el('p', 'hud-sheet-text');
  const time = el('p', 'hud-sheet-text event-time');
  const mine = el('p', 'hud-sheet-text rank-mine');
  const goalsTitle = el('h3', 'shop-title', t('Цели'));
  const goals = el('div', 'tasks-chests');
  const goalButtons: HTMLButtonElement[] = [];
  const placesTitle = el('h3', 'shop-title', t('Лучшие'));
  const places = el('p', 'hud-sheet-text rank-note');
  const list = el('ol', 'rank-list');
  const message = el('p', 'hud-sheet-text shop-message');
  message.hidden = true;
  sheet.append(title, about, time, mine, goalsTitle, goals, placesTitle, places, list, message);

  let table: EventResponse | null = null;
  let loading = false;
  let busy = false;
  let shownId: number | null = null;

  function city(now: number): CityState {
    return advance(store.view().city, balance, now);
  }

  function rewardText(bag: ResourceBag): string {
    return RESOURCE_IDS.filter((id) => (bag[id] ?? 0) > 0)
      .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(bag[id] ?? 0)}`)
      .join(', ');
  }

  function goalButtonsFor(event: EventTime): void {
    if (shownId === event.id) return;
    shownId = event.id;
    goals.textContent = '';
    goalButtons.length = 0;
    event.def.goals.forEach((goal, i) => {
      const button = el('button', 'tasks-chest');
      button.type = 'button';
      button.append(icon('i-gift'), el('span', 'hud-num', formatHud(goal.points)));
      button.addEventListener('click', () => take(i));
      goals.append(button);
      goalButtons.push(button);
    });
  }

  function take(index: number): void {
    if (busy) return;
    busy = true;
    message.hidden = true;
    const before = store.view().city.resources;
    store
      .run(() => api.takeEventGoal(index))
      .then(() => {
        const after = store.view().city.resources;
        const got: ResourceBag = {};
        for (const id of RESOURCE_IDS) if (after[id] - before[id] >= 1) got[id] = Math.floor(after[id] - before[id]);
        say(t`Получено: ${rewardText(got) || t('ничего')}.`);
      })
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

  function load(): void {
    if (loading) return;
    loading = true;
    api
      .eventTable()
      .then((answer) => {
        table = answer;
      })
      .catch(() => {
        // The table stays as it was; opening the sheet again tries again.
      })
      .finally(() => {
        loading = false;
        tick(api.now());
      });
  }

  function placesText(): string {
    let from = 1;
    const parts = balance.events.places.map((row) => {
      const range = row.upTo === from ? String(from) : `${from}–${row.upTo}`;
      from = row.upTo + 1;
      return t`${range}: ${formatCompact(row.hours)} ч`;
    });
    return t`Награда за место — часы добычи вашего замка. ${parts.join(', ')}.`;
  }

  function tick(now: number): void {
    if (sheet.hidden) return;
    const event = lastEvent(balance, now);
    const live = now < event.endsAt;
    const here = city(now);
    setText(title, event.def.name);
    setText(about, event.def.description);
    const next = nextEvent(balance, now);
    setText(
      time,
      live
        ? t`До конца: ${formatDuration(event.endsAt - now)}.`
        : t`Окончено. Следующее — «${next.def.name}» через ${formatDuration(next.startsAt - now)}.`,
    );
    const points = eventPoints(here, balance, event.id);
    const me = table && table.id === event.id ? table.me : null;
    setText(mine, me ? t`Ваши очки: ${formatAmount(points)} · место ${me.place}` : t`Ваши очки: ${formatAmount(points)}`);

    goalButtonsFor(event);
    const ready = takeableGoals(here, balance, now);
    const taken = here.event?.id === event.id ? (here.event.goals ?? []) : [];
    goalButtons.forEach((button, i) => {
      const goal = event.def.goals[i]!;
      button.classList.toggle('tasks-chest-ready', ready.includes(i));
      button.classList.toggle('tasks-chest-open', taken.includes(i));
      button.disabled = busy || !ready.includes(i);
      button.title = rewardText(productionReward(here, balance, goal.hours));
    });

    setText(places, placesText());
    list.textContent = '';
    if (!table || table.id !== event.id) {
      list.append(el('li', 'rank-empty', loading ? t('Загрузка…') : t('Пока никого.')));
      return;
    }
    for (const row of table.top) {
      const item = el('li', me?.place === row.place ? 'rank-row rank-own' : 'rank-row');
      const text = el('span', 'rank-text');
      text.append(el('span', 'rank-name', `${row.tag ? `[${row.tag}] ` : ''}${row.name}`));
      item.append(el('b', 'rank-place hud-num', String(row.place)), text, el('span', 'rank-power hud-num', formatHud(row.points)));
      list.append(item);
    }
    if (table.top.length === 0) list.append(el('li', 'rank-empty', t('Пока никого.')));
  }

  return {
    sheet,
    toggle() {
      if (sheet.hidden) {
        options.onOpen();
        sheet.hidden = false;
        message.hidden = true;
        load();
        tick(api.now());
      } else {
        sheet.hidden = true;
      }
    },
    close() {
      sheet.hidden = true;
    },
    tick,
    card(now) {
      const event = lastEvent(balance, now);
      const ready = takeableGoals(city(now), balance, now).length > 0;
      if (now < event.endsAt) return { name: event.def.name, time: t`ещё ${formatDuration(event.endsAt - now)}`, ready };
      return ready ? { name: event.def.name, time: t('награда ждёт'), ready } : null;
    },
  };
}
