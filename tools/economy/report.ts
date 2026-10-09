import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { helpCutMs } from '../../shared/src/alliance.ts';
import { HERO_IDS, RESOURCE_IDS, TROOP_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, BuildingId, ResourceBag, TroopBag } from '../../shared/src/balance/types.ts';
import { formatAmount, formatDuration } from '../../shared/src/format.ts';
import { monsterGroups, resolveBattle, troopGroups } from '../../shared/src/battle.ts';
import { monsterOf, monsterPower } from '../../shared/src/hunt.ts';
import { fighterPower } from '../../shared/src/troops.ts';
import { gatherMs, gatherRate } from '../../shared/src/march.ts';
import { createCity } from '../../shared/src/city.ts';
import { caravanPerHour, foragePerHour } from '../../shared/src/forage.ts';
import { armyMarchSize } from '../../shared/src/troops.ts';
import { hashCoords } from '../../shared/src/rng.ts';
import { drawWeek, plagueLossPct } from '../../shared/src/weeks.ts';
import type { PastWeek } from '../../shared/src/weeks.ts';
import { simulateEconomy } from './simulate.ts';
import type { SimOptions } from './simulate.ts';

/**
 * Prints the balance tables and the economy simulation as Markdown.
 *   node tools/economy/report.ts           -> to the console
 *   node tools/economy/report.ts --write   -> rewrites docs/balance.md
 * docs/balance.md is generated: edit shared/balance/balance.json, then run this again.
 */

const PROFILES: { name: string; options: Partial<SimOptions> }[] = [
  { name: 'Редкий игрок, 2 захода в день', options: { sessionHours: [9, 21] } },
  { name: 'Обычный игрок, 5 заходов в день', options: {} },
  { name: 'Активный игрок, 8 заходов в день', options: { sessionHours: [8, 10, 12, 14, 16, 18, 20, 22] } },
  { name: 'Обычный игрок с VIP 4', options: { vipPoints: 6000 } },
  { name: 'Обычный игрок с VIP 10', options: { vipPoints: 100_000 } },
];

const fmt = (n: number): string => formatAmount(n).replaceAll(String.fromCharCode(0xa0), ' ');

function bagText(balance: Balance, bag: ResourceBag): string {
  const parts = RESOURCE_IDS.filter((id) => (bag[id] ?? 0) > 0).map(
    (id) => `${balance.resources[id].name.toLowerCase()} ${fmt(bag[id]!)}`,
  );
  return parts.length > 0 ? parts.join(', ') : '—';
}

function roundBag(bag: ResourceBag): ResourceBag {
  const out: ResourceBag = {};
  for (const id of RESOURCE_IDS) if (bag[id]) out[id] = Math.round(bag[id]!);
  return out;
}

function timeText(sec: number): string {
  return sec === 0 ? '—' : formatDuration(sec * 1000);
}

