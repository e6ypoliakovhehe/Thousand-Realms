import { createAccountSection } from './account.ts';
import { RESOURCE_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ResourceBag, ResourceId } from '../../shared/src/balance/types.ts';
import { BUILD_SLOTS, EXTRA_QUEUES, FOREVER, RESEARCH_SLOTS, advance, buildingLevel, castleLevel, extraQueueUntil, productionPerHour, storageCap } from '../../shared/src/city.ts';
import type { BuildSlot, CityState } from '../../shared/src/city.ts';
import { formatAmount, formatCompact, formatCoords, formatDuration, formatHud } from '../../shared/src/format.ts';
import { NEVER } from '../../shared/src/march.ts';
import type { MarchKind } from '../../shared/src/march.ts';
import type { MarchView } from '../../shared/src/protocol.ts';
import { cityPower } from '../../shared/src/power.ts';
import { vipLevel } from '../../shared/src/vip.ts';
import { getLang, t } from '../../shared/src/i18n.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { icon, setIcon } from './icons.ts';
import type { IconId } from './icons.ts';
import { createInvites } from './invites.ts';
import { createPowerPanel } from './powerPanel.ts';
import { createAvatarPicker } from './avatarPicker.ts';
import { paintAvatar } from './avatars.ts';
import { createRankings } from './rankings.ts';
import { createShop } from './shop.ts';
import { questsWaiting } from './screens/quests.ts';
import { createEventSheet } from './eventSheet.ts';
import { createFeedback } from './feedback.ts';
import { createChatSheet } from './chatSheet.ts';
import type { GameStore } from './store.ts';

/**
 * The HUD: everything that stays on screen whatever tab is open. The player and the four
 * resources at the top, the queues on the left, quick buttons on the right, the last word of
 * the chats (world and alliance) and the tab bar at the bottom, and on the map the tile in the middle of the
 * screen. It is always dark glass (Р-063). It shows the state and leads to the screens; it
 * changes nothing in the game by itself.
 */

/** `research` has no cell of its own: it opens from the academy and from its queue card. */
/** `research` and `army` have no cell of their own: they open from the buildings of the city. */
export type TabName = 'city' | 'research' | 'army' | 'items' | 'mail' | 'alliance' | 'quests' | 'settings' | 'map';
/** Cells of the tab bar that can carry a mark. `city` is the big button while it leads to the city. */
export type NewsCell = 'city' | 'mail' | 'alliance' | 'quests';

export interface HudOptions {
  balance: Balance;
  api: Api;
  store: GameStore;
  /** Quick buttons of a screen: the right column. */
  quick: Partial<Record<TabName, HTMLElement>>;
  onSelect: (tab: TabName) => void;
  /** A build card was tapped: the city shows what the builders of that queue raise. */
  onBuildOrder: (slot: BuildSlot) => void;
  /** Opens an address outside the game (the rules, the privacy policy). */
  onOpenLink: (url: string) => void;
  /** Erases the account. Resolves when it is gone; rejects with the server's reason. */
  onDeleteAccount: () => Promise<void>;
  /** The player logged out on this device (Р-092): the page starts over at the way in. */
  onLoggedOut: () => void;
  /** The player has read the alliance chat up to this message (in the chat sheet). */
  onChatSeen: (allianceId: number, messageId: number) => void;
}

export interface Hud {
  /** The tab now open: the bar, the big button and the left and right columns follow it. */
  setScreen(tab: TabName): void;
  /** What the action the player is looking at costs: a resource that falls short turns red. Null = nothing. */
  setWanted(cost: ResourceBag | null): void;
  /** The tile in the middle of the map. */
  setCenter(x: number, y: number, zone: string): void;
  /** A mark on a cell: a number, a dot (true) or nothing. */
  setNews(cell: NewsCell, value: number | boolean): void;
  /** Opens the crystal shop: speed-ups and shields. */
  openShop(): void;
  /** Opens the sheet "Сообщить о баге" (from the settings). */
  openFeedback(): void;
  /** Opens a private conversation with the owner of the castle on the tile (Р-142). */
  writeTo(x: number, y: number): void;
}

