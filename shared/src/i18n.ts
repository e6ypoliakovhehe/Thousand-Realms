import { EN, EN_PLURALS } from './i18n/en.ts';

/**
 * Languages of the game. Russian is written in the code as it is; every other language is
 * a dictionary keyed by the Russian text. A text is passed through `t` where it is shown:
 *
 *   t('Очередь стройки свободна')
 *   t`Строится: ${name} → ур. ${level}`
 *
 * A template is looked up by its static parts with numbered placeholders between them
 * ("Строится: {0} → ур. {1}"), so a translation may put the values in another order.
 * A text the dictionary does not have is shown in Russian: a missing translation never
 * breaks a screen. The test in i18n.test.ts finds every Russian text in the source and
 * fails when the dictionary lacks one.
 *
 * Rules that keep this working:
 * - `t` is called when the text is shown, inside a function. A table at the top of a module
 *   keeps plain Russian strings and is translated where it is read: `t(ERRORS[code])`.
 * - Names from the balance tables and texts that come from the server in Russian go through
 *   `t` in the same way: `t(balance.buildings[id].name)`.
 * - Numbers, durations and plurals are formatted by format.ts, which knows the language.
 */

export const LANGS = ['ru', 'en'] as const;
export type Lang = (typeof LANGS)[number];

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && (LANGS as readonly string[]).includes(value);
}

/** The language of a Telegram account or a browser: Russian for Russian, English for everyone else. */
export function langFromCode(code: string | undefined | null): Lang {
  return typeof code === 'string' && code.toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

const DICTIONARIES: Record<Exclude<Lang, 'ru'>, Record<string, string>> = { en: EN };

let current: Lang = 'ru';

export function getLang(): Lang {
  return current;
}

/** The client calls this once, before the first screen is built; changing the language reloads the page. */
export function setLang(lang: Lang): void {
  current = lang;
}

/**
 * Runs `fn` with the language set to `lang` and puts the old one back. The server speaks to
 * many players at once: it wraps the making of each message in this. `fn` must not wait.
 */
export function withLang<T>(lang: Lang, fn: () => T): T {
  const before = current;
  current = lang;
  try {
    return fn();
  } finally {
    current = before;
  }
}

const keys = new WeakMap<TemplateStringsArray, string>();

function keyOf(strings: TemplateStringsArray): string {
  let key = keys.get(strings);
  if (key === undefined) {
    key = strings[0] ?? '';
    for (let i = 1; i < strings.length; i++) key += `{${i - 1}}` + strings[i];
    keys.set(strings, key);
  }
  return key;
}

/** A text in the current language. Works as a function for a plain string and as a tag for a template. */
export function t(text: TemplateStringsArray | string, ...values: unknown[]): string {
  const dictionary = current === 'ru' ? undefined : DICTIONARIES[current];
  // A text only counts as translated when the dictionary itself has it: "constructor" is not a text.
  const lookup = (key: string): string | undefined => (dictionary && Object.hasOwn(dictionary, key) ? dictionary[key] : undefined);
  if (typeof text === 'string') return lookup(text) ?? text;
  // A name missing from a table (the server knows something this page does not) shows as nothing, as it did before.
  if (!Array.isArray(text)) return text === undefined || text === null ? '' : String(text);
  const translated = lookup(keyOf(text));
  if (translated !== undefined) return translated.replace(/\{(\d+)\}/g, (_, index: string) => String(values[Number(index)]));
  let out = text[0] ?? '';
  for (let i = 1; i < text.length; i++) out += String(values[i - 1]) + text[i];
  return out;
}

/** English forms of a Russian noun given by its three forms: [one, many]. Undefined when the dictionary lacks it. */
export function englishForms(forms: readonly [string, string, string]): readonly [string, string] | undefined {
  return EN_PLURALS[forms[0]];
}
