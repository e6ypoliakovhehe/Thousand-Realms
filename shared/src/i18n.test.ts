import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { messageFor } from '../../server/src/notify/messages.ts';
import type { NotifyEvent } from '../../server/src/notify/messages.ts';
import { createTelegramNotifier } from '../../server/src/notify/telegram.ts';
import { sourceTexts } from '../../tools/i18n/scan.ts';
import { counted, formatAmount, formatCompact, formatCoords, formatDuration, plural } from './format.ts';
import { getLang, isLang, langFromCode, setLang, t, withLang } from './i18n.ts';
import { EN, EN_PLURALS } from './i18n/en.ts';
import { describeTile, packTile, OBJECT, TERRAIN } from './map/tiles.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const CYRILLIC = /[А-Яа-яЁё]/;
const NBSP = String.fromCharCode(0xa0);

/** Where the texts a player can see are written. */
const TEXT_FOLDERS = ['client/src', 'shared/src', 'server/src/notify'];
/**
 * Files in those folders whose Russian literals are not texts for the dictionary:
 * format.ts picks units by language itself, alliance.ts holds a table of look-alike letters,
 * the dictionaries are the translations.
 */
const NOT_TEXTS = new Set(['shared/src/format.ts', 'shared/src/alliance.ts', 'shared/src/i18n.ts', 'shared/src/i18n/en.ts']);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) sourceFiles(rel, out);
    else if (rel.endsWith('.ts') && !rel.endsWith('.test.ts') && !NOT_TEXTS.has(rel)) out.push(rel);
  }
  return out;
}

/** Every Russian text of the game with the places it stands in, and the nouns given by three forms. */
function gameTexts(): { texts: Map<string, string[]>; nouns: Map<string, string> } {
  const texts = new Map<string, string[]>();
  const nouns = new Map<string, string>();
  for (const folder of TEXT_FOLDERS) {
    for (const file of sourceFiles(folder)) {
      const source = readFileSync(join(root, file), 'utf8');
      // ['воин', 'воина', 'воинов'] as const: a noun for `plural`, not three texts.
      const forms = new Set<string>();
      for (const match of source.matchAll(/\[\s*'([^']+)',\s*'([^']+)',\s*'([^']+)'\s*\]\s*as const/g)) {
        if (!CYRILLIC.test(match[1]!)) continue;
        nouns.set(match[1]!, file);
        for (const form of match.slice(1, 4)) forms.add(form!);
      }
      for (const text of sourceTexts(source)) {
        if (forms.has(text.key)) continue;
        const places = texts.get(text.key) ?? [];
        places.push(`${file}:${text.line}`);
        texts.set(text.key, places);
      }
    }
  }
  return { texts, nouns };
}

/** Names and titles of the balance tables: they are shown to the player as they are. */
function balanceTexts(): Set<string> {
  const names = new Set<string>();
  const visit = (node: unknown, key: string): void => {
    if (typeof node === 'string') {
      if (['name', 'names', 'title', 'description'].includes(key) && CYRILLIC.test(node)) names.add(node);
    } else if (Array.isArray(node)) {
      for (const item of node) visit(item, key);
    } else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) visit(v, k);
    }
  };
  visit(loadBalance(), '');
  return names;
}

const placeholders = (text: string): string[] => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

test('Russian is the default: a text goes through `t` unchanged', () => {
  assert.equal(getLang(), 'ru');
  assert.equal(t('Очередь стройки свободна'), 'Очередь стройки свободна');
  const name = 'Ферма';
  assert.equal(t`Строится: ${name} → ур. ${3}`, 'Строится: Ферма → ур. 3');
  assert.equal(t`${1}${2}`, '12');
  assert.equal(t``, '');
});

