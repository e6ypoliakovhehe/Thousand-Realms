import type { Balance } from '../../shared/src/balance/types.ts';
import { formatDuration } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import type { ChatMessageView, DmChatView } from '../../shared/src/protocol.ts';
import { ApiError } from './api.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { avatarEl, isUploaded } from './avatars.ts';
import { icon } from './icons.ts';
import type { GameStore } from './store.ts';

/**
 * The chats: the strip above the tab bar with the last word said, and the sheet it opens with
 * three tabs, the world chat that every player reads, the chat of the player's alliance and the
 * player's private conversations (Р-142). The alliance screen keeps its own chat card; both read
 * the same messages from the server.
 */

export interface ChatSheet {
  /** The strip above the tab bar: always there, the world chat is everybody's. */
  strip: HTMLButtonElement;
  sheet: HTMLElement;
  close(): void;
  /** Opens a private conversation with the owner of the castle on the tile. */
  writeTo(x: number, y: number): void;
}

export interface ChatSheetOptions {
  balance: Balance;
  api: Api;
  store: GameStore;
  /** Another sheet of the HUD must close: this one opens. */
  onOpen: () => void;
  /** The player has read the alliance chat up to this message: its mark on the tab goes. */
  onChatSeen: (allianceId: number, messageId: number) => void;
}

type Tab = 'world' | 'alliance' | 'dm';

const ERROR_TEXT: Record<string, string> = {
  too_fast: 'Не так быстро: подождите пару секунд',
  muted: 'Чат для вас закрыт за нарушение правил. Вопросы — боту командой /support',
  bad_text: 'Текст пуст или не подходит',
  not_in_alliance: 'Вы не в альянсе',
  already_reported: 'Вы уже пожаловались на это сообщение',
  own_message: 'На своё сообщение жаловаться нельзя',
  no_message: 'Этого сообщения уже нет',
  no_chat: 'Этого разговора уже нет',
  no_player: 'Этого игрока уже нет',
  blocked: 'Игрок закрыл вам дорогу: писать ему нельзя',
  you_blocked: 'Вы заблокировали этого игрока. Разблокируйте, чтобы написать',
  too_many_new: 'На сегодня новых разговоров хватит: продолжите завтра',
  fogged: 'Замок скрыт туманом',
  network: 'Нет связи с сервером',
};

/** While the sheet is open on a chat it is asked this often; with the live channel the server says when. */
const OPEN_REFRESH_MS = 4000;
/** The strip alone is asked this often without the live channel, and now and then with it. */
const STRIP_REFRESH_MS = 30_000;
const LIVE_REFRESH_MS = 120_000;
const RETRY_MS = 20_000;
/** Pages that only show the strip of the world chat come for a new word within this time, not all at once. */
const WORLD_SPREAD_MS = 1500;

interface Feed {
  messages: ChatMessageView[];
  /** The alliance the messages are of; 0 for the world chat. For a private conversation, its id. */
  of: number;
  busy: boolean;
  nextAt: number;
}

