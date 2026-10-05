import { ApiError, createApi, telegramInitData } from './api.ts';
import { chooseLang, confirmLang, initLang, localizeBalance, otherLang, settleLang } from './lang.ts';
import { remoteChunkSource } from './chunkSource.ts';
import { createAllianceScreen } from './screens/alliance.ts';
import { createArmyScreen } from './screens/army.ts';
import { createCityScreen } from './screens/city.ts';
import { createMapScreen } from './screens/map.ts';
import { createResearchScreen } from './screens/research.ts';
import { createGameStore } from './store.ts';
import { t } from '../../shared/src/i18n.ts';

/** Game entry point: log in, load the city, wire the two screens to the tab bar. */

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const START_ERRORS: Record<string, string> = {
  telegram_required: 'Откройте игру через бота в Telegram.',
  telegram_auth_disabled: 'Вход через Telegram ещё не настроен на сервере.',
  map_full: 'Карта заполнена. Попробуйте позже.',
  network: 'Нет связи с сервером. Проверьте интернет и откройте игру заново.',
  rate_limited: 'Сервер просит подождать. Откройте игру заново через минуту.',
};

/**
 * Inside Telegram: load its script, tell the app the page is ready and take the full height.
 * Login does not wait for it: the launch data is already in the URL.
 */
function loadTelegramSdk(): void {
  if (!telegramInitData()) return;
  const script = document.createElement('script');
  script.src = 'https://telegram.org/js/telegram-web-app.js';
  script.onload = () => {
    const app = (globalThis as { Telegram?: { WebApp?: { ready?: () => void; expand?: () => void } } }).Telegram?.WebApp;
    app?.ready?.();
    app?.expand?.();
  };
  document.head.append(script);
}

