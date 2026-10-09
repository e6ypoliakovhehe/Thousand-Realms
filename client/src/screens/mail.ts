import { RESOURCE_IDS, TROOP_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ResourceId } from '../../../shared/src/balance/types.ts';
import { counted, formatAmount, formatDuration } from '../../../shared/src/format.ts';
import type { GiftBag } from '../../../shared/src/gifts.ts';
import type { GiftLetter, StoredReport } from '../../../shared/src/protocol.ts';
import { ApiError } from '../api.ts';
import { itemIcon, itemName } from '../itemText.ts';
import type { Api } from '../api.ts';
import { el, setText } from '../dom.ts';
import { icon } from '../icons.ts';
import type { IconId } from '../icons.ts';
import { describeReport, groupOf } from '../reportText.ts';
import type { ReportGroup } from '../reportText.ts';
import type { GameStore } from '../store.ts';
import { t } from '../../../shared/src/i18n.ts';

/**
 * The mail: reports of battles and scouting, the game's own letters (plague, event places), letters
 * with gifts (Р-144) and the owner's announcement. The list shows the subjects; a tap opens the letter with its text
 * (Р-122). A letter not yet opened carries a dot here and counts on the tab; what was read is
 * remembered on this device. A letter with a gift counts as unread until its gift is taken (or its
 * time is over): that the server knows.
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
  ['gather', 'Ресурсы'],
  ['system', 'Система'],
];

const EMPTY_TEXT: Record<Filter, string> = {
  all: 'Писем пока нет. Сюда придут отчёты о боях и разведке.',
  battle: 'Боёв ещё не было. Отправьте войско на лагерь чудовищ с карты.',
  scout: 'Отчётов разведки нет. Разведчика отправляют с карты: на замок или в туман.',
  gather: 'Отчётов о сборе нет. Они приходят, когда обоз или войско привозят ресурсы с точки на карте.',
  system: 'Писем от игры пока нет.',
};

const GROUP_ICONS: Record<ReportGroup, IconId> = { battle: 'i-troops', scout: 'i-eye', gather: 'i-cart', system: 'i-bell' };

const RESOURCE_ICONS: Record<ResourceId, IconId> = { food: 'i-food', wood: 'i-wood', stone: 'i-stone', gold: 'i-gold' };

const CLAIM_ERRORS: Record<string, string> = {
  claimed: 'Подарок уже получен.',
  expired: 'Срок письма вышел: подарок забрать нельзя.',
  no_gift: 'Такого письма нет.',
};

const LETTERS = ['письмо', 'письма', 'писем'] as const;
const RETRY_MS = 5000;
const SEEN_KEY = 'thegame.mailSeen';

interface Seen {
  /** Every report up to this one is read. */
  report: number;
  /** Newer reports the player has opened. */
  read: number[];
  /** The announcement the player has read. */
  notice: number;
}

