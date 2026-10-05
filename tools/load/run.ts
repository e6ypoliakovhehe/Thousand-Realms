import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { REPORTS_KEPT } from '../../server/src/store/store.ts';
import type { Balance } from '../../shared/src/balance/types.ts';
import { formatAmount, formatDuration } from '../../shared/src/format.ts';
import { DEFAULT_LOAD, runLoad } from './bots.ts';
import type { LoadOptions, LoadResult } from './bots.ts';

/**
 * The load run: bot players live through hours of the game, the run measures the server.
 *   npm run load                                  -> 300 игроков, 12 часов игры, отчёт в консоль
 *   npm run load -- --players 2000 --hours 24     -> больше и дольше
 *   npm run load -- --write                       -> записать отчёт в docs/load.md
 *   npm run load -- --shields                     -> оставить щит новичка (без него боты воюют сразу)
 * Other switches: --step <сек>, --session <сек>, --seed <число>, --memory (база в памяти).
 */

const fmt = (n: number): string => formatAmount(n).replaceAll(String.fromCharCode(0xa0), ' ');
const ms = (n: number): string => (n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toFixed(2)).replace('.', ',');

const MARCH_NAMES: Record<string, string> = { gather: 'обозы', hunt: 'охота', attack: 'нападения', scout: 'разведчики', reinforce: 'подкрепления', rally: 'сборы' };
const MESSAGE_NAMES: Record<string, string> = {
  incoming: 'идёт войско',
  defense: 'исход обороны',
  attack: 'исход нападения',
  built: 'стройка завершена',
  researched: 'исследование завершено',
  trained: 'обучение завершено',
  healed: 'лечение завершено',
  army_home: 'войско вернулось',
  caravans_home: 'обозы дома',
  alliance_accepted: 'приняли в альянс',
  alliance_kicked: 'исключили из альянса',
  reinforced: 'пришло подкрепление',
  guard_fought: 'подкрепление приняло бой',
  guard_sent_home: 'подкрепление отправлено домой',
  rally_off: 'сбор прошёл без войска игрока',
};

