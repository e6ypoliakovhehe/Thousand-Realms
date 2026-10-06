import type { Balance } from '../../shared/src/balance/types.ts';
import { t } from '../../shared/src/i18n.ts';
import type { ChatMessageView } from '../../shared/src/protocol.ts';
import { ApiError } from './api.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { GameStore } from './store.ts';

/**
 * The chats: the strip above the tab bar with the last word said, and the sheet it opens with
 * two tabs, the world chat that every player reads and the chat of the player's alliance. The
 * alliance screen keeps its own chat card; both read the same messages from the server.
 */

export interface ChatSheet {
  /** The strip above the tab bar: always there, the world chat is everybody's. */
  strip: HTMLButtonElement;
  sheet: HTMLElement;
  close(): void;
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

type Tab = 'world' | 'alliance';

const ERROR_TEXT: Record<string, string> = {
  too_fast: 'Не так быстро: подождите пару секунд',
  muted: 'Чат для вас закрыт за нарушение правил. Вопросы — боту командой /support',
  bad_text: 'Текст пуст или не подходит',
  not_in_alliance: 'Вы не в альянсе',
  already_reported: 'Вы уже пожаловались на это сообщение',
  own_message: 'На своё сообщение жаловаться нельзя',
  no_message: 'Этого сообщения уже нет',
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
  /** The alliance the messages are of; 0 for the world chat. */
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
  strip.append(icon('i-chat', 'hud-chat-icon'), stripWhere, stripText);

  const sheet = el('div', 'hud-plate hud-sheet chat-sheet');
  sheet.hidden = true;
  const head = el('div', 'hud-sheet-row');
  const worldTab = el('button', 'hud-sheet-button rank-tab', t('Мир'));
  const allianceTab = el('button', 'hud-sheet-button rank-tab', t('Альянс'));
  const closeButton = el('button', 'chat-close');
  closeButton.setAttribute('aria-label', t('Закрыть'));
  closeButton.append(icon('i-close'));
  for (const button of [worldTab, allianceTab, closeButton]) button.type = 'button';
  head.append(worldTab, allianceTab, closeButton);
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
  sheet.append(head, box, form, toast);

  const world: Feed = { messages: [], of: 0, busy: false, nextAt: 0 };
  const ally: Feed = { messages: [], of: 0, busy: false, nextAt: 0 };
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
  const feedOf = (which: Tab): Feed => (which === 'world' ? world : ally);
  const open = (): boolean => !sheet.hidden;
  const gap = (watching: boolean): number => (store.live.connected() ? LIVE_REFRESH_MS : watching ? OPEN_REFRESH_MS : STRIP_REFRESH_MS);

  function load(which: Tab): void {
    const feed = feedOf(which);
    const of = which === 'world' ? 0 : allianceId();
    if (feed.busy) return;
    if (which === 'alliance' && of === 0) return;
    // Another alliance: its chat starts from nothing.
    if (feed.of !== of) {
      feed.of = of;
      feed.messages = [];
    }
    feed.busy = true;
    const after = feed.messages.length > 0 ? feed.messages[feed.messages.length - 1]!.id : 0;
    (which === 'world' ? api.worldChat(after) : api.chat(after))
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

  // ---- The strip: the newest word of the two chats
  function renderStrip(): void {
    const last = (feed: Feed): ChatMessageView | undefined => feed.messages[feed.messages.length - 1];
    const w = last(world);
    const a = allianceId() !== 0 && ally.of === allianceId() ? last(ally) : undefined;
    const shown = a && (!w || a.at >= w.at) ? a : w;
    setText(stripWhere, shown === a && a ? t('Альянс') : t('Мир'));
    setText(stripText, shown ? `${shown.mine ? t('Вы') : shown.name}: ${shown.text}` : t('Чат мира: напишите первым'));
  }

  // ---- The sheet
  let boxSignature = '?';
  function renderBox(): void {
    const feed = feedOf(tab);
    const messages = tab === 'alliance' && ally.of !== allianceId() ? [] : feed.messages;
    const signature = `${tab}:${messages.map((m) => m.id).join()}`;
    if (signature === boxSignature) return;
    const sameTab = boxSignature.startsWith(`${tab}:`);
    boxSignature = signature;
    const atBottom = !sameTab || box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
    box.textContent = '';
    if (messages.length === 0) box.append(el('div', 'chat-empty', t('Здесь пока тихо. Напишите первым.')));
    for (const message of messages) box.append(line(message));
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  function line(message: ChatMessageView): HTMLElement {
    const row = el('div', message.mine ? 'chat-line chat-mine' : 'chat-line');
    row.append(el('span', 'chat-name', message.mine ? t('Вы') : message.name), el('span', 'chat-text', message.text));
    if (message.mine) return row;
    // A tap on another's message offers to report it to the owner of the game.
    const report = el('button', 'chat-report', t('Пожаловаться'));
    report.type = 'button';
    report.hidden = true;
    row.addEventListener('click', (event) => {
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
        .catch((error: unknown) => showToast(errorText(error, t('Не получилось отправить'))))
        .finally(() => {
          report.disabled = false;
        });
    });
    row.append(report);
    return row;
  }

  function render(): void {
    renderStrip();
    const inAlliance = allianceId() !== 0;
    if (!inAlliance && tab === 'alliance') tab = 'world';
    allianceTab.hidden = !inAlliance;
    worldTab.classList.toggle('rank-tab-on', tab === 'world');
    allianceTab.classList.toggle('rank-tab-on', tab === 'alliance');
    input.placeholder = tab === 'world' ? t('Сообщение всем игрокам') : t('Сообщение альянсу');
    if (!open()) return;
    renderBox();
    if (tab === 'alliance' && ally.messages.length > 0) options.onChatSeen(ally.of, ally.messages[ally.messages.length - 1]!.id);
  }

  function choose(next: Tab): void {
    tab = next;
    feedOf(next).nextAt = 0;
    render();
    tick();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    send.disabled = true;
    const which = tab;
    (which === 'world' ? api.sayWorld(text) : api.say(text))
      .then(() => {
        input.value = '';
        feedOf(which).nextAt = 0;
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
    options.onOpen();
    // The strip shows the newer of the two chats: the sheet opens on it.
    const a = ally.messages[ally.messages.length - 1];
    const w = world.messages[world.messages.length - 1];
    tab = allianceId() !== 0 && ally.of === allianceId() && a && (!w || a.at >= w.at) ? 'alliance' : 'world';
    sheet.hidden = false;
    boxSignature = '?';
    choose(tab);
  });
  worldTab.addEventListener('click', () => choose('world'));
  allianceTab.addEventListener('click', () => choose('alliance'));
  closeButton.addEventListener('click', () => (sheet.hidden = true));

  // ---- When to ask
  function tick(): void {
    const now = performance.now();
    if (now >= world.nextAt) load('world');
    if (allianceId() !== 0 && now >= ally.nextAt) load('alliance');
  }
  // The alliance chat is asked for when the answers every screen gets say there is a newer word.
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
  };
}