async function start(): Promise<void> {
  const splash = byId('splash');
  const api = createApi();

  loadTelegramSdk();

  initLang();
  splash.textContent = t('Вход…');
  try {
    await api.login();
  } catch (error) {
    // Launch data goes stale in a day, and a page reloaded after that cannot log in with it;
    // the session this device already holds may still be good.
    if (!(error instanceof ApiError && error.status === 401 && api.hasSession())) throw error;
  }
  // From here on the language is settled: every screen below is built in it.
  const tell = settleLang(api.serverLang());
  if (tell) void api.setLang(tell).then(confirmLang, () => {});
  const [balance, city, meta] = await Promise.all([
    api.balance().then(localizeBalance),
    api.city(),
    fetch('/api/map/meta').then((res) => {
      // Without the seed the map would be drawn of another world.
      if (!res.ok) throw new ApiError(res.status, res.status === 429 ? 'rate_limited' : `http_${res.status}`);
      return res.json() as Promise<{ seed: number }>;
    }),
  ]);

  const store = createGameStore(api, city);
  type TabName = 'city' | 'research' | 'army' | 'alliance' | 'map';
  let select = (_name: TabName): void => {};
  let onChatSeen = (_allianceId: number, _messageId: number): void => {};
  const cityScreen = createCityScreen({
    root: byId('screen-city'),
    balance,
    api,
    store,
    onOpenMap: () => select('map'),
    onOpenResearch: () => select('research'),
    onSwitchLang: () => {
      const lang = otherLang();
      // The server is told first, so the bot and the other devices switch too; the page reloads
      // whether it heard or not, and a choice it did not hear is sent again at the next start.
      void api.setLang(lang).then(
        () => chooseLang(lang, true),
        () => chooseLang(lang, false),
      );
    },
  });
  const researchScreen = createResearchScreen({
    root: byId('screen-research'),
    balance,
    api,
    store,
    onOpenCity: () => select('city'),
  });
  const armyScreen = createArmyScreen({
    root: byId('screen-army'),
    balance,
    api,
    store,
    onOpenCity: () => select('city'),
    onOpenMap: () => select('map'),
  });
  const allianceScreen = createAllianceScreen({
    root: byId('screen-alliance'),
    balance,
    api,
    store,
    onOpenCity: () => select('city'),
    onChatSeen: (allianceId, messageId) => onChatSeen(allianceId, messageId),
  });
  const mapScreen = createMapScreen({
    root: byId('screen-map'),
    source: remoteChunkSource(),
    seed: meta.seed,
    mode: t('сервер'),
    game: { balance, api, store },
  });

  const tabs: Record<TabName, HTMLButtonElement> = {
    city: byId<HTMLButtonElement>('tab-city'),
    research: byId<HTMLButtonElement>('tab-research'),
    army: byId<HTMLButtonElement>('tab-army'),
    alliance: byId<HTMLButtonElement>('tab-alliance'),
    map: byId<HTMLButtonElement>('tab-map'),
  };
  const screens = { city: cityScreen, research: researchScreen, army: armyScreen, alliance: allianceScreen, map: mapScreen };
  // A new battle report puts a mark on the army tab until the player opens it.
  let current: TabName = 'city';
  let seenReportId = store.view().lastReportId;
  // What the player has read in the chat is remembered on this device: a message that came while
  // the game was closed still puts the mark on the tab.
  const CHAT_SEEN_KEY = 'thegame.chatSeen';
  let chatSeen = { alliance: 0, id: 0 };
  try {
    const saved = JSON.parse(localStorage.getItem(CHAT_SEEN_KEY) ?? 'null') as { alliance?: unknown; id?: unknown } | null;
    if (saved && typeof saved.alliance === 'number' && typeof saved.id === 'number') chatSeen = { alliance: saved.alliance, id: saved.id };
  } catch {
    // No storage, or something else in it: every message counts as new.
  }
  onChatSeen = (allianceId, messageId) => {
    if (chatSeen.alliance === allianceId && messageId <= chatSeen.id) return;
    chatSeen = { alliance: allianceId, id: chatSeen.alliance === allianceId ? Math.max(chatSeen.id, messageId) : messageId };
    try {
      localStorage.setItem(CHAT_SEEN_KEY, JSON.stringify(chatSeen));
    } catch {
      // The mark then lives until the page is closed.
    }
    markNews();
  };
  const markNews = (): void => {
    if (current === 'army') seenReportId = store.view().lastReportId;
    tabs.army.classList.toggle('has-news', store.view().lastReportId > seenReportId);
    // An army marching on the castle is shown in the city: the mark stays until it arrives.
    tabs.city.classList.toggle('has-news', current !== 'city' && store.view().incoming.length > 0);
    // The alliance: somebody to help, somebody at the door, or words in the chat the player has not read.
    const alliance = store.view().alliance;
    const unread = alliance !== null && alliance.lastMessageId > (chatSeen.alliance === alliance.id ? chatSeen.id : 0);
    tabs.alliance.classList.toggle('has-news', alliance !== null && current !== 'alliance' && (alliance.toHelp > 0 || alliance.waiting > 0 || (alliance.rallies ?? 0) > 0 || unread));
  };
  store.subscribe(markNews);
  select = (name) => {
    current = name;
    markNews();
    byId('screen-map').hidden = name !== 'map';
    for (const tab of Object.keys(tabs) as TabName[]) {
      tabs[tab].classList.toggle('active', tab === name);
      // Hide the others first: a hidden screen stops its timers.
      if (tab !== name) screens[tab].hide();
    }
    screens[name].show();
  };
  for (const tab of Object.keys(tabs) as TabName[]) tabs[tab].addEventListener('click', () => select(tab));

  // A phone that slept shows old numbers: ask the server as soon as the game is visible again.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void store.refresh();
  });

  splash.hidden = true;
  byId('tabs').hidden = false;
  select('city');
}

start().catch((error: unknown) => {
  console.error(error);
  const splash = document.getElementById('splash');
  if (!splash) return;
  const code = error instanceof ApiError ? error.code : '';
  splash.textContent = t(START_ERRORS[code] ?? 'Не удалось запустить игру. Откройте её заново.');
  splash.hidden = false;
});