const RESOURCE_ICONS: Record<ResourceId, IconId> = { food: 'i-food', wood: 'i-wood', stone: 'i-stone', gold: 'i-gold' };
/** Marches on the left: at most this many cards, the rest in "+N". */
const MAX_MARCH_CARDS = 4;
const POPUP_MS = 3000;
/** Why the server would not delete the account, by its code. */
const DELETE_REFUSALS: Record<string, string> = {
  leader_must_transfer: 'Сначала передайте главенство в альянсе другому участнику.',
  rally_marching: 'Ваше войско идёт в сборе альянса. Удалить аккаунт можно после боя.',
};

const MARCH_NAMES: Record<MarchKind, string> = {
  gather: 'Обоз',
  forage: 'Сборщики',
  hunt: 'Охота',
  attack: 'Атака',
  scout: 'Разведка',
  reinforce: 'Подкрепление',
  rally: 'Сбор',
  ship: 'Обоз союзнику',
};
/** Caravans and gathering armies show the resource they go for instead. */
const MARCH_ICONS: Record<Exclude<MarchKind, 'gather' | 'forage'>, IconId> = {
  hunt: 'i-march',
  attack: 'i-march',
  scout: 'i-eye',
  reinforce: 'i-alliance',
  rally: 'i-troops',
  ship: 'i-cart',
};

interface Card {
  key: string;
  icon: IconId;
  /** Resource colour of the icon, when the card is about a resource. */
  tone: ResourceId | null;
  /** The icon in the colour of alarm: something bad is coming. */
  alert?: boolean;
  name: string;
  time: string;
  free: boolean;
  open: () => void;
}

interface CardRefs {
  button: HTMLButtonElement;
  square: HTMLElement;
  svg: SVGSVGElement;
  name: HTMLElement;
  time: HTMLElement;
  open: () => void;
}

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

