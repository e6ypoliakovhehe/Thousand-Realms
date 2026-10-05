import type { Balance } from '../../shared/src/balance/types.ts';
import { LANGS, getLang, isLang, langFromCode, setLang, t, withLang } from '../../shared/src/i18n.ts';
import type { Lang } from '../../shared/src/i18n.ts';
import { telegramInitData } from './api.ts';

/**
 * The language of the page. It is chosen once, before the first screen is built: screens
 * put their texts on the page as they build it, so a change of language reloads the page.
 *
 * The server keeps the player's language (set from his Telegram at the first login, changed
 * by the switch), and after login the page follows it: a choice made on one device comes to
 * the others. The device remembers the language too, but only to start in it before the
 * server has answered, and to pass on a choice the server has not heard yet.
 */

const LANG_KEY = 'thegame.lang';
/** Set while the choice kept here has not reached the server (the request failed). */
const UNSENT_KEY = 'thegame.langUnsent';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Without storage the device remembers nothing; the server still does.
  }
}

/** The language this device last showed the game in, if any. */
export function savedLang(): Lang | null {
  const saved = read(LANG_KEY);
  return isLang(saved) ? saved : null;
}

/** The language of the Telegram account that opened the game, or of the browser outside Telegram. */
export function detectedLang(): Lang {
  try {
    const user = new URLSearchParams(telegramInitData()).get('user');
    const code = user ? (JSON.parse(user) as { language_code?: unknown }).language_code : undefined;
    if (typeof code === 'string' && code) return langFromCode(code);
  } catch {
    // Launch data that cannot be read says nothing about the language.
  }
  return langFromCode(typeof navigator === 'undefined' ? undefined : navigator.language);
}

function apply(lang: Lang): void {
  setLang(lang);
  document.documentElement.lang = lang;
  applyStaticTexts();
}

/** Called first of all: the splash and the first error are already in the right language. */
export function initLang(): void {
  apply(savedLang() ?? detectedLang());
}

/**
 * Called after login, before the screens are built, with the language the server keeps (null
 * when the login did not tell). The page follows the server, unless this device holds a choice
 * the server has not heard: then that choice stands and is returned, to be sent again.
 */
export function settleLang(serverLang: Lang | null): Lang | null {
  const saved = savedLang();
  if (saved !== null && read(UNSENT_KEY) !== null) {
    if (saved !== serverLang) return saved;
    write(UNSENT_KEY, null);
  }
  if (serverLang === null) return null;
  if (serverLang !== getLang()) apply(serverLang);
  write(LANG_KEY, serverLang);
  return null;
}

/** The server has heard the choice kept on this device. */
export function confirmLang(): void {
  write(UNSENT_KEY, null);
}

/**
 * The player picks a language: the page starts anew in it. `heard` tells whether the server
 * took the choice; if it did not, the device keeps it and passes it on at the next start.
 */
export function chooseLang(lang: Lang, heard: boolean): void {
  write(LANG_KEY, lang);
  write(UNSENT_KEY, heard ? null : '1');
  location.reload();
}

/** Every language is named in its own words: the switch must be readable to one who cannot read the page. */
export const LANG_NAMES: Record<Lang, string> = { ru: 'Русский', en: 'English' };

/** The language the switch leads to. */
export function otherLang(): Lang {
  return getLang() === 'ru' ? 'en' : 'ru';
}

/** Texts written in index.html: the page is served in Russian and renamed here. */
const STATIC_TEXTS: Record<string, string> = {
  'splash-text': 'Загрузка…',
  'btn-home-label': 'Мой замок',
  'btn-center-label': 'Трон',
  'btn-all-label': 'Вся карта',
  'btn-density-label': 'Плотность',
  'btn-test-label': 'Тест',
  'tab-army': 'Войско',
  'tab-mail': 'Почта',
  'tab-alliance': 'Альянс',
  'tab-quests': 'Задания',
  'tab-toggle': 'Карта',
};

function applyStaticTexts(): void {
  for (const [id, text] of Object.entries(STATIC_TEXTS)) {
    const node = document.getElementById(id);
    if (!node) continue;
    // Only a text that is still the one from the page, in whatever language it was put there:
    // the splash may already say something else.
    const known = LANGS.some((lang) => withLang(lang, () => t(text)) === node.textContent);
    if (known) node.textContent = t(text);
  }
}

/**
 * Names in the balance tables are Russian. The page gets its own copy of the tables with
 * the names in its language, so no screen has to translate a name where it shows one.
 */
export function localizeBalance(balance: Balance): Balance {
  if (getLang() === 'ru') return balance;
  const copy = structuredClone(balance);
  for (const def of Object.values(copy.resources)) def.name = t(def.name);
  for (const def of Object.values(copy.buildings)) def.name = t(def.name);
  for (const def of Object.values(copy.research)) {
    def.name = t(def.name);
    def.description = t(def.description);
  }
  for (const def of Object.values(copy.troops)) def.name = t(def.name);
  for (const def of Object.values(copy.heroes.list)) def.name = t(def.name);
  for (const slot of Object.values(copy.heroes.gear.slots)) slot.name = t(slot.name);
  for (const kind of copy.monsters.kinds) kind.names = kind.names.map((name) => t(name));
  for (const def of copy.bosses.levels) def.name = t(def.name);
  for (const quest of copy.quests) quest.title = t(quest.title);
  for (const feat of copy.feats) feat.title = t(feat.title);
  for (const week of Object.values(copy.weeks.list)) {
    week.name = t(week.name);
    week.description = t(week.description);
  }
  for (const task of copy.daily.tasks) task.title = t(task.title);
  for (const event of Object.values(copy.events.list)) {
    event.name = t(event.name);
    event.description = t(event.description);
  }
  return copy;
}
