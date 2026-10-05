import type { Balance } from '../../../shared/src/balance/types.ts';
import { formatDuration } from '../../../shared/src/format.ts';
import type { StoredReport } from '../../../shared/src/protocol.ts';
import type { Api } from '../api.ts';
import { el, setText } from '../dom.ts';
import { describeReport, groupOf } from '../reportText.ts';
import type { ReportGroup } from '../reportText.ts';
import type { GameStore } from '../store.ts';
import { t } from '../../../shared/src/i18n.ts';

/**
 * The mail: reports of battles and scouting, the game's own letters (plague, event places) and
 * the owner's announcement. Letters the player has not opened yet carry a mark here and a count
 * on the tab; what was read is remembered on this device.
 */

export interface MailScreenOptions {
  root: HTMLElement;
  balance: Balance;
  api: Api;
  store: GameStore;
  /** The count of unread letters may have changed. */
  onUnread: () => void;
}

export interface MailScreen {
  show(): void;
  hide(): void;
  /** Unread letters: a count once the list is loaded, `true` when only "something new" is known. */
  unread(): number | boolean;
}

type Filter = 'all' | ReportGroup;

const FILTERS: readonly [Filter, string][] = [
  ['all', 'Все'],
  ['battle', 'Бои'],
  ['scout', 'Разведка'],
  ['system', 'Система'],
];

const EMPTY_TEXT: Record<Filter, string> = {
  all: 'Писем пока нет. Сюда придут отчёты о боях и разведке.',
  battle: 'Боёв ещё не было. Отправьте войско на лагерь чудовищ с карты.',
  scout: 'Отчётов разведки нет. Разведчика отправляют на замок с карты.',
  system: 'Писем от игры пока нет.',
};

const RETRY_MS = 5000;
const SEEN_KEY = 'thegame.mailSeen';

interface Seen {
  /** The newest report the player has seen. */
  report: number;
  /** The announcement the player has seen. */
  notice: number;
}

function loadSeen(lastReportId: number): Seen {
  try {
    const saved = JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null') as { report?: unknown; notice?: unknown } | null;
    if (saved && typeof saved.report === 'number' && typeof saved.notice === 'number') return { report: saved.report, notice: saved.notice };
  } catch {
    // No storage, or something else in it: start from what the server has now.
  }
  // The first time on this device: old reports are not news, a running announcement is.
  const seen = { report: lastReportId, notice: 0 };
  saveSeen(seen);
  return seen;
}

function saveSeen(seen: Seen): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // The mark then lives until the page is closed.
  }
}

export function createMailScreen(options: MailScreenOptions): MailScreen {
  const { root, balance, api, store } = options;
  let visible = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let filter: Filter = 'all';
  let reports: StoredReport[] = [];
  let loadedReportId = -1;
  let loading = false;
  let failedAt = -Infinity;
  let seen = loadSeen(store.view().lastReportId);
  /** Reports newer than this are marked as new while the mail stays open. */
  let newFrom = seen.report;
  let noticeNew = false;

  root.textContent = '';
  root.classList.add('screen-column');
  const scroll = el('main', 'city-scroll');
  const title = el('div', 'city-title', t('Почта: отчёты о боях и разведке, письма игры и объявления.'));
  const tabs = el('div', 'research-tabs mail-tabs');
  const tabButtons = new Map<Filter, HTMLButtonElement>();
  for (const [id, label] of FILTERS) {
    const button = el('button', 'research-tab', t(label));
    button.type = 'button';
    button.addEventListener('click', () => {
      filter = id;
      render();
    });
    tabButtons.set(id, button);
    tabs.append(button);
  }
  const list = el('section', 'b-list');
  scroll.append(title, tabs, list);
  root.append(scroll);

  /** While the mail is open, everything in it counts as read. */
  function markRead(): void {
    if (!visible) return;
    const newest = Math.max(seen.report, loadedReportId, ...reports.map((r) => r.id));
    const notice = store.view().announcement?.id ?? seen.notice;
    if (newest === seen.report && notice === seen.notice) return;
    seen = { report: newest, notice: Math.max(seen.notice, notice) };
    saveSeen(seen);
    options.onUnread();
  }

  async function load(): Promise<void> {
    // After a failure the next try waits: the screen ticks every second.
    if (loading || performance.now() - failedAt < RETRY_MS) return;
    loading = true;
    const upTo = store.view().lastReportId;
    try {
      reports = await api.reports();
      loadedReportId = upTo;
      markRead();
      render();
      options.onUnread();
    } catch {
      failedAt = performance.now();
    } finally {
      loading = false;
    }
  }

  /** The list is fetched when it is shown, and in the background when a new report is unread. */
  function maybeLoad(): void {
    const last = store.view().lastReportId;
    if (last !== loadedReportId && (visible || last > seen.report)) void load();
  }

  function ageText(at: number): string {
    return t`${formatDuration(Math.max(0, store.now() - at))} назад`;
  }

  function render(): void {
    if (!visible) return;
    for (const [id, button] of tabButtons) button.classList.toggle('research-tab-on', id === filter);
    list.textContent = '';
    const announcement = store.view().announcement ?? null;
    if (announcement && (filter === 'all' || filter === 'system')) {
      const card = el('article', `b-row report report-plain${noticeNew ? ' report-new' : ''}`);
      const head = el('div', 'b-head');
      head.append(el('h3', '', t('Объявление')));
      card.append(head, el('p', 'b-effect', announcement.text));
      list.append(card);
    }
    const shown = reports.filter((stored) => filter === 'all' || groupOf(stored.report) === filter);
    if (shown.length === 0 && !(announcement && (filter === 'all' || filter === 'system'))) {
      list.append(el('div', 'locked-row', t(EMPTY_TEXT[filter])));
      return;
    }
    for (const { id, at, report } of shown) {
      const text = describeReport(balance, report);
      const card = el('article', `b-row report report-${text.tone}${id > newFrom ? ' report-new' : ''}`);
      const head = el('div', 'b-head');
      const age = el('span', 'b-level report-age', ageText(at));
      age.dataset.at = String(at);
      head.append(el('h3', '', text.title), age);
      card.append(head);
      for (const line of text.lines) card.append(el('p', 'b-effect', line));
      list.append(card);
    }
  }

  function tick(): void {
    for (const age of list.querySelectorAll<HTMLElement>('.report-age')) setText(age, ageText(Number(age.dataset.at)));
    maybeLoad();
    store.poll();
  }

  store.subscribe(() => {
    maybeLoad();
    if (visible) {
      markRead();
      render();
    }
    options.onUnread();
  });
  maybeLoad();

  return {
    show() {
      newFrom = seen.report;
      const announcement = store.view().announcement;
      noticeNew = announcement ? announcement.id > seen.notice : false;
      visible = true;
      root.hidden = false;
      render();
      markRead();
      void store.refresh();
      maybeLoad();
      if (!timer) timer = setInterval(tick, 1000);
    },
    hide() {
      visible = false;
      root.hidden = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    unread() {
      const announcement = store.view().announcement;
      const notice = announcement && announcement.id > seen.notice ? 1 : 0;
      if (loadedReportId !== store.view().lastReportId && store.view().lastReportId > seen.report) {
        // Something new came and the list is not here yet.
        return notice > 0 ? notice : true;
      }
      return reports.filter((r) => r.id > seen.report).length + notice;
    },
  };
}
