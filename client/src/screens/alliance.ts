import { canKick, canManage, canSetRank, centerMaxLevel, centerPrice, LEADER_RANK } from '../../../shared/src/alliance.ts';
import type { AllianceRank } from '../../../shared/src/alliance.ts';
import { allyPoints, boughtOf, helpPointsToday, lotId, lotLimit } from '../../../shared/src/allianceShop.ts';
import type { ShopLot } from '../../../shared/src/allianceShop.ts';
import { itemDef } from '../../../shared/src/items.ts';
import { itemName } from '../itemText.ts';
import { allianceMarchBonus } from '../../../shared/src/bonus.ts';
import type { Balance } from '../../../shared/src/balance/types.ts';
import { advance, castleLevel } from '../../../shared/src/city.ts';
import { counted, formatAmount, formatCompact, formatCoords, formatDuration } from '../../../shared/src/format.ts';
import { FORT_NAMES } from '../../../shared/src/forts.ts';
import { roadBetween } from '../road.ts';
import { armyTravelMs } from '../../../shared/src/hunt.ts';
import { isArmyMarch, tileDistance } from '../../../shared/src/march.ts';
import type { AllianceInfo, AllianceView, ChatMessageView, CityResponse, RallyView } from '../../../shared/src/protocol.ts';
import { marchSizeOf, armyMarchSlots, armySize, clampArmy } from '../../../shared/src/troops.ts';
import { ApiError } from '../api.ts';
import type { Api } from '../api.ts';
import { el, setText } from '../dom.ts';
import { avatarEl } from '../avatars.ts';
import { icon } from '../icons.ts';
import type { GameStore } from '../store.ts';
import { t } from '../../../shared/src/i18n.ts';

/**
 * The alliance screen. Without an alliance: the list to choose from and the form to found one.
 * In an alliance: the notice, requests for help, the chat, those who ask to join, the members.
 * The screen asks the server while it is open; nothing here is forecast locally.
 */

export interface AllianceScreenOptions {
  root: HTMLElement;
  balance: Balance;
  api: Api;
  store: GameStore;
  /** Switches to the city tab: the embassy is built there. */
  onOpenCity: () => void;
  /** The player has the chat of this alliance before his eyes up to this message. */
  onChatSeen: (allianceId: number, messageId: number) => void;
  /** The player wants to write to the ally whose castle stands on the tile (Р-142). */
  onWrite?: (x: number, y: number) => void;
}

export interface AllianceScreen {
  show(): void;
  hide(): void;
}

/** Ranks R1–R5 (Р-143): R5 is the leader, R4 the officers. */
const RANK_NAMES: Record<AllianceRank, string> = { 1: 'Рекрут', 2: 'Воин', 3: 'Ветеран', 4: 'Офицер', 5: 'Лидер' };
const rankText = (rank: AllianceRank): string => `R${rank} · ${t(RANK_NAMES[rank])}`;
const SOLDIERS = ['воин', 'воина', 'воинов'] as const;

const ERROR_TEXT: Record<string, string> = {
  in_alliance: 'Вы уже в альянсе',
  not_in_alliance: 'Вы не в альянсе',
  no_embassy: 'Чтобы основать альянс, постройте посольство',
  bad_name: 'Название: от 3 до 20 букв и цифр, можно пробел и дефис',
  bad_tag: 'Тег: от 2 до 4 букв или цифр',
  name_taken: 'Альянс с таким названием уже есть',
  tag_taken: 'Такой тег уже занят',
  no_alliance: 'Такого альянса больше нет',
  full: 'В альянсе нет мест',
  already_applied: 'Заявка уже подана',
  too_many_requests: 'Слишком много заявок. Отзовите одну из прежних',
  leader_must_transfer: 'Сначала передайте главенство другому участнику',
  no_rights: 'На это нужен ранг выше',
  no_member: 'Этот игрок уже не в альянсе',
  bad_rank: 'Такого ранга нет',
  no_request: 'Заявки уже нет',
  bad_text: 'Текст пуст или не подходит',
  too_fast: 'Не так быстро: подождите пару секунд',
  no_such_help: 'Помощь уже не нужна',
  own_help: 'Себе помочь нельзя',
  already_helped: 'Вы уже помогли',
  banned: 'Вас исключили из этого альянса: вернуться можно через сутки',
  muted: 'Чат для вас закрыт за нарушение правил. Вопросы — боту командой /support',
  no_message: 'Этого сообщения уже нет',
  own_message: 'На своё сообщение жаловаться нельзя',
  already_reported: 'Вы уже пожаловались на это сообщение',
  no_order: 'Сейчас помогать не с чем',
  already_asked: 'Помощь уже запрошена',
  no_help: 'Помощь недоступна',
  rate_limited: 'Слишком часто. Подождите секунду и повторите',
  no_rally: 'Этого сбора уже нет',
  own_rally: 'Это ваш сбор',
  already_joined: 'Ваше войско уже в этом сборе',
  rally_full: 'В сборе нет места: сколько воинов он вместит, решает посольство вождя',
  too_late: 'Войско не успеет к выступлению',
  ally: 'Цель теперь ваш союзник',
  cooldown: 'Вы недавно грабили этот замок',
  no_troops: 'Нет войска',
  march_size: 'Столько воинов в один поход не идёт',
  no_free_march: 'Все походы заняты',
  gates_shut: 'Дорога закрыта чужими воротами',
  rally_marching: 'Сбор уже выступил: с дороги не возвращаются',
  already_returning: 'Войско уже возвращается',
  no_such_march: 'Этого войска уже нет в сборе',
  no_such_flag: 'Этого знамени уже нет',
  center_max: 'Центр уже на высшем уровне',
  not_enough_trophies: 'В казне не хватает трофеев',
  bad_amount: 'Укажите целое число очков',
  not_enough_points: 'Не хватает очков альянса',
  no_lot: 'Этого товара в магазине больше нет',
  bad_count: 'Не получилось. Попробуйте ещё раз',
  limit: 'На сегодня или на эту неделю этот товар кончился',
  network: 'Нет связи с сервером',
};