function buildReport(balance: Balance): string {
  const lines: string[] = [];
  lines.push(`# Баланс: уровни 1–${balance.maxLevel}`);
  lines.push('');
  lines.push('> Файл создаётся командой `npm run sim:economy:write`. Руками не править:');
  lines.push('> источник правды — `shared/balance/balance.json`.');
  lines.push('');
  lines.push(`## Дорога к замку ${balance.maxLevel} уровня`);
  lines.push('');
  lines.push('Симуляция бесплатного игрока, который за каждый заход ставит самое полезное из доступного.');
  lines.push('Игрок в каждый заход отправляет свободные обозы за провиантом и деревом и держит академию занятой,');
  lines.push('но не тратит на науку половину того, что нужно на следующий уровень замка.');
  lines.push('На свободном участке двора он ставит ту постройку, которой меньше всего против цены следующего уровня замка');
  lines.push('(камня нужно вдвое меньше провианта, золота — ещё меньше), затем поднимает самую низкую постройку.');
  lines.push('Раз в день он берёт награду за вход (ресурсы и очки VIP) и открывает сундуки дня, которые заработал стройкой,');
  lines.push('наукой и обозами, а в первый заход дня забирает задания новичка и подвиги (см. ниже).');
  lines.push('Ускорения из наград он тратит на замок и науку; вторую очередь стройки и науки из награды за вход открывает,');
  lines.push('когда первая занята, и ставит туда то, что оставляет половину цены следующего уровня замка.');
  lines.push('Игрок с VIP получает очки VIP сразу. Войска, помощь альянса, недели астрологов и');
  lines.push('мероприятия в модель не входят, поэтому копится излишек провианта и дерева.');
  lines.push('');
  const results = PROFILES.map((profile) => simulateEconomy(balance, profile.options));
  lines.push(`| Уровень замка | ${PROFILES.map((p) => p.name).join(' | ')} |`);
  lines.push(`| --- | ${PROFILES.map(() => '---').join(' | ')} |`);
  for (let level = 2; level <= balance.maxLevel; level++) {
    const cells = results.map((r) => {
      const hit = r.milestones.find((m) => m.castleLevel === level);
      return hit ? formatDuration(hit.atMs) : 'не достигнут';
    });
    lines.push(`| ${level} | ${cells.join(' | ')} |`);
  }
  lines.push('');
  lines.push(
    'Цель (Р-096): обычный игрок без VIP получает замок 4 уровня за первые 15 минут, 10 уровня — за 10–20 дней, 15 — за 5–10 недель, ' +
      '20 — за 3–5 месяцев, 30 — примерно за год (10–14 месяцев). Ни один уровень не ждёт дольше семи недель, а каждые пять уровней даются дольше предыдущих пяти.',
  );
  lines.push('');
  const regular = results[1]!;
  const bare = simulateEconomy(balance, { caravans: false, research: false });
  const reached = (r: typeof regular, level: number): string => {
    const hit = r.milestones.find((m) => m.castleLevel === level);
    return hit ? formatDuration(hit.atMs) : 'не достигнут';
  };
  lines.push(
    `Обычный игрок за это время отправляет ${regular.caravansSent} обозов (привозят провианта ${fmt(regular.gathered.food)}, ` +
      `дерева ${fmt(regular.gathered.wood)}) и заканчивает ${regular.researchOrders.length} исследований. ` +
      `Без обозов и науки тот же игрок доходит до замка 10 за ${reached(bare, 10)} вместо ${reached(regular, 10)}, ` +
      `до замка ${balance.maxLevel} — за ${reached(bare, balance.maxLevel)} вместо ${reached(regular, balance.maxLevel)}. ` +
      `Без награды за вход и сундуков дня замок ${balance.maxLevel} приходит за ${reached(simulateEconomy(balance, { dailyRewards: false }), balance.maxLevel)}, ` +
      `если не тратить ускорения из этих наград — за ${reached(simulateEconomy(balance, { useItems: false }), balance.maxLevel)}, ` +
      `а если не открывать вторую очередь стройки и науки из наград — за ${reached(simulateEconomy(balance, { extraQueues: false }), balance.maxLevel)}.`,
  );
  lines.push('');

  lines.push('## Замок');
  lines.push('');
  lines.push('| Уровень | Цена | Время | Нужны здания | Награда за уровень |');
  lines.push('| --- | --- | --- | --- | --- |');
  balance.buildings.castle.levels.forEach((level, i) => {
    const n = i + 1;
    if (n === 1) return;
    const req = Object.entries(balance.castleRequirements[String(n)] ?? {})
      .map(([id, lvl]) => `${balance.buildings[id as BuildingId].name} ${lvl}`)
      .join(', ');
    const reward = bagText(balance, balance.castleRewards[String(n)] ?? {});
    lines.push(`| ${n} | ${bagText(balance, level.cost)} | ${timeText(level.timeSec)} | ${req || '—'} | ${reward} |`);
  });
  lines.push('');

  lines.push('## Двор: участки под добывающие постройки');
  lines.push('');
  lines.push(
    'Ферма, лесопилка, каменоломня и золотой рудник строятся на участках двора: что поставить на участок, решает игрок, ' +
      'одинаковых построек может быть несколько. Добыча ресурса — сумма по всем его постройкам. Постройку можно снести: ' +
      'участок освобождается сразу, потраченное не возвращается.',
  );
  lines.push('');
  // Only the castle levels that open a plot: thirty columns would not fit a page.
  const plotSteps = balance.plots.countByCastleLevel
    .map((count, i) => ({ level: i + 1, count }))
    .filter((step, i, all) => i === 0 || step.count !== all[i - 1]!.count);
  lines.push(`| Уровень замка | ${plotSteps.map((step) => step.level).join(' | ')} |`);
  lines.push(`| --- | ${plotSteps.map(() => '---').join(' | ')} |`);
  lines.push(`| Участков | ${plotSteps.map((step) => step.count).join(' | ')} |`);
  lines.push('');

  lines.push('## Добыча и склад');
  lines.push('');
  lines.push('Добыча — одной постройки.');
  lines.push('');
  lines.push('| Уровень | Ферма и лесопилка, в час | Каменоломня, в час | Золотой рудник, в час | Склад: предел | Склад: защищено |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (let i = 0; i < balance.maxLevel; i++) {
    const farm = balance.buildings.farm.levels[i]!;
    const quarry = balance.buildings.quarry.levels[i]!;
    const gold = balance.buildings.goldMine.levels[i]!;
    const warehouse = balance.buildings.warehouse.levels[i]!;
    lines.push(
      `| ${i + 1} | ${fmt(farm.productionPerHour ?? 0)} | ${fmt(quarry.productionPerHour ?? 0)} | ${fmt(gold.productionPerHour ?? 0)} | ${fmt(warehouse.capacity ?? 0)} | ${fmt(warehouse.protectedAmount ?? 0)} |`,
    );
  }
  lines.push('');
  lines.push(`Без склада предел хранения — ${fmt(balance.baseStorage)} каждого ресурса.`);
  lines.push('');

  lines.push('## Здания');
  lines.push('');
  const shown = [1, 10, 20, balance.maxLevel].filter((level, i, all) => level <= balance.maxLevel && all.indexOf(level) === i);
  lines.push(`| Здание | Открывается на уровне замка | ${shown.map((level) => `Цена и время ${level} уровня`).join(' | ')} |`);
  lines.push(`| --- | --- | ${shown.map(() => '---').join(' | ')} |`);
  for (const [id, def] of Object.entries(balance.buildings)) {
    if (id === 'castle') continue;
    const cells = shown.map((level) => {
      const row = def.levels[level - 1]!;
      return `${bagText(balance, row.cost)}; ${timeText(row.timeSec)}`;
    });
    lines.push(`| ${def.name} | ${def.unlockCastleLevel} | ${cells.join(' | ')} |`);
  }
  lines.push('');
  lines.push(`Стартовые ресурсы: ${bagText(balance, balance.start.resources)}.`);
  lines.push('');

  lines.push('## Обозы и ресурсные точки');
  lines.push('');
  const tilesPerMin = balance.march.speedTilesPerMin;
  lines.push(
    `Обоз идёт ${fmt(tilesPerMin)} клеток в минуту (100 клеток за ${formatDuration((100 / tilesPerMin) * 60_000)}), ` +
      `грузит ${fmt(balance.caravan.gatherPerHour)} в час на точке 1 уровня и быстрее на богатых точках. Исчерпанная точка восстанавливается за ` +
      `${formatDuration(balance.nodes.respawnSec * 1000)}.`,
  );
  lines.push('');
  lines.push('| Уровень | Обозов у замка | Груз обоза | Время погрузки | Запас точки этого уровня |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (let i = 0; i < balance.maxLevel; i++) {
    const load = balance.caravan.capacityByCastleLevel[i]!;
    lines.push(
      `| ${i + 1} | ${balance.caravan.slotsByCastleLevel[i]} | ${fmt(load)} | ${formatDuration(gatherMs(balance, load))} | ${i < balance.nodes.capacityByLevel.length ? fmt(balance.nodes.capacityByLevel[i]!) : '—'} |`,
    );
  }
  lines.push('');

  lines.push('| Уровень точки | Запас | Погрузка обозом в час | Войском в час |');
  lines.push('| --- | --- | --- | --- |');
  for (let level = 1; level <= balance.nodes.capacityByLevel.length; level++) {
    lines.push(
      `| ${level} | ${fmt(balance.nodes.capacityByLevel[level - 1]!)} | ${fmt(Math.round(gatherRate(balance, 'gather', level)))} | ${fmt(Math.round(gatherRate(balance, 'forage', level)))} |`,
    );
  }
  lines.push('');

  lines.push('## Сбор войсками');
  lines.push('');
  lines.push(
    `Второй способ сбора (Р-099): войско идёт к точке со скоростью самого медленного воина, грузит ` +
      `${fmt(balance.forage.gatherPct)} % того, что обоз на той же точке, и уносит столько, сколько ` +
      'поднимают воины; герой с навыком «груз» добавляет. Занимает поход войска, очков действий не тратит. ' +
      'Обоз выгоднее: ниже — сколько ресурсов в час всей поездки (туда, погрузка, обратно) приносит обоз и ' +
      'полный поход лучшего по грузу вида воинов, без исследований и героя, на точке самого высокого уровня, какая бывает в зоне этого замка ' +
      '(Окраины — 3, Срединные земли — 6, Сердце — 10).',
  );
  lines.push('');
  const distances = [10, 25, 50];
  lines.push(`| Уровень замка | Воинов в походе | ${distances.map((d) => `${d} клеток: обоз / войско`).join(' | ')} |`);
  lines.push(`| --- | --- | ${distances.map(() => '---').join(' | ')} |`);
  for (const castle of [1, 3, 5, 10, 15, 20, 25, 30]) {
    if (castle > balance.maxLevel) continue;
    const start = createCity(balance, 0);
    const city = { ...start, buildings: { ...start.buildings, castle } };
    const size = armyMarchSize(balance, castle);
    const level = castle >= 17 ? 10 : castle >= 10 ? 6 : 3;
    const holds = balance.nodes.capacityByLevel[level - 1]!;
    const cells = distances.map((d) => {
      let army = 0;
      for (const id of TROOP_IDS) army = Math.max(army, foragePerHour(balance, city, { [id]: size }, d, null, level, holds));
      return `${fmt(Math.round(caravanPerHour(balance, city, d, level, holds)))} / ${fmt(Math.round(army))}`;
    });
    lines.push(`| ${castle} | ${fmt(size)} | ${cells.join(' | ')} |`);
  }
  lines.push('');

  lines.push('## Исследования');
  lines.push('');
  lines.push('Вторая очередь города: одно исследование за раз. Бонус в таблице — итоговый на этом уровне.');
  lines.push('');
  for (const [branch, heading] of [
    ['economy', 'Экономика'],
    ['military', 'Военное дело (Р-108)'],
  ] as const) {
    lines.push(`### ${heading}`);
    lines.push('');
    lines.push('| Исследование | Что даёт | Уровень | Нужна академия | Цена | Время | Бонус |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const def of Object.values(balance.research).filter((one) => one.branch === branch)) {
      def.levels.forEach((level, i) => {
        const bonus = def.effect.kind === 'troopTier' ? 'открывает ранг' : `+${level.bonusPct} %`;
        lines.push(
          `| ${i === 0 ? def.name : ''} | ${i === 0 ? def.description : ''} | ${i + 1} | ${level.academyLevel} | ${bagText(balance, level.cost)} | ${timeText(level.timeSec)} | ${bonus} |`,
        );
      });
    }
    lines.push('');
  }

  lines.push('## Войска');
  lines.push('');
  const strongNames: Record<string, string> = { infantry: 'пехота', archers: 'лучники', cavalry: 'кавалерия' };
  const beats: Record<string, string> = { infantry: 'пехота бьёт', archers: 'лучники бьют', cavalry: 'кавалерия бьёт' };
  const beaten: Record<string, string> = { infantry: 'пехоту', archers: 'лучников', cavalry: 'кавалерию' };
  lines.push(
    `Треугольник: ${Object.entries(balance.battle.strongAgainst)
      .map(([from, to]) => `${beats[from]} ${beaten[to]}`)
      .join(', ')} ` +
      `(+${balance.battle.strongPct} % урона по слабому типу, −${balance.battle.weakPct} % по сильному). ` +
      `Бой идёт до ${balance.battle.maxRounds} раундов, урон каждого отряда колеблется на ±${balance.battle.randomPct} %.`,
  );
  lines.push('');
  lines.push('| Воин | Тип | Здание и уровень | Атака | Защита | Здоровье | Скорость | Груз | Цена | Обучение |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const def of Object.values(balance.troops)) {
    lines.push(
      `| ${def.name} | ${strongNames[def.type]} | ${balance.buildings[def.building].name} ${def.buildingLevel} | ${def.attack} | ${def.defense} | ${def.health} | ${def.speed} | ${def.load} | ${bagText(balance, def.cost)} | ${timeText(def.trainSec)} |`,
    );
  }
  lines.push('');
  lines.push('| Уровень | Отряд за одно обучение (уровень здания) | Походов войска (уровень замка) | Воинов в походе (уровень замка) |');
  lines.push('| --- | --- | --- | --- |');
  for (let i = 0; i < balance.maxLevel; i++) {
    lines.push(
      `| ${i + 1} | ${balance.army.batchByBuildingLevel[i]} | ${balance.army.marchSlotsByCastleLevel[i]} | ${balance.army.marchSizeByCastleLevel[i]} |`,
    );
  }
  lines.push('');

  lines.push('## Лазарет и очки действий');
  lines.push('');
  lines.push(
    `${balance.hospital.woundedPct} % потерь в бою — раненые, пока в лазарете есть места; остальные убиты. ` +
      `Лечение стоит ${balance.hospital.healCostPct} % цены обучения и занимает ${balance.hospital.healTimePct} % его времени. ` +
      `Мест в лазарете по уровням: ${balance.hospital.capacityByLevel.join(', ')}.`,
  );
  lines.push('');
  lines.push(
    `Очков действий до ${balance.stamina.max}, восстанавливается ${fmt(balance.stamina.regenPerHour)} в час. ` +
      `Поход на чудовищ стоит ${balance.stamina.huntCost}: с полного запаса это ${Math.floor(balance.stamina.max / balance.stamina.huntCost)} походов подряд ` +
      `и ${fmt(Math.floor((balance.stamina.regenPerHour * 24) / balance.stamina.huntCost))} в сутки.`,
  );
  lines.push('');

  lines.push('## Атака замков');
  lines.push('');
  lines.push(
    `Щит новичка — ${formatDuration(balance.pvp.newbieShieldSec * 1000)} или до ${balance.pvp.newbieShieldMaxCastle} уровня замка; снимается, если игрок нападает сам. ` +
      `Разграбив замок, тот же игрок не может напасть на него снова ${formatDuration(balance.pvp.repeatAttackCooldownSec * 1000)}. ` +
      `Раненых у защитника ${balance.pvp.defenderWoundedPct} % потерь (у нападающего ${balance.hospital.woundedPct} %). ` +
      `Без склада защищено по ${fmt(balance.pvp.protectedWithoutWarehouse)} каждого ресурса. ` +
      `Разведчик едет ${balance.pvp.scoutSpeedTilesPerMin} клеток в минуту (пехота — ${balance.troops.inf1.speed}, кавалерия — ${balance.troops.cav1.speed}), ` +
      `одновременно в пути — ${balance.pvp.scoutSlots}, с лагерем разведчиков — до ${balance.buildings.scoutCamp.levels[balance.maxLevel - 1]!.scouts}.`,
  );
  lines.push('');
  lines.push('| Уровень | Стена: защита воинов в замке | Склад: защищено от грабежа |');
  lines.push('| --- | --- | --- |');
  for (let i = 0; i < balance.maxLevel; i++) {
    lines.push(
      `| ${i + 1} | +${balance.pvp.wallDefensePctByLevel[i]} % | ${fmt(balance.buildings.warehouse.levels[i]!.protectedAmount ?? 0)} |`,
    );
  }
  lines.push('');

  lines.push('## Герои');
  lines.push('');
  lines.push(
    `Таверна открывается на ${balance.buildings.heroHall.unlockCastleLevel} уровне замка. Герой ведёт один поход за раз и усиливает ` +
      'атаку и защиту воинов своего типа; пока он дома, он так же усиливает оборону замка. ' +
      `Опыт — ${balance.heroes.xpPerKill} за каждого поверженного врага, умноженный на ранг воина (чудовище считается первым рангом).`,
  );
  lines.push('');
  const top = balance.heroes.xpByLevel.length;
  lines.push('| Герой | Усиливает | Уровень зала | Найм | Бонус за уровень героя | На высшем уровне | Навык похода | Навык на высшем уровне |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  const typeNames = { infantry: 'пехоту', archers: 'лучников', cavalry: 'кавалерию' } as const;
  const skillNames = { speed: 'скорость марша', load: 'груз', losses: 'меньше потерь' } as const;
  for (const id of HERO_IDS) {
    const hero = balance.heroes.list[id];
    lines.push(
      `| ${hero.name} | ${typeNames[hero.type]} | ${hero.hallLevel} | ${hero.hireCost ? bagText(balance, hero.hireCost) : 'приходит сам'} | +${hero.bonusPctPerLevel} % | +${hero.bonusPctPerLevel * top} % | ` +
        `${skillNames[hero.skill]}, ${hero.skillPctPerLevel} % за уровень | ${hero.skillPctPerLevel * top} % |`,
    );
  }
  lines.push('');
  lines.push(`Опыт для уровней 1–${top}: ${balance.heroes.xpByLevel.map((xp) => fmt(xp)).join(', ')}.`);
  lines.push('');
  lines.push(
    `Навык похода работает с ${balance.heroes.skillFromLevel} уровня героя и только в походе, который он ведёт. «Меньше потерь» — ` +
      'такая доля павших воинов его войска возвращается домой; «груз» — во столько больше добычи несёт войско; ' +
      '«скорость марша» складывается со скоростью от исследований. Оборону замка ведёт сильнейший герой каждого типа войск, что дома.',
  );
  lines.push('');
  lines.push(
    `Снаряжение: ${balance.heroes.gear.slots.weapon.name.toLowerCase()} усиливает атаку воинов героя, ` +
      `${balance.heroes.gear.slots.armor.name.toLowerCase()} — их защиту. Куётся в зале героев за ресурсы, сразу; у каждого героя своё.`,
  );
  lines.push('');
  lines.push('| Уровень | Нужна таверна | Бонус | Цена |');
  lines.push('| --- | --- | --- | --- |');
  balance.heroes.gear.levels.forEach((level, i) => {
    lines.push(`| ${i + 1} | ${level.hallLevel} | +${level.pct} % | ${bagText(balance, level.cost)} |`);
  });
  lines.push('');

  lines.push('## Альянсы');
  lines.push('');
  const ally = balance.alliance;
  lines.push(
    `Посольство открывается на ${balance.buildings.embassy.unlockCastleLevel} уровне замка; основать альянс можно с посольством ` +
      `${ally.createEmbassyLevel} уровня, вступить в чужой — без него. В альянсе до ${ally.maxMembers} игроков. ` +
      `В чате хранится ${ally.chatKeep} последних сообщений.`,
  );
  lines.push('');
  lines.push(
    `Помощь: каждое нажатие союзника сокращает стройку или исследование на ${ally.helpCutPct} % его времени (от начала до конца, каким оно стало к этому нажатию), но не меньше чем на ` +
      `${formatDuration(ally.helpCutMinSec * 1000)}. Один заказ принимает ${ally.helpBase} нажатий и ещё ${ally.helpPerEmbassyLevel} за каждый уровень посольства ` +
      'хозяина; один союзник помогает одному заказу один раз.',
  );
  lines.push('');
  lines.push(`| Заказ длиной | Одно нажатие | Посольство 1 ур., все нажатия | Посольство 10 ур. | Посольство ${balance.maxLevel} ур. |`);
  lines.push('| --- | --- | --- | --- | --- |');
  for (const sec of [300, 3600, 6 * 3600, 24 * 3600, 3 * 24 * 3600]) {
    const cut = helpCutMs(balance, { startedAt: 0, finishAt: sec * 1000 });
    const all = (embassy: number): string => {
      // Every press counts from the time the order has by then, as the game does.
      let finishAt = sec * 1000;
      for (let i = 0; i < ally.helpBase + ally.helpPerEmbassyLevel * embassy; i++) {
        finishAt = Math.max(0, finishAt - helpCutMs(balance, { startedAt: 0, finishAt }));
      }
      const total = sec * 1000 - finishAt;
      return `${formatDuration(total)} (${Math.round((total / (sec * 1000)) * 100)} %)`;
    };
    lines.push(`| ${formatDuration(sec * 1000)} | ${formatDuration(cut)} | ${all(1)} | ${all(10)} | ${all(balance.maxLevel)} |`);
  }
  lines.push('');

  lines.push(
    'Подкрепления: войско союзника стоит в замке и бьётся за него вместе с гарнизоном. Сколько чужих воинов войдёт, решает посольство хозяина; ' +
      'одно войско от игрока на замок, оно занимает поход владельца.',
  );
  lines.push('');
  lines.push('| Уровень посольства | Воинов союзников в замке | Воинов в сборе |');
  lines.push('| --- | --- | --- |');
  ally.reinforceCapacityByEmbassyLevel.forEach((n, i) => {
    lines.push(`| ${i + 1} | ${fmt(n)} | ${fmt(ally.rallyCapacityByEmbassyLevel[i]!)} |`);
  });
  lines.push('');
  lines.push(
    `Сборы: вождь ждёт союзников ${ally.rallyWaitMinutes.map((m) => `${m}`).join(', ')} мин на выбор, затем все выступают вместе. ` +
      'Сколько воинов вместит сбор, вместе с войском вождя, решает посольство вождя (таблица выше).',
  );
  lines.push('');

  lines.push('## Чудовища');
  lines.push('');
  lines.push(
    `Разбитый лагерь возвращается через ${formatDuration(balance.monsters.respawnSec * 1000)}. Добычу ограничивает груз выживших воинов. ` +
      `Лагеря трёх видов: ${balance.monsters.kinds.map((kind) => strongNames[kind.type]).join(', ')}; вид меняет имя и тип бойцов, а не силу лагеря. ` +
      'В последних столбцах — сколько ополченцев (первый воин казармы) нужно, чтобы победить лагерь этого вида с потерями не больше четверти.',
  );
  lines.push('');
  const kindHeads = balance.monsters.kinds.map((kind) => { const name = strongNames[kind.type]!; return name[0]!.toUpperCase() + name.slice(1); });
  lines.push(`| Уровень | ${kindHeads.join(' | ')} | Бойцов | Атака | Защита | Здоровье | Сила | Награда | ${kindHeads.map((head) => `Ополченцев: ${head.toLowerCase()}`).join(' | ')} |`);
  lines.push(`| --- | ${kindHeads.map(() => '---').join(' | ')} | --- | --- | --- | --- | --- | --- | ${kindHeads.map(() => '---').join(' | ')} |`);
  balance.monsters.levels.forEach((_, i) => {
    const camps = balance.monsters.kinds.map((__, kind) => monsterOf(balance, i + 1, kind));
    const needs = camps.map((camp) => {
      for (let size = 1; size <= 3000; size = Math.max(size + 1, Math.ceil(size * 1.1))) {
        const result = resolveBattle(balance.battle, troopGroups(balance, { inf1: size }), monsterGroups(camp), 1);
        const left = result.attacker.reduce((sum, group) => sum + group.after, 0);
        if (result.winner === 'attacker' && left >= size * 0.75) return `около ${fmt(size)}`;
      }
      return 'больше 3 000';
    });
    const monster = camps[0]!;
    lines.push(
      `| ${i + 1} | ${camps.map((camp) => camp.name).join(' | ')} | ${fmt(monster.count)} | ${monster.attack} | ${monster.defense} | ${monster.health} | ${fmt(monsterPower(balance, monster))} | ${bagText(balance, monster.reward)} | ${needs.join(' | ')} |`,
    );
  });
  lines.push('');

  lines.push('## Боссы и центр альянса');
  lines.push('');
  lines.push(
    `На босса идут только сбором альянса. Урон держится: не тронутый ${formatDuration(balance.bosses.healSec * 1000)} босс восстанавливается целиком, ` +
      `убитый возвращается через ${formatDuration(balance.bosses.respawnSec * 1000)}. Ресурсы делятся между участниками сбора по грузу, трофеи уходят альянсу вождя. ` +
      'В последнем столбце — сколько воинов одного ранга, поровну пехоты, стрелков и конницы, побеждают босса за один сбор и возвращаются хотя бы наполовину.',
  );
  lines.push('');
  lines.push('| Уровень | Босс | Тип | Бойцов | Атака | Защита | Здоровье | Сила | Награда | Трофеи | Сбор для победы |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  balance.bosses.levels.forEach((boss, i) => {
    const rank = Math.min(i + 2, 6);
    let need = 'больше 4 000';
    for (let size = 3; size <= 4000; size = Math.max(size + 1, Math.ceil(size * 1.05))) {
      const third = Math.round(size / 3);
      const army = { [`inf${rank}`]: third, [`arc${rank}`]: third, [`cav${rank}`]: third } as TroopBag;
      const result = resolveBattle(balance.battle, troopGroups(balance, army), monsterGroups(boss), 1);
      const left = result.attacker.reduce((sum, group) => sum + group.after, 0);
      if (result.winner === 'attacker' && left >= third * 3 * 0.5) {
        need = `около ${fmt(third * 3)} ранга ${rank}`;
        break;
      }
    }
    lines.push(
      `| ${i + 1} | ${boss.name} | ${strongNames[boss.type]} | ${fmt(boss.count)} | ${boss.attack} | ${boss.defense} | ${boss.health} | ${fmt(monsterPower(balance, boss))} | ${bagText(balance, boss.reward)} | ${boss.trophies} | ${need} |`,
    );
  });
  lines.push('');
  lines.push('Центр альянса улучшает глава или офицер за трофеи из казны; каждый уровень прибавляет всем участникам процент к размеру похода.');
  lines.push('');
  lines.push('| Уровень центра | Трофеев за уровень | Размер похода |');
  lines.push('| --- | --- | --- |');
  ally.centerTrophies.forEach((price, i) => {
    lines.push(`| ${i + 1} | ${fmt(price)} | +${ally.centerMarchPct[i]} % |`);
  });
  lines.push('');

  lines.push('## Задания новичка и подвиги');
  lines.push('');
  lines.push(
    'Цепочка заданий ведёт новичка до замка 15 и показывает механики по одной. После уровня замка 5 задания ' +
      'дают только провиант и дерево: камень и золото держат темп игры, их платят награды за уровень замка. ' +
      'На пути к каждому уровню замка задания вместе дают не больше трети его цены (проверяет тест).',
  );
  lines.push('');
  lines.push('| № | Задание | Награда |');
  lines.push('| --- | --- | --- |');
  balance.quests.forEach((quest, i) => {
    lines.push(`| ${i + 1} | ${quest.title} | ${bagText(balance, quest.reward)} |`);
  });
  lines.push('');
  lines.push('| Уровень замка | Заданий на пути к нему | Они дают | Цена уровня | Доля |');
  lines.push('| --- | --- | --- | --- | --- |');
  let stage: ResourceBag = {};
  let count = 0;
  const bagSum = (bag: ResourceBag): number => RESOURCE_IDS.reduce((sum, id) => sum + (bag[id] ?? 0), 0);
  for (const quest of balance.quests) {
    count++;
    for (const id of RESOURCE_IDS) if (quest.reward[id]) stage[id] = (stage[id] ?? 0) + quest.reward[id]!;
    if (!('building' in quest.goal) || quest.goal.building !== 'castle') continue;
    const price = balance.buildings.castle.levels[quest.goal.level - 1]!.cost;
    const share = Math.round((bagSum(stage) / bagSum(price)) * 100);
    lines.push(`| ${quest.goal.level} | ${count} | ${bagText(balance, stage)} | ${bagText(balance, price)} | ${share} % |`);
    stage = {};
    count = 0;
  }
  lines.push('');
  lines.push(
    'Подвиги — лестницы по счётчикам города; все открыты сразу. Ступень платит часы добычи своего города в момент, ' +
      'когда её берут, поэтому копить ступени до большого замка бессмысленно: часы те же.',
  );
  lines.push('');
  lines.push('| Подвиг | Ступени | Часов добычи |');
  lines.push('| --- | --- | --- |');
  let featHours = 0;
  for (const feat of balance.feats) {
    const hours = feat.steps.reduce((sum, step) => sum + step.hours, 0);
    featHours += hours;
    lines.push(`| ${feat.title} | ${feat.steps.map((step) => fmt(step.need)).join(' / ')} | ${feat.steps.map((step) => step.hours).join(' + ')} = ${hours} |`);
  }
  lines.push('');
  const withQuests = regular;
  const without = simulateEconomy(balance, { quests: false });
  lines.push(
    `Все подвиги вместе — ${featHours} ч добычи, ${((featHours / (365 * 24)) * 100).toFixed(1).replace('.', ',')} % добычи года. ` +
      `За год обычный игрок получает от заданий и подвигов ${bagText(balance, roundBag(withQuests.questRewards))}. ` +
      `Без них он доходит до замка 10 за ${reached(without, 10)} (с ними — ${reached(withQuests, 10)}), ` +
      `до замка 15 — за ${reached(without, 15)} (${reached(withQuests, 15)}), ` +
      `до замка ${balance.maxLevel} — за ${reached(without, balance.maxLevel)} (${reached(withQuests, balance.maxLevel)}). ` +
      'Модель берёт каждое задание, как только до него дошла цепочка, — быстрее, чем живой игрок.',
  );
  lines.push('');

  lines.push('## Ежедневные задания и награда за вход');
  lines.push('');
  lines.push(
    `Награды — часы добычи своего города, не меньше ${fmt(balance.daily.minPerHour)} в час каждого открытого ресурса. ` +
      'Сутки — по UTC.',
  );
  lines.push('');
  lines.push('| Задание | Нужно | Очки |');
  lines.push('| --- | --- | --- |');
  for (const task of balance.daily.tasks) lines.push(`| ${task.title} | ${fmt(task.need)} | ${task.points} |`);
  lines.push('');
  lines.push('| Сундук на очках | Часов добычи |');
  lines.push('| --- | --- |');
  for (const chest of balance.daily.chests) lines.push(`| ${chest.points} | ${chest.hours} |`);
  lines.push('');
  const loginHours = balance.login.hoursByDay.reduce((a, b) => a + b, 0);
  const chestHours = balance.daily.chests.reduce((a, b) => a + b.hours, 0);
  lines.push(
    `Награда за вход по дням календаря: ${balance.login.hoursByDay.join(', ')} ч (за 7 дней — ${loginHours} ч). ` +
      `Все сундуки дня — ${chestHours} ч добычи; за неделю с входом каждый день — ${(loginHours + 7 * chestHours).toFixed(1)} ч, ` +
      `около ${(((loginHours + 7 * chestHours) / (7 * 24)) * 100).toFixed(0)} % к добыче недели.`,
  );
  lines.push('');

  lines.push('## VIP-статус и могущество');
  lines.push('');
  lines.push(
    `Очки VIP только покупаются: ${balance.vip.pointsPerCrystal} за кристалл, наборами по ${balance.vip.offers.join(', ')}. ` +
      `Бонусы уровня заменяют бонусы младшего.`,
  );
  lines.push('');
  lines.push('| VIP | Очков | Добыча | Стройка | Марш | Груз обозов | Бесплатно, мин | Очередей стройки | Очередей науки | Походов | Могущество |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  balance.vip.levels.forEach((row, i) => {
    lines.push(
      `| ${i + 1} | ${fmt(row.points)} | +${row.productionPct} % | +${row.buildSpeedPct} % | +${row.marchSpeedPct} % | ` +
        `+${row.caravanCapacityPct} % | ${row.freeSpeedupMin} | ${row.extraBuildQueues + 1} | ${row.extraResearchQueues + 1} | +${row.extraMarches} | ${fmt(row.power)} |`,
    );
  });
  lines.push('');
  lines.push(
    `Могущество: постройки и исследования — число у каждого уровня в таблицах (прежнее, до деноминации Р-103), ` +
      `а у уровня без числа — 1 за ${fmt(balance.power.resourcesPerPoint)} потраченных ресурсов; ` +
      `герой — ${fmt(balance.power.heroPerLevel)} за уровень, войско — по силе воинов, VIP — по таблице выше.`,
  );
  lines.push('');
  lines.push('| Замок | Могущество замка (все уровни) | Столько же даст войско из пехотинцев I |');
  lines.push('| --- | --- | --- |');
  const infPower = fighterPower(balance, balance.troops.inf1.attack, balance.troops.inf1.defense, balance.troops.inf1.health);
  for (const level of [5, 10, 15, 20, 25, 30].filter((l) => l <= balance.buildings.castle.levels.length)) {
    const castlePower = Math.floor(
      balance.buildings.castle.levels
        .slice(0, level)
        .reduce((a, l) => a + (l.power ?? Object.values(l.cost).reduce((x, y) => x + (y ?? 0), 0) / balance.power.resourcesPerPoint), 0) + 1e-9,
    );
    lines.push(`| ${level} | ${fmt(castlePower)} | ${fmt(Math.ceil(castlePower / infPower))} |`);
  }
  lines.push('');

  lines.push('## Мероприятия');
  lines.push('');
  lines.push(
    `Каждую неделю с ${['понедельника', 'вторника', 'среды', 'четверга', 'пятницы', 'субботы', 'воскресенья'][balance.events.startDay]} ` +
      `00:00 UTC, ${balance.events.days} дн., по очереди: ${balance.events.order.map((id) => balance.events.list[id]!.name).join(', ')}.`,
  );
  lines.push('');
  lines.push('| Мероприятие | Очки | Цели (очки — часов добычи) |');
  lines.push('| --- | --- | --- |');
  for (const def of Object.values(balance.events.list)) {
    lines.push(`| ${def.name} | ${def.description} | ${def.goals.map((goal) => `${fmt(goal.points)} — ${goal.hours}`).join('; ')} |`);
  }
  lines.push('');
  let from = 1;
  const placeText = balance.events.places.map((row) => {
    const text = `${row.upTo === from ? from : `${from}–${row.upTo}`}: ${row.hours} ч`;
    from = row.upTo + 1;
    return text;
  });
  lines.push(`Награды за места (часы добычи своего замка): ${placeText.join(', ')}.`);
  lines.push('');

  lines.push('## Недели астрологов');
  lines.push('');
  lines.push(
    `Неделя идёт с понедельника 00:00 UTC, жребий — за ${balance.weeks.announceHours} ч до начала. ` +
      'Доля — сколько недель из ста выпадает за 10 лет жребия (100 миров).',
  );
  lines.push('');
  lines.push('| Неделя | Что даёт | Вес | Не чаще раза в | Доля |');
  lines.push('| --- | --- | --- | --- | --- |');
  const drawn = new Map<string, number>();
  const plagueGaps: number[] = [];
  let total = 0;
  for (let world = 1; world <= 100; world++) {
    const history: PastWeek[] = [];
    let lastPlague: number | null = null;
    for (let week = 3000; week < 3000 + 520; week++) {
      const kind = drawWeek(balance, week, history, hashCoords(world, week, 0, 1), false);
      history.push({ week, kind });
      drawn.set(kind, (drawn.get(kind) ?? 0) + 1);
      total++;
      if (plagueLossPct(balance, kind) > 0) {
        if (lastPlague !== null) plagueGaps.push(week - lastPlague);
        lastPlague = week;
      }
    }
  }
  for (const [id, def] of Object.entries(balance.weeks.list)) {
    const gap = def.minGapWeeks > 1 ? `${def.minGapWeeks} нед.` : '—';
    const first = def.notBeforeWeeks ? `, первая не раньше ${def.notBeforeWeeks}-й` : '';
    lines.push(`| ${def.name} | ${def.description} | ${def.weight} | ${gap}${first} | ${(((drawn.get(id) ?? 0) / total) * 100).toFixed(1)} % |`);
  }
  if (plagueGaps.length > 0) {
    const mean = plagueGaps.reduce((a, b) => a + b, 0) / plagueGaps.length;
    lines.push('');
    lines.push(`Чума в среднем раз в ${mean.toFixed(1)} недели, ${((52 / mean)).toFixed(1)} раза в год.`);
  }
  lines.push('');
  return lines.join('\n');
}

const report = buildReport(loadBalance());
if (process.argv.includes('--write')) {
  const target = fileURLToPath(new URL('../../docs/balance.md', import.meta.url));
  writeFileSync(target, report);
  console.log(`Записано: ${target}`);
} else {
  console.log(report);
}