test('in English a text is found by its Russian words, a template by its parts', () => {
  withLang('en', () => {
    assert.equal(t('Очередь стройки свободна'), EN['Очередь стройки свободна']);
    assert.equal(t`Строится: ${'Farm'} → ур. ${3} · осталось ${'5 s'}${''}`, 'Building: Farm → lvl 3 · 5 s left');
    // A translation may put the values in another order: here the count comes first.
    assert.equal(t`Замок никто не защищал. Пришло ${'12 soldiers'}.`, 'Nobody defended the castle. 12 soldiers came.');
    // A text the dictionary lacks is shown in Russian rather than breaking the screen.
    assert.equal(t('Текст, которого нет в словаре'), 'Текст, которого нет в словаре');
    assert.equal(t`Нет в словаре: ${7}`, 'Нет в словаре: 7');
    // Words every object answers to are not translations.
    for (const word of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.equal(t(word), word);
    // What a player typed goes into a text as it is, whatever it looks like.
    assert.equal(t`Строится: ${'{1}'} → ур. ${'$&'} · осталось ${'{0}'}${''}`, 'Building: {1} → lvl $& · {0} left');
  });
  // A name missing from a table of texts shows as nothing, in any language, and breaks nothing.
  const missing = ({} as Record<string, string>).none as string;
  assert.equal(t(missing), '');
  assert.equal(withLang('en', () => t(missing)), '');
  assert.equal(getLang(), 'ru');
});

test('the language set for one message does not leak into the next, even when making it fails', () => {
  assert.throws(() =>
    withLang('en', () => {
      throw new Error('boom');
    }),
  );
  assert.equal(getLang(), 'ru');
  assert.equal(
    withLang('en', () => withLang('ru', () => getLang()) + getLang()),
    'ruen',
  );
  setLang('en');
  assert.equal(t('Город'), 'City');
  setLang('ru');
  assert.equal(t('Город'), 'Город');
});

test('a Telegram or browser language picks Russian for Russian and English for everything else', () => {
  assert.equal(langFromCode('ru'), 'ru');
  assert.equal(langFromCode('ru-RU'), 'ru');
  assert.equal(langFromCode('RU'), 'ru');
  for (const code of ['en', 'en-US', 'de', 'uk', 'tr', '', undefined, null]) assert.equal(langFromCode(code), 'en', String(code));
  assert.ok(isLang('ru') && isLang('en'));
  for (const bad of ['de', '', 'EN', 1, null, undefined, ['ru']]) assert.equal(isLang(bad), false, String(bad));
});

test('numbers, durations and counts are written the English way in English', () => {
  withLang('en', () => {
    assert.equal(formatDuration(45_000), '45 s');
    assert.equal(formatDuration(245_000), '4 min 5 s');
    assert.equal(formatDuration(12_000_000), '3 h 20 min');
    assert.equal(formatDuration(187_200_000), '2 d 4 h');
    assert.equal(formatAmount(1_234_567), '1,234,567');
    assert.equal(formatCompact(950), '950');
    assert.equal(formatCompact(12_345), '12.3K');
    assert.equal(formatCompact(20_000), '20K');
    assert.equal(formatCompact(1_250_000), '1.2M');
    assert.equal(plural(1, ['воин', 'воина', 'воинов']), 'soldier');
    assert.equal(plural(2, ['воин', 'воина', 'воинов']), 'soldiers');
    assert.equal(plural(21, ['воин', 'воина', 'воинов']), 'soldiers');
    assert.equal(plural(0, ['воин', 'воина', 'воинов']), 'soldiers');
    assert.equal(counted(1, ['раунд', 'раунда', 'раундов']), '1 round');
    assert.equal(counted(15_000, ['воин', 'воина', 'воинов']), '15K soldiers');
    // A noun the dictionary lacks keeps its Russian forms.
    assert.equal(plural(2, ['обоз', 'обоза', 'обозов']), 'обоза');
    assert.equal(formatCoords(512, 204), `X:512${NBSP}Y:204`);
  });
  // And Russian is as it was.
  assert.equal(formatAmount(1_234_567), `1${NBSP}234${NBSP}567`);
  assert.equal(formatCompact(12_345), '12,3 тыс.');
  assert.equal(formatDuration(245_000), '4 мин 5 с');
  assert.equal(plural(2, ['воин', 'воина', 'воинов']), 'воина');
});

test('the scanner finds the texts of a source: strings, templates, nested ones; not comments', () => {
  const source = [
    "import { t } from './i18n.ts';",
    "// 'в комментарии' не текст",
    "/* `и здесь ${тоже}` */",
    "const TABLE = { a: 'Таблица' };",
    'const pattern = /[а-я]+\\/`/;',
    'function show(name: string, n: number): string {',
    "  const plain = t('Простой текст');",
    "  const quoted = 'It\\'s с кавычкой';",
    '  return t`Строится: ${name} → ур. ${n > 1 ? t`много ${n}` : \'один\'}` + `latin ${n}`;',
    '}',
  ].join('\n');
  const found = sourceTexts(source);
  assert.deepEqual(
    found.map((text) => [text.key, text.kind, text.marked, text.topLevel]),
    [
      ['Таблица', 'string', false, true],
      ['Простой текст', 'string', true, false],
      ["It's с кавычкой", 'string', false, false],
      ['много {0}', 'template', true, false],
      ['один', 'string', false, false],
      ['Строится: {0} → ур. {1}', 'template', true, false],
    ],
  );
  assert.equal(found[1]!.line, 7);
  assert.equal(source.slice(found[1]!.start, found[1]!.end), "'Простой текст'");
});

test('the scanner knows what runs when a function is called and what runs when the module loads', () => {
  const inside = [
    "function f(a: number): { a: string } {\n  return { a: 'Текст' };\n}",
    "function f(): Record<string, string> {\n  return { a: 'Текст' };\n}",
    "function f(x: unknown): x is string | [string, number] {\n  return x === 'Текст';\n}",
    "const f = (a: number): { a: string } => {\n  return { a: 'Текст' };\n};",
    'const f = (n: number) => `Текст ${n}`;',
    "const f = () => ({ a: 'Текст' });",
    "function f(label = 'Текст') {\n  return label;\n}",
    "const o = {\n  m(kind: 'x' | 'y') {\n    return 'Текст';\n  },\n};",
    "const o = {\n  m<T>(a: T) {\n    return 'Текст';\n  },\n};",
    "class A {\n  get x(): string {\n    return 'Текст';\n  }\n}",
    "function f(cb: () => number): World & { a: number } {\n  return 'Текст' as never;\n}",
    "export function f(s: string) {\n  if (s) /'/.test(s);\n  return 'Текст';\n}",
    "function f(i: number) {\n  const half = i++ / 2;\n  const s = 'Текст';\n  return half / 2 + s;\n}",
  ];
  for (const source of inside) {
    assert.deepEqual(sourceTexts(source).map((text) => [text.key.replace(' {0}', ''), text.topLevel]), [['Текст', false]], source);
  }
  const outside = [
    "const TABLE: Record<string, string> = { a: 'Текст' };",
    "const LIST = ['Текст'] as const;",
    "const f = (a: number) => a + 1;\nconst NAME = 'Текст';",
    "const o = { f: (a: number) => a + 1, name: 'Текст' };",
    "call((a: number) => a + 1, 'Текст');",
    "function f(): void {}\nconst NAME = 'Текст';",
    "if (ready) {\n  start('Текст');\n}",
  ];
  for (const source of outside) {
    assert.deepEqual(sourceTexts(source).map((text) => [text.key, text.topLevel]), [['Текст', true]], source);
  }
});

test('every text of the game has an English translation', () => {
  const { texts, nouns } = gameTexts();
  assert.ok(texts.size > 400, `the scan found only ${texts.size} texts: is it looking in the right place?`);
  const missing = [...texts].filter(([key]) => EN[key] === undefined).map(([key, places]) => `${JSON.stringify(key)} (${places[0]})`);
  assert.deepEqual(missing, [], 'add these texts to shared/src/i18n/en.ts');
  const missingNames = [...balanceTexts()].filter((name) => EN[name] === undefined);
  assert.deepEqual(missingNames, [], 'names from shared/balance/balance.json that shared/src/i18n/en.ts lacks');
  const missingNouns = [...nouns].filter(([first]) => EN_PLURALS[first] === undefined).map(([first, file]) => `${first} (${file})`);
  assert.deepEqual(missingNouns, [], 'nouns for counts that EN_PLURALS lacks');
});

test('a translation uses exactly the values of its text, and is not left over from a text that is gone', () => {
  const { texts, nouns } = gameTexts();
  const names = balanceTexts();
  for (const [key, value] of Object.entries(EN)) {
    assert.deepEqual(placeholders(value), placeholders(key), `placeholders of ${JSON.stringify(key)}`);
    assert.ok(value.trim() !== '' || key.trim() === '', `empty translation of ${JSON.stringify(key)}`);
    // Spaces around a text glue it to its neighbours: the translation keeps them.
    assert.equal(/^\s/.test(value), /^\s/.test(key), `leading space of ${JSON.stringify(key)}`);
    assert.equal(/\s$/.test(value), /\s$/.test(key), `trailing space of ${JSON.stringify(key)}`);
  }
  const unused = Object.keys(EN).filter((key) => !texts.has(key) && !names.has(key));
  assert.deepEqual(unused, [], 'these entries of shared/src/i18n/en.ts translate nothing any more: remove them');
  assert.deepEqual(
    Object.keys(EN_PLURALS).filter((first) => !nouns.has(first)),
    [],
    'nouns of EN_PLURALS that no source uses',
  );
});

/** Is the literal at `start` an argument of a call of `t`, directly or through an expression like `a ?? 'text'`? */
function insideT(source: string, start: number): boolean {
  let depth = 0;
  for (let i = start - 1; i >= Math.max(0, start - 600); i--) {
    const ch = source[i]!;
    if (ch === ';') return false;
    if (ch === ')') depth++;
    else if (ch === '(') {
      if (depth > 0) depth--;
      else if (source[i - 1] === 't' && !/[A-Za-z0-9_$.]/.test(source[i - 2] ?? '')) return true;
    }
  }
  return false;
}

test('a text written inside a function is passed through `t` there', () => {
  // A text that is not, shows in Russian whatever the language. Tables at the top of a module are
  // the exception: they keep plain strings and are translated where they are read.
  const bare: string[] = [];
  for (const folder of TEXT_FOLDERS) {
    for (const file of sourceFiles(folder)) {
      const source = readFileSync(join(root, file), 'utf8');
      for (const text of sourceTexts(source)) {
        if (text.topLevel || text.marked) continue;
        // `t(table[code] ?? 'Запасной текст')` is fine. A template with values in it must be tagged,
        // and a text glued with `+` must be a template: `t` finds a text by its parts, not by its result.
        const glued = /\+\s*$/.test(source.slice(0, text.start)) || /^\s*\+/.test(source.slice(text.end));
        const withValues = text.kind === 'template' && /\{\d+\}/.test(text.key);
        if (insideT(source, text.start) && !glued && !withValues) continue;
        bare.push(`${file}:${text.line} ${JSON.stringify(text.key)}`);
      }
    }
  }
  assert.deepEqual(bare, [], 'wrap these in t(...) or tag the template with t');
});

test('no English text is left in Russian', () => {
  // The name of the Russian language on the switch is the one text that stays as it is.
  const russian = Object.entries(EN).filter(([key, value]) => CYRILLIC.test(value) && key !== 'Русский');
  assert.deepEqual(russian, []);
});

test('the bot writes every kind of message in the language of the player', () => {
  const balance = loadBalance();
  const events: NotifyEvent[] = [
    { kind: 'incoming', attackerName: 'Olaf', arriveAt: 600_000, at: 0 },
    { kind: 'defense', attackerName: 'Olaf', outcome: 'held', loot: {} },
    { kind: 'defense', attackerName: 'Olaf', outcome: 'draw', loot: {} },
    { kind: 'defense', attackerName: 'Olaf', outcome: 'broken', loot: { food: 1200, stone: 5 } },
    { kind: 'defense', attackerName: 'Olaf', outcome: 'broken', loot: {} },
    { kind: 'attack', defenderName: 'Olaf', outcome: 'won', loot: { wood: 15_000 } },
    { kind: 'attack', defenderName: 'Olaf', outcome: 'won', loot: {} },
    { kind: 'attack', defenderName: 'Olaf', outcome: 'lost', loot: {} },
    { kind: 'attack', defenderName: 'Olaf', outcome: 'draw', loot: {} },
    { kind: 'attack', defenderName: 'Olaf', outcome: 'shielded', loot: {} },
    { kind: 'attack', defenderName: 'Olaf', outcome: 'allied', loot: {} },
    { kind: 'attack', defenderName: '', outcome: 'gone', loot: {} },
    { kind: 'built', building: balance.buildings.farm.name, level: 2 },
    { kind: 'researched', research: balance.research.farming.name, level: 1 },
    { kind: 'trained', troop: balance.troops.inf1.name, count: 5 },
    { kind: 'healed', count: 1 },
    { kind: 'army_home', soldiers: 21, loot: { gold: 7 } },
    { kind: 'army_home', soldiers: 1, loot: {} },
    { kind: 'caravans_home' },
    { kind: 'alliance_accepted', alliance: 'Wolves', tag: 'WLF' },
    { kind: 'alliance_kicked', alliance: 'Wolves', tag: 'WLF' },
  ];
  for (const event of events) {
    const english = messageFor(event, 'en');
    assert.ok(!CYRILLIC.test(english), `${event.kind}: ${english}`);
    assert.ok(!/\{\d+\}|undefined/.test(english), `${event.kind}: ${english}`);
    // Without a language the message is Russian, as before.
    assert.ok(CYRILLIC.test(messageFor(event)), event.kind);
    assert.equal(messageFor(event), messageFor(event, 'ru'));
  }
  assert.equal(messageFor(events[12]!, 'en'), '🏗 Construction finished: Farm, level 2. The builders are free.');
  assert.equal(messageFor(events[15]!, 'en'), '✚ Hospital: 1 soldier back in the ranks.');
  assert.equal(messageFor(events[3]!, 'en'), `🔥 The castle was looted by Olaf. Taken: food 1,200, stone 5.`);
  assert.equal(getLang(), 'ru');
});

test('the bot sends the message and the button under it in the language of the player', async () => {
  const sent: { text: string; button: string }[] = [];
  const notifier = createTelegramNotifier({
    botToken: '123456:TEST-TOKEN-not-a-real-one',
    appUrl: 'https://game.example/app',
    now: () => 1_000_000,
    sleep: async () => {},
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body) as { text: string; reply_markup: { inline_keyboard: { text: string }[][] } };
      sent.push({ text: body.text, button: body.reply_markup.inline_keyboard[0]![0]!.text });
      return { status: 200, json: async () => ({ ok: true }) };
    },
  });
  // Two players of two languages hear of the same kind of event one after the other.
  notifier.notify(1, { kind: 'caravans_home' }, 'en');
  notifier.notify(2, { kind: 'caravans_home' }, 'ru');
  notifier.notify(3, { kind: 'caravans_home' });
  await notifier.idle();
  assert.deepEqual(sent, [
    { text: '🐎 All caravans are home. You can send them again.', button: 'Open the game' },
    { text: '🐎 Все обозы дома. Можно отправлять их снова.', button: 'Открыть игру' },
    { text: '🐎 Все обозы дома. Можно отправлять их снова.', button: 'Открыть игру' },
  ]);
  assert.equal(messageFor({ kind: 'incoming', attackerName: '', arriveAt: 5, at: 100 }, 'en'), '⚔️ An army of Unknown is marching on your castle. Time to impact: 0 s.');
  assert.equal(getLang(), 'ru');
});

