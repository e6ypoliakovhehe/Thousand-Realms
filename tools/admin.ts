import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemCount } from '../shared/src/items.ts';
import {
  AdminError,
  announce,
  answerFeedback,
  answerSupport,
  broadcast,
  banPlayer,
  deleteChatMessage,
  grant,
  grantCrystals,
  mutePlayer,
  resetAvatar,
  banAvatarUploads,
  parseGrant,
  playerCard,
  renameAlliance,
  renamePlayer,
  setNextWeek,
  setShield,
  telegramSender,
  weekLines,
} from '../server/src/admin.ts';
import { createGame } from '../server/src/game.ts';
import { GiftError, giftLine, parseGiftBag, parseRecipients, sendGift } from '../server/src/gifts.ts';
import { createPayments, telegramCall } from '../server/src/notify/payments.ts';
import { buildReport, dayOf, formatReport } from '../server/src/analytics.ts';
import { configFromEnv } from '../server/src/config.ts';
import { panelLink } from '../server/src/stats.ts';
import { contextLine } from '../server/src/feedback.ts';
import { markChecked, scanFeeders, suspectLines, twinsOf } from '../server/src/anticheat.ts';
import { listBackups, makeBackup } from '../server/src/backup.ts';
import { loadBalance } from '../server/src/loadBalance.ts';
import { openStore } from '../server/src/store/store.ts';
import { WORLD_CHAT } from '../server/src/store/allianceStore.ts';
import { BUILDING_IDS, HERO_IDS, RESOURCE_IDS, TROOP_IDS } from '../shared/src/balance/types.ts';
import type { Balance } from '../shared/src/balance/types.ts';
import type { CityState } from '../shared/src/city.ts';
import { formatAmount, formatCoords, formatDuration } from '../shared/src/format.ts';
import { DEFAULT_WORLD_SEED } from '../shared/src/map/constants.ts';
import { plotCount, plotsOf } from '../shared/src/plots.ts';
import { heroCard } from '../shared/src/heroes.ts';
import { troopCount } from '../shared/src/troops.ts';

