import { RESOURCE_IDS, TROOP_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ItemBag, ResourceId, TroopBag } from '../../shared/src/balance/types.ts';
import { counted, formatAmount, formatCompact, formatCoords, formatDuration, formatShare } from '../../shared/src/format.ts';
import { FORT_NAMES } from '../../shared/src/forts.ts';
import type { Report } from '../../shared/src/protocol.ts';
import { armyPower, armySize, troopCount } from '../../shared/src/troops.ts';
import { heroLine, heroNames } from './heroText.ts';
import { itemsText } from './itemText.ts';
import { t } from '../../shared/src/i18n.ts';

/** Reports in words: what the mail shows for every report the server keeps. */

export type ReportTone = 'good' | 'bad' | 'plain';

/** What a report is about: the mail sorts its letters by it. */
export type ReportGroup = 'battle' | 'scout' | 'gather' | 'system';

const KNOWN_REPORTS: readonly string[] = ['hunt', 'attack', 'defense', 'scout', 'scouted', 'explore', 'reinforce', 'plague', 'boss', 'fort', 'event', 'ship', 'gather'];
const SOLDIERS = ['воин', 'воина', 'воинов'] as const;
const ROUNDS = ['раунд', 'раунда', 'раундов'] as const;
const PLAYERS = ['игрок', 'игрока', 'игроков'] as const;

export function groupOf(report: Report): ReportGroup {
  if (report.kind === 'scout' || report.kind === 'scouted' || report.kind === 'explore') return 'scout';
  if (report.kind === 'gather') return 'gather';
  if (report.kind === 'plague' || report.kind === 'event' || report.kind === 'ship') return 'system';
  return 'battle';
}