/** How often the open screen asks for the alliance and for new messages, and how long it waits after a failure. */
const VIEW_REFRESH_MS = 8000;
const CHAT_REFRESH_MS = 4000;
/** With the live channel open the server says when the alliance or its chat changed (Р-091). */
const LIVE_REFRESH_MS = 60_000;
const RETRY_MS = 20_000;
const SEARCH_DELAY_MS = 400;
/** A press on a button that cannot be undone asks once more; the question stays this long. */
const CONFIRM_MS = 4000;

export function createAllianceScreen(options: AllianceScreenOptions): AllianceScreen {
  const { root, api, store } = options;
  let visible = false;
  let busy = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let view: AllianceView | null = null;
  let viewAt = 0;
  let nextViewAt = 0;
  let viewBusy = false;
  let list: AllianceInfo[] = [];
  let listFor: string | null = null;
  let messages: ChatMessageView[] = [];
  let chatOf = 0;
  let nextChatAt = 0;
  let chatBusy = false;
  let rallies: RallyView[] = [];
  /** The server's clock minus this page's one, from the last answer about rallies. */
  let ralliesClock = 0;
  let ralliesBusy = false;

  root.textContent = '';
  root.classList.add('screen-column');
  const scroll = el('main', 'city-scroll');
  const title = el('div', 'city-title');
  const toast = el('div', 'toast');
  toast.hidden = true;

  // ---- Without an alliance
  const outside = el('div', 'ally-part');
  const outsideHint = el('section', 'quest');
  outsideHint.append(
    el('div', 'quest-title', t('Вместе быстрее')),
    el('div', 'quest-meta', t('Союзники сокращают таймеры друг друга, не нападают на своих и говорят в общем чате.')),
  );
  const search = el('input', 'text-input');
  search.type = 'search';
  search.placeholder = t('Найти альянс по названию или тегу');
  search.maxLength = 20;
  const listBox = el('section', 'b-list');
  const foundCard = el('section', 'caravans');
  const foundHead = el('div', 'caravans-head', t('Основать альянс'));
  const foundHint = el('div', 'caravans-line');
  const foundName = el('input', 'text-input');
  foundName.placeholder = t('Название, 3–20 знаков');
  foundName.maxLength = 20;
  const foundTag = el('input', 'text-input');
  foundTag.placeholder = t('Тег, 2–4 знака');
  foundTag.maxLength = 4;
  const foundOpenLabel = el('label', 'check-line');
  const foundOpen = el('input');
  foundOpen.type = 'checkbox';
  foundOpen.checked = true;
  foundOpenLabel.append(foundOpen, el('span', '', t('Открытый: вступить может любой')));
  const foundButton = el('button', 'b-button', t('Основать'));
  foundButton.type = 'button';
  const embassyButton = el('button', 'link-button', t('Перейти в город'));
  embassyButton.type = 'button';
  embassyButton.addEventListener('click', options.onOpenCity);
  foundCard.append(foundHead, foundHint, foundName, foundTag, foundOpenLabel, foundButton, embassyButton);
  outside.append(outsideHint, search, listBox, foundCard);

  // ---- In an alliance
  const inside = el('div', 'ally-part');
  const headCard = el('section', 'caravans');
  const headName = el('div', 'caravans-head');
  const headMeta = el('div', 'caravans-line');
  const notice = el('div', 'ally-notice');
  const manage = el('div', 'info-links');
  const noticeButton = el('button', 'link-button', t('Изменить объявление'));
  noticeButton.type = 'button';
  const doorButton = el('button', 'link-button');
  doorButton.type = 'button';
  manage.append(noticeButton, doorButton);
  const noticeEdit = el('textarea', 'text-input');
  noticeEdit.maxLength = 300;
  noticeEdit.rows = 3;
  noticeEdit.hidden = true;
  const noticeSave = el('button', 'b-button', t('Сохранить объявление'));
  noticeSave.type = 'button';
  noticeSave.hidden = true;
  headCard.append(headName, headMeta, notice, manage, noticeEdit, noticeSave);

  // The alliance centre: its level, what it gives, the trophies in the treasury, the button to raise it.
  const centerCard = el('section', 'caravans rally-card');
  const centerHead = el('div', 'caravans-head rally-head');
  centerHead.append(icon('i-trophy', 'rally-icon'), el('span', '', t('Центр альянса')));
  const centerLevel = el('div', 'caravans-line');
  const centerNext = el('div', 'caravans-line');
  const centerHint = el('div', 'b-note');
  const centerButton = el('button', 'b-button', t('Улучшить центр'));
  centerButton.type = 'button';
  centerCard.append(centerHead, centerLevel, centerNext, centerHint, centerButton);

  // Alliance points (Р-143): the treasury, the player's own points, the leader's gifts, the journal.
  const pointsCard = el('section', 'caravans rally-card');
  const pointsHead = el('div', 'caravans-head rally-head');
  pointsHead.append(icon('i-star', 'rally-icon'), el('span', '', t('Очки альянса')));
  const pointsTreasury = el('div', 'caravans-line');
  const pointsMine = el('div', 'caravans-line');
  const pointsHint = el('div', 'b-note');
  const giftBox = el('div', 'ally-gift');
  const giftWho = el('select', 'text-input');
  const giftAmount = el('input', 'text-input');
  giftAmount.type = 'number';
  giftAmount.min = '1';
  giftAmount.inputMode = 'numeric';
  giftAmount.placeholder = t('Очки');
  const giftButtons = el('div', 'info-links');
  const giftOne = el('button', 'b-button', t('Выдать'));
  giftOne.type = 'button';
  const giftAll = el('button', 'link-button', t('Выдать каждому'));
  giftAll.type = 'button';
  giftButtons.append(giftOne, giftAll);
  giftBox.append(giftWho, giftAmount, giftButtons);
  const pointsLog = el('div', 'caravans-list');
  const shopToggle = el('button', 'b-button', t('Магазин альянса'));
  shopToggle.type = 'button';
  pointsCard.append(pointsHead, pointsTreasury, pointsMine, pointsHint, giftBox, shopToggle, pointsLog);

  // The alliance shop: items for the player's own points, so many of each a day.
  const shopCard = el('section', 'caravans rally-card');
  const shopHead = el('div', 'caravans-head rally-head');
  shopHead.append(icon('i-shop', 'rally-icon'), el('span', '', t('Магазин альянса')));
  const shopHint = el('div', 'caravans-line');
  const shopList = el('div', 'caravans-list');
  shopCard.append(shopHead, shopHint, shopList);
  shopCard.hidden = true;

  // Rallies of the alliance: who calls on whom, how many have come, a button to join.
  const rallyCard = el('section', 'caravans rally-card');
  const rallyHead = el('div', 'caravans-head rally-head');
  rallyHead.append(icon('i-troops', 'rally-icon'), el('span', '', t('Сборы')));
  const rallyHint = el('div', 'caravans-line');
  const rallyList = el('div', 'caravans-list');
  rallyCard.append(rallyHead, rallyHint, rallyList);

  const helpCard = el('section', 'caravans');
  const helpHead = el('div', 'caravans-head', t('Помощь'));
  const helpHint = el('div', 'caravans-line');
  const helpList = el('div', 'caravans-list');
  const helpAll = el('button', 'b-button', t('Помочь всем'));
  helpAll.type = 'button';
  helpCard.append(helpHead, helpHint, helpList, helpAll);

  const landCard = el('section', 'caravans');
  const landHead = el('div', 'caravans-head', t('Земля альянса'));
  const landHint = el('div', 'caravans-line');
  const landList = el('div', 'caravans-list');
  landCard.append(landHead, landHint, landList);

  const requestCard = el('section', 'caravans');
  const requestHead = el('div', 'caravans-head', t('Просятся в альянс'));
  const requestList = el('div', 'caravans-list');
  requestCard.append(requestHead, requestList);

  const chatCard = el('section', 'caravans');
  const chatHead = el('div', 'caravans-head', t('Чат альянса'));
  const chatBox = el('div', 'chat-box');
  const chatForm = el('form', 'chat-form');
  const chatInput = el('input', 'text-input');
  chatInput.placeholder = t('Сообщение');
  chatInput.maxLength = 300;
  chatInput.autocomplete = 'off';
  const chatSend = el('button', 'b-button', t('Отправить'));
  chatSend.type = 'submit';
  chatForm.append(chatInput, chatSend);
  chatCard.append(chatHead, chatBox, chatForm);

  const memberTitle = el('h2', 'locked-title', t('Участники'));
  const memberList = el('section', 'b-list');
  const leaveButton = el('button', 'link-button', t('Покинуть альянс'));
  leaveButton.type = 'button';
  inside.append(headCard, pointsCard, shopCard, centerCard, rallyCard, helpCard, landCard, requestCard, chatCard, memberTitle, memberList, leaveButton);

  scroll.append(title, outside, inside);
  root.append(scroll, toast);

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function showToast(text: string): void {
    toast.textContent = text;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3000);
  }

  /** A button for what cannot be undone: the first press asks, the second one within a few seconds does. */
  function confirming(button: HTMLButtonElement, question: string, run: () => void): void {
    const label = button.textContent ?? '';
    let armedUntil = 0;
    button.addEventListener('click', () => {
      if (performance.now() < armedUntil) {
        armedUntil = 0;
        button.textContent = label;
        run();
        return;
      }
      armedUntil = performance.now() + CONFIRM_MS;
      button.textContent = question;
      setTimeout(() => {
        if (performance.now() >= armedUntil) button.textContent = label;
      }, CONFIRM_MS + 50);
    });
  }

  // Told by the live channel: look at once. A reopened channel may have missed both.
  store.live.on('alliance', () => (nextViewAt = 0));
  store.live.on('chat', () => (nextChatAt = 0));
  store.live.on('open', () => {
    nextViewAt = 0;
    nextChatAt = 0;
  });

  function apply(next: AllianceView): void {
    view = next;
    viewAt = performance.now();
    nextViewAt = viewAt + (store.live.connected() ? LIVE_REFRESH_MS : VIEW_REFRESH_MS);
    render();
  }

  /** Sends an action; the answer is the new state of the alliance. The tag in the city answer follows. */
  async function act(action: string, body?: Record<string, unknown>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    try {
      apply(await api.allianceAct(action, body));
      void store.refresh();
      return true;
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'network';
      showToast(t(ERROR_TEXT[code] ?? 'Не получилось. Попробуйте ещё раз'));
      nextViewAt = 0;
      return false;
    } finally {
      busy = false;
      if (listFor !== null) listFor = null;
    }
  }

  function loadRallies(): void {
    if (ralliesBusy) return;
    ralliesBusy = true;
    api
      .rallies()
      .then((answer) => {
        rallies = answer.rallies;
        ralliesClock = answer.now - performance.now();
        render();
      })
      .catch(() => {
        // Asked again with the next look at the alliance.
      })
      .finally(() => {
        ralliesBusy = false;
      });
  }

  /** Joins, cancels or leaves a rally through the city store: the soldiers leave or come back at once. */
  async function rallyAct(run: () => Promise<CityResponse>): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await store.run(run);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'network';
      showToast(t(ERROR_TEXT[code] ?? 'Не получилось. Попробуйте ещё раз'));
    } finally {
      busy = false;
      loadRallies();
    }
  }

  function loadView(): void {
    if (viewBusy) return;
    loadRallies();
    viewBusy = true;
    api
      .alliance()
      .then(apply)
      .catch(() => {
        nextViewAt = performance.now() + RETRY_MS;
      })
      .finally(() => {
        viewBusy = false;
      });
  }

  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  function loadList(): void {
    const query = search.value.trim();
    if (listFor === query) return;
    listFor = query;
    api
      .alliances(query)
      .then((found) => {
        if (listFor !== query) return;
        list = found;
        renderList();
      })
      .catch(() => {
        // The list is asked for again with the next look at the alliance.
        if (listFor === query) setTimeout(() => (listFor = null), RETRY_MS);
      });
  }
  search.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(loadList, SEARCH_DELAY_MS);
  });

  function loadChat(): void {
    const alliance = view?.alliance;
    if (!alliance || chatBusy) return;
    // Another alliance: its chat starts from nothing.
    if (chatOf !== alliance.id) {
      chatOf = alliance.id;
      messages = [];
      renderChat();
    }
    chatBusy = true;
    const of = chatOf;
    api
      .chat(messages.length > 0 ? messages[messages.length - 1]!.id : 0)
      .then((fresh) => {
        nextChatAt = performance.now() + (store.live.connected() ? LIVE_REFRESH_MS : CHAT_REFRESH_MS);
        if (of !== chatOf || fresh.length === 0) return;
        const known = new Set(messages.map((m) => m.id));
        messages = [...messages, ...fresh.filter((m) => !known.has(m.id))].slice(-options.balance.alliance.chatKeep);
        renderChat();
      })
      .catch((error: unknown) => {
        nextChatAt = performance.now() + RETRY_MS;
        // Shown the door meanwhile: the screen learns it at once, not at its next look.
        if (error instanceof ApiError && error.code === 'not_in_alliance') nextViewAt = 0;
      })
      .finally(() => {
        chatBusy = false;
      });
  }

  // ---- Rendering
  let listSignature = '';
  function renderList(): void {
    const applied = new Set(view?.applied ?? []);
    const signature = JSON.stringify([list, [...applied]]);
    if (signature === listSignature) return;
    listSignature = signature;
    listBox.textContent = '';
    if (list.length === 0) {
      listBox.append(el('div', 'city-title', search.value.trim() ? t('Ничего не нашлось.') : t('Альянсов пока нет. Станьте первым.')));
      return;
    }
    for (const item of list) {
      const row = el('article', 'b-row');
      const head = el('div', 'b-head');
      head.append(el('h3', '', `[${item.tag}] ${item.name}`), el('span', 'b-level', t`${item.members} из ${item.maxMembers}`));
      const line = el('div', 'b-action');
      const note = el('div', 'b-note', t`Лидер: ${item.leaderName} · ${item.open ? t('открытый') : t('по заявке')}`);
      const button = el('button', 'b-button');
      button.type = 'button';
      const waiting = applied.has(item.id);
      button.textContent = waiting ? t('Отозвать заявку') : item.open ? t('Вступить') : t('Подать заявку');
      button.disabled = !waiting && item.members >= item.maxMembers;
      button.addEventListener('click', () => void act(waiting ? 'withdraw' : 'join', { id: item.id }));
      line.append(note, button);
      row.append(head, line);
      listBox.append(row);
    }
  }

  // Not a signature any list of messages has: the empty chat is drawn too.
  let chatSignature = '?';
  function renderChat(): void {
    const signature = messages.map((m) => m.id).join();
    if (signature === chatSignature) return;
    chatSignature = signature;
    const atBottom = chatBox.scrollTop + chatBox.clientHeight >= chatBox.scrollHeight - 8;
    chatBox.textContent = '';
    if (messages.length === 0) chatBox.append(el('div', 'chat-empty', t('Здесь пока тихо. Напишите первым.')));
    for (const message of messages) {
      const line = el('div', message.mine ? 'chat-line chat-mine' : 'chat-line');
      line.append(el('span', 'chat-name', message.mine ? t('Вы') : message.name), el('span', 'chat-text', message.text));
      // A tap on another's message offers to report it to the owner of the game.
      if (!message.mine) {
        const report = el('button', 'chat-report', t('Пожаловаться'));
        report.type = 'button';
        report.hidden = true;
        line.addEventListener('click', (event) => {
          if (event.target !== report) report.hidden = !report.hidden;
        });
        report.addEventListener('click', () => {
          report.disabled = true;
          api
            .reportMessage(message.id)
            .then(() => {
              showToast(t('Жалоба отправлена. Спасибо!'));
              report.hidden = true;
            })
            .catch((error: unknown) => {
              const code = error instanceof ApiError ? error.code : 'network';
              showToast(t(ERROR_TEXT[code] ?? 'Не получилось отправить'));
            })
            .finally(() => {
              report.disabled = false;
            });
        });
        line.append(report);
      }
      chatBox.append(line);
    }
    if (atBottom) chatBox.scrollTop = chatBox.scrollHeight;
    if (visible && messages.length > 0) options.onChatSeen(chatOf, messages[messages.length - 1]!.id);
  }

  let insideSignature = '';
  function renderInside(now: number): void {
    const alliance = view!.alliance!;
    const manages = canManage(alliance.rank);
    setText(headName, `[${alliance.tag}] ${alliance.name}`);
    setText(headMeta, t`Участников ${alliance.members} из ${alliance.maxMembers} · вы — ${rankText(alliance.rank)} · ${alliance.open ? t('открытый') : t('вступление по заявке')}`);
    setText(notice, alliance.notice || (manages ? t('Объявления нет. Напишите, о чём договариваетесь.') : t('Объявления нет.')));
    manage.hidden = !manages;
    setText(doorButton, alliance.open ? t('Закрыть: вступление по заявке') : t('Открыть для всех'));

    // The lists are rebuilt only when something in them changed: a press must not land on a button that just moved.
    const signature = JSON.stringify([
      alliance.helps.map((h) => [h.id, h.count, h.helped]),
      alliance.requests,
      alliance.roster,
      alliance.rank,
      alliance.flags,
    ]);
    if (signature !== insideSignature) {
      insideSignature = signature;
      helpList.textContent = '';
      for (const help of alliance.helps) {
        const line = el('div', 'caravans-line');
        const what = help.kind === 'build' ? t`${t(help.what)} → ур. ${help.level}` : t`исследование «${t(help.what)}» → ур. ${help.level}`;
        const text = el('span', '', '');
        text.dataset.finish = String(help.finishAt);
        text.dataset.text = t`${help.mine ? t('Вы') : help.ownerName}: ${what} · помогли ${help.count} из ${help.max}`;
        line.append(text);
        if (!help.mine && !help.helped) {
          const button = el('button', 'link-button', t('Помочь'));
          button.type = 'button';
          button.addEventListener('click', () => void act('help', { id: help.id }));
          line.append(button);
        }
        helpList.append(line);
      }

      requestList.textContent = '';
      for (const request of alliance.requests) {
        const line = el('div', 'caravans-line');
        line.append(el('span', '', t`${request.name} · замок ур. ${request.castleLevel} · ${formatCoords(request.x, request.y)}`));
        const buttons = el('span', 'info-links');
        const yes = el('button', 'link-button', t('Принять'));
        const no = el('button', 'link-button', t('Отклонить'));
        yes.type = 'button';
        no.type = 'button';
        yes.addEventListener('click', () => void act('accept', { x: request.x, y: request.y }));
        no.addEventListener('click', () => void act('decline', { x: request.x, y: request.y }));
        buttons.append(yes, no);
        line.append(buttons);
        requestList.append(line);
      }

      // Banners (Р-087): where they stand; an officer pulls one down here, and puts one up on the map.
      landList.textContent = '';
      for (const flag of alliance.flags) {
        const line = el('div', 'caravans-line');
        const text = el('span', '', '');
        text.dataset.ready = String(flag.readyAt);
        text.dataset.text = t`Знамя · ${formatCoords(flag.x, flag.y)}`;
        line.append(text);
        if (manages) {
          const remove = el('button', 'link-button', t('Снести'));
          remove.type = 'button';
          confirming(remove, t('Точно снести?'), () => void act('flag/remove', { id: flag.id }));
          line.append(remove);
        }
        landList.append(line);
      }
      // Forts the alliance holds (Р-088): they are taken and lost on the map, not here.
      for (const fort of alliance.forts) {
        const line = el('div', 'caravans-line');
        const text = el('span', '', '');
        text.dataset.ready = '0';
        const pct = options.balance.forts[fort.type].productionPct;
        text.dataset.text = `${t(FORT_NAMES[fort.type])} · ${formatCoords(fort.x, fort.y)}${pct > 0 ? ` · +${pct} %` : ''}`;
        line.append(text);
        landList.append(line);
      }

      memberList.textContent = '';
      for (const member of alliance.roster) {
        const row = el('article', 'b-row');
        const head = el('div', 'b-head');
        const who = el('h3', 'ava-who');
        who.append(avatarEl(member.avatar, member.name), member.me ? t`${member.name} (вы)` : member.name);
        head.append(who, el('span', 'b-level', rankText(member.rank)));
        row.append(head, el('div', 'b-note', t`Замок ур. ${member.castleLevel} · клетка ${formatCoords(member.x, member.y)}`));
        const at = { x: member.x, y: member.y };
        const actions = el('div', 'info-links');
        if (!member.me && options.onWrite) {
          const write = el('button', 'link-button', t('Написать'));
          write.type = 'button';
          write.addEventListener('click', () => options.onWrite?.(at.x, at.y));
          actions.append(write);
        }
        // Ranks move one step at a time, only below one's own (Р-143).
        const up = (member.rank + 1) as AllianceRank;
        const down = (member.rank - 1) as AllianceRank;
        if (!member.me && canSetRank(alliance.rank, member.rank, up)) {
          const raise = el('button', 'link-button', t`Повысить до R${up}`);
          raise.type = 'button';
          raise.addEventListener('click', () => void act('rank', { ...at, rank: up }));
          actions.append(raise);
        }
        if (!member.me && member.rank > 1 && canSetRank(alliance.rank, member.rank, down)) {
          const lower = el('button', 'link-button', t`Понизить до R${down}`);
          lower.type = 'button';
          lower.addEventListener('click', () => void act('rank', { ...at, rank: down }));
          actions.append(lower);
        }
        if (!member.me && alliance.rank === LEADER_RANK) {
          const crown = el('button', 'link-button', t('Передать лидерство'));
          crown.type = 'button';
          confirming(crown, t('Точно передать?'), () => void act('transfer', at));
          actions.append(crown);
        }
        if (!member.me && canKick(alliance.rank, member.rank)) {
          const kick = el('button', 'link-button', t('Исключить'));
          kick.type = 'button';
          confirming(kick, t('Точно исключить?'), () => void act('kick', at));
          actions.append(kick);
        }
        if (actions.childElementCount > 0) row.append(actions);
        memberList.append(row);
      }
    }

    renderPoints(now);
    renderShop(now);
    renderCenter(alliance.centerLevel, alliance.trophies, manages);
    renderRallies();

    const helpable = alliance.helps.filter((h) => !h.mine && !h.helped).length;
    helpAll.hidden = helpable < 2;
    helpList.hidden = alliance.helps.length === 0;
    setText(
      helpHint,
      alliance.helps.length === 0
        ? t('Никто не просит помощи. Попросить можно в городе, когда идёт стройка, и на вкладке «Наука».')
        : helpable > 0
          ? t('Каждое нажатие сокращает чужой таймер.')
          : t('Всем, кому можно, вы уже помогли.'),
    );
    for (const line of helpList.children) {
      const text = line.firstElementChild as HTMLElement;
      const left = Number(text.dataset.finish) - now;
      setText(text, t`${text.dataset.text} · осталось ${formatDuration(Math.max(0, left))}`);
    }
    const speed = options.balance.territory.speedBonusPct;
    setText(
      landHint,
      t`Знамён ${alliance.flags.length} из ${alliance.flagLimit}. По своей земле марши идут на ${speed} % быстрее.` +
        (alliance.forts.length > 0
          ? ' ' + t`Фортов: ${alliance.forts.length}, добыча всех участников +${alliance.fortPct} %.`
          : ' ' + t('Форты и крепости на карте берут сбором: они дают добычу всему альянсу.')) +
        (manages ? ' ' + t('Чтобы поставить знамя, нажмите на пустую клетку карты.') : ''),
    );
    landList.hidden = alliance.flags.length === 0 && alliance.forts.length === 0;
    for (const line of landList.children) {
      const text = line.firstElementChild as HTMLElement;
      const left = Number(text.dataset.ready) - now;
      setText(text, left > 0 ? t`${text.dataset.text} · строится ещё ${formatDuration(left)}` : text.dataset.text ?? '');
    }
    requestCard.hidden = alliance.requests.length === 0;
    renderChat();
  }

  let giftSignature = '';
  let pointsLogSignature = '';
  /** The points card: the treasury, the player's own points, the leader's form, the journal. */
  function renderPoints(now: number): void {
    const alliance = view!.alliance!;
    const { points } = options.balance.alliance;
    const city = store.view().city;
    setText(pointsTreasury, t`В казне: ${formatAmount(alliance.points)}`);
    setText(pointsMine, t`У вас: ${formatAmount(allyPoints(city))} · за помощь сегодня ${helpPointsToday(city, now)} из ${points.helpDailyCap}`);
    setText(
      pointsHint,
      alliance.rank === LEADER_RANK
        ? t('Казна пополняется за боссов, форты и ворота, отбитые у чудовищ, и за цели мероприятий участников. Раздаёте очки вы; каждый тратит свои в магазине.')
        : t`Казна пополняется за боссов, форты и ворота, отбитые у чудовищ, и за цели мероприятий участников. Очки из казны раздаёт лидер. За каждую помощь союзнику вы сами получаете ${points.perHelp}.`,
    );
    giftBox.hidden = alliance.rank !== LEADER_RANK;
    // The list of members is rebuilt only when the roster changes: a choice must not jump under the finger.
    const signature = JSON.stringify(alliance.roster.map((m) => [m.name, m.x, m.y]));
    if (signature !== giftSignature) {
      giftSignature = signature;
      const chosen = giftWho.value;
      giftWho.textContent = '';
      for (const member of alliance.roster) {
        const option = el('option', '', member.me ? t`${member.name} (вы)` : member.name);
        option.value = `${member.x}:${member.y}`;
        giftWho.append(option);
      }
      if ([...giftWho.options].some((o) => o.value === chosen)) giftWho.value = chosen;
    }
    const logSignature = JSON.stringify(alliance.pointsLog.slice(0, 10));
    if (logSignature !== pointsLogSignature) {
      pointsLogSignature = logSignature;
      pointsLog.textContent = '';
      for (const line of alliance.pointsLog.slice(0, 10)) {
        const amount = formatAmount(line.amount);
        const text =
          line.kind === 'gift'
            ? line.name
              ? t`Подарок лидера: ${line.name}, ${amount}`
              : t`Подарок лидера: всем по ${amount}`
            : line.kind === 'boss'
              ? t`+${amount} · босс, сбор игрока ${line.name}`
              : line.kind === 'fort'
                ? t`+${amount} · отбито у чудовищ, сбор игрока ${line.name}`
                : t`+${amount} · цель мероприятия, ${line.name}`;
        pointsLog.append(el('div', 'b-note', text));
      }
    }
    pointsLog.hidden = alliance.pointsLog.length === 0;
    setText(shopToggle, shopCard.hidden ? t('Магазин альянса') : t('Скрыть магазин'));
  }

  let shopSignature = '';
  /** The shop card: each lot with its price and how many are left today. */
  function renderShop(now: number): void {
    if (shopCard.hidden) return;
    const { balance } = options;
    const city = store.view().city;
    const mine = allyPoints(city);
    setText(shopHint, t`Ваши очки: ${formatAmount(mine)}. Предметы ложатся в инвентарь, ресурсы — сразу в замок. Дневные пределы обновляются в 00:00 UTC, недельные — в понедельник.`);
    const signature = JSON.stringify([mine, city.allyShop ?? null, city.allyShopWeek ?? null, Math.floor(now / 86_400_000)]);
    if (signature === shopSignature) return;
    shopSignature = signature;
    shopList.textContent = '';
    for (const lot of balance.alliance.shop) {
      const name = lotName(lot);
      if (name === null) continue;
      const limit = lotLimit(lot);
      const left = limit - boughtOf(city, lot, now);
      const row = el('article', 'b-row');
      const head = el('div', 'b-head');
      head.append(el('h3', '', name), el('span', 'b-level', t`${formatAmount(lot.price)} оч.`));
      const line = el('div', 'b-action');
      const note = el('div', 'b-note', lot.weekly !== undefined ? t`На этой неделе осталось ${left} из ${limit}` : t`Сегодня осталось ${left} из ${limit}`);
      const buy = el('button', 'b-button', t('Купить'));
      buy.type = 'button';
      buy.disabled = left <= 0 || mine < lot.price;
      buy.addEventListener('click', () => void buyLot(lotId(lot), name, lot.item === undefined));
      line.append(note, buy);
      row.append(head, line);
      shopList.append(row);
    }
  }

  /** The item's name, or "Провиант за 2 ч добычи" for a resource lot (Р-153). Null for an item the table no longer has. */
  function lotName(lot: ShopLot): string | null {
    const { balance } = options;
    if (lot.item === undefined) return t`${balance.resources[lot.resource].name} за ${formatCompact(lot.hours)} ч добычи`;
    const def = itemDef(balance, lot.item);
    return def ? itemName(balance, def) : null;
  }

  async function buyLot(id: string, name: string, resources: boolean): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await store.run(() => api.buyAllianceItem(id));
      showToast(resources ? t`Куплено: ${name}. Ресурсы уже в замке` : t`Куплено: ${name}. Предмет в инвентаре`);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'network';
      showToast(t(ERROR_TEXT[code] ?? 'Не получилось. Попробуйте ещё раз'));
    } finally {
      busy = false;
      shopSignature = '';
      render();
    }
  }

  /** The leader's gift: to the chosen member, or the same to each. */
  function gift(all: boolean): void {
    const amount = Number(giftAmount.value);
    if (!Number.isInteger(amount) || amount < 1) return showToast(t(ERROR_TEXT.bad_amount!));
    const [x, y] = giftWho.value.split(':').map(Number);
    void act('points/give', all ? { all: true, amount } : { x, y, amount }).then((done) => {
      if (done) {
        giftAmount.value = '';
        showToast(t('Очки выданы'));
      }
    });
  }

  /** The centre card: what it gives now, what the next level costs and gives, and who may raise it. */
  function renderCenter(level: number, trophies: number, manages: boolean): void {
    const { balance } = options;
    const top = centerMaxLevel(balance);
    const pct = Math.round(allianceMarchBonus(balance, level) * 100);
    setText(centerLevel, level > 0 ? t`Уровень ${level} из ${top}: поход каждого участника больше на ${pct} %` : t`Уровень 0 из ${top}: центр ещё не построен`);
    const price = centerPrice(balance, level);
    if (price === null) {
      setText(centerNext, t`Центр на высшем уровне. Трофеев в казне: ${trophies}`);
    } else {
      const next = Math.round(allianceMarchBonus(balance, level + 1) * 100);
      setText(centerNext, t`Трофеев в казне: ${trophies} из ${price}. Следующий уровень: поход +${next} %`);
    }
    setText(centerHint, t('Трофеи падают с боссов на карте. На босса объявляют сбор с карты, как на замок; трофеи получает альянс вождя.'));
    centerButton.hidden = !manages || price === null;
    centerButton.disabled = price === null || trophies < price;
  }

  let ralliesSignature = '';
  /** The army the player would send to the rally: his strongest soldiers, as many as the march and the rally take. */
  function joinPlan(rally: RallyView, now: number): { label: string; enabled: boolean; troops: Record<string, number> } {
    const { balance } = options;
    const city = advance(store.view().city, balance, now);
    const room = Math.min(marchSizeOf(city, balance, store.view().alliance?.centerLevel ?? 0), rally.capacity - rally.soldiers);
    const army = clampArmy(balance, city.troops ?? {}, city.troops, room);
    const soldiers = armySize(army);
    const busySlots = store.view().marches.filter(isArmyMarch).length;
    const home = store.view().position;
    const road = roadBetween(home, { x: rally.fromX, y: rally.fromY }, store.view().shutGates);
    const travel = armyTravelMs(balance, city, army, road ?? tileDistance(home.x, home.y, rally.fromX, rally.fromY));
    if (road === null) return { label: t('Дорога закрыта чужими воротами'), enabled: false, troops: army };
    if (rally.soldiers >= rally.capacity) return { label: t('Сбор полон'), enabled: false, troops: army };
    if (armySize(city.troops) === 0) return { label: t('Нет войска'), enabled: false, troops: army };
    if (busySlots >= armyMarchSlots(balance, city)) return { label: t('Все походы заняты'), enabled: false, troops: army };
    if (now + travel >= rally.departAt) return { label: t`Не успеть: дорога ${formatDuration(travel)}`, enabled: false, troops: army };
    return { label: t`Присоединиться: ${counted(soldiers, SOLDIERS)} · дорога ${formatDuration(travel)}`, enabled: soldiers > 0, troops: army };
  }

  function renderRallies(): void {
    const now = performance.now() + ralliesClock;
    setText(
      rallyHint,
      rallies.length === 0
        ? t('Сборов нет. Объявить сбор на чужой замок или на босса можно с карты: нужно посольство.')
        : t('Войска союзников идут к замку вождя и выступают вместе в назначенное время.'),
    );
    // Rebuilt when the rallies change or the minute does: the buttons say how long the road is.
    const state = store.view();
    const signature = JSON.stringify([rallies, Math.floor(now / 60_000), state.marches.map((m) => `${m.id}:${m.state}`), armySize(state.city.troops)]);
    if (signature === ralliesSignature) {
      for (const line of rallyList.querySelectorAll<HTMLElement>('[data-until]')) {
        const left = Math.max(0, Number(line.dataset.until) - now);
        setText(line, `${line.dataset.text} ${formatDuration(left)}`);
      }
      return;
    }
    ralliesSignature = signature;
    rallyList.textContent = '';
    for (const rally of rallies) {
      const row = el('article', 'b-row rally-row');
      const head = el('div', 'b-head');
      const who = rally.mine ? t('Ваш сбор') : t`Сбор игрока ${rally.leaderName}`;
      // A boss is named by the table in Russian, a fort by the map; a castle by its owner.
      const target = rally.boss || rally.fort ? t(rally.targetName) : rally.targetName;
      head.append(el('h3', '', t`${who} → ${target}`), el('span', 'b-level', `${rally.soldiers} / ${rally.capacity}`));
      const aim = rally.fort
        ? t`Цель: ${t(rally.targetName).toLowerCase()} · ${formatCoords(rally.x, rally.y)}. Сбор у замка ${formatCoords(rally.fromX, rally.fromY)}`
        : rally.boss
        ? t`Цель: босс ур. ${rally.targetLevel} · ${formatCoords(rally.x, rally.y)}. Сбор у замка ${formatCoords(rally.fromX, rally.fromY)}`
        : t`Цель: замок ур. ${rally.targetLevel} · ${formatCoords(rally.x, rally.y)}. Сбор у замка ${formatCoords(rally.fromX, rally.fromY)}`;
      row.append(head, el('div', 'b-note', aim));
      const time = el('div', 'b-note');
      time.dataset.until = String(rally.state === 'waiting' ? rally.departAt : rally.arriveAt);
      time.dataset.text = rally.state === 'waiting' ? t('Выступит через') : t('В пути, удар через');
      setText(time, `${time.dataset.text} ${formatDuration(Math.max(0, Number(time.dataset.until) - now))}`);
      row.append(time);
      const members = rally.members.map((m) => {
        const name = m.me ? t('вы') : m.name;
        return m.arrived ? `${name} ${m.soldiers}` : t`${name} ${m.soldiers} (в пути)`;
      });
      row.append(el('div', 'b-note', t`Участники: ${members.join(', ')}`));
      if (rally.state === 'waiting') {
        const actions = el('div', 'info-links');
        if (rally.mine) {
          const cancel = el('button', 'link-button', t('Отменить сбор'));
          cancel.type = 'button';
          confirming(cancel, t('Точно отменить?'), () => void rallyAct(() => api.recall(rally.id)));
          actions.append(cancel);
        } else if (rally.joined) {
          const own = state.marches.find((m) => m.rallyId === rally.id && m.state !== 'returning');
          if (own) {
            const back = el('button', 'link-button', t('Забрать войско'));
            back.type = 'button';
            back.addEventListener('click', () => void rallyAct(() => api.recall(own.id)));
            actions.append(back);
          }
        } else {
          const plan = joinPlan(rally, now);
          const join = el('button', 'b-button rally-join', plan.label);
          join.type = 'button';
          join.disabled = !plan.enabled;
          join.addEventListener('click', () => void rallyAct(() => api.joinRally(rally.id, plan.troops)));
          actions.append(join);
        }
        row.append(actions);
      }
      rallyList.append(row);
    }
  }

  function render(): void {
    if (!view) {
      setText(title, t('Загрузка…'));
      outside.hidden = true;
      inside.hidden = true;
      return;
    }
    const alliance = view.alliance;
    outside.hidden = alliance !== null;
    inside.hidden = alliance === null;
    if (alliance) {
      setText(title, t('Ваш альянс'));
      // The server's clock at the moment of the answer, moved on by the time that has passed here.
      renderInside(view.now + (performance.now() - viewAt));
      return;
    }
    setText(title, t('Вы пока не в альянсе'));
    insideSignature = '';
    const embassy = options.balance.buildings.embassy;
    foundName.hidden = foundTag.hidden = foundOpenLabel.hidden = foundButton.hidden = !view.canFound;
    embassyButton.hidden = view.canFound;
    setText(
      foundHint,
      view.canFound
        ? t('Название и тег увидят все: тег стоит на карте перед именами участников.')
        : t`Чтобы основать альянс, постройте посольство. Оно открывается на ${embassy.unlockCastleLevel} уровне замка. Вступить в чужой альянс можно и без него.`,
    );
    renderList();
  }

  // ---- Buttons
  foundButton.addEventListener('click', () => {
    void act('create', { name: foundName.value, tag: foundTag.value, open: foundOpen.checked }).then((done) => {
      if (done) foundName.value = foundTag.value = '';
    });
  });
  noticeButton.addEventListener('click', () => {
    const editing = noticeEdit.hidden;
    noticeEdit.hidden = noticeSave.hidden = !editing;
    if (editing) {
      noticeEdit.value = view?.alliance?.notice ?? '';
      noticeEdit.focus();
    }
  });
  noticeSave.addEventListener('click', () => {
    void act('settings', { notice: noticeEdit.value }).then((done) => {
      if (done) noticeEdit.hidden = noticeSave.hidden = true;
    });
  });
  doorButton.addEventListener('click', () => void act('settings', { open: !(view?.alliance?.open ?? true) }));
  helpAll.addEventListener('click', () => void act('help/all'));
  centerButton.addEventListener('click', () => void act('center'));
  giftOne.addEventListener('click', () => gift(false));
  confirming(giftAll, t('Точно выдать каждому?'), () => gift(true));
  shopToggle.addEventListener('click', () => {
    shopCard.hidden = !shopCard.hidden;
    shopSignature = '';
    render();
  });
  confirming(leaveButton, t('Точно покинуть альянс?'), () => {
    void act('leave').then((done) => {
      if (done) messages = [];
    });
  });
  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text || busy) return;
    busy = true;
    api
      .say(text)
      .then(() => {
        chatInput.value = '';
        nextChatAt = 0;
      })
      .catch((error: unknown) => {
        const code = error instanceof ApiError ? error.code : 'network';
        showToast(t(ERROR_TEXT[code] ?? 'Не получилось отправить'));
      })
      .finally(() => {
        busy = false;
      });
  });

  function tick(): void {
    // A window nobody looks at asks for nothing.
    if (document.visibilityState === 'hidden') return;
    const nowMs = performance.now();
    const live = store.live.connected();
    if (nowMs >= nextViewAt) {
      nextViewAt = nowMs + (live ? LIVE_REFRESH_MS : VIEW_REFRESH_MS);
      loadView();
    }
    if (view && !view.alliance) loadList();
    if (view?.alliance && nowMs >= nextChatAt) {
      nextChatAt = nowMs + (live ? LIVE_REFRESH_MS : CHAT_REFRESH_MS);
      loadChat();
    }
    render();
    // The marks on the tabs and the timers of the city live on while this screen is open.
    store.poll();
  }

  render();
  return {
    show() {
      if (visible) return;
      visible = true;
      root.hidden = false;
      nextViewAt = 0;
      nextChatAt = 0;
      listFor = null;
      tick();
      timer = setInterval(tick, 500);
    },
    hide() {
      visible = false;
      root.hidden = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