export function createHud(options: HudOptions): Hud {
  const { balance, api, store } = options;
  let screen: TabName = 'city';
  let wanted: ResourceBag | null = null;

  // ---- Top: the player, then the four resources
  const top = el('header', 'hud-top');
  const row = el('div', 'hud-row');
  const player = el('button', 'hud-plate hud-player');
  player.type = 'button';
  const avatar = el('div', 'hud-avatar ava');
  const level = el('span', 'hud-level');
  avatar.append(level);
  const playerText = el('div', 'hud-player-text');
  const name = el('b', 'hud-name');
  const power = el('span', 'hud-power');
  const powerValue = el('span', 'hud-num');
  const vipChip = el('b', 'vip-badge hud-vip');
  power.append(icon('i-power', 'hud-power-icon'), powerValue, vipChip);
  playerText.append(name, power);
  player.append(avatar, playerText);
  // The crystals and their shop. Opening one sheet closes the other.
  const shop = createShop({
    balance,
    api,
    store,
    onOpen: closeSheets,
  });
  // The rankings: their button stands among the city's quick buttons.
  const rankings = createRankings({
    api,
    onOpen: closeSheets,
  });
  // Invitations: their button stands under the rankings'.
  const invites = createInvites({
    balance,
    api,
    store,
    onOpen: closeSheets,
  });
  // The event of the week: its card stands among the queues while it goes on.
  const events = createEventSheet({
    balance,
    api,
    store,
    onOpen: closeSheets,
  });
  // "Report a bug" (Р-109): opened from the player's sheet; it tells where the player was.
  let center: { x: number; y: number } | null = null;
  const feedback = createFeedback({
    api,
    place: () => (screen === 'map' && center ? { view: screen, x: center.x, y: center.y } : { view: screen }),
    onOpen: closeSheets,
  });
  row.append(player, shop.plate);

  const resources = el('div', 'hud-plate hud-res');
  const resRefs = new Map<ResourceId, { button: HTMLButtonElement; amount: HTMLElement }>();
  for (const id of RESOURCE_IDS) {
    const button = el('button', `hud-res-item res-${id}`);
    button.type = 'button';
    button.setAttribute('aria-label', balance.resources[id].name);
    const amount = el('b', 'hud-num');
    button.append(icon(RESOURCE_ICONS[id], 'hud-res-icon'), amount);
    button.addEventListener('click', () => togglePopup(id));
    resources.append(button);
    resRefs.set(id, { button, amount });
  }
  const popup = el('div', 'hud-plate hud-popup');
  popup.hidden = true;

  // ---- The player's sheet: the rules, the privacy policy and leaving the game for good
  const sheet = el('div', 'hud-plate hud-sheet hud-me');
  sheet.hidden = true;
  const powerPanel = createPowerPanel(balance, () => {
    if (shop.sheet.hidden) shop.plate.click();
  });
  const sheetLinks = el('div', 'hud-sheet-row');
  const rulesLink = el('button', 'hud-sheet-button', t('Правила'));
  const privacyLink = el('button', 'hud-sheet-button', t('Конфиденциальность'));
  sheetLinks.append(rulesLink, privacyLink);
  const deleteButton = el('button', 'hud-sheet-button hud-sheet-quiet', t('Удалить аккаунт'));
  const confirmBox = el('div', 'hud-sheet-confirm');
  const confirmText = el('p', 'hud-sheet-text');
  const confirmRow = el('div', 'hud-sheet-row');
  const confirmYes = el('button', 'hud-sheet-button hud-sheet-danger', t('Удалить навсегда'));
  const confirmNo = el('button', 'hud-sheet-button', t('Отмена'));
  confirmRow.append(confirmYes, confirmNo);
  confirmBox.append(confirmText, confirmRow);
  confirmBox.hidden = true;
  for (const button of [rulesLink, privacyLink, deleteButton, confirmYes, confirmNo]) button.type = 'button';
  // The account: ways in, notifications of the browser, installing the game (Р-092, Р-093).
  const account = createAccountSection({ api, onOpenLink: options.onOpenLink, onLoggedOut: options.onLoggedOut });
  // The avatar: stock, a picture of one's own, the Telegram photo (Р-147).
  const avatarPicker = createAvatarPicker({ api, store });
  sheet.append(avatarPicker.root, powerPanel.element, account.root, sheetLinks, deleteButton, confirmBox);
  const legal = (page: string): string => `${location.origin}/client/legal/${page}.html${getLang() === 'ru' ? '' : '#en'}`;
  rulesLink.addEventListener('click', () => options.onOpenLink(legal('terms')));
  privacyLink.addEventListener('click', () => options.onOpenLink(legal('privacy')));
  function openConfirm(open: boolean): void {
    confirmBox.hidden = !open;
    deleteButton.hidden = open;
    confirmYes.disabled = false;
    confirmYes.hidden = false;
    setText(confirmText, t('Замок, войско, отчёты и весь прогресс удалятся навсегда. Вернуть их будет нельзя.'));
  }
  deleteButton.addEventListener('click', () => openConfirm(true));
  confirmNo.addEventListener('click', () => openConfirm(false));
  confirmYes.addEventListener('click', () => {
    confirmYes.disabled = true;
    options.onDeleteAccount().catch((error: unknown) => {
      const code = (error as { code?: unknown } | null)?.code;
      const refusal = typeof code === 'string' ? DELETE_REFUSALS[code] : undefined;
      setText(confirmText, refusal ? t(refusal) : t('Не получилось. Попробуйте ещё раз.'));
      confirmYes.disabled = false;
      confirmYes.hidden = refusal !== undefined;
    });
  });
  player.setAttribute('aria-expanded', 'false');
  player.addEventListener('click', () => {
    const wasOpen = !sheet.hidden;
    closeSheets();
    sheet.hidden = wasOpen;
    player.setAttribute('aria-expanded', String(!sheet.hidden));
    openConfirm(false);
    if (!sheet.hidden) account.refresh();
    tick();
  });
  // ---- The week of the astrologers: what it gives, how long it lasts, what comes next
  const weekSheet = el('div', 'hud-plate hud-sheet hud-week');
  weekSheet.hidden = true;
  const weekTitle = el('b', 'hud-week-title');
  const weekText = el('p', 'hud-sheet-text');
  const weekNext = el('p', 'hud-sheet-text hud-week-next');
  weekSheet.append(weekTitle, weekText, weekNext);
  weekSheet.addEventListener('click', () => {
    weekSheet.hidden = true;
  });
  function toggleWeek(): void {
    const wasOpen = !weekSheet.hidden;
    closeSheets();
    weekSheet.hidden = wasOpen;
    tick();
  }
  function renderWeek(now: number): void {
    if (weekSheet.hidden) return;
    const week = store.view().week;
    if (!week) return;
    const def = balance.weeks.list[week.kind];
    setText(weekTitle, def?.name ?? t('Тихая неделя'));
    setText(weekText, `${def?.description ?? ''} ${t`До конца недели: ${formatDuration(Math.max(0, week.endsAt - now))}.`}`);
    weekNext.hidden = !week.next;
    if (week.next) {
      const next = balance.weeks.list[week.next.kind];
      setText(
        weekNext,
        t`Астрологи провозгласили: ${next?.name ?? ''}. ${next?.description ?? ''} Начнётся через ${formatDuration(Math.max(0, week.next.startsAt - now))}.`,
      );
      weekNext.classList.toggle('hud-week-danger', isPlague(week.next.kind));
    }
  }
  const isPlague = (kind: string): boolean => (balance.weeks.list[kind]?.effects ?? []).some((effect) => effect.kind === 'plague');

  // The owner's announcement: one line under the resources until the player closes it.
  const notice = el('div', 'hud-plate hud-notice');
  notice.hidden = true;
  const noticeText = el('span', 'hud-notice-text');
  const noticeClose = el('button', 'hud-notice-close');
  noticeClose.type = 'button';
  noticeClose.setAttribute('aria-label', t('Закрыть'));
  noticeClose.append(icon('i-close'));
  notice.append(icon('i-bell', 'hud-notice-icon'), noticeText, noticeClose);
  noticeClose.addEventListener('click', () => {
    const shown = store.view().announcement;
    if (shown) rememberClosed(shown.id);
    notice.hidden = true;
  });
  top.append(row, resources, popup, sheet, weekSheet, shop.sheet, rankings.sheet, invites.sheet, events.sheet, feedback.sheet);

  // ---- The left and right columns: the queues and the quick buttons
  const side = el('div', 'hud-side');
  const queues = el('div', 'hud-queues');
  const quick = el('div', 'hud-quick');
  side.append(queues, quick);
  // The announcement goes above the queues and pushes them down rather than covering them.
  const sideBox = el('div', 'hud-side-box');
  sideBox.append(notice, side);
  const float = el('div', 'hud-float');

  // ---- Above the tab bar: the tile in the middle of the map, then the last word of the chat
  const coords = el('div', 'hud-plate hud-coords');
  const coordsText = el('span', 'hud-coords-text hud-num');
  coords.append(icon('i-pin', 'hud-coords-pin'), coordsText);
  coords.hidden = true;
  // The chats: the strip with the last word, and the sheet it opens. Opening it closes the other sheets.
  const chats = createChatSheet({
    balance,
    api,
    store,
    onChatSeen: options.onChatSeen,
    onOpen: closeSheets,
  });
  document.body.classList.add('hud-has-chat');

  document.body.append(top, float, coords, chats.strip, chats.sheet);

  // ---- The sheets over the screen: at most one is open, and it never outlives the moment.
  // Opening one closes the rest; so do another tab, a tap outside the HUD and Escape.
  function closeSheets(): void {
    shop.close();
    rankings.close();
    invites.close();
    events.close();
    feedback.close();
    chats.close();
    sheet.hidden = true;
    avatarPicker.close();
    weekSheet.hidden = true;
    player.setAttribute('aria-expanded', 'false');
  }
  const anyOpen = (): boolean =>
    [shop.sheet, rankings.sheet, invites.sheet, events.sheet, feedback.sheet, chats.sheet, sheet, weekSheet].some((part) => !part.hidden);
  // The HUD's own parts open and close sheets themselves; a tap anywhere else (the city, the map,
  // a screen's list) closes them. The tap still reaches what it touched.
  const ownParts = [top, float, chats.strip, chats.sheet];
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!anyOpen()) return;
      const target = event.target;
      if (target instanceof Node && ownParts.some((part) => part.contains(target))) return;
      if (target instanceof Element && target.closest('#tabs')) return;
      closeSheets();
      tick();
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !anyOpen()) return;
    closeSheets();
    tick();
  });

  // ---- The tab bar is written in the page; here it gets its marks and its moves.
  const nav = byId('tabs');
  const cells: Record<NewsCell | 'items' | 'toggle', HTMLButtonElement> = {
    city: byId('tab-toggle-button'),
    items: byId('tab-items-button'),
    mail: byId('tab-mail-button'),
    alliance: byId('tab-alliance-button'),
    quests: byId('tab-quests-button'),
    toggle: byId('tab-toggle-button'),
  };
  const dots = new Map<HTMLButtonElement, HTMLElement>();
  for (const button of new Set(Object.values(cells))) {
    const dot = el('b', 'hud-dot');
    dot.hidden = true;
    button.append(dot);
    dots.set(button, dot);
  }
  const settingsCell = byId<HTMLButtonElement>('tab-settings-button');
  settingsCell.addEventListener('click', () => options.onSelect('settings'));
  const toggleIcon = cells.toggle.querySelector('svg') as SVGSVGElement;
  const toggleLabel = byId('tab-toggle');
  for (const tab of ['items', 'mail', 'alliance', 'quests'] as const) cells[tab].addEventListener('click', () => options.onSelect(tab));
  cells.toggle.addEventListener('click', () => options.onSelect(screen === 'city' ? 'map' : 'city'));
  const news: Record<NewsCell, number | boolean> = { city: false, mail: false, alliance: false, quests: false };
  nav.hidden = false;

  // ---- Resource details: what the old strip under the numbers said, on a tap
  let popupOf: ResourceId | null = null;
  let popupTimer: ReturnType<typeof setTimeout> | null = null;
  function togglePopup(id: ResourceId): void {
    popupOf = popupOf === id ? null : id;
    if (popupTimer) clearTimeout(popupTimer);
    if (popupOf) popupTimer = setTimeout(() => togglePopup(popupOf!), POPUP_MS);
    tick();
  }
  function renderPopup(view: CityState): void {
    popup.hidden = popupOf === null;
    if (popupOf === null) return;
    const id = popupOf;
    const unlockAt = balance.resources[id].unlockCastleLevel;
    const rate = productionPerHour(view, balance)[id];
    const cap = storageCap(view, balance);
    const amount = view.resources[id];
    const state =
      castleLevel(view) < unlockAt && amount <= 0 ? t`с ${unlockAt} ур.` : rate > 0 && amount >= cap ? t('склад полон') : t`+${formatCompact(rate)}/ч`;
    setText(popup, `${balance.resources[id].name}: ${formatAmount(amount)} · ${state} · ${t`Предел ${formatCompact(cap)}`}`);
  }

  // ---- Queue cards
  const cardRefs: CardRefs[] = [];
  function cardsOf(view: CityState, now: number): Card[] {
    const cards: Card[] = [];
    const week = store.view().week;
    if (week) {
      const coming = week.next && isPlague(week.next.kind) ? week.next : null;
      cards.push({
        key: 'week',
        icon: 'i-astro',
        tone: null,
        alert: coming !== null || isPlague(week.kind),
        name: coming ? (balance.weeks.list[coming.kind]?.name ?? '') : (balance.weeks.list[week.kind]?.name ?? t('Тихая неделя')),
        time: coming ? t`через ${formatDuration(Math.max(0, coming.startsAt - now))}` : t`ещё ${formatDuration(Math.max(0, week.endsAt - now))}`,
        free: false,
        open: toggleWeek,
      });
    }
    const event = events.card(now);
    if (event) {
      cards.push({ key: 'event', icon: 'i-trophy', tone: null, name: event.name, time: event.time, free: event.ready, open: () => events.toggle() });
    }
    const build = view.buildQueue;
    cards.push(
      build
        ? {
            key: 'build',
            icon: 'i-build',
            tone: null,
            name: t`${balance.buildings[build.building].name}, ур. ${build.toLevel}`,
            time: formatDuration(Math.max(0, build.finishAt - now)),
            free: false,
            open: () => options.onBuildOrder('buildQueue'),
          }
        : { key: 'build', icon: 'i-build', tone: null, name: t('Стройка'), time: t('Свободно'), free: true, open: () => options.onBuildOrder('buildQueue') },
    );
    // The extra queues VIP or items opened (Р-119, Р-121): each shown while it is open or still has an order in it.
    for (let i = 0; i < EXTRA_QUEUES; i++) {
      const slot = BUILD_SLOTS[i + 1]!;
      const order = view[slot];
      const until = extraQueueUntil(view, balance, 'build', i, now);
      if (order) {
        cards.push({
          key: slot,
          icon: 'i-build',
          tone: null,
          name: t`${balance.buildings[order.building].name}, ур. ${order.toLevel}`,
          time: formatDuration(Math.max(0, order.finishAt - now)),
          free: false,
          open: () => options.onBuildOrder(slot),
        });
      } else if (until !== null) {
        const time = until === FOREVER ? t('Свободно') : t`ещё ${formatDuration(until - now)}`;
        cards.push({ key: slot, icon: 'i-build', tone: null, name: t`Стройка ${i + 2}`, time, free: true, open: () => options.onBuildOrder('buildQueue') });
      }
    }
    if (buildingLevel(view, 'academy') > 0) {
      const research = view.researchQueue;
      const open = (): void => options.onSelect('research');
      cards.push(
        research
          ? {
              key: 'research',
              icon: 'i-research',
              tone: null,
              name: t`${balance.research[research.research].name}, ур. ${research.toLevel}`,
              time: formatDuration(Math.max(0, research.finishAt - now)),
              free: false,
              open,
            }
          : { key: 'research', icon: 'i-research', tone: null, name: t('Наука'), time: t('Свободно'), free: true, open },
      );
      for (let i = 0; i < EXTRA_QUEUES; i++) {
        const slot = RESEARCH_SLOTS[i + 1]!;
        const order = view[slot];
        const until = extraQueueUntil(view, balance, 'research', i, now);
        if (order) {
          cards.push({
            key: slot,
            icon: 'i-research',
            tone: null,
            name: t`${balance.research[order.research].name}, ур. ${order.toLevel}`,
            time: formatDuration(Math.max(0, order.finishAt - now)),
            free: false,
            open,
          });
        } else if (until !== null) {
          const time = until === FOREVER ? t('Свободно') : t`ещё ${formatDuration(until - now)}`;
          cards.push({ key: slot, icon: 'i-research', tone: null, name: t`Наука ${i + 2}`, time, free: true, open });
        }
      }
    }
    const marches = store.view().marches;
    const openMap = (): void => options.onSelect('map');
    for (const march of marches.slice(0, MAX_MARCH_CARDS)) cards.push(marchCard(march, now, openMap));
    if (marches.length > MAX_MARCH_CARDS) {
      const more = marches.length - MAX_MARCH_CARDS;
      // All the marches are listed on the army screen.
      cards.push({ key: 'more', icon: 'i-march', tone: null, name: t`Ещё походов: ${more}`, time: '', free: false, open: () => options.onSelect('army') });
    }
    return cards;
  }

  function marchCard(march: MarchView, now: number, open: () => void): Card {
    const time =
      march.state === 'stationed' || march.nextEventAt >= NEVER
        ? t('на страже')
        : march.state === 'returning'
          ? t`назад · ${formatDuration(Math.max(0, march.nextEventAt - now))}`
          : formatDuration(Math.max(0, march.nextEventAt - now));
    return {
      key: `march:${march.id}`,
      icon: march.kind === 'gather' || march.kind === 'forage' ? RESOURCE_ICONS[march.resource] : MARCH_ICONS[march.kind],
      tone: march.kind === 'gather' || march.kind === 'forage' ? march.resource : null,
      name: t(MARCH_NAMES[march.kind]),
      time,
      free: false,
      open,
    };
  }

  function renderCards(cards: Card[]): void {
    while (cardRefs.length > cards.length) cardRefs.pop()!.button.remove();
    while (cardRefs.length < cards.length) {
      const button = el('button', 'hud-plate hud-card');
      button.type = 'button';
      const square = el('span', 'hud-card-icon');
      const svg = icon('i-build');
      square.append(svg);
      const text = el('span', 'hud-card-text');
      const cardName = el('b', 'hud-card-name');
      const time = el('span', 'hud-card-time hud-num');
      text.append(cardName, time);
      button.append(square, text);
      const refs: CardRefs = { button, square, svg, name: cardName, time, open: () => {} };
      button.addEventListener('click', () => refs.open());
      queues.append(button);
      cardRefs.push(refs);
    }
    cards.forEach((card, i) => {
      const refs = cardRefs[i]!;
      refs.open = card.open;
      setIcon(refs.svg, card.icon);
      refs.square.className = card.tone ? `hud-card-icon res-${card.tone}` : card.alert ? 'hud-card-icon hud-card-alert' : 'hud-card-icon';
      refs.button.classList.toggle('hud-card-free', card.free);
      setText(refs.name, card.name);
      setText(refs.time, card.time);
      refs.time.hidden = card.time === '';
    });
  }

  // ---- Every half second: numbers and timers
  function tick(): void {
    const now = api.now();
    const response = store.view();
    const view = advance(response.city, balance, now);

    const playerName = response.player.name;
    setText(name, playerName);
    paintAvatar(avatar, response.player.avatar, playerName);
    if (!sheet.hidden) avatarPicker.render(response);
    setText(level, String(castleLevel(view)));
    const away = response.marches.map((march) => march.troops ?? undefined);
    setText(powerValue, formatHud(cityPower(balance, view, away).total));
    const vip = vipLevel(view, balance);
    setText(vipChip, `VIP ${vip}`);
    vipChip.hidden = vip === 0;
    if (!sheet.hidden) powerPanel.render(view, away);

    const castle = castleLevel(view);
    for (const id of RESOURCE_IDS) {
      const ref = resRefs.get(id)!;
      const amount = view.resources[id];
      setText(ref.amount, formatHud(amount));
      ref.button.classList.toggle('hud-locked', castle < balance.resources[id].unlockCastleLevel && amount <= 0);
      ref.button.classList.toggle('hud-lack', (wanted?.[id] ?? 0) > amount);
    }
    renderPopup(view);
    renderWeek(now);
    const announcement = response.announcement ?? null;
    notice.hidden = !announcement || closedNotice() === announcement.id;
    if (announcement) setText(noticeText, announcement.text);
    events.tick(now);
    shop.tick();

    if (screen === 'city' || screen === 'map') renderCards(cardsOf(view, now));

    const parts = questsWaiting(view, balance, now);
    const waiting = parts.day + parts.quest + parts.feats;
    news.quests = waiting > 0 && screen !== 'quests' ? waiting : false;
    renderNews();
  }

  function renderNews(): void {
    // The big button carries the city's mark only while it leads to the city.
    const marks: [HTMLButtonElement, number | boolean][] = [
      [cells.mail, news.mail],
      [cells.alliance, news.alliance],
      [cells.quests, news.quests],
      [cells.toggle, screen === 'city' ? false : news.city],
    ];
    for (const [button, value] of marks) {
      const dot = dots.get(button)!;
      dot.hidden = value === false || value === 0;
      setText(dot, typeof value === 'number' ? (value > 99 ? '99+' : String(value)) : '');
    }
  }

  store.subscribe(tick);
  setInterval(tick, 500);

  return {
    setScreen(tab) {
      screen = tab;
      if (tab !== 'city') wanted = null;
      for (const cell of ['items', 'mail', 'alliance', 'quests'] as const) cells[cell].classList.toggle('active', cell === tab);
      settingsCell.classList.toggle('active', tab === 'settings');
      const toCity = tab !== 'city';
      setIcon(toggleIcon, toCity ? 'i-city' : 'i-map');
      setText(toggleLabel, toCity ? t('Город') : t('Карта'));
      // The columns: over the city and the map, nowhere on the screens of lists.
      quick.textContent = '';
      // A sheet belongs to the moment it was opened in: another tab closes it.
      closeSheets();
      if (tab === 'city') quick.append(rankings.button, invites.button);
      const buttons = options.quick[tab];
      if (buttons) quick.append(buttons);
      if (tab === 'city' || tab === 'map') float.append(sideBox);
      else sideBox.remove();
      coords.hidden = tab !== 'map';
      document.body.dataset.screen = tab;
      tick();
    },
    setWanted(cost) {
      const same = JSON.stringify(cost) === JSON.stringify(wanted);
      wanted = cost;
      if (!same) tick();
    },
    setCenter(x, y, zone) {
      center = { x, y };
      // "X:" and "Y:" are quieter than the numbers.
      const signature = `${x}|${y}|${zone}`;
      if (coordsText.dataset.at === signature) return;
      coordsText.dataset.at = signature;
      coordsText.textContent = '';
      for (const part of formatCoords(x, y).split(/(X:|Y:)/)) if (part) coordsText.append(part === 'X:' || part === 'Y:' ? el('i', '', part) : part);
      if (zone) coordsText.append(el('span', 'hud-coords-zone', zone));
    },
    setNews(cell, value) {
      news[cell] = value;
      renderNews();
    },
    openShop() {
      if (shop.sheet.hidden) shop.plate.click();
    },
    openFeedback() {
      feedback.open();
    },
    writeTo(x, y) {
      chats.writeTo(x, y);
    },
  };
}

const NOTICE_KEY = 'thegame.noticeClosed';

/** The announcement the player closed last. Storage may be off: then it shows again next time. */
function closedNotice(): number | null {
  try {
    const value = Number(localStorage.getItem(NOTICE_KEY));
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function rememberClosed(id: number): void {
  try {
    localStorage.setItem(NOTICE_KEY, String(id));
  } catch {
    // Without storage the line comes back on the next start; nothing else is lost.
  }
}