function parseArgs(args: string[]): { options: Partial<LoadOptions>; write: boolean; shields: boolean } {
  const options: Partial<LoadOptions> = {};
  let write = false;
  let shields = false;
  const numberAfter = (i: number, name: string, min: number, max: number): number => {
    const value = Number(args[i + 1]);
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${name}: нужно число от ${min} до ${max}`);
    return value;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--write') write = true;
    else if (arg === '--shields') shields = true;
    else if (arg === '--memory') options.dbPath = ':memory:';
    else if (arg === '--players') options.players = Math.floor(numberAfter(i++, arg, 1, 100_000));
    else if (arg === '--hours') options.hours = numberAfter(i++, arg, 0.1, 24 * 30);
    else if (arg === '--step') options.stepSec = numberAfter(i++, arg, 1, 3600);
    else if (arg === '--session') options.sessionEverySec = numberAfter(i++, arg, 10, 86_400);
    else if (arg === '--seed') options.seed = Math.floor(numberAfter(i++, arg, 0, 2 ** 31));
    else throw new Error(`Не понимаю «${arg}». Ключи: --players --hours --step --session --seed --memory --shields --write`);
  }
  return { options, write, shields };
}

export function loadReport(result: LoadResult, balance: Balance, shields: boolean): string {
  const { options } = result;
  const lines: string[] = [];
  const total = Object.values(result.calls).reduce((sum, t) => sum + t.count, 0);
  const sessions = result.calls.city?.count ?? 0;
  const gameSec = options.hours * 3600;
  lines.push('# Нагрузочный прогон');
  lines.push('');
  lines.push('> Файл создаётся командой `npm run load -- --write`. Цифры зависят от компьютера, на котором шёл прогон.');
  lines.push('');
  lines.push(
    `Бот-игроков: ${fmt(options.players)}. Игрового времени: ${formatDuration(gameSec * 1000)}; часы шли шагами по ${options.stepSec} с. ` +
      `Бот заходит в игру в среднем раз в ${formatDuration(options.sessionEverySec * 1000)} (пятая часть — втрое чаще, пятая часть — втрое реже), ` +
      `всего заходов: ${fmt(sessions)}. ${shields ? 'Щит новичка оставлен.' : 'Щит новичка выключен, чтобы боты воевали друг с другом.'}`,
  );
  lines.push('');
  lines.push(
    `Прогон занял ${formatDuration(result.wallMs)} на ${cpus()[0]?.model ?? 'неизвестном процессоре'} (одно ядро), Node.js ${process.version}. ` +
      `Вызовов игры: ${fmt(total)}, из них отказов по правилам (не хватает ресурсов и подобное): ${fmt(result.refusals)}. ` +
      `База: ${options.dbPath === ':memory:' ? 'в памяти' : `файл, в конце ${fmt(Math.round(result.dbBytes / 1024))} КБ`}.`,
  );
  lines.push('');
  const share = (result.wallMs / (gameSec * 1000)) * 100;
  lines.push(
    `Игра шла в ${fmt(Math.round((gameSec * 1000) / result.wallMs))} раз быстрее настоящего времени: ` +
      `логика игры и база на этом процессоре тратят на ${fmt(options.players)} таких игроков ` +
      `${share < 0.01 ? 'меньше 0,01' : `около ${share.toFixed(2).replace('.', ',')}`} % одного ядра. ` +
      'Сеть и разбор запросов в прогон не входят; настоящий клиент с открытой картой спрашивает сервер чаще, чем бот.',
  );
  lines.push('');
  lines.push('## Сбои и нарушения');
  lines.push('');
  lines.push(
    result.failureCount === 0
      ? 'Сбоев нет: ни одно событие и ни один вызов не упали.'
      : `Сбоев: ${fmt(result.failureCount)}${result.failureCount > result.failures.length ? `, первые ${result.failures.length}:` : ':'}`,
  );
  for (const failure of result.failures) lines.push(`- ${failure}`);
  lines.push('');
  lines.push(
    result.violationCount === 0
      ? 'Проверка мира в конце прогона нарушений не нашла: ресурсы и воины неотрицательны и целы, в составах только известные воины, ' +
          'уровни зданий и исследований в пределах таблиц, лазареты не переполнены, марши не превышают слотов и не застряли, ' +
          'каждая занятая точка занята стоящим на ней обозом, герой числится в походе ровно тогда, когда его ведёт марш, у каждого альянса один глава и не больше участников, чем положено, ' +
          'каждая просьба о помощи отвечает идущему заказу участника и совпадает с ним числами, подкрепления стоят только у союзников, ' +
          'не больше одного войска игрока на замок и не больше, чем вмещает посольство хозяина, просроченных событий нет.'
      : `Нарушений: ${fmt(result.violationCount)}${result.violationCount > result.violations.length ? `, первые ${result.violations.length}:` : ':'}`,
  );
  for (const violation of result.violations) lines.push(`- ${violation}`);
  lines.push('');
  lines.push('## Время вызовов');
  lines.push('');
  lines.push('| Вызов | Сколько раз | В среднем, мс | 95 % быстрее, мс | Худший, мс |');
  lines.push('| --- | ---: | ---: | ---: | ---: |');
  for (const [name, t] of Object.entries(result.calls)) {
    lines.push(`| ${name} | ${fmt(t.count)} | ${ms(t.avgMs)} | ${ms(t.p95Ms)} | ${ms(t.maxMs)} |`);
  }
  lines.push('');
  lines.push('## Что стало с миром');
  lines.push('');
  const levels = Object.entries(result.castleLevels)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([level, n]) => `${level} ур. — ${n}`);
  lines.push(`Замки: ${levels.join(', ')}.`);
  const reportNames: Record<string, string> = { hunt: 'охота', attack: 'нападение', defense: 'оборона', scout: 'разведка', scouted: 'замечен разведчик', reinforce: 'бой подкрепления' };
  const reports = Object.entries(result.reports).map(([kind, n]) => `${reportNames[kind] ?? kind} — ${fmt(n)}`);
  lines.push(`Отчёты у игроков в конце (хранится не больше ${REPORTS_KEPT} на игрока): ${reports.join(', ') || 'нет'}.`);
  const marches = Object.entries(result.counts.marches).map(([kind, n]) => `${MARCH_NAMES[kind] ?? kind} — ${fmt(n)}`);
  lines.push(`Маршей в пути в конце: ${marches.join(', ') || 'нет'}. Тронутых ресурсных точек: ${fmt(result.counts.nodes)}.`);
  lines.push(
    `Альянсов в конце: ${fmt(result.counts.alliances)}, в них игроков: ${fmt(result.counts.allianceMembers)}. Сообщений в чатах хранится: ${fmt(result.counts.chatMessages)}.`,
  );
  const told = Object.entries(result.notifications).map(([kind, n]) => `${MESSAGE_NAMES[kind] ?? kind} — ${fmt(n)}`);
  lines.push(`Сообщений, которые игра передала бы боту (игроки не в игре; до ограничения частоты): ${told.join(', ') || 'нет'}.`);
  lines.push('');
  lines.push(`Таблицы баланса: версия ${balance.version}.`);
  lines.push('');
  return lines.join('\n');
}

function main(): void {
  const { options, write, shields } = parseArgs(process.argv.slice(2));
  const balancePath = process.env.BALANCE_PATH;
  const tables = loadBalance(balancePath || undefined);
  // Without the newcomer's shield the bots fight from the first hour: the run is there to load the server.
  const balance: Balance = shields ? tables : { ...tables, pvp: { ...tables.pvp, newbieShieldSec: 0 } };
  const merged = { ...DEFAULT_LOAD, ...options };
  console.error(`Прогон: ${merged.players} игроков, ${merged.hours} ч игры…`);
  const result = runLoad(balance, { ...options, onProgress: (line) => console.error(line) });
  const report = loadReport(result, balance, shields);
  if (write) {
    const path = fileURLToPath(new URL('../../docs/load.md', import.meta.url));
    writeFileSync(path, report);
    console.log(`Записано: ${path}`);
  } else {
    console.log(report);
  }
  if (result.failureCount > 0 || result.violationCount > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