function loadSeen(lastReportId: number): Seen {
  try {
    const saved = JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null') as { report?: unknown; notice?: unknown; read?: unknown } | null;
    if (saved && typeof saved.report === 'number' && typeof saved.notice === 'number') {
      const read = Array.isArray(saved.read) ? saved.read.filter((id): id is number => typeof id === 'number') : [];
      return { report: saved.report, notice: saved.notice, read };
    }
  } catch {
    // No storage, or something else in it: start from what the server has now.
  }
  // The first time on this device: old reports are not news, a running announcement is.
  const seen = { report: lastReportId, notice: 0, read: [] };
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
  /** Older letters wait on the server for «Показать ещё». */
  let more = false;
  let loadingMore = false;
  let deleting = false;
  /** A delete asks twice: the button that was tapped once waits for the second tap. */
  let confirming: 'letter' | 'read' | null = null;
  let loadedReportId = -1;
  let loading = false;
  let failedAt = -Infinity;
  let seen = loadSeen(store.view().lastReportId);
  /** The open letter: a report's id, or 'notice' for the announcement; null shows the list. */
  let opened: number | 'notice' | null = null;
  /** Letters with gifts, and the newest of them the list was loaded with. */
  let letters: GiftLetter[] = [];
  let loadedGiftId = -1;
  let loadingGifts = false;
  let giftsFailedAt = -Infinity;
  /** The open letter with a gift; it takes the place of `opened`. */
  let openedGift: number | null = null;
  let claiming = false;
  /** What the last «Забрать» brought, or why it did not: shown in the open letter. */
  let claimNote: { id: number; text: string } | null = null;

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
      confirming = null;
      render();
    });
    tabButtons.set(id, button);
    tabs.append(button);
  }
  const readAll = el('button', 'link-button mail-read-all', t('Прочитать все'));
  readAll.type = 'button';
  readAll.addEventListener('click', () => {
    const notice = store.view().announcement?.id ?? seen.notice;
    seen = { report: Math.max(seen.report, loadedReportId, ...reports.map((r) => r.id)), notice: Math.max(seen.notice, notice), read: [] };
    saveSeen(seen);
    render();
    options.onUnread();
  });
  const deleteRead = el('button', 'link-button mail-read-all', t('Удалить прочитанные'));
  deleteRead.type = 'button';
  deleteRead.addEventListener('click', () => {
    const ids = shownReports().filter((r) => !isUnread(r.id)).map((r) => r.id);
    if (confirming !== 'read') {
      confirming = 'read';
      render();
      return;
    }
    void remove(ids);
  });
  const actions = el('div', 'mail-actions');
  actions.append(deleteRead, readAll);
  const list = el('section', 'b-list mail-list');
  const showMore = el('button', 'link-button mail-more', t('Показать ещё'));
  showMore.type = 'button';
  showMore.addEventListener('click', () => void loadMore());
  // The open letter takes the place of the list; «Назад» brings the list back.
  const letter = el('article', 'b-row report mail-letter');
  letter.hidden = true;
  scroll.append(title, tabs, actions, list, showMore, letter);
  root.append(scroll);

  const isUnread = (id: number): boolean => id > seen.report && !seen.read.includes(id);
  /** The gift can still be taken. */
  const isWaiting = (letter: GiftLetter): boolean => letter.claimedAt === null && (letter.expiresAt === null || letter.expiresAt > store.now());
  const lastGiftId = (): number => store.view().gifts?.last ?? 0;
  const noticeUnread = (): boolean => {
    const announcement = store.view().announcement;
    return announcement ? announcement.id > seen.notice : false;
  };

  /** The letter was opened: it is read from now on. */
  function markRead(which: number | 'notice'): void {
    if (which === 'notice') {
      const id = store.view().announcement?.id;
      if (id === undefined || id <= seen.notice) return;
      seen = { ...seen, notice: id };
    } else {
      if (!isUnread(which)) return;
      seen = { ...seen, read: [...seen.read, which] };
    }
    compact();
    saveSeen(seen);
    options.onUnread();
  }

  /** Read reports in a row move into `report`; ids the server no longer lists are dropped. */
  function compact(): void {
    if (loadedReportId < 0) return;
    let report = seen.report;
    const ids = reports.map((r) => r.id).filter((id) => id > report).sort((a, b) => a - b);
    for (const id of ids) {
      if (!seen.read.includes(id)) break;
      report = id;
    }
    // Every report the server lists is read: the newest it knows of is read too.
    if (ids.every((id) => id <= report)) report = Math.max(report, loadedReportId);
    seen = { ...seen, report, read: seen.read.filter((id) => id > report && ids.includes(id)) };
  }

  async function load(): Promise<void> {
    // After a failure the next try waits: the screen ticks every second.
    if (loading || performance.now() - failedAt < RETRY_MS) return;
    loading = true;
    const upTo = store.view().lastReportId;
    try {
      const page = await api.reports();
      // Letters loaded with «Показать ещё» stay below the fresh first page.
      const oldest = page.reports.at(-1)?.id;
      const tail = page.more && oldest !== undefined ? reports.filter((r) => r.id < oldest) : [];
      reports = [...page.reports, ...tail];
      if (tail.length === 0) more = page.more;
      loadedReportId = upTo;
      render();
      options.onUnread();
    } catch {
      failedAt = performance.now();
    } finally {
      loading = false;
    }
  }

  /** The next page of older letters. */
  async function loadMore(): Promise<void> {
    const oldest = reports.at(-1)?.id;
    if (loadingMore || oldest === undefined) return;
    loadingMore = true;
    render();
    try {
      const page = await api.reports(oldest);
      reports = [...reports, ...page.reports.filter((r) => r.id < oldest)];
      more = page.more;
    } catch {
      // The button stays: another tap tries again.
    } finally {
      loadingMore = false;
      render();
    }
  }

  /** Deletes letters for good: the server keeps every letter until the player deletes it. */
  async function remove(ids: number[]): Promise<void> {
    confirming = null;
    if (deleting || ids.length === 0) return render();
    deleting = true;
    render();
    try {
      await api.deleteReports(ids);
      const gone = new Set(ids);
      reports = reports.filter((r) => !gone.has(r.id));
      if (typeof opened === 'number' && gone.has(opened)) opened = null;
      seen = { ...seen, read: seen.read.filter((id) => !gone.has(id)) };
      saveSeen(seen);
    } catch {
      // Nothing went: the letters stay where they were.
    } finally {
      deleting = false;
      render();
      options.onUnread();
    }
  }

  const shownReports = (): StoredReport[] => reports.filter((stored) => filter === 'all' || groupOf(stored.report) === filter);

  async function loadGifts(): Promise<void> {
    if (loadingGifts || performance.now() - giftsFailedAt < RETRY_MS) return;
    loadingGifts = true;
    const upTo = lastGiftId();
    try {
      letters = await api.gifts();
      loadedGiftId = upTo;
      render();
    } catch {
      giftsFailedAt = performance.now();
    } finally {
      loadingGifts = false;
    }
  }

  /** The list is fetched when it is shown, and in the background when a new report is unread. */
  function maybeLoad(): void {
    const last = store.view().lastReportId;
    if (last !== loadedReportId && (visible || last > seen.report)) void load();
    // Letters with gifts are counted by the server; their list is wanted only on the screen.
    if (visible && lastGiftId() !== loadedGiftId) void loadGifts();
  }

  function ageText(at: number): string {
    return t`${formatDuration(Math.max(0, store.now() - at))} назад`;
  }

  function render(): void {
    if (!visible) return;
    const announcement = store.view().announcement ?? null;
    if (opened === 'notice' && !announcement) opened = null;
    const report = typeof opened === 'number' ? reports.find((r) => r.id === opened) : undefined;
    if (typeof opened === 'number' && !report) opened = null;
    const gift = openedGift === null ? undefined : letters.find((l) => l.id === openedGift);
    if (!gift) openedGift = null;
    const reading = opened !== null || gift !== undefined;
    for (const part of [title, tabs, actions, list]) part.hidden = reading;
    showMore.hidden = reading || !more || reports.length === 0;
    showMore.disabled = loadingMore;
    letter.hidden = !reading;
    if (gift) return renderGift(gift);
    if (reading) return renderLetter(report ?? null);

    for (const [id, button] of tabButtons) button.classList.toggle('research-tab-on', id === filter);
    list.textContent = '';
    const withNotice = announcement !== null && (filter === 'all' || filter === 'system');
    if (withNotice) list.append(row('i-info', t('Объявление'), 'plain', null, noticeUnread(), () => openLetter('notice')));
    const shown = shownReports();
    readAll.hidden = !(noticeUnread() || reports.some((r) => isUnread(r.id)));
    const readCount = shown.filter((r) => !isUnread(r.id)).length;
    deleteRead.hidden = readCount === 0;
    deleteRead.disabled = deleting;
    deleteRead.classList.toggle('mail-confirm', confirming === 'read');
    setText(deleteRead, confirming === 'read' ? t`Удалить ${counted(readCount, LETTERS)}?` : t('Удалить прочитанные'));
    // Gifts still to take stand on top; the others take their place by time among the reports.
    const gifts = filter === 'all' || filter === 'system' ? letters : [];
    const waiting = gifts.filter(isWaiting);
    const rest = gifts.filter((l) => !isWaiting(l));
    if (shown.length === 0 && !withNotice && gifts.length === 0) {
      list.append(el('div', 'locked-row', t(EMPTY_TEXT[filter])));
      return;
    }
    for (const gift of waiting) list.append(giftRow(gift));
    let next = 0;
    for (const { id, at, report: body } of shown) {
      while (next < rest.length && rest[next]!.at >= at) list.append(giftRow(rest[next++]!));
      const text = describeReport(balance, body);
      const icon = body.kind === 'gather' ? RESOURCE_ICONS[body.resource] : GROUP_ICONS[groupOf(body)];
      list.append(row(icon, text.title, text.tone, at, isUnread(id), () => openLetter(id)));
    }
    while (next < rest.length) list.append(giftRow(rest[next++]!));
  }

  /** A letter with a gift in the list: bright while the gift waits to be taken. */
  function giftRow(gift: GiftLetter): HTMLElement {
    return row('i-gift', gift.title, isWaiting(gift) ? 'good' : 'plain', gift.at, isWaiting(gift), () => {
      openedGift = gift.id;
      claimNote = null;
    });
  }

  /** One line per thing the gift holds: an icon, its name and how many. */
  function giftItems(gift: GiftBag): HTMLElement {
    const box = el('div', 'gift-items');
    const line = (iconId: IconId, name: string, count: number, tone = ''): void => {
      const item = el('div', 'gift-item');
      const square = el('span', `gift-item-icon${tone ? ` ${tone}` : ''}`);
      square.append(icon(iconId));
      item.append(square, el('span', 'gift-item-name', name), el('span', 'gift-item-count', `×${formatAmount(count)}`));
      box.append(item);
    };
    for (const id of RESOURCE_IDS) {
      const count = gift.resources?.[id] ?? 0;
      if (count > 0) line(RESOURCE_ICONS[id], balance.resources[id].name, count, `res-${id}`);
    }
    if (gift.crystals) line('i-gem', t('Кристаллы'), gift.crystals, 'gift-gem');
    for (const id of TROOP_IDS) {
      const count = gift.troops?.[id] ?? 0;
      if (count > 0) line('i-troops', balance.troops[id].name, count);
    }
    for (const [id, count] of Object.entries(gift.items ?? {})) {
      const def = balance.items[id];
      if (!def || count <= 0) continue;
      const iconId: IconId = itemIcon(def);
      line(iconId, itemName(balance, def), count);
    }
    return box;
  }

  function renderGift(gift: GiftLetter): void {
    letter.textContent = '';
    letter.className = `b-row report mail-letter ${isWaiting(gift) ? 'report-good' : 'report-plain'}`;
    const back = el('button', 'link-button mail-back', t('‹ Все письма'));
    back.type = 'button';
    back.addEventListener('click', () => {
      openedGift = null;
      render();
    });
    const head = el('div', 'b-head');
    const age = el('span', 'b-level report-age', ageText(gift.at));
    age.dataset.at = String(gift.at);
    head.append(el('h3', '', gift.title), age);
    letter.append(back, head);
    for (const paragraph of gift.text.split('\n')) if (paragraph.trim()) letter.append(el('p', 'b-effect', paragraph));
    letter.append(el('p', 'gift-label', t('Вложение')), giftItems(gift.gift));
    const action = el('div', 'b-action gift-action');
    if (gift.claimedAt !== null) {
      action.append(el('span', 'gift-state', t('Получено')));
    } else if (!isWaiting(gift)) {
      action.append(el('span', 'gift-state', t('Срок вышел')));
    } else {
      if (gift.expiresAt !== null) action.append(el('span', 'gift-state', t`Забрать за ${formatDuration(gift.expiresAt - store.now())}`));
      const claim = el('button', 'b-button', t('Забрать'));
      claim.type = 'button';
      claim.disabled = claiming;
      claim.addEventListener('click', () => void take(gift));
      action.append(claim);
    }
    letter.append(action);
    if (claimNote?.id === gift.id) letter.append(el('p', 'b-effect gift-note', claimNote.text));
  }

  async function take(gift: GiftLetter): Promise<void> {
    if (claiming) return;
    claiming = true;
    render();
    try {
      await store.run(() => api.claimGift(gift.id));
      letters = letters.map((l) => (l.id === gift.id ? { ...l, claimedAt: store.now() } : l));
      claimNote = { id: gift.id, text: t('Подарок получен: ресурсы и воины — в замке, предметы — в инвентаре.') };
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      claimNote = { id: gift.id, text: t(CLAIM_ERRORS[code] ?? 'Не получилось. Попробуйте ещё раз.') };
      // The server knows better: the letter may have been taken on another device.
      void loadGifts();
    } finally {
      claiming = false;
      render();
      options.onUnread();
    }
  }

  function openLetter(which: number | 'notice'): void {
    opened = which;
    confirming = null;
    markRead(which);
  }

  /** One line of the list: the subject and how long ago; a tap opens the letter. */
  function row(iconId: IconId, subject: string, tone: string, at: number | null, unread: boolean, open: () => void): HTMLElement {
    const button = el('button', `mail-row report-${tone}${unread ? ' mail-unread' : ''}`);
    button.type = 'button';
    const square = el('span', 'mail-row-icon');
    square.append(icon(iconId));
    const text = el('span', 'mail-row-text');
    text.append(el('span', 'mail-row-subject', subject));
    if (at !== null) {
      const age = el('span', 'mail-row-age report-age', ageText(at));
      age.dataset.at = String(at);
      text.append(age);
    }
    button.append(square, text);
    button.addEventListener('click', () => {
      open();
      render();
      scroll.scrollTop = 0;
    });
    return button;
  }

  function renderLetter(stored: StoredReport | null): void {
    letter.textContent = '';
    const back = el('button', 'link-button mail-back', t('‹ Все письма'));
    back.type = 'button';
    back.addEventListener('click', () => {
      opened = null;
      render();
    });
    const head = el('div', 'b-head');
    letter.append(back, head);
    if (!stored) {
      letter.className = 'b-row report mail-letter report-plain';
      head.append(el('h3', '', t('Объявление')));
      letter.append(el('p', 'b-effect', store.view().announcement?.text ?? ''));
      return;
    }
    const text = describeReport(balance, stored.report);
    letter.className = `b-row report mail-letter report-${text.tone}`;
    const age = el('span', 'b-level report-age', ageText(stored.at));
    age.dataset.at = String(stored.at);
    head.append(el('h3', '', text.title), age);
    for (const line of text.lines) letter.append(el('p', 'b-effect', line));
    const action = el('div', 'b-action mail-letter-action');
    const drop = el('button', `b-button mail-delete${confirming === 'letter' ? ' mail-delete-confirm' : ''}`, confirming === 'letter' ? t('Точно удалить?') : t('Удалить письмо'));
    drop.type = 'button';
    drop.disabled = deleting;
    drop.addEventListener('click', () => {
      if (confirming !== 'letter') {
        confirming = 'letter';
        render();
        return;
      }
      void remove([stored.id]);
    });
    action.append(drop);
    letter.append(action);
  }

  function tick(): void {
    for (const age of scroll.querySelectorAll<HTMLElement>('.report-age')) setText(age, ageText(Number(age.dataset.at)));
    maybeLoad();
    store.poll();
  }

  store.subscribe(() => {
    maybeLoad();
    if (visible && opened === null && openedGift === null) render();
    options.onUnread();
  });
  maybeLoad();

  return {
    show() {
      // The tab always opens on the list.
      opened = null;
      openedGift = null;
      visible = true;
      root.hidden = false;
      render();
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
      // Gifts still to take count as letters not read.
      const notice = (announcement && announcement.id > seen.notice ? 1 : 0) + (store.view().gifts?.waiting ?? 0);
      if (loadedReportId !== store.view().lastReportId && store.view().lastReportId > seen.report) {
        // Something new came and the list is not here yet.
        return notice > 0 ? notice : true;
      }
      return reports.filter((r) => isUnread(r.id)).length + notice;
    },
  };
}