export function createChatSheet(options: ChatSheetOptions): ChatSheet {
  const { api, store, balance } = options;
  const keep = balance.alliance.chatKeep;

  const strip = el('button', 'hud-chat');
  strip.type = 'button';
  strip.setAttribute('aria-label', t('Чат'));
  const stripWhere = el('span', 'hud-chat-where');
  const stripText = el('span', 'hud-chat-text');
  const stripDot = el('span', 'chat-dot');
  strip.append(icon('i-chat', 'hud-chat-icon'), stripWhere, stripText, stripDot);

  const sheet = el('div', 'hud-plate hud-sheet chat-sheet');
  sheet.hidden = true;
  const head = el('div', 'hud-sheet-row');
  const worldTab = el('button', 'hud-sheet-button rank-tab', t('Мир'));
  const allianceTab = el('button', 'hud-sheet-button rank-tab', t('Альянс'));
  const dmTab = el('button', 'hud-sheet-button rank-tab', t('Личные'));
  const dmTabDot = el('span', 'chat-dot');
  dmTab.append(dmTabDot);
  const closeButton = el('button', 'chat-close');
  closeButton.setAttribute('aria-label', t('Закрыть'));
  closeButton.append(icon('i-close'));
  for (const button of [worldTab, allianceTab, dmTab, closeButton]) button.type = 'button';
  head.append(worldTab, allianceTab, dmTab, closeButton);
  // An open private conversation: back to the list, the other player's name, the block.
  const dmHead = el('div', 'chat-dm-head');
  const dmBack = el('button', 'link-button chat-dm-back', t('‹ Назад'));
  const dmName = el('span', 'chat-dm-name');
  const dmBlock = el('button', 'link-button chat-dm-block');
  for (const button of [dmBack, dmBlock]) button.type = 'button';
  dmHead.append(dmBack, dmName, dmBlock);
  dmHead.hidden = true;
  const box = el('div', 'chat-box chat-sheet-box');
  const form = el('form', 'chat-form');
  const input = el('input', 'text-input');
  input.maxLength = 300;
  input.autocomplete = 'off';
  const send = el('button', 'b-button', t('Отправить'));
  send.type = 'submit';
  form.append(input, send);
  const toast = el('p', 'hud-sheet-text chat-toast');
  toast.hidden = true;
  sheet.append(head, dmHead, box, form, toast);

  const world: Feed = { messages: [], of: 0, busy: false, nextAt: 0 };
  const ally: Feed = { messages: [], of: 0, busy: false, nextAt: 0 };
  /** The open private conversation: `of` is its id, 0 while the list is shown. */
  const dm: Feed = { messages: [], of: 0, busy: false, nextAt: 0 };
  let dmChats: DmChatView[] = [];
  let dmListBusy = false;
  let dmListNextAt = 0;
  /** The newest private message the list was asked for after; a newer one in the answers means news. */
  let dmKnownLast = -1;
  let tab: Tab = 'world';
  let sending = false;

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function showToast(text: string): void {
    toast.textContent = text;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3000);
  }
  const errorText = (error: unknown, fallback: string): string => {
    const text = ERROR_TEXT[error instanceof ApiError ? error.code : 'network'];
    return text ? t(text) : fallback;
  };

  const allianceId = (): number => store.view().alliance?.id ?? 0;
  const feedOf = (which: Tab): Feed => (which === 'world' ? world : which === 'alliance' ? ally : dm);
  const open = (): boolean => !sheet.hidden;
  const gap = (watching: boolean): number => (store.live.connected() ? LIVE_REFRESH_MS : watching ? OPEN_REFRESH_MS : STRIP_REFRESH_MS);
  const dmUnread = (): number => store.view().dm?.unread ?? 0;
  const currentDm = (): DmChatView | undefined => dmChats.find((c) => c.id === dm.of);

  function load(which: Tab): void {
    const feed = feedOf(which);
    const of = which === 'world' ? 0 : which === 'alliance' ? allianceId() : dm.of;
    if (feed.busy) return;
    if (which !== 'world' && of === 0) return;
    // Another alliance or another conversation: its chat starts from nothing.
    if (feed.of !== of) {
      feed.of = of;
      feed.messages = [];
    }
    feed.busy = true;
    const after = feed.messages.length > 0 ? feed.messages[feed.messages.length - 1]!.id : 0;
    (which === 'world' ? api.worldChat(after) : which === 'alliance' ? api.chat(after) : api.dmMessages(of, after))
      .then((fresh) => {
        feed.nextAt = performance.now() + gap(open() && tab === which);
        if (feed.of !== of || fresh.length === 0) return;
        const known = new Set(feed.messages.map((m) => m.id));
        feed.messages = [...feed.messages, ...fresh.filter((m) => !known.has(m.id))].slice(-keep);
        render();
      })
      .catch(() => {
        feed.nextAt = performance.now() + RETRY_MS;
      })
      .finally(() => {
        feed.busy = false;
      });
  }

  /** The list of private conversations. */
  function loadDmList(): void {
    if (dmListBusy) return;
    dmListBusy = true;
    const known = store.view().dm?.lastId ?? 0;
    api
      .dmList()
      .then((chats) => {
        dmChats = chats;
        dmKnownLast = Math.max(dmKnownLast, known);
        dmListNextAt = performance.now() + gap(open() && tab === 'dm');
        render();
      })
      .catch(() => {
        dmListNextAt = performance.now() + RETRY_MS;
      })
      .finally(() => {
        dmListBusy = false;
      });
  }

  function showSheet(): void {
    if (open()) return;
    options.onOpen();
    sheet.hidden = false;
    boxSignature = '?';
  }

  /** Shows the conversation in the sheet, the sheet open on the private tab. */
  function enterDm(chat: DmChatView): void {
    dmChats = dmChats.some((c) => c.id === chat.id) ? dmChats.map((c) => (c.id === chat.id ? chat : c)) : [chat, ...dmChats];
    if (dm.of !== chat.id) {
      dm.of = chat.id;
      dm.messages = [];
      dm.nextAt = 0;
    }
    showSheet();
    boxSignature = '?';
    choose('dm');
  }

  function startDm(target: { x: number; y: number } | { message: number }): void {
    api
      .dmOpen(target)
      .then(enterDm)
      .catch((error: unknown) => {
        showSheet();
        choose(tab);
        showToast(errorText(error, t('Не получилось открыть разговор')));
      });
  }

  // ---- The strip: the newest word of the two common chats, and a dot for private words not read
  function renderStrip(): void {
    const last = (feed: Feed): ChatMessageView | undefined => feed.messages[feed.messages.length - 1];
    const w = last(world);
    const a = allianceId() !== 0 && ally.of === allianceId() ? last(ally) : undefined;
    const shown = a && (!w || a.at >= w.at) ? a : w;
    setText(stripWhere, shown === a && a ? t('Альянс') : t('Мир'));
    setText(stripText, shown ? `${shown.mine ? t('Вы') : shown.name}: ${shown.text}` : t('Чат мира: напишите первым'));
    // The mark is the server's: the same on every device of the player.
    stripDot.hidden = dmUnread() === 0;
    dmTabDot.hidden = dmUnread() === 0;
  }

  // ---- The sheet
  let boxSignature = '?';
  function renderBox(): void {
    if (tab === 'dm' && dm.of === 0) return renderDmList();
    const feed = feedOf(tab);
    const messages = tab === 'alliance' && ally.of !== allianceId() ? [] : feed.messages;
    const signature = `${tab}:${tab === 'dm' ? dm.of : ''}:${messages.map((m) => m.id).join()}`;
    if (signature === boxSignature) return;
    const sameTab = boxSignature.startsWith(`${tab}:${tab === 'dm' ? dm.of : ''}:`);
    boxSignature = signature;
    const atBottom = !sameTab || box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
    box.textContent = '';
    if (messages.length === 0) box.append(el('div', 'chat-empty', t('Здесь пока тихо. Напишите первым.')));
    for (const message of messages) box.append(line(message));
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  function renderDmList(): void {
    const signature = `list:${dmChats.map((c) => `${c.id}.${c.at}.${c.unread ? 1 : 0}.${c.avatar ?? ''}.${c.text}`).join()}`;
    if (signature === boxSignature) return;
    boxSignature = signature;
    box.textContent = '';
    box.scrollTop = 0;
    if (dmChats.length === 0) {
      box.append(el('div', 'chat-empty', t('Личных разговоров пока нет. Нажмите на сообщение игрока в чате или на его замок на карте, чтобы написать ему.')));
      return;
    }
    for (const chat of dmChats) {
      const row = el('button', chat.unread ? 'mail-row chat-dm-row mail-unread' : 'mail-row chat-dm-row');
      row.type = 'button';
      const text = el('span', 'mail-row-text');
      const said = chat.text ? (chat.mine ? `${t('Вы')}: ${chat.text}` : chat.text) : t('Пока ни слова');
      text.append(el('span', 'mail-row-subject', chat.name), el('span', 'chat-dm-last', said));
      row.append(avatarEl(chat.avatar, chat.name, 'ava-m'), text);
      if (chat.at > 0) row.append(el('span', 'mail-row-age', t`${formatDuration(Math.max(0, store.now() - chat.at))} назад`));
      row.addEventListener('click', () => enterDm(chat));
      box.append(row);
    }
  }

  function line(message: ChatMessageView): HTMLElement {
    const row = el('div', message.mine ? 'chat-line chat-mine' : 'chat-line');
    row.append(avatarEl(message.avatar, message.name), el('span', 'chat-name', message.mine ? t('Вы') : message.name), el('span', 'chat-text', message.text));
    if (message.mine) return row;
    // A tap on another's message offers to write to him in private and to report it to the owner of the game.
    const actions = el('div', 'chat-actions');
    actions.hidden = true;
    if (tab !== 'dm') {
      const write = el('button', 'chat-report chat-write', t('Написать лично'));
      write.type = 'button';
      write.addEventListener('click', () => {
        actions.hidden = true;
        startDm({ message: message.id });
      });
      actions.append(write);
    }
    const report = el('button', 'chat-report', t('Пожаловаться'));
    report.type = 'button';
    actions.append(report);
    // A picture of the writer's own may be reported apart from his words (Р-144).
    if (isUploaded(message.avatar)) {
      const reportAvatar = el('button', 'chat-report', t('Пожаловаться на аватар'));
      reportAvatar.type = 'button';
      reportAvatar.addEventListener('click', () => {
        reportAvatar.disabled = true;
        api
          .reportAvatar({ message: message.id })
          .then(() => {
            showToast(t('Жалоба отправлена. Спасибо!'));
            actions.hidden = true;
          })
          .catch((error: unknown) => showToast(errorText(error, t('Не получилось отправить'))))
          .finally(() => {
            reportAvatar.disabled = false;
          });
      });
      actions.append(reportAvatar);
    }
    row.addEventListener('click', (event) => {
      if (!(event.target instanceof Node && actions.contains(event.target))) actions.hidden = !actions.hidden;
    });
    report.addEventListener('click', () => {
      report.disabled = true;
      api
        .reportMessage(message.id)
        .then(() => {
          showToast(t('Жалоба отправлена. Спасибо!'));
          actions.hidden = true;
        })
        .catch((error: unknown) => showToast(errorText(error, t('Не получилось отправить'))))
        .finally(() => {
          report.disabled = false;
        });
    });
    row.append(actions);
    return row;
  }

  function render(): void {
    renderStrip();
    const inAlliance = allianceId() !== 0;
    if (!inAlliance && tab === 'alliance') tab = 'world';
    allianceTab.hidden = !inAlliance;
    worldTab.classList.toggle('rank-tab-on', tab === 'world');
    allianceTab.classList.toggle('rank-tab-on', tab === 'alliance');
    dmTab.classList.toggle('rank-tab-on', tab === 'dm');
    const chat = tab === 'dm' ? currentDm() : undefined;
    dmHead.hidden = !chat;
    form.hidden = tab === 'dm' && !chat;
    if (chat) {
      setText(dmName, chat.name);
      setText(dmBlock, chat.blocked ? t('Разблокировать') : t('Заблокировать'));
    }
    input.placeholder = tab === 'world' ? t('Сообщение всем игрокам') : tab === 'alliance' ? t('Сообщение альянсу') : t('Личное сообщение');
    if (!open()) return;
    renderBox();
    if (tab === 'alliance' && ally.messages.length > 0) options.onChatSeen(ally.of, ally.messages[ally.messages.length - 1]!.id);
  }

  function choose(next: Tab): void {
    tab = next;
    feedOf(next).nextAt = 0;
    if (next === 'dm') dmListNextAt = 0;
    render();
    tick();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || sending) return;
    const which = tab;
    const to = dm.of;
    if (which === 'dm' && to === 0) return;
    sending = true;
    send.disabled = true;
    (which === 'world' ? api.sayWorld(text) : which === 'alliance' ? api.say(text) : api.dmSay(to, text))
      .then(() => {
        input.value = '';
        feedOf(which).nextAt = 0;
        if (which === 'dm') dmListNextAt = 0;
        tick();
      })
      .catch((error: unknown) => showToast(errorText(error, t('Не получилось отправить'))))
      .finally(() => {
        sending = false;
        send.disabled = false;
      });
  });

  strip.addEventListener('click', () => {
    if (open()) {
      sheet.hidden = true;
      return;
    }
    showSheet();
    // Private words not read yet come first; otherwise the sheet opens on the newer of the two chats the strip shows.
    const a = ally.messages[ally.messages.length - 1];
    const w = world.messages[world.messages.length - 1];
    if (dmUnread() > 0) {
      tab = 'dm';
      dm.of = 0;
    } else {
      tab = allianceId() !== 0 && ally.of === allianceId() && a && (!w || a.at >= w.at) ? 'alliance' : 'world';
    }
    choose(tab);
  });
  worldTab.addEventListener('click', () => choose('world'));
  allianceTab.addEventListener('click', () => choose('alliance'));
  const toDmList = (): void => {
    dm.of = 0;
    boxSignature = '?';
    choose('dm');
  };
  dmTab.addEventListener('click', toDmList);
  dmBack.addEventListener('click', toDmList);
  dmBlock.addEventListener('click', () => {
    const chat = currentDm();
    if (!chat) return;
    dmBlock.disabled = true;
    api
      .dmBlock(chat.id, !chat.blocked)
      .then((fresh) => {
        dmChats = dmChats.map((c) => (c.id === fresh.id ? fresh : c));
        showToast(fresh.blocked ? t('Игрок заблокирован: он не сможет вам писать') : t('Игрок разблокирован'));
        render();
      })
      .catch((error: unknown) => showToast(errorText(error, t('Не получилось'))))
      .finally(() => {
        dmBlock.disabled = false;
      });
  });
  closeButton.addEventListener('click', () => (sheet.hidden = true));

  // ---- When to ask
  function tick(): void {
    const now = performance.now();
    if (now >= world.nextAt) load('world');
    if (allianceId() !== 0 && now >= ally.nextAt) load('alliance');
    // Private conversations are asked for only while the player looks at them: the answers every
    // screen gets carry the unread mark.
    if (open() && tab === 'dm') {
      if (now >= dmListNextAt) loadDmList();
      if (dm.of !== 0 && now >= dm.nextAt) load('dm');
    }
  }
  // The alliance chat is asked for when the answers every screen gets say there is a newer word; so are private ones.
  store.subscribe(() => {
    const alliance = store.view().alliance;
    if (!alliance) {
      if (ally.of !== 0) {
        ally.of = 0;
        ally.messages = [];
      }
    } else if (alliance.id !== ally.of || alliance.lastMessageId > (ally.messages[ally.messages.length - 1]?.id ?? 0)) {
      ally.nextAt = 0;
    }
    const lastDm = store.view().dm?.lastId ?? 0;
    if (lastDm > dmKnownLast) {
      dmListNextAt = 0;
      if (dm.of !== 0 && lastDm > (dm.messages[dm.messages.length - 1]?.id ?? 0)) dm.nextAt = 0;
    }
    render();
    tick();
  });
  // Every page hears of a new word in the world chat at once: those that only show the strip come for it
  // spread over a second and a half, the one reading the world chat at once.
  store.live.on('world', () => {
    const reading = open() && tab === 'world';
    world.nextAt = Math.min(world.nextAt, performance.now() + (reading ? 0 : Math.random() * WORLD_SPREAD_MS));
    if (reading) tick();
  });
  store.live.on('chat', () => {
    ally.nextAt = 0;
    tick();
  });
  store.live.on('open', () => {
    world.nextAt = 0;
    ally.nextAt = 0;
    dmListNextAt = 0;
    dm.nextAt = 0;
    tick();
  });
  setInterval(tick, 1000);
  render();
  tick();

  return {
    strip,
    sheet,
    close() {
      sheet.hidden = true;
    },
    writeTo(x, y) {
      startDm({ x, y });
    },
  };
}