test('every text written in the page itself is renamed when the language is not Russian', () => {
  // index.html is served in Russian; lang.ts renames its texts by element id.
  const html = readFileSync(join(root, 'client/index.html'), 'utf8');
  const lang = readFileSync(join(root, 'client/src/lang.ts'), 'utf8');
  const texts = [...html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"[^>]*>([^<]*[А-Яа-яЁё][^<]*)</g)].map((m) => ({ id: m[2]!, text: m[3]!.trim() }));
  assert.ok(texts.length >= 10, 'the page has tabs and map buttons');
  const all = [...html.matchAll(/>([^<]*[А-Яа-яЁё][^<]*)</g)].map((m) => m[1]!.trim());
  assert.equal(all.length, texts.length, 'every Russian text of the page stands in an element with an id');
  for (const { id, text } of texts) {
    assert.ok(EN[text] !== undefined, `no translation of "${text}"`);
    assert.ok(new RegExp(`['"]?${id}['"]?: '${text}'`).test(lang), `lang.ts does not rename #${id} ("${text}")`);
  }
});

test('texts made by the shared rules follow the language too', () => {
  const farm = packTile(TERRAIN.plain, OBJECT.resource, 0, 3);
  assert.equal(describeTile(farm), 'Поле провианта, ур. 3');
  withLang('en', () => {
    assert.equal(describeTile(farm), 'Food Field, lvl 3');
    assert.equal(describeTile(packTile(TERRAIN.mountain)), 'Mountains');
    assert.equal(describeTile(packTile(TERRAIN.plain, OBJECT.stronghold, 3, 0)), 'Throne');
    assert.equal(describeTile(packTile(TERRAIN.plain)), 'Free land');
  });
});
