import { ApiError, createApi, telegramInitData } from './api.ts';
import { chooseLang, confirmLang, initLang, localizeBalance, settleLang } from './lang.ts';
import { remoteChunkSource } from './chunkSource.ts';
import { createLive } from './live.ts';
import { mapEdition } from '../../shared/src/map/constants.ts';
import { createAllianceScreen } from './screens/alliance.ts';
import { createArmyScreen } from './screens/army.ts';
import { createCityScreen } from './screens/city.ts';
import { createItemsScreen } from './screens/items.ts';
import { createMailScreen } from './screens/mail.ts';
import { createQuestsScreen } from './screens/quests.ts';
import { createMapScreen } from './screens/map.ts';
import { createResearchScreen } from './screens/research.ts';
import { createSettingsScreen } from './screens/settings.ts';
import { createGameStore } from './store.ts';
import { createHud } from './hud.ts';
import { followWeek } from './week.ts';
import type { Hud, TabName } from './hud.ts';
import { installIcons } from './icons.ts';
import { installErrorReporting } from './errorReport.ts';
import { setUpApp } from './install.ts';
import { showLogin } from './login.ts';
import { syncPush } from './push.ts';
import { t } from '../../shared/src/i18n.ts';

/** Game entry point: log in, load the city, wire the screens to the HUD and its tab bar. */

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const START_ERRORS: Record<string, string> = {
  telegram_auth_disabled: 'Вход через Telegram ещё не настроен на сервере.',
  map_full: 'Карта заполнена. Попробуйте позже.',
  network: 'Нет связи с сервером. Игра войдёт сама, когда интернет вернётся.',
  rate_limited: 'Сервер просит подождать. Откройте игру заново через минуту.',
  banned: 'Аккаунт заблокирован за нарушение правил. Вопросы — боту командой /support.',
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

/** What the player is told about a link that ties Telegram to his account (Р-092). */
const LOGIN_NOTICES: Record<string, string> = {
  telegram_linked: 'Telegram привязан к аккаунту: теперь бот пишет сюда, а кристаллы можно покупать за Stars.',
  telegram_taken: 'У этого Telegram уже есть свой замок, поэтому он не привязан. Вы вошли в замок этого Telegram.',
  link_expired: 'Ссылка для привязки устарела. Получите новую в листе игрока в браузере.',
};

/** Somebody's link would tie this Telegram to his account: only the player himself says yes. */
function askLink(name: string): Promise<boolean> {
  const text = t`Привязать этот Telegram к аккаунту «${name}»? Соглашайтесь, только если ссылку сделали вы сами в браузере. Иначе у вас будет свой замок.`;
  type Confirm = { showConfirm?: (message: string, done: (ok: boolean) => void) => void };
  const webApp = (globalThis as { Telegram?: { WebApp?: Confirm } }).Telegram?.WebApp;
  if (webApp?.showConfirm) {
    const show = webApp.showConfirm;
    return new Promise((done) => {
      try {
        show.call(webApp, text, (ok) => done(ok === true));
      } catch {
        done(window.confirm(text));
      }
    });
  }
  return Promise.resolve(window.confirm(text));
}

async function start(): Promise<void> {
  const splash = byId('splash');
  const splashText = byId('splash-text');
  // After an update of the server the page reloads itself: an old client never plays against new rules.
  const api = createApi(
    '',
    () => {
      document.body.replaceChildren(splash);
      splash.hidden = false;
      splashText.textContent = t('Игра обновилась. Загружаем новую версию…');
      setTimeout(() => location.reload(), 1200);
    },
    // The session ended (logged out on another device, a way in unlinked): the page starts over at the way in.
    () => location.reload(),
    askLink,
  );

  installErrorReporting((report) => api.reportError(report.message, report.source));
  loadTelegramSdk();
  installIcons();
  // Outside Telegram the game is an app of the browser: it opens without a network and takes notifications (Р-093).
  if (!api.inTelegram()) setUpApp();

  initLang();
  splashText.textContent = t('Вход…');
  if (!api.canLogIn()) {
    // Outside Telegram with nothing on this device: the player chooses how to come in (Р-092).
    await showLogin({ splash, api, onOpenLink: (url) => window.open(url, '_blank', 'noopener') });
  } else if (api.inTelegram() || !api.hasSession()) {
    try {
      await api.login();
    } catch (error) {
      // Launch data goes stale in a day, and a page reloaded after that cannot log in with it;
      // the session this device already holds may still be good.
      if (error instanceof ApiError && error.code === 'login_required') await showLogin({ splash, api, onOpenLink: (url) => window.open(url, '_blank', 'noopener') });
      else if (!(error instanceof ApiError && error.status === 401 && api.hasSession())) throw error;
    }
  }
  splashText.textContent = t('Загрузка…');
  const notice = api.takeNotice();
  // From here on the language is settled: every screen below is built in it.
  const tell = settleLang(api.serverLang());
  if (tell) void api.setLang(tell).then(confirmLang, () => {});
  const [balance, city, meta] = await Promise.all([
    api.balance().then(localizeBalance),
    api.city(),
    fetch('/api/map/meta').then((res) => {
      // Without the seed the map would be drawn of another world.
      if (!res.ok) throw new ApiError(res.status, res.status === 429 ? 'rate_limited' : `http_${res.status}`);
      return res.json() as Promise<{ seed: number; version?: number }>;
    }),
  ]);

  // The live channel (Р-091): the server says when to look again; without it the screens poll.
  const live = createLive((signal) => api.live(signal));
  const store = createGameStore(api, city, live);
  followWeek(balance, store);
  let hud: Hud | null = null;
  let select = (_name: TabName): void => {};
  let onChatSeen = (_allianceId: number, _messageId: number): void => {};
  let onMailUnread = (): void => {};
  const cityScreen = createCityScreen({
    root: byId('screen-city'),
    balance,
    api,
    store,
    onOpenMap: () => select('map'),
    onOpenResearch: () => select('research'),
    onOpenArmy: (part) => {
      select('army');
      armyScreen.focus(part);
    },
    onOpenAlliance: () => select('alliance'),
    onOpenShop: () => hud?.openShop(),
    onOpenItems: () => select('items'),
    onWanted: (cost) => hud?.setWanted(cost),
  });
  const itemsScreen = createItemsScreen({
    root: byId('screen-items'),
    balance,
    api,
    store,
    onOpenShop: () => hud?.openShop(),
    onPickTile: () => {
      select('map');
      mapScreen.pickTeleport();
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
  const mailScreen = createMailScreen({
    root: byId('screen-mail'),
    balance,
    api,
    store,
    onUnread: () => onMailUnread(),
  });
  const questsScreen = createQuestsScreen({
    root: byId('screen-quests'),
    balance,
    api,
    store,
    onQuest: () => {
      select('city');
      cityScreen.focusQuest();
    },
  });
  const allianceScreen = createAllianceScreen({
    root: byId('screen-alliance'),
    balance,
    api,
    store,
    onOpenCity: () => select('city'),
    onChatSeen: (allianceId, messageId) => onChatSeen(allianceId, messageId),
    onWrite: (x, y) => hud?.writeTo(x, y),
  });
  const mapScreen = createMapScreen({
    root: byId('screen-map'),
    source: remoteChunkSource('', mapEdition(meta.seed)),
    seed: meta.seed,
    mode: t('сервер'),
    game: { balance, api, store },
    onView: (x, y, zone) => hud?.setCenter(x, y, zone),
    onWrite: (x, y) => hud?.writeTo(x, y),
  });

  const settingsScreen = createSettingsScreen({
    root: byId('screen-settings'),
    api,
    // The server is told first, so the bot and the other devices switch too; the page reloads
    // whether it heard or not, and a choice it did not hear is sent again at the next start.
    onChooseLang: (lang) => void api.setLang(lang).then(
      () => chooseLang(lang, true),
      () => chooseLang(lang, false),
    ),
    onReportBug: () => hud?.openFeedback(),
  });
  hud = createHud({
    balance,
    api,
    store,
    quick: { map: byId('map-bar') },
    onSelect: (tab) => select(tab),
    onBuildOrder: (slot) => {
      select('city');
      cityScreen.focusBuild(slot);
    },
    onOpenLink: (url) => {
      // Inside Telegram a link opens in its own browser over the game; elsewhere in a new tab.
      const webApp = (globalThis as { Telegram?: { WebApp?: { openLink?: (url: string) => void } } }).Telegram?.WebApp;
      if (webApp?.openLink && telegramInitData()) webApp.openLink(url);
      else window.open(url, '_blank', 'noopener');
    },
    onDeleteAccount: async () => {
      await api.deleteAccount();
      // Nothing more is asked of the server: any request would log in again and found a new castle.
      document.body.replaceChildren(splash);
      splash.hidden = false;
      splashText.textContent = t('Аккаунт удалён. Если вернётесь, игра начнётся с нового замка.');
      const webApp = (globalThis as { Telegram?: { WebApp?: { close?: () => void } } }).Telegram?.WebApp;
      setTimeout(() => webApp?.close?.(), 2500);
    },
    onLoggedOut: () => location.reload(),
    onChatSeen: (allianceId, messageId) => onChatSeen(allianceId, messageId),
  });
  const screens = { city: cityScreen, research: researchScreen, army: armyScreen, items: itemsScreen, mail: mailScreen, alliance: allianceScreen, quests: questsScreen, settings: settingsScreen, map: mapScreen };
  let current: TabName = 'city';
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
    if (!hud) return;
    // Unread reports and letters: counted on the mail tab until the player opens it.
    hud.setNews('mail', current === 'mail' ? false : mailScreen.unread());
    // An army marching on the castle is shown in the city: the mark stays until it arrives.
    hud.setNews('city', current !== 'city' && store.view().incoming.length);
    // The alliance: somebody to help, somebody at the door, a rally to join — counted; words in
    // the chat the player has not read — a dot.
    const alliance = store.view().alliance;
    const unread = alliance !== null && alliance.lastMessageId > (chatSeen.alliance === alliance.id ? chatSeen.id : 0);
    const count = alliance === null ? 0 : alliance.toHelp + alliance.waiting + (alliance.rallies ?? 0);
    hud.setNews('alliance', alliance === null || current === 'alliance' ? false : count > 0 ? count : unread);
  };
  store.subscribe(markNews);
  onMailUnread = markNews;
  select = (name) => {
    current = name;
    markNews();
    byId('screen-map').hidden = name !== 'map';
    // Hide the others first: a hidden screen stops its timers.
    for (const tab of Object.keys(screens) as TabName[]) if (tab !== name) screens[tab].hide();
    hud?.setScreen(name);
    screens[name].show();
  };

  // A phone that slept shows old numbers: ask the server as soon as the game is visible again.
  // A hidden page closes the channel: the server then knows the player is away, and the bot writes to him.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void store.refresh();
      live.start();
    } else {
      live.stop();
    }
  });
  if (document.visibilityState !== 'hidden') live.start();

  splash.hidden = true;
  select('city');
  if (notice) window.alert(t(LOGIN_NOTICES[notice] ?? ''));
  // A browser that takes notifications keeps taking them for the account that plays in it now.
  if (!api.inTelegram()) void syncPush(api).catch(() => undefined);
}

start().catch((error: unknown) => {
  console.error(error);
  const splash = document.getElementById('splash');
  const splashText = document.getElementById('splash-text');
  if (!splash || !splashText) return;
  const code = error instanceof ApiError ? error.code : '';
  splashText.textContent = t(START_ERRORS[code] ?? 'Не удалось запустить игру. Откройте её заново.');
  splash.hidden = false;
  // The game opened from the browser's cache without a network (Р-093): it tries again by itself
  // when the network is back, and the player can try at once.
  if (code === 'network' || code === 'rate_limited') {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'login-button login-primary splash-retry';
    retry.textContent = t('Повторить');
    retry.addEventListener('click', () => location.reload());
    splash.append(retry);
    window.addEventListener('online', () => location.reload(), { once: true });
  }
});