/** "провиант 1,2K, дерево 300" */
export function bagText(balance: Balance, bag: Partial<Record<ResourceId, number>>): string {
  return RESOURCE_IDS.filter((id) => (bag[id] ?? 0) > 0)
    .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(bag[id] ?? 0)}`)
    .join(', ');
}

export function troopsText(balance: Balance, bag: TroopBag): string {
  return TROOP_IDS.filter((id) => troopCount(bag, id) > 0)
    .map((id) => `${balance.troops[id].name} ${formatCompact(troopCount(bag, id))}`)
    .join(', ');
}

/** A report in words: a title, a tone for the card border, and the lines under the title. */
export function describeReport(balance: Balance, report: Report): { title: string; tone: ReportTone; lines: string[] } {
  /** "Потери: убито — ...; ранено — ..." for one side of a battle. */
  function lossesText(lost: TroopBag, wounded: TroopBag | undefined, label = t('Потери')): string {
    // Of the lost, some are in the hospital; the rest are dead.
    const dead: TroopBag = {};
    for (const id of TROOP_IDS) {
      const count = troopCount(lost, id) - troopCount(wounded, id);
      if (count > 0) dead[id] = count;
    }
    const parts: string[] = [];
    if (armySize(dead) > 0) parts.push(t`убито — ${troopsText(balance, dead)}`);
    if (armySize(wounded) > 0) parts.push(t`ранено — ${troopsText(balance, wounded ?? {})}`);
    return parts.length > 0 ? `${label}: ${parts.join('; ')}` : t`${label}: нет`;
  }

  const sideSize = (side: { before: number }[]): number => side.reduce((sum, group) => sum + group.before, 0);
  const sideLost = (side: { before: number; after: number }[]): number =>
    side.reduce((sum, group) => sum + group.before - group.after, 0);

  /** What a report says about heroes: who led, who defended, what they learnt. */
  function heroLines(report: Report): string[] {
    const lines: string[] = [];
    if ((report.kind === 'hunt' || report.kind === 'attack') && report.hero) {
      lines.push(t`Во главе войска: ${heroLine(balance, report.hero)}. Опыт +${formatCompact(report.hero.xp)}.`);
    }
    if ((report.kind === 'hunt' || report.kind === 'attack') && report.spared && armySize(report.spared) > 0) {
      lines.push(t`Герой вернул домой павших: ${troopsText(balance, report.spared)}.`);
    }
    if (report.kind === 'attack' && report.defenderHeroes && report.defenderHeroes.length > 0) {
      lines.push(t`Во главе обороны: ${heroNames(balance, report.defenderHeroes)}.`);
    }
    if (report.kind === 'defense') {
      if (report.attackerHero) lines.push(t`Во главе нападавших: ${heroLine(balance, report.attackerHero)}.`);
      const own = report.heroes ?? [];
      if (own.length > 0) {
        // Only the heroes whose soldiers stood on the wall learnt something.
        const learnt = own.filter((hero) => hero.xp > 0).map((hero) => `${balance.heroes.list[hero.id]?.name ?? t('герой')} +${formatCompact(hero.xp)}`);
        lines.push(t`Во главе обороны: ${heroNames(balance, own)}.${learnt.length > 0 ? t` Опыт: ${learnt.join(', ')}.` : ''}`);
      }
    }
    if (report.kind === 'scout' && report.heroes && report.heroes.length > 0) {
      lines.push(t`Герои дома: ${heroNames(balance, report.heroes)}.`);
    }
    return lines;
  }

  /** A report in words: a title, a tone for the card border, and the lines under the title. */
  function describe(report: Report): { title: string; tone: 'good' | 'bad' | 'plain'; lines: string[] } {
    const told = describeBattle(report);
    // The heroes go before the last line, which says where it happened.
    const lines = [...told.lines];
    lines.splice(Math.max(0, lines.length - 1), 0, ...heroLines(report));
    return { ...told, lines };
  }

  /** The line about the items a battle gave, if it gave any: they are in the inventory already. */
  function itemsLine(items: ItemBag | undefined): string[] {
    const text = itemsText(balance, items);
    return text ? [t`В предметы: ${text}.`] : [];
  }

  function describeBattle(report: Report): { title: string; tone: 'good' | 'bad' | 'plain'; lines: string[] } {
    // A report of a kind this version of the game does not know yet: the server is newer than the page.
    if (!KNOWN_REPORTS.includes(report.kind)) {
      return { title: t('Новый отчёт'), tone: 'plain', lines: [t('Обновите игру, чтобы прочитать его.')] };
    }
    if (report.kind === 'hunt') {
      // The name comes with the report as the server's tables have it, in Russian.
      const target = t`${t(report.monsterName)}, ур. ${report.monsterLevel}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      if (!report.battle) {
        return { title: t`Лагерь уже был разбит: ${target}`, tone: 'plain', lines: [t('Войско вернулось без боя и без потерь.'), place] };
      }
      const rounds = t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.`;
      const fight = t`В бою: ${counted(sideSize(report.battle.attacker), SOLDIERS)}. ${lossesText(report.lost, report.wounded)}.`;
      const items = itemsLine(report.items);
      if (report.outcome === 'won') {
        return { title: t`Победа: ${target}`, tone: 'good', lines: [fight, t`Добыча: ${bagText(balance, report.loot) || t('унести было нечего')}. ${rounds}`, ...items, place] };
      }
      if (report.outcome === 'draw') {
        return { title: t`Пали все: ${target}`, tone: 'bad', lines: [fight, t`Лагерь разбит, но нести добычу некому. ${rounds}`, ...items, place] };
      }
      return { title: t`Поражение: ${target}`, tone: 'bad', lines: [fight, t`Лагерь устоял. ${rounds}`, place] };
    }

    if (report.kind === 'attack') {
      const target = t`${report.defenderName}, замок ур. ${report.defenderLevel}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      if (!report.battle) {
        if (report.outcome === 'allied') {
          return { title: t`Теперь союзник: ${target}`, tone: 'plain', lines: [t('Пока войско шло, вы стали союзниками. Оно вернулось без боя.'), place] };
        }
        if (report.outcome === 'cooldown') {
          const why = report.rally
            ? t('Замок недавно разграбил участник сбора. Войско вернулось без боя.')
            : t('Вы недавно разграбили этот замок другим войском. Это вернулось без боя.');
          return { title: t`Уже разграблен: ${target}`, tone: 'plain', lines: [why, place] };
        }
        return report.outcome === 'shielded'
          ? { title: t`Под щитом: ${target}`, tone: 'plain', lines: [t('Замок оказался под щитом. Войско вернулось без боя.'), place] }
          : { title: t('Замка на месте нет'), tone: 'plain', lines: [t('Войско вернулось без боя.'), place] };
      }
      const defenders = sideSize(report.battle.defender);
      const rounds = defenders > 0 ? t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.` : '';
      if (report.rally) {
        // A rally: the battle is everybody's, the losses and the loot in this report are the reader's own.
        const together = t`Сбор игрока ${report.rally.leaderName}: ${counted(report.rally.members, PLAYERS)}, ${counted(report.rally.soldiers, SOLDIERS)}.`;
        const own = `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`;
        const field = defenders > 0 ? t`Защитников: ${defenders}, из них пало ${sideLost(report.battle.defender)}.` : t('Замок никто не защищал.');
        const lines = [together, `${field} ${own}`];
        if (report.outcome === 'won') {
          return { title: t`Замок взят сбором: ${target}`, tone: 'good', lines: [...lines, t`Ваша доля добычи: ${bagText(balance, report.loot) || t('ничего')}. ${rounds}`, place] };
        }
        if (report.outcome === 'draw') {
          return { title: t`Пали все: ${target}`, tone: 'bad', lines: [...lines, t`Защита уничтожена, но нести добычу некому. ${rounds}`, place] };
        }
        return { title: t`Сбор отбит: ${target}`, tone: 'bad', lines: [...lines, t`Защитники устояли. ${rounds}`, place] };
      }
      const fight =
        defenders > 0
          ? t`Ваших в бою: ${counted(sideSize(report.battle.attacker), SOLDIERS)}, защитников: ${defenders}, из них пало ${sideLost(report.battle.defender)}. ${lossesText(report.lost, report.wounded)}.`
          : t`Замок никто не защищал. Пришло ${counted(sideSize(report.battle.attacker), SOLDIERS)}.`;
      if (report.outcome === 'won') {
        return { title: t`Замок взят: ${target}`, tone: 'good', lines: [fight, t`Добыча: ${bagText(balance, report.loot) || t('склад врага защитил всё')}. ${rounds}`, place] };
      }
      if (report.outcome === 'draw') {
        return { title: t`Пали все: ${target}`, tone: 'bad', lines: [fight, t`Защита уничтожена, но нести добычу некому. ${rounds}`, place] };
      }
      return { title: t`Штурм отбит: ${target}`, tone: 'bad', lines: [fight, t`Защитники устояли. ${rounds}`, place] };
    }

    if (report.kind === 'scout') {
      const target = t`${report.defenderName}, замок ур. ${report.defenderLevel}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      if (report.outcome === 'gone') {
        return { title: t('Разведка: замка на месте нет'), tone: 'plain', lines: [t('Разведчик вернулся ни с чем.'), place] };
      }
      if (report.outcome === 'allied') {
        return { title: t`Разведка: ${target}`, tone: 'plain', lines: [t('Пока разведчик ехал, вы стали союзниками. Он повернул у ворот.'), place] };
      }
      if (report.outcome === 'shielded' || !report.resources) {
        return { title: t`Разведка: ${target}`, tone: 'plain', lines: [t('Замок под щитом: разведчик ничего не увидел.'), place] };
      }
      const wallPct = report.wallLevel > 0 ? (balance.pvp.wallDefensePctByLevel[report.wallLevel - 1] ?? 0) : 0;
      const home = armySize(report.troops);
      return {
        title: t`Разведка: ${target}`,
        tone: 'plain',
        lines: [
          home > 0
            ? t`Воинов в замке: ${home}, сила ${formatCompact(armyPower(balance, report.troops))} — ${troopsText(balance, report.troops)}.`
            : t('Воинов в замке нет. Те, что в походе, разведчику не видны.'),
          report.wallLevel > 0 ? t`Стена ур. ${report.wallLevel}: защитники крепче на ${wallPct} %.` : t('Стены нет.'),
          t`На складах: ${bagText(balance, report.resources) || t('пусто')}.`,
          t`Можно унести: ${bagText(balance, report.lootable) || t('ничего — склад защищает всё')}.`,
          place,
        ],
      };
    }

    if (report.kind === 'explore') {
      const left = report.squares - report.squaresOpen;
      const map = t`Открыто карты: ${formatShare(report.mapOpen)}. Квадратов открыто целиком: ${report.squaresOpen} из ${report.squares}, в тумане ещё ${left}.`;
      if (report.area && report.square) {
        const { x0, y0, x1, y1 } = report.square;
        const square = `${formatCoords(x0, y0)} – ${formatCoords(x1, y1)}`;
        if (report.outcome === 'done') {
          return {
            title: t`Квадрат прочёсан: ${formatCoords(x0, y0)}`,
            tone: 'good',
            lines: [t`Разведчик прошёл весь квадрат ${square} и вернулся домой. Квадрат открыт целиком.`, map],
          };
        }
        return {
          title: t`Прочёсывание прервано: ${formatCoords(x0, y0)}`,
          tone: 'plain',
          lines: [t`Разведчика отозвали. Квадрат ${square} открыт на ${formatShare(report.squareOpen ?? 0)}: остальное осталось в тумане.`, map],
        };
      }
      const place = formatCoords(report.x, report.y);
      if (report.outcome === 'recalled') {
        return { title: t`Разведчик отозван: ${place}`, tone: 'plain', lines: [t`Разведчика отозвали по дороге к ${place}. Открыто то, что он успел увидеть.`, map] };
      }
      const reached = report.near
        ? t`До ${place} не пройти: кругом вода или горы. Разведчик осмотрелся с ближайшего места, ${formatCoords(report.near.x, report.near.y)}, и возвращается домой.`
        : t`Разведчик дошёл до ${place}, осмотрелся и возвращается домой.`;
      return { title: t`Разведка тумана: ${place}`, tone: 'plain', lines: [reached, map] };
    }

    if (report.kind === 'scouted') {
      return {
        title: t`Вас разведали: игрок ${report.attackerName}`,
        tone: 'bad',
        lines: [
          t('Сторожевая башня заметила разведчика. Он видел ваши склады, стену и воинов в замке.'),
          t`Замок разведчика: ${formatCoords(report.fromX, report.fromY)}`,
        ],
      };
    }

    if (report.kind === 'reinforce') {
      const castle = t`замок игрока ${report.hostName}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      const stood = t`На страже стояло ${counted(armySize(report.troops), SOLDIERS)}. Напал игрок ${report.attackerName}.`;
      const losses = `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`;
      const wiped = armySize(report.lost) >= armySize(report.troops);
      if (report.outcome === 'held' && !wiped) {
        return { title: t`Подкрепление отстояло ${castle}`, tone: 'good', lines: [stood, t`${losses} Уцелевшие остались на страже.`, place] };
      }
      if (report.outcome === 'held') {
        return { title: t`Устоял ${castle}, подкрепление пало`, tone: 'bad', lines: [stood, t`${losses} Из подкрепления не уцелел никто.`, place] };
      }
      return {
        title: report.outcome === 'draw' ? t`Пали все: ${castle}` : t`Оборона пала: ${castle}`,
        tone: 'bad',
        lines: [stood, t`${losses} Из подкрепления не уцелел никто.`, place],
      };
    }

    if (report.kind === 'plague') {
      return {
        title: t('Чума'),
        tone: 'bad',
        lines: [t`Чума пришла без предупреждения и унесла ${counted(armySize(report.lost), SOLDIERS)} — ${troopsText(balance, report.lost)}.`, t('Учившиеся в казармах и герои не пострадали.')],
      };
    }

    if (report.kind === 'boss') {
      const target = t`${t(report.bossName)}, ур. ${report.bossLevel}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      const together = t`Сбор игрока ${report.rally.leaderName}: ${counted(report.rally.members, PLAYERS)}, ${counted(report.rally.soldiers, SOLDIERS)}.`;
      if (!report.battle || report.outcome === 'gone') {
        return { title: t`Босса уже убили: ${target}`, tone: 'plain', lines: [t('Его убили до прихода сбора. Войско вернулось без боя.'), place] };
      }
      const rounds = t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.`;
      const field = t`Бойцов босса: ${report.bossBefore} из ${report.bossCount}, осталось ${report.bossAfter}.`;
      const own = `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`;
      const lines = [together, `${field} ${own}`];
      if (report.outcome === 'won' || report.outcome === 'draw') {
        const loot = report.outcome === 'won' ? t`Ваша доля добычи: ${bagText(balance, report.loot) || t('ничего')}.` : t('Нести добычу некому.');
        return {
          title: t`Босс повержен: ${target}`,
          tone: report.outcome === 'won' ? 'good' : 'bad',
          lines: [...lines, `${loot} ${t`Трофеев альянсу: ${report.trophies}.`} ${rounds}`, ...itemsLine(report.items), place],
        };
      }
      return { title: t`Босс устоял: ${target}`, tone: 'bad', lines: [...lines, t`Раны босса заживут, если его не добить. ${rounds}`, place] };
    }

    if (report.kind === 'fort') {
      const target = `${t(FORT_NAMES[report.fortType])} ${formatCoords(report.x, report.y)}`;
      const together = t`Сбор игрока ${report.rally.leaderName}: ${counted(report.rally.members, PLAYERS)}, ${counted(report.rally.soldiers, SOLDIERS)}.`;
      const own = `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`;
      const rounds = report.battle && report.battle.rounds.length > 0 ? t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.` : '';
      if (report.side === 'defence') {
        const enemy = t`Напал сбор альянса [${report.attackerTag}]: ${counted(report.rally.members, PLAYERS)}, ${counted(report.rally.soldiers, SOLDIERS)}.`;
        const stood = t`В гарнизоне было ваших: ${counted(armySize(report.troops), SOLDIERS)}.`;
        if (report.outcome === 'won') return { title: t`Гарнизон выстоял: ${target}`, tone: 'good', lines: [enemy, `${stood} ${own}`, rounds].filter(Boolean) };
        if (report.outcome === 'draw') {
          return { title: t`Пали все: ${target}`, tone: 'bad', lines: [enemy, `${stood} ${own}`, t('Место осталось за вашим альянсом.')] };
        }
        return { title: t`Потеряно: ${target}`, tone: 'bad', lines: [enemy, `${stood} ${own}`, t`Теперь место держит альянс [${report.attackerTag}].`] };
      }
      if (!report.battle || report.outcome === 'gone') {
        return { title: t`Без боя: ${target}`, tone: 'plain', lines: [t('Сбору не с кем было биться: место уже за вашим альянсом или под миром нового хозяина. Войско вернулось.')] };
      }
      const holder = report.holderTag ? t`Место держал альянс [${report.holderTag}].` : t('Место сторожил гарнизон чудовищ.');
      const lines = [together, holder, `${own} ${rounds}`.trim()];
      if (report.outcome === 'won') {
        return { title: t`Взято: ${target}`, tone: 'good', lines: [...lines, t('Теперь место за вашим альянсом: добыча всех участников растёт. Пришлите воинов в гарнизон.')] };
      }
      if (report.outcome === 'draw') return { title: t`Пали все: ${target}`, tone: 'bad', lines: [...lines, t('Захвата нет: некому войти в ворота.')] };
      return {
        title: t`Не взято: ${target}`,
        tone: 'bad',
        lines: [...lines, report.holderTag ? t('Защитники выстояли.') : t('Гарнизон поредел и не восстанавливается: следующий сбор добьёт остаток.')],
      };
    }

    if (report.kind === 'gather') {
      const resource = balance.resources[report.resource].name.toLowerCase();
      const load = `${resource} ${formatCompact(report.amount)}`;
      const lines = [t`Точка ур. ${report.nodeLevel}: привезено ${formatCompact(report.amount)} из ${formatCompact(report.capacity)} возможных.`];
      if (report.amount < report.capacity) lines.push(t('Груз неполный: точка иссякла или сбор отозвали раньше.'));
      if (report.by === 'army') lines.push(t`Вернулось домой: ${counted(report.soldiers ?? 0, SOLDIERS)}.`);
      lines.push(t`Клетка ${formatCoords(report.x, report.y)}`);
      const title = report.by === 'caravan' ? t`Обоз вернулся: ${load}` : t`Войско вернулось со сбора: ${load}`;
      return { title, tone: 'good', lines };
    }

    if (report.kind === 'ship') {
      const cargo = bagText(balance, report.cargo) || t('ничего');
      const place = t`Замок ${formatCoords(report.x, report.y)}`;
      if (report.side === 'received') {
        return { title: t`Ресурсы от игрока ${report.name}`, tone: 'good', lines: [t`Союзник прислал с рынка: ${cargo}.`, place] };
      }
      if (report.side === 'sent') {
        return { title: t`Ресурсы доставлены: ${report.name}`, tone: 'good', lines: [t`Обоз довёз союзнику: ${cargo}. Он уже едет назад.`, place] };
      }
      return {
        title: t('Обоз не доставил ресурсы'),
        tone: 'plain',
        lines: [t`Получатель больше не в вашем альянсе или переехал. Обоз везёт груз назад: ${cargo}.`, place],
      };
    }

    if (report.kind === 'event') {
      const name = balance.events.list[report.event]?.name ?? report.event;
      return {
        title: t`${name}: ${report.place} место`,
        tone: 'good',
        lines: [
          t`Очков: ${formatAmount(report.points)}.`,
          t`Награда за место: ${[bagText(balance, report.reward), itemsText(balance, report.items)].filter(Boolean).join('; ') || t('ничего')}.`,
        ],
      };
    }

    const enemy = report.rally
      ? t`сбор игрока ${report.attackerName}: ${counted(report.rally.members, PLAYERS)}`
      : t`напал игрок ${report.attackerName}`;
    const from = t`Замок нападавшего: ${formatCoords(report.fromX, report.fromY)}`;
    const garrison = sideSize(report.battle.defender);
    const rounds = garrison > 0 ? t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.` : '';
    const fight =
      garrison > 0
        ? t`Нападало ${counted(sideSize(report.battle.attacker), SOLDIERS)}, из них пало ${sideLost(report.battle.attacker)}. ` +
          t`Защищало ${garrison}${report.allies ? t`, из них ${counted(report.allies.soldiers, SOLDIERS)} союзников (пало ${report.allies.lost})` : ''}. ` +
          `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`
        : t`Пришло ${counted(sideSize(report.battle.attacker), SOLDIERS)}. В замке не было ни одного воина.`;
    if (report.outcome === 'held') {
      return { title: t`Замок устоял: ${enemy}`, tone: 'good', lines: [fight, rounds, from].filter(Boolean) };
    }
    if (report.outcome === 'draw') {
      return { title: t`Пали все: ${enemy}`, tone: 'bad', lines: [fight, t`Враг не унёс ничего. ${rounds}`, from] };
    }
    const shield = balance.pvp.repeatAttackCooldownSec > 0
      ? t` Этот игрок не сможет напасть снова ${formatDuration(balance.pvp.repeatAttackCooldownSec * 1000)}.`
      : '';
    return {
      title: t`Замок разграблен: ${enemy}`,
      tone: 'bad',
      lines: [fight, t`Унесли: ${bagText(balance, report.loot) || t('ничего — склад защитил всё')}.${shield} ${rounds}`, from],
    };
  }
  return describe(report);
}