/**
 * The owner's tool. Works on the database file directly; the server may keep running.
 *   npm run admin -- players [сколько]        список игроков, недавние первыми
 *   npm run admin -- player <номер>           карточка игрока
 *   npm run admin -- grant <номер> food=1000 inf1=20   выдать (с минусом — забрать); предметы — по id: speed_any_1h=2
 *   npm run admin -- shield <номер> <часы|off>         поставить или снять щит
 *   npm run admin -- crystals <номер>         кристаллы игрока, его журнал и фонд наград
 *   npm run admin -- crystals <номер> <+N|-N> <причина>   выдать или забрать кристаллы
 *   npm run admin -- stats                    сколько всего в базе
 *   npm run admin -- report [дней]            удержание и первые шаги новичков (за последние N дней прихода)
 *   npm run admin -- panel                    ссылка на панель владельца в браузере: удержание, деньги, поведение (Р-116)
 *   npm run admin -- support [all]            сообщения игроков в поддержку (/support и /paysupport в боте)
 *   npm run admin -- answer <номер> <текст>   ответить на сообщение: ответ придёт игроку от бота
 *   npm run admin -- bugs [all]               сообщения об ошибках и идеи из игры (кнопка «Сообщить о баге»)
 *   npm run admin -- bug <номер>              одно сообщение целиком; картинку кладёт рядом с базой: report-<номер>.jpg
 *   npm run admin -- bug-answer <номер> <текст>   ответить: ответ виден в игре, игроку с Telegram его пришлёт бот
 *   npm run admin -- delete <номер> yes       удалить аккаунт игрока навсегда (по его просьбе)
 *   npm run admin -- ban <номер> <часы|forever|off>    закрыть игроку игру (или открыть)
 *   npm run admin -- mute <номер> <часы|forever|off>   закрыть игроку чаты: мира и альянса (или открыть)
 *   npm run admin -- rename <номер> <имя>     дать игроку другое имя (Telegram его больше не меняет)
 *   npm run admin -- alliance-rename <номер> <тег> <название>   переименовать альянс
 *   npm run admin -- complaints [all]         жалобы на сообщения в чате мира, чатах альянсов и личных разговорах
 *   npm run admin -- chat <номер альянса|world> [сколько]   последние сообщения чата альянса или мира
 *   npm run admin -- delmsg <номер>           удалить сообщение чата (жалобы на него закрываются)
 *   npm run admin -- dismiss <номер>          закрыть жалобы на сообщение, не удаляя его
 *   npm run admin -- avatars [all]            жалобы на загруженные аватары (Р-147)
 *   npm run admin -- avatar <игрок>           аватар игрока; картинку кладёт рядом с базой: avatar-<игрок>.webp
 *   npm run admin -- avatar-reset <игрок>     вернуть аватару первую букву имени (жалобы на него закрываются)
 *   npm run admin -- avatar-ok <игрок>        закрыть жалобы на аватар, оставив его
 *   npm run admin -- avatar-ban <игрок> <часы|forever|off>   запретить игроку загружать свои картинки (или разрешить)
 *   npm run admin -- week                     недели астрологов: сейчас, следующая, прошлые
 *   npm run admin -- week <неделя>            назначить следующую неделю (например plague или calm)
 *   npm run admin -- announce                 объявления: что показано сейчас и последние
 *   npm run admin -- announce [часы] "текст" ["text in English"]   показать всем строку в игре (по умолчанию 72 ч)
 *   npm run admin -- announce off <номер>     снять объявление
 *   npm run admin -- broadcast <номер>        разослать объявление ботом игрокам, заходившим за 30 дней
 *   npm run admin -- gift                     подарки в почте (Р-144): последние рассылки, кто сколько забрал
 *   npm run admin -- gift <all|номера через запятую> food=1000 crystals=50 inf1=10 speed_any_1h=2 --title "Заголовок"
 *        [--text "Текст письма"] [--title-en "Title"] [--text-en "Text"] [--hours 72]   разослать письмо с подарком
 *   npm run admin -- gift off <номер>         закрыть подарок: кто не забрал, уже не заберёт
 *   npm run admin -- backup                   сделать резервную копию базы сейчас
 *   npm run admin -- sales [сколько]          покупки кристаллов за Stars, последние первыми
 *   npm run admin -- refund <платёж> [номер Telegram]   вернуть Stars (и забрать оставшиеся кристаллы)
 *   npm run admin -- errors [clear]           ошибки на страницах игроков (clear — забыть все)
 *   npm run admin -- suspects [scan]          пары «кормилец → основной», которые нашёл поиск (scan — искать сейчас)
 *   npm run admin -- suspect-ok <кормилец> <основной>   проверено: не сообщать, пока очков не прибавится заметно (на 4)
 *   npm run admin -- log <номер> [часы]       журнал действий игрока и что он передал другим (по умолчанию 48 ч)
 *   npm run admin -- twins <номер>            кто заходил из той же сети за 30 дней
 * The database is the one from DB_PATH (.env), by default data/thegame.db.
 */

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const envPath = resolve(rootDir, '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

const CRYSTAL_REASONS: Record<string, string> = { admin: 'от владельца', speedup: 'ускорение', shield: 'щит', stars: 'покупка за Stars', stars_refund: 'возврат Stars', item: 'из предметов', gift: 'подарок в почте' };
const KINDS: Record<string, string> = { gather: 'обоз', hunt: 'охота', attack: 'нападение', scout: 'разведчик', reinforce: 'подкрепление' };
const STATES: Record<string, string> = { going: 'идёт к цели', gathering: 'грузится', stationed: 'стоит в замке союзника', returning: 'возвращается' };
const RANKS: Record<number, string> = { 5: 'R5, лидер', 4: 'R4, офицер', 3: 'R3', 2: 'R2', 1: 'R1' };
const fmt = (n: number): string => formatAmount(n).replaceAll(String.fromCharCode(0xa0), ' ');
const when = (ms: number, now: number): string => `${formatDuration(Math.max(0, now - ms))} назад`;

function cityLines(balance: Balance, city: CityState): string[] {
  const lines: string[] = [];
  lines.push(`Ресурсы: ${RESOURCE_IDS.map((id) => `${balance.resources[id].name.toLowerCase()} ${fmt(city.resources[id])}`).join(', ')}`);
  const buildings = BUILDING_IDS.filter((id) => (city.buildings[id] ?? 0) > 0).map((id) => `${balance.buildings[id].name} ${city.buildings[id]}`);
  lines.push(`Здания: ${buildings.join(', ') || 'нет'}`);
  // The yard: what stands on each plot, by plot number as the player sees it (from 1).
  const yard = plotsOf(city)
    .map((plot, i) => (plot ? `${i + 1} — ${balance.buildings[plot.building].name} ${plot.level}` : ''))
    .filter(Boolean);
  lines.push(`Двор (участков открыто ${plotCount(balance, city.buildings.castle ?? 0)}): ${yard.join(', ') || 'пусто'}`);
  const troops = TROOP_IDS.filter((id) => troopCount(city.troops, id) > 0).map((id) => `${balance.troops[id].name} (${id}) ${troopCount(city.troops, id)}`);
  lines.push(`Воины дома: ${troops.join(', ') || 'нет'}`);
  const wounded = TROOP_IDS.filter((id) => troopCount(city.wounded, id) > 0).map((id) => `${balance.troops[id].name} ${troopCount(city.wounded, id)}`);
  if (wounded.length > 0) lines.push(`Раненые: ${wounded.join(', ')}`);
  const heroes = HERO_IDS.map((id) => heroCard(city, balance, id))
    .filter((card) => card.unlocked)
    .map((card) => `${balance.heroes.list[card.id].name}, ур. ${card.level} (опыт ${fmt(card.xp)}${card.away ? ', в походе' : ''})`);
  if (heroes.length > 0) lines.push(`Герои: ${heroes.join('; ')}`);
  const items = Object.keys(balance.items).filter((id) => itemCount(city, id) > 0).map((id) => `${id} ${itemCount(city, id)}`);
  if (items.length > 0) lines.push(`Предметы: ${items.join(', ')}`);
  return lines;
}

async function main(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (!command || command === 'help') {
    console.log('Команды: players [сколько] · player <номер> · grant <номер> food=1000 inf1=20 · shield <номер> <часы|off> · crystals <номер> [+N|-N причина] · stats · report [дней] · panel · support [all] · answer <номер> <текст> · bugs [all] · bug <номер> · bug-answer <номер> <текст> · delete <номер> yes · ban · mute · rename · alliance-rename · complaints · chat · delmsg · dismiss · avatars · avatar · avatar-reset · avatar-ok · avatar-ban · week [неделя] · announce · broadcast · gift [кому что --title …] · gift off <номер> · backup · sales · refund · errors [clear] · suspects [scan] · suspect-ok · log <номер> [часы] · twins <номер>. Подробно — в начале tools/admin.ts');
    return;
  }
  if (command === 'panel') {
    // The same settings the server reads: the key is ADMIN_KEY or the one made from SESSION_SECRET.
    // With no secret at all the server runs in local development mode (server/src/main.ts): so does the link.
    const env = { ...process.env };
    if (!env.SESSION_SECRET && !env.BOT_TOKEN && env.DEV_AUTH === undefined) env.DEV_AUTH = '1';
    const config = configFromEnv(env);
    console.log(panelLink(config.appUrl || `http://localhost:${config.port}`, config.adminKey));
    console.log('Ссылка с ключом: не пересылайте её. Сменить ключ — ADMIN_KEY в .env и перезапуск сервера.');
    console.log(`Ключ на запись (подарки из панели, поле «Ключ на запись»): ${config.adminWriteKey}`);
    console.log('Его бот не присылает. Сменить — ADMIN_WRITE_KEY в .env и перезапуск сервера.');
    return;
  }
  const dbPath = resolve(rootDir, process.env.DB_PATH || 'data/thegame.db');
  if (!existsSync(dbPath)) throw new AdminError(`Базы данных нет: ${dbPath}. Запустите сервер хотя бы раз.`);
  const balancePath = process.env.BALANCE_PATH;
  const balance = loadBalance(balancePath ? resolve(rootDir, balancePath) : undefined);
  const store = openStore(dbPath);
  const now = Date.now();
  try {
    if (command === 'players') {
      const limit = rest[0] === undefined ? 30 : Number(rest[0]);
      if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new AdminError('Сколько игроков показать: число от 1 до 10000');
      for (const p of store.listPlayers(limit)) {
        console.log(`${String(p.id).padStart(12)}  замок ${String(p.castleLevel).padStart(2)}  ${(p.x < 0 ? 'спит' : formatCoords(p.x, p.y)).padEnd(13)} был ${when(p.lastSeenAt, now).padEnd(16)} ${p.name}`);
      }
      console.log(`Всего игроков: ${store.totalCastles()}`);
    } else if (command === 'player') {
      const card = playerCard(store, balance, Number(rest[0]), now);
      console.log(`${card.name} (номер ${card.id}) · замок ${card.castleLevel} ур. ${card.x < 0 ? 'убран с карты, пока хозяин не вернётся' : `на клетке ${formatCoords(card.x, card.y)}`}`);
      console.log(`Пришёл ${when(card.createdAt, now)}, входил ${when(card.lastSeenAt, now)}`);
      console.log(card.alliance ? `Альянс: [${card.alliance.tag}] ${card.alliance.name}, ${RANKS[card.alliance.rank] ?? card.alliance.rank}` : 'Не в альянсе');
      console.log(`Кристаллов: ${fmt(store.crystals(card.id))}`);
      // Ways in (Р-092): what the player can log in with, for when he says he cannot.
      const logins = store.accounts.loginsOf(card.id).map((login) => (login.kind === 'telegram' ? `Telegram ${login.key}` : login.kind === 'email' ? `почта ${login.key}` : 'гость на устройстве'));
      console.log(`Входы: ${logins.length > 0 ? logins.join(', ') : store.accounts.telegramOf(card.id) !== null ? `Telegram ${card.id} (с времён до аккаунтов)` : 'нет'}`);
      console.log(card.shieldLeftMs > 0 ? `Под щитом ещё ${formatDuration(card.shieldLeftMs)}` : 'Щита нет');
      for (const line of cityLines(balance, card.city)) console.log(line);
      if (card.guests > 0) console.log(`В замке стоят подкрепления союзников: ${fmt(card.guests)} воинов`);
      const p = card.power;
      console.log(`Могущество: ${fmt(p.total)} (постройки ${fmt(p.buildings)}, наука ${fmt(p.research)}, войско ${fmt(p.troops)}, герои ${fmt(p.heroes)}, VIP ${fmt(p.vip)}) · отчётов: ${card.reports}`);
      console.log(`VIP: уровень ${card.vipLevel}, очков ${fmt(card.vipPoints)}`);
      // Changes of identity (Р-148): players no longer see the old names, the owner does.
      for (const change of store.identityChanges(card.id)) {
        console.log(`Сменил личность ${when(change.at, now)}: был «${change.oldName}» на ${formatCoords(change.oldX, change.oldY)}, стал «${change.newName}» на ${formatCoords(change.newX, change.newY)}`);
      }
      for (const m of card.marches) {
        // A guard in an ally's castle waits for no clock.
        const next = m.state === 'stationed' ? 'ждёт команды' : `следующее событие через ${formatDuration(Math.max(0, m.nextEventAt - now))}`;
        console.log(`Марш: ${KINDS[m.kind] ?? m.kind}, ${STATES[m.state] ?? m.state}, цель ${formatCoords(m.toX, m.toY)}, ${next}`);
      }
    } else if (command === 'grant') {
      const city = grant(store, balance, Number(rest[0]), parseGrant(rest.slice(1), Object.keys(balance.items)), now);
      console.log('Готово. Теперь у игрока (ниже нуля ничего не уходит):');
      for (const line of cityLines(balance, city)) console.log(line);
    } else if (command === 'shield') {
      const hours = rest[1] === 'off' ? 0 : Number(rest[1]);
      setShield(store, balance, Number(rest[0]), hours, now);
      console.log(hours === 0 ? 'Щит снят.' : `Щит поставлен на ${formatDuration(hours * 3_600_000)}.`);
    } else if (command === 'crystals') {
      const id = Number(rest[0]);
      if (rest[1] !== undefined) {
        const balanceNow = grantCrystals(store, id, rest[1], rest.slice(2).join(' '), now);
        console.log(`Готово. Теперь у игрока ${fmt(balanceNow)} кристаллов.`);
      } else {
        if (!Number.isSafeInteger(id) || !store.getPlayer(id)) throw new AdminError(`Игрока ${rest[0] ?? ''} нет`);
        console.log(`Кристаллов у игрока: ${fmt(store.crystals(id))} · в фонде наград: ${fmt(store.crystalFund())}`);
        const entries = store.crystalLedger(id, 30);
        if (entries.length === 0) console.log('Журнал пуст.');
        for (const e of entries.reverse()) {
          const sign = e.delta > 0 ? '+' : '−';
          console.log(`  ${when(e.at, now).padEnd(18)} ${`${sign}${fmt(Math.abs(e.delta))}`.padStart(9)}  → ${fmt(e.balance).padStart(8)}  ${CRYSTAL_REASONS[e.reason] ?? e.reason}${e.note ? `: ${e.note}` : ''}`);
        }
      }
    } else if (command === 'week') {
      if (rest[0] !== undefined) {
        const set = setNextWeek(store, balance, rest[0], now);
        console.log(`Готово: с ${new Date(set.startsAt).toISOString().slice(0, 10)} — ${balance.weeks.list[rest[0]]!.name}.`);
      }
      for (const line of weekLines(store, balance, now)) console.log(line);
    } else if (command === 'announce') {
      if (rest[0] === 'off') {
        const id = Number(rest[1]);
        if (!Number.isSafeInteger(id) || !store.endAnnouncement(id, now)) throw new AdminError(`Объявления ${rest[1] ?? ''} нет`);
        console.log(`Объявление ${id} снято.`);
      } else if (rest.length > 0) {
        const hours = rest[0] !== undefined && /^\d+(\.\d+)?$/.test(rest[0]) ? rest.shift() : undefined;
        const made = announce(store, rest[0] ?? '', rest[1] ?? '', hours, now);
        console.log(`Объявление ${made.id} в игре до ${new Date(made.endsAt).toISOString().slice(0, 16).replace('T', ' ')} UTC.`);
        if (!rest[1]) console.log('Английского текста нет: игроки на английском увидят русский.');
        console.log(`Разослать ботом: npm run admin -- broadcast ${made.id}`);
      } else {
        const list = store.announcements(10);
        if (list.length === 0) console.log('Объявлений не было.');
        for (const a of list) {
          const state = a.endsAt > now ? `идёт, ещё ${formatDuration(a.endsAt - now)}` : 'снято';
          console.log(`${a.id}. ${when(a.createdAt, now)} · ${state}${a.broadcastAt !== null ? ' · разослано ботом' : ''}`);
          console.log(`   ${a.ru}`);
          if (a.en) console.log(`   ${a.en}`);
        }
      }
    } else if (command === 'broadcast') {
      const id = Number(rest[0]);
      if (!Number.isSafeInteger(id)) throw new AdminError('Номер объявления: npm run admin -- broadcast <номер>');
      const queued = broadcast(store, id, now);
      console.log(`В очереди бота: ${fmt(queued)} сообщений. Сервер отправит их в течение минуты после запуска очереди, около 20 в секунду.`);
    } else if (command === 'gift') {
      if (rest[0] === 'off') {
        const id = Number(rest[1]);
        if (!Number.isSafeInteger(id) || !store.gifts.close(id, now)) throw new AdminError(`Открытого подарка ${rest[1] ?? ''} нет`);
        console.log(`Подарок ${id} закрыт: кто не забрал, уже не заберёт.`);
      } else if (rest.length > 0) {
        const flags: Record<string, string> = {};
        const tokens: string[] = [];
        for (let i = 1; i < rest.length; i++) {
          const arg = rest[i]!;
          if (arg.startsWith('--')) {
            if (!['--title', '--text', '--title-en', '--text-en', '--hours'].includes(arg)) throw new AdminError(`Не знаю «${arg}»: --title, --text, --title-en, --text-en, --hours`);
            flags[arg] = rest[++i] ?? '';
          } else tokens.push(arg);
        }
        const hours = flags['--hours'] === undefined ? null : Number(flags['--hours']);
        const sent = sendGift(
          store,
          balance,
          {
            to: parseRecipients(rest[0]),
            bag: parseGiftBag(balance, tokens),
            hours,
            ru: { title: flags['--title'] ?? '', text: flags['--text'] ?? '' },
            en: { title: flags['--title-en'] ?? '', text: flags['--text-en'] ?? '' },
          },
          now,
        );
        console.log(`Подарок ${sent.id} в почте у ${fmt(sent.players.length)} игроков${hours === null ? ', без срока' : `, забрать можно ${formatDuration(hours * 3_600_000)}`}.`);
        if (sent.missing.length > 0) console.log(`Таких игроков нет: ${sent.missing.join(', ')}`);
        if (!flags['--title-en']) console.log('Английского текста нет: игроки на английском увидят русский.');
        console.log('Игроки увидят письмо, когда их страница в следующий раз спросит сервер; из панели /admin — сразу.');
      } else {
        const list = store.gifts.list(15);
        if (list.length === 0) console.log('Подарков ещё не рассылали.');
        for (const summary of list) console.log(giftLine(summary, now));
      }
    } else if (command === 'backup') {
      const dir = resolve(rootDir, process.env.BACKUP_DIR || 'data/backups');
      const keep = Number(process.env.BACKUP_KEEP || 12);
      const result = await makeBackup(store, dir, now, Number.isInteger(keep) && keep >= 1 ? keep : 12);
      console.log(`Копия сделана: ${result.path} (${fmt(Math.round(result.bytes / 1024))} КБ). Копий в папке: ${listBackups(dir).length}.`);
      console.log('Чтобы вернуться к копии: остановите сервер, удалите рядом с базой файлы thegame.db-wal и thegame.db-shm,');
      console.log('положите копию на место файла базы и запустите сервер.');
    } else if (command === 'sales') {
      const limit = rest[0] === undefined ? 30 : Number(rest[0]);
      if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new AdminError('Сколько платежей показать: число от 1 до 10000');
      const list = store.starPayments(limit);
      if (list.length === 0) console.log('Платежей пока нет.');
      for (const p of list.reverse()) {
        const what = p.credited > 0 ? `${fmt(p.credited)} кристаллов` : 'НЕ ЗАЧИСЛЕН';
        const refunded = p.refundedAt !== null ? ` · возвращён ${when(p.refundedAt, now)}, забрано ${fmt(p.takenBack ?? 0)}` : '';
        console.log(`${when(p.paidAt, now).padEnd(18)} ${String(p.stars).padStart(6)} Stars → ${what} · игрок ${p.payerId}${p.orderId !== null ? ` · заказ ${p.orderId}` : ''} · платёж ${p.chargeId}${refunded}`);
      }
      const kept = list.filter((p) => p.refundedAt === null).reduce((sum, p) => sum + p.stars, 0);
      if (list.length > 0) console.log(`Всего в списке без возвратов: ${fmt(kept)} Stars. Вернуть: npm run admin -- refund <платёж>`);
    } else if (command === 'refund') {
      const chargeId = rest[0] ?? '';
      if (!chargeId) throw new AdminError('Какой платёж вернуть: npm run admin -- refund <платёж> [номер Telegram]. Номера платежей — в sales.');
      const payerId = rest[1] === undefined ? undefined : Number(rest[1]);
      if (payerId !== undefined && (!Number.isSafeInteger(payerId) || payerId <= 0)) throw new AdminError('Номер Telegram — положительное число');
      const botToken = process.env.BOT_TOKEN ?? '';
      if (!botToken) throw new AdminError('BOT_TOKEN не задан в .env: вернуть Stars можно только через бота');
      const payments = createPayments({
        store,
        balance,
        call: telegramCall(botToken, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })),
        now: () => now,
        langOf: () => 'ru',
        selling: false,
        takeBack: (id) => createGame({ store, balance, worldSeed: Number(process.env.WORLD_SEED || DEFAULT_WORLD_SEED), now: () => now }).refundStars(id),
      });
      const back = await payments.refund(chargeId, payerId);
      if (!back.ok) {
        throw new AdminError(
          back.reason === 'no_payment'
            ? 'Такого платежа сервер не записал (так бывает, если он сломался на нём). Допишите номер Telegram игрока из сообщения бота: refund <платёж> <номер>'
            : back.reason === 'already_refunded'
              ? 'Этот платёж уже возвращён.'
              : `Telegram не вернул Stars: ${back.reason}`,
        );
      }
      console.log(back.payment ? `Stars вернулись игроку ${back.payment.payerId}${back.payment.stars ? `: ${back.payment.stars}` : ''}. Забрано кристаллов: ${fmt(back.taken)}, очков VIP: ${fmt(back.vipTaken)}.` : 'Stars вернулись.');
    } else if (command === 'errors') {
      if (rest[0] === 'clear') {
        console.log(`Забыто видов ошибок: ${store.clearClientErrors()}.`);
      } else {
        const list = store.clientErrors(50);
        if (list.length === 0) console.log('Ошибок на страницах игроков нет.');
        for (const e of list.reverse()) {
          console.log(`${String(e.count).padStart(6)} раз · последняя ${when(e.lastAt, now)}, первая ${when(e.firstAt, now)}${e.release ? ` · выпуск ${e.release}` : ''}`);
          console.log(`  ${e.message}`);
          if (e.source) console.log(`  ${e.source.replaceAll('\n', '\n  ')}`);
        }
        if (list.length > 0) console.log('Исправленные можно забыть: npm run admin -- errors clear');
      }
    } else if (command === 'suspects') {
      // The search runs on the server every hour; `scan` runs it here and now.
      if (rest[0] === 'scan') console.log(`Поиск прошёл, новых пар: ${scanFeeders(store, now).length}`);
      const nameOf = (id: number): string => store.getPlayer(id)?.name ?? '?';
      const rows = store.anticheat.suspects(now - 30 * 24 * 3600_000);
      if (rows.length === 0) console.log('Подозрительных пар за 30 дней нет.');
      for (const row of rows) {
        for (const line of suspectLines(row, nameOf)) console.log(line);
        console.log(`  найдено ${when(row.firstAt, now)}, последний раз ${when(row.lastAt, now)}`);
      }
      if (rows.length > 0) console.log('Сервер никого не наказывает сам. Журнал: log <номер>; та же сеть: twins <номер>; наказать: ban, grant; проверено: suspect-ok <кормилец> <основной>.');
    } else if (command === 'suspect-ok') {
      const giver = Number(rest[0]);
      const receiver = Number(rest[1]);
      if (!markChecked(store, giver, receiver)) throw new AdminError('Такой пары нет. Список: npm run admin -- suspects');
      console.log('Отмечено как проверенное: пара вернётся, только если очков прибавится на 4 и больше.');
    } else if (command === 'log') {
      const playerId = Number(rest[0]);
      if (!Number.isSafeInteger(playerId) || !store.getPlayer(playerId)) throw new AdminError(`Игрока ${rest[0] ?? ''} нет`);
      const hours = rest[1] === undefined ? 48 : Number(rest[1]);
      if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 90) throw new AdminError('За сколько часов: число от 1 до 2160');
      const since = now - hours * 3_600_000;
      const nameOf = (id: number): string => `${store.getPlayer(id)?.name ?? '?'} (${id})`;
      const transfers = store.anticheat.transfersOf(playerId, since, 200);
      console.log(`Передачи за ${hours} ч: ${transfers.length}`);
      for (const t of transfers) {
        const text =
          t.kind === 'battle'
            ? `${nameOf(t.toId)} напал на ${nameOf(t.fromId)}: вынес ${fmt(t.amount)}, потери нападавшего ${fmt(t.toLost ?? 0)} из ${fmt(t.army ?? 0)}, защитника ${fmt(t.fromLost ?? 0)}`
            : t.kind === 'help'
              ? `${nameOf(t.fromId)} помог ${nameOf(t.toId)}`
              : t.kind === 'reinforce'
                ? `${nameOf(t.fromId)} послал подкрепление ${nameOf(t.toId)}: ${fmt(t.amount)} воинов`
                : t.kind === 'points'
                  ? `${nameOf(t.fromId)} выдал из казны ${nameOf(t.toId)}: ${fmt(t.amount)} очков альянса`
                  : t.kind === 'ship'
                    ? `${nameOf(t.fromId)} отправил с рынка ${nameOf(t.toId)}: ресурсов на ${fmt(t.amount)}`
                    : `${nameOf(t.fromId)} принёс в казну лидера ${nameOf(t.toId)}: ${fmt(t.amount)} очков альянса`;
        console.log(`  ${new Date(t.at).toISOString().slice(0, 16).replace('T', ' ')}  ${text}`);
      }
      const actions = store.anticheat.actionsOf(playerId, since, 300);
      console.log(`Действия за ${hours} ч (последние ${actions.length}, время UTC, сеть — отпечаток, не адрес):`);
      for (const a of actions) {
        const result = a.status < 300 ? 'ок' : `${a.status}${a.reason ? ` ${a.reason}` : ''}`;
        console.log(`  ${new Date(a.at).toISOString().slice(0, 19).replace('T', ' ')}  ${a.action.padEnd(20)} ${result.padEnd(22)} сеть ${a.net ?? '—'}`);
      }
    } else if (command === 'twins') {
      const playerId = Number(rest[0]);
      if (!Number.isSafeInteger(playerId) || !store.getPlayer(playerId)) throw new AdminError(`Игрока ${rest[0] ?? ''} нет`);
      const twins = twinsOf(store, playerId, now);
      if (twins.length === 0) console.log('Из тех же сетей за 30 дней никто не заходил.');
      for (const t of twins) console.log(`${String(t.playerId).padStart(16)}  общих сетей ${t.shared}  ${store.getPlayer(t.playerId)?.name ?? '?'}`);
      if (twins.length > 0) console.log('Одна сеть — ещё не один человек: семья, общежитие и мобильный оператор тоже делят адрес.');
    } else if (command === 'stats') {
      const counts = store.counts();
      console.log(`Игроков: ${counts.players}, из них замков убрано с карты, пока хозяин не вернётся: ${store.countAsleep()}`);
      console.log(`Маршей в пути: ${Object.entries(counts.marches).map(([kind, n]) => `${KINDS[kind] ?? kind} — ${n}`).join(', ') || 'нет'}`);
      console.log(`Отчётов: ${counts.reports} · тронутых ресурсных точек: ${counts.nodes}`);
      console.log(`Альянсов: ${counts.alliances}, в них игроков: ${counts.allianceMembers} · сообщений в чатах: ${counts.chatMessages}`);
      console.log(`Файл базы: ${fmt(Math.round(statSync(dbPath).size / 1024))} КБ`);
    } else if (command === 'report') {
      const days = rest[0] === undefined ? 0 : Number(rest[0]);
      if (!Number.isInteger(days) || days < 0 || days > 10_000) throw new AdminError('За сколько дней прихода: целое число, 0 — за всё время');
      const since = days === 0 ? 0 : dayOf(now) - days + 1;
      for (const line of formatReport(buildReport(store.analyticsRows(), now, since))) console.log(line);
    } else if (command === 'support') {
      const list = store.listSupport(50, rest[0] === 'all');
      if (list.length === 0) console.log(rest[0] === 'all' ? 'Сообщений нет.' : 'Неотвеченных сообщений нет. Все: npm run admin -- support all');
      for (const m of list.reverse()) {
        console.log(`#${m.id} · ${when(m.at, now)} · ${m.kind === 'pay' ? 'о покупке · ' : ''}${m.name || 'без имени'} (Telegram ${m.telegramId})`);
        console.log(`  ${m.text.replaceAll('\n', '\n  ')}`);
        if (m.answer !== null) console.log(`  → ответ ${when(m.answeredAt ?? now, now)}: ${m.answer.replaceAll('\n', '\n    ')}`);
      }
    } else if (command === 'answer') {
      const answered = await answerSupport(store, Number(rest[0]), rest.slice(1).join(' '), telegramSender(process.env.BOT_TOKEN ?? ''), now);
      console.log(`Ответ отправлен: ${answered.name || answered.telegramId}.`);
    } else if (command === 'bugs') {
      const list = store.feedback.list(50, rest[0] === 'all');
      if (list.length === 0) console.log(rest[0] === 'all' ? 'Сообщений нет.' : 'Неотвеченных сообщений нет. Все: npm run admin -- bugs all');
      for (const m of list.reverse()) {
        const kind = m.kind === 'bug' ? 'ошибка' : m.kind === 'idea' ? 'идея' : 'другое';
        console.log(`#${m.id} · ${when(m.at, now)} · ${kind} · ${store.getPlayer(m.playerId)?.name ?? '?'} (игрок ${m.playerId})${m.hasImage ? ' · есть картинка' : ''}`);
        console.log(`  ${m.text.replaceAll('\n', '\n  ')}`);
        console.log(`  ${contextLine(m.context)}`);
        if (m.answer !== null) console.log(`  → ответ ${when(m.answeredAt ?? now, now)}: ${m.answer.replaceAll('\n', '\n    ')}`);
      }
    } else if (command === 'bug') {
      const id = Number(rest[0]);
      const m = Number.isSafeInteger(id) ? store.feedback.get(id) : null;
      if (!m) throw new AdminError(`Сообщения ${rest[0] ?? ''} нет`);
      console.log(`#${m.id} · ${new Date(m.at).toISOString().slice(0, 16).replace('T', ' ')} UTC · ${m.kind} · ${store.getPlayer(m.playerId)?.name ?? '?'} (игрок ${m.playerId})`);
      console.log(m.text);
      console.log(contextLine(m.context));
      if (m.context.agent) console.log(`Браузер: ${m.context.agent}`);
      for (const error of m.context.errors ?? []) console.log(`Ошибка страницы: ${error}`);
      const image = store.feedback.image(id);
      if (image) {
        const file = resolve(dirname(dbPath), `report-${id}.${image.type === 'image/png' ? 'png' : 'jpg'}`);
        writeFileSync(file, image.bytes);
        console.log(`Картинка: ${file}`);
      } else if (m.hasImage) console.log('Картинка была, но уже удалена (хранятся только последние).');
      if (m.answer !== null) console.log(`Ответ: ${m.answer}`);
    } else if (command === 'bug-answer') {
      const token = process.env.BOT_TOKEN ?? '';
      const { row, delivered } = await answerFeedback(store, Number(rest[0]), rest.slice(1).join(' '), token ? telegramSender(token) : null, now);
      console.log(delivered ? `Ответ сохранён и отправлен ботом игроку ${row.playerId}.` : `Ответ сохранён: игрок ${row.playerId} увидит его в игре, в листе «Сообщить о баге».`);
    } else if (command === 'ban' || command === 'mute') {
      const id = Number(rest[0]);
      const until = (command === 'ban' ? banPlayer : mutePlayer)(store, id, rest[1], now);
      const what = command === 'ban' ? 'Игра' : 'Чат';
      console.log(until === null ? `${what} для игрока ${id} снова открыт.` : `${what} для игрока ${id} закрыт до ${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC.`);
    } else if (command === 'rename') {
      console.log(`Теперь игрока зовут «${renamePlayer(store, Number(rest[0]), rest.slice(1).join(' '))}».`);
    } else if (command === 'alliance-rename') {
      const renamed = renameAlliance(store, Number(rest[0]), rest.slice(2).join(' '), rest[1] ?? '');
      console.log(`Альянс теперь [${renamed.tag}] ${renamed.name}.`);
    } else if (command === 'complaints') {
      const list = store.listComplaints(50, rest[0] === 'all');
      if (list.length === 0) console.log('Жалоб нет.');
      for (const c of list.reverse()) {
        console.log(`сообщение #${c.messageId} · ${c.allianceId === WORLD_CHAT ? 'чат мира' : c.allianceId < 0 ? `личный разговор ${-c.allianceId}` : `альянс ${c.allianceId}`} · ${when(c.at, now)}${c.resolvedAt !== null ? ' · закрыта' : ''}`);
        console.log(`  ${c.authorName} (${c.authorId}): ${c.text}`);
        console.log(`  пожаловался игрок ${c.reporterId}`);
      }
      if (list.some((c) => c.resolvedAt === null)) console.log('Удалить: delmsg <номер> · оставить: dismiss <номер> · закрыть чат автору: mute <игрок> <часы>');
    } else if (command === 'chat') {
      const allianceId = rest[0] === 'world' ? WORLD_CHAT : Number(rest[0]);
      const limit = rest[1] === undefined ? 30 : Number(rest[1]);
      if (allianceId !== WORLD_CHAT && (!Number.isSafeInteger(allianceId) || !store.alliances.byId(allianceId))) throw new AdminError(`Альянса ${rest[0] ?? ''} нет`);
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new AdminError('Сколько сообщений: число от 1 до 1000');
      for (const m of store.alliances.messagesOf(allianceId, 0, limit)) console.log(`#${m.id} ${when(m.at, now)} · ${m.name} (${m.playerId}): ${m.text}`);
    } else if (command === 'delmsg') {
      const gone = deleteChatMessage(store, Number(rest[0]), now);
      console.log(`Удалено: ${gone.name}: ${gone.text}`);
    } else if (command === 'dismiss') {
      store.resolveComplaints(Number(rest[0]), now);
      console.log('Жалобы на сообщение закрыты.');
    } else if (command === 'avatars') {
      const list = store.avatars.complaints(50, rest[0] === 'all');
      if (list.length === 0) console.log('Жалоб на аватары нет.');
      for (const c of list.reverse()) {
        const shown = store.avatars.of(c.authorId) === `u:${c.key}` ? 'показан сейчас' : 'уже сменён';
        console.log(`${store.getPlayer(c.authorId)?.name ?? '?'} (игрок ${c.authorId}) · жалоб: ${c.reports} · ${when(c.firstAt, now)} · ${shown}${c.resolvedAt !== null ? ' · закрыта' : ''}`);
      }
      if (list.some((c) => c.resolvedAt === null)) console.log('Посмотреть: avatar <игрок> · убрать: avatar-reset <игрок> · оставить: avatar-ok <игрок> · запретить загрузку: avatar-ban <игрок> <часы>');
    } else if (command === 'avatar') {
      const id = Number(rest[0]);
      if (!Number.isSafeInteger(id) || !store.getPlayer(id)) throw new AdminError(`Игрока ${rest[0] ?? ''} нет`);
      const avatar = store.avatars.of(id);
      const key = avatar?.startsWith('u:') ? avatar.slice(2) : null;
      const image = key ? store.avatars.image(key) : null;
      console.log(avatar === null ? 'Аватар: первая буква имени.' : key ? `Аватар: своя картинка ${key}.` : `Аватар: из набора игры, «${avatar}».`);
      if (image) {
        const file = resolve(dirname(dbPath), `avatar-${id}.${image.type === 'image/webp' ? 'webp' : 'jpg'}`);
        writeFileSync(file, image.bytes);
        console.log(`Картинка: ${file}`);
      }
      const banned = store.avatars.bannedUntil(id);
      if (banned !== null && banned > now) console.log(`Загрузка закрыта до ${new Date(banned).toISOString().slice(0, 16).replace('T', ' ')} UTC.`);
    } else if (command === 'avatar-reset') {
      resetAvatar(store, Number(rest[0]), now);
      console.log('Аватар игрока снова первая буква имени, жалобы закрыты.');
    } else if (command === 'avatar-ok') {
      store.avatars.resolve(Number(rest[0]), now);
      console.log('Жалобы на аватар закрыты.');
    } else if (command === 'avatar-ban') {
      const id = Number(rest[0]);
      const until = banAvatarUploads(store, id, rest[1], now);
      console.log(until === null ? `Игрок ${id} снова может загружать свои картинки.` : `Загрузка картинок для игрока ${id} закрыта до ${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC.`);
    } else if (command === 'delete') {
      const id = Number(rest[0]);
      if (!store.getPlayer(id)) throw new AdminError(`Игрока ${rest[0] ?? ''} нет`);
      if (rest[1] !== 'yes') throw new AdminError(`Это навсегда. Чтобы удалить игрока ${id}, допишите yes: npm run admin -- delete ${id} yes`);
      const seed = Number(process.env.WORLD_SEED || DEFAULT_WORLD_SEED);
      const outcome = createGame({ store, balance, worldSeed: seed, now: () => now }).deleteAccount(id);
      if (!outcome.ok) {
        throw new AdminError(
          outcome.reason === 'leader_must_transfer'
            ? 'Игрок — глава альянса с участниками: сначала он (или вы, через игру) передаёт главенство.'
            : 'Войско игрока идёт в сборе на чужой замок: удалить можно, когда сбор закончится.',
        );
      }
      console.log(`Игрок ${id} удалён со всем, что у него было.`);
    } else {
      throw new AdminError(`Нет команды «${command}». Список: npm run admin -- help`);
    }
  } finally {
    store.close();
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof AdminError || error instanceof GiftError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
});
