import { createHmac } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { backupTime, listBackups, makeBackup, sendBackupToOwner } from './backup.ts';
import { resolve } from 'node:path';
import { configFromEnv } from './config.ts';
import { createGame } from './game.ts';
import { ownerGifts } from './gifts.ts';
import { loadBalance } from './loadBalance.ts';
import { createBot } from './notify/bot.ts';
import { createTelegramNotifier } from './notify/telegram.ts';
import { createSmtpMailer } from './notify/mail.ts';
import { createPushNotifier, generateVapidKeys, isVapidKeys } from './notify/webpush.ts';
import { createOwnerAlerts, paymentProblemText } from './ownerAlerts.ts';
import { anticheatRound } from './anticheat.ts';
import { dayOf, pruneOld } from './analytics.ts';
import { buildDashboard, panelLink } from './stats.ts';
import type { PaymentProblem } from './ownerAlerts.ts';
import { createPayments, telegramCall } from './notify/payments.ts';
import { createFeedback, ownerText } from './feedback.ts';
import { createInviteShare } from './notify/share.ts';
import { createTelegramPhoto, telegramDownload } from './notify/telegramPhoto.ts';
import { openStore } from './store/store.ts';
import { createLive } from './live/hub.ts';
import { watchStore } from './live/watch.ts';
import { createFogCache } from './fogCache.ts';
import { isLang } from '../../shared/src/i18n.ts';
import type { Lang } from '../../shared/src/i18n.ts';

const rootDir = fileURLToPath(new URL('../../', import.meta.url));

const envPath = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

// Local development mode turns on by itself only when no secret is configured at all.
// A server that has a bot token or a session secret never gets dev login by accident.
const noSecrets = !process.env.SESSION_SECRET && !process.env.BOT_TOKEN;
if (noSecrets && process.env.DEV_AUTH === undefined) process.env.DEV_AUTH = '1';

// `--lan` opens the server to the local network, for testing on a phone.
if (process.argv.includes('--lan')) process.env.HOST = '0.0.0.0';

const config = configFromEnv();
// Fail at startup, not in the middle of a game, if the balance tables are broken.
const balance = loadBalance(config.balancePath ? resolve(rootDir, config.balancePath) : undefined);

const now = (): number => Date.now();
const store = openStore(resolve(rootDir, config.dbPath));
// The live channel (Р-091): open pages hear through it when to look again. The game and the
// payments write through `watched`, which tells the channel what each write changed.
const live = createLive({
  now,
  membersOf: (allianceId) => store.alliances.members(allianceId).map((member) => member.playerId),
  // A change under a viewer's fog is not told to him (Р-106). The game exists by the time the first flush runs.
  sees: (playerId, x, y) => game.canSee(playerId, x, y),
  onPresent: (playerId) => {
    try {
      game.here(playerId);
    } catch (error) {
      console.error(`player ${playerId} could not be marked present:`, error);
    }
  },
});
// The fog of war kept between looks (fogCache.ts): the game reads it, the store wrapper drops what a write changed.
const fogs = createFogCache();
const watched = watchStore(store, live, balance, fogs);
// The bot writes to players only on a real server: with dev login a player id is not a Telegram id.
const notifier =
  config.botToken && !config.devAuth
    ? createTelegramNotifier({
        botToken: config.botToken,
        appUrl: config.appUrl,
        fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }),
        now,
        // Kept in the database: messages waiting at a restart are sent after it.
        outbox: store.outbox,
        maxQueue: 20_000,
        onError: (playerId, reason) => console.error(`notification to player ${playerId} was not sent: ${reason}`),
        // A player is written to in the Telegram linked to his account (Р-092), if there is one.
        chatOf: (playerId) => store.accounts.telegramOf(playerId),
      })
    : null;
// Notifications to browsers (Р-093). The keys are made once and kept in the database: a new pair
// would leave every browser that subscribed with the old one deaf.
const vapid = ((): { publicKey: string; privateKey: string } => {
  const kept = store.accounts.serverKey('vapid');
  try {
    const parsed: unknown = kept ? JSON.parse(kept) : null;
    if (isVapidKeys(parsed)) return parsed;
  } catch {
    // Unreadable: a new pair is made below, and the browsers subscribe again.
  }
  const made = generateVapidKeys();
  store.accounts.setServerKey('vapid', JSON.stringify(made));
  return made;
})();
const push = createPushNotifier({
  keys: vapid,
  // Push services want to know whom to tell when something is wrong.
  subject: config.appUrl || 'mailto:owner@thousandrealms.invalid',
  subsOf: (playerId) => store.accounts.pushSubsOf(playerId),
  removeSub: (endpoint) => store.accounts.removePushSub(endpoint),
  fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }),
  now,
  onError: (playerId, reason) => console.error(`push to player ${playerId} was not sent: ${reason}`),
});
// The codes of e-mail login (Р-092, Р-094). Without SMTP settings the server sends none:
// on a real server e-mail login is then hidden; in development the code goes to the log.
const mailer = config.smtp ? createSmtpMailer(config.smtp, { onError: (reason) => console.error(`письмо не отправлено: ${reason}`) }) : null;
// The bot tells the owner about trouble and keeps the backup copies in his chat. Same condition, and his id.
const owner =
  config.botToken && !config.devAuth && config.ownerTelegramId > 0
    ? createOwnerAlerts({
        botToken: config.botToken,
        ownerId: config.ownerTelegramId,
        fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(120_000) }),
        now,
        log: (message) => console.error(message),
      })
    : null;
/** First line of an error, for a message to the owner: the full one is in the log. */
const firstLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 300);
const playerLang = (id: number): Lang => {
  const lang = store.playerLang(id);
  return isLang(lang) ? lang : 'ru';
};
// Crystals for Stars: only on a real server. The bot always takes a payment Telegram tells about
// (the Stars are taken); the shop sells only when the owner has turned it on (PAYMENTS=1).
const payments =
  config.botToken && !config.devAuth
    ? createPayments({
        store: watched,
        balance,
        call: telegramCall(config.botToken, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })),
        now,
        langOf: playerLang,
        selling: config.payments,
        takeBack: (chargeId) => game.refundStars(chargeId),
      })
    : undefined;
/** Money is never kept quiet: every message about a payment reaches the owner, and the log. */
const moneyAlert = (problem: PaymentProblem): void => {
  const text = paymentProblemText(problem);
  console.error(`ОПЛАТА: ${text}`);
  owner?.alert(`pay:${text}`, text);
};
// The bot answers /start with the button that opens the game. Same condition as the notifier.
const bot =
  config.botToken && !config.devAuth
    ? createBot({
        botToken: config.botToken,
        appUrl: config.appUrl,
        channelUrl: config.channelUrl,
        // Telegram holds a poll open for 25 seconds; a request still silent after 40 is dead.
        fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(40_000) }),
        // The bot hears a Telegram user; his language is the one of the account his Telegram is linked to.
        playerLang: (telegramId) => {
          const lang = store.playerLang(store.accounts.playerOfTelegram(telegramId) ?? telegramId);
          return isLang(lang) ? lang : null;
        },
        log: (message) => console.error(message),
        support: (message) => {
          const taken = store.addSupport(message);
          if (taken) console.log(`Новое сообщение в поддержку (${message.kind}). Прочитать: npm run admin -- support`);
          return taken;
        },
        now,
        payments,
        alert: moneyAlert,
        heardStart: (telegramId, startParam) => game.heardStart(telegramId, startParam),
        // The owner asks the bot for his panel (Р-116); the key goes after # and never reaches a server log.
        ownerPanel: (telegramId) =>
          config.ownerTelegramId > 0 && telegramId === config.ownerTelegramId && config.appUrl
            ? `Панель владельца (ссылка с ключом, никому не пересылайте):\n${panelLink(config.appUrl, config.adminKey)}\nПодарки из панели просят второй ключ: его печатает npm run admin -- panel на сервере.`
            : null,
      })
    : null;
// The bot's @name makes the links that open the game, invitations among them. Asked once at startup.
let botUsername: string | null = null;
if (bot && config.botToken) {
  void telegramCall(config.botToken, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }))('getMe', {}).then((me) => {
    const name = (me.result as { username?: unknown } | null)?.username;
    if (me.ok && typeof name === 'string') botUsername = name;
    else console.error(`бот не назвал своё имя (${me.description}): ссылки-приглашения не работают до перезапуска`);
  });
}
if (bot) void bot.setup().then(() => bot.run());
notifier?.resume();
// The owner's tool puts broadcasts into the queue from another process: look at it every minute.
if (notifier) setInterval(() => notifier.resume(), 60_000).unref();

const game = createGame({
  // A long catch-up (Р-159) goes on in slices between the requests, not in one blocking pass.
  resumeDue: () => setImmediate(runDue),
  fogCache: fogs,
  store: watched,
  balance,
  worldSeed: config.worldSeed,
  now,
  // Opens the game itself (the bot's main Mini App), with the parameter in its start data.
  gameLink: (startParam) => (botUsername ? `https://t.me/${botUsername}?startapp=${startParam}` : null),
  // A player's Telegram photo as his avatar (Р-147): the bot fetches it, the page crops it.
  ...(config.botToken && !config.devAuth
    ? {
        telegramPhoto: createTelegramPhoto(
          telegramCall(config.botToken, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })),
          telegramDownload(config.botToken),
        ),
      }
    : {}),
  onEventError: (march, error) => {
    console.error(`march ${march.id} (${march.state}) failed and will be retried:`, error);
    owner?.alert('march_event', `Событие марша ${march.id} (${march.state}) не исполнилось, сервер будет пробовать снова: ${firstLine(error)}. Подробности — в журнале сервера.`);
  },
  onNoticeError: (playerId, error) => console.error(`city of player ${playerId} could not be brought up to date:`, error),
  // Nobody outside the server can compute a battle before it happens: the seed is keyed by the server secret.
  battleSeed: (march) =>
    createHmac('sha256', config.sessionSecret)
      .update(`battle:${march.id}:${march.toX}:${march.toY}:${march.arriveAt}`)
      .digest()
      .readUInt32BE(0),
  // Nobody outside the server knows the weeks before the astrologers proclaim them.
  shopSeed: (playerId, window, refreshes) => createHmac('sha256', config.sessionSecret).update(`shop:${playerId}:${window}:${refreshes}`).digest().readUInt32BE(0),
  // Nobody outside the server can tell the new name a player takes (Р-148).
  identitySeed: (playerId, at) => createHmac('sha256', config.sessionSecret).update(`identity:${playerId}:${at}`).digest().readUInt32BE(0),
  weekSeed: (week) => createHmac('sha256', config.sessionSecret).update(`week:${week}`).digest().readUInt32BE(0),
  onWeekError: (week, error) => {
    console.error(`week ${week} could not be drawn or begun and will be tried again:`, error);
    owner?.alert('week', `Неделя ${week} не началась, марши после её начала ждут; сервер пробует снова раз в минуту: ${firstLine(error)}. Подробности — в журнале сервера.`);
  },
  onPlacesError: (event, error) => {
    console.error(`places of event ${event} could not be given out and will be tried again:`, error);
    owner?.alert('event_places', `Награды мероприятия ${event} не выданы, марши после его конца ждут; сервер пробует снова раз в минуту: ${firstLine(error)}. Подробности — в журнале сервера.`);
  },
  onCityError: (playerId, what, error) => {
    console.error(`player ${playerId} was skipped in ${what}:`, error);
    owner?.alert(`city_${what}`, `Игрок ${playerId} пропущен (${what === 'plague' ? 'чума' : 'награда мероприятия'}): его город не прочитался. Остальной мир продолжил. ${firstLine(error)}`);
  },
  // The bot writes to each player in the language he plays in, if his account has Telegram;
  // the browsers he turned notifications on in hear the same.
  notify: (playerId, event) => {
    const lang = playerLang(playerId);
    if (notifier && store.accounts.telegramOf(playerId) !== null) notifier.notify(playerId, event, lang);
    push.notify(playerId, event, lang);
  },
  mailer,
  devCodes: config.devAuth,
  codeSecret: createHmac('sha256', config.sessionSecret).update('email-codes').digest('hex'),
  log: (line) => console.log(line),
});

// A ready invitation message for a friend: needs the bot and the game's public address for its picture.
const inviteShare =
  bot && config.botToken && config.appUrl
    ? createInviteShare({
        call: telegramCall(config.botToken, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })),
        appUrl: config.appUrl,
        now,
        log: (message) => console.error(message),
      })
    : null;

// A player's report is kept, then forwarded to the owner by the bot (Р-109): read and answered with npm run admin -- bugs.
const feedback = createFeedback({
  store,
  now,
  onReport: (row, image) => {
    console.log(`Новое сообщение игрока №${row.id}. Прочитать: npm run admin -- bugs`);
    if (!owner) return;
    owner.say(ownerText(row, store.getPlayer(row.playerId)?.name ?? '?'));
    if (image) owner.sendPhoto(image.bytes, image.type, `report-${row.id}.${image.type === 'image/png' ? 'png' : 'jpg'}`, `К сообщению №${row.id}`);
  },
  log: (message) => console.error(message),
});

const app = createApp({
  config,
  game,
  balance,
  now,
  rootDir,
  payments: config.payments ? payments : undefined,
  pushKey: vapid.publicKey,
  live,
  inviteMessage: inviteShare
    ? (playerId, link) => {
        const telegramId = store.accounts.telegramOf(playerId);
        return telegramId === null ? Promise.resolve(null) : inviteShare.prepare(telegramId, link, playerLang(playerId));
      }
    : undefined,
  // Every action of a player is written down for 30 days, to look for cheating (Р-101).
  journal: (row) => store.anticheat.logAction(row),
  feedback,
  // The owner's panel at /admin (Р-116): the play time counted in memory goes down first, so the numbers are fresh.
  stats: (days) => {
    game.flushPlaytime();
    const at = now();
    return buildDashboard(store.analyticsRows(), store.stats.rows(dayOf(at) - days + 1), at, days);
  },
  // Gifts in the mail from the panel (Р-144): through the watched store, so the players' pages hear of them at once.
  // The owner hears of every sending at once: a leaked key cannot give out crystals quietly.
  gifts: ownerGifts(watched, balance, now, { told: (text) => owner?.say(text) }),
  // Counted in the database; the owner hears of new kinds at most once an hour (npm run admin -- errors lists them):
  // the address takes no session, so a stranger could otherwise send the owner a message per made-up error.
  onClientError: (error) => {
    const seen = store.recordClientError({ ...error, at: now() });
    if (seen === 'new') owner?.alert('client_new', `Новая ошибка на странице игрока: ${error.message}\n${error.source}\nВсе ошибки (за час могли прийти и другие): npm run admin -- errors`);
    if (seen === 'full') owner?.alert('client_full', 'Список ошибок страниц полон: новые не сохраняются. Посмотрите npm run admin -- errors и очистите errors clear.');
  },
});
app.listen(config.port, config.host, () => {
  console.log(`TheGame: http://localhost:${config.port}`);
  console.log(`Зерно мира: ${config.worldSeed}. Баланс: версия ${balance.version}, уровни 1–${balance.maxLevel}.`);
  if (config.devAuth) console.log('Режим разработки: вход без Telegram разрешён (DEV_AUTH=1).');
  if (!config.botToken) console.log('BOT_TOKEN не задан: вход через Telegram выключен.');
  console.log(
    mailer
      ? `Вход по почте включён: письма уходят через ${config.smtp!.host}:${config.smtp!.port}.`
      : config.devAuth
        ? 'Почта не настроена: коды входа по почте печатаются здесь (режим разработки).'
        : 'Почта не настроена (SMTP_HOST, MAIL_FROM): вход по почте скрыт, есть гостевой вход.',
  );
  console.log(notifier ? 'Уведомления бота включены.' : 'Уведомления бота выключены (нужен BOT_TOKEN и DEV_AUTH=0).');
  console.log(owner ? 'Владелец получает от бота копии базы и сообщения о сбоях.' : 'OWNER_TELEGRAM_ID не задан: копии базы лежат только на этом сервере.');
  // A restart nobody asked for (a crash, a reboot) is worth knowing about.
  owner?.alert('started', `Игра запущена. Замков на карте: ${store.totalCastles()}.`);
  console.log(payments && config.payments ? 'Покупка кристаллов за Stars включена.' : 'Покупка кристаллов за Stars выключена (PAYMENTS=1 включает).');
  if (payments && config.payments && !owner) console.warn('ВНИМАНИЕ: покупка включена, а OWNER_TELEGRAM_ID не задан — о сбоях с оплатой вы узнаете только из журнала.');
  if (bot) console.log(config.appUrl ? 'Бот отвечает на /start кнопкой «Играть».' : 'Бот отвечает на /start, но без кнопки: задайте APP_URL.');
  console.log(`База данных: ${config.dbPath}. Замков на карте: ${store.totalCastles()}.`);
  console.log(
    config.backupEveryHours > 0
      ? `Резервные копии: каждые ${config.backupEveryHours} ч в ${config.backupDir}, хранится ${config.backupKeep}.`
      : 'Резервные копии выключены (BACKUP_EVERY_HOURS=0).',
  );
  console.log(
    config.trustProxy
      ? 'TRUST_PROXY=1: адрес игрока берётся из X-Forwarded-For. Порт сервера не должен быть открыт наружу мимо прокси.'
      : 'Если сервер стоит за прокси (nginx, Caddy), задайте TRUST_PROXY=1: иначе все игроки делят один лимит запросов.',
  );
  if (config.host === '127.0.0.1') {
    console.log('Сервер доступен только с этого компьютера. Для телефона в той же сети: npm run start:lan');
  }
  // With dev login the key is made from a known secret anyway: the link may be printed.
  console.log(
    config.devAuth
      ? `Панель владельца: ${panelLink(`http://localhost:${config.port}`, config.adminKey)}`
      : 'Панель владельца: ссылку с ключом даёт npm run admin -- panel, а в Telegram — команда /admin боту (от OWNER_TELEGRAM_ID).',
  );
});

// Marches arrive and return on time even when nobody is sending requests.
let stopping = false;
function runDue(): void {
  // A continuation scheduled before the stop must not touch the closed database.
  if (stopping) return;
  try {
    game.processDue();
  } catch (error) {
    console.error('Event processing failed', error);
    owner?.alert('process_due', `События мира не исполняются: ${firstLine(error)}. Подробности — в журнале сервера.`);
  }
}
const ticker = setInterval(() => {
  runDue();
  // Heartbeats of the live channel, and castles whose look on the map changes by the clock.
  live.tick();
}, 1000);

// Play time counted in memory goes into the database once a minute (stats.ts).
function flushPlaytime(): void {
  try {
    game.flushPlaytime();
  } catch (error) {
    console.error('Play time was not written:', error);
  }
}
const playtimeTimer = setInterval(flushPlaytime, 60_000);

// Castles of players long away leave the map once an hour (Р-085); they come back with their owners.
function sleepAbandoned(): void {
  try {
    const slept = game.sleepAbandoned();
    if (slept > 0) console.log(`Брошенных замков убрано с карты: ${slept}`);
  } catch (error) {
    console.error('Брошенные замки не убраны:', error);
  }
}
const sleepTimer = setInterval(sleepAbandoned, 3_600_000);

// Once an hour the journal of actions drops what it no longer keeps, and the search looks for second
// accounts that feed a main one (Р-101). It only tells the owner: nobody is punished by the server.
function watchCheats(): void {
  try {
    const at = Date.now();
    const { untold } = anticheatRound(store, at, owner ? (text) => owner.alert(`anticheat:${at}`, text) : null);
    if (untold.length > 0) console.log(`Похоже на вторые аккаунты: ${untold.length} пар. Подробности: npm run admin -- suspects`);
  } catch (error) {
    console.error('Поиск вторых аккаунтов не выполнен:', error);
  }
}
const cheatTimer = setInterval(watchCheats, 3_600_000);

// Once a day the tables of activity and of events long over drop what nobody looks at any more (Р-162).
function housekeeping(): void {
  try {
    const gone = pruneOld(store, Date.now());
    if (gone.activity > 0 || gone.eventPoints > 0) console.log(`Старые записи убраны: активность ${gone.activity}, таблицы мероприятий ${gone.eventPoints}`);
  } catch (error) {
    console.error('Старые записи не убраны:', error);
  }
}
const pruneTimer = setInterval(housekeeping, 86_400_000);
setTimeout(housekeeping, 60_000).unref();

// A copy of the database is put aside on a schedule: a broken disk or a bad update costs hours, not the world.
const backupDir = resolve(rootDir, config.backupDir);
let copying = false;
async function backup(): Promise<void> {
  // The copy is written in a worker thread (С-5) and the game goes on; a copy still running is not doubled.
  if (copying) return;
  copying = true;
  try {
    const result = await makeBackup(store, backupDir, Date.now(), config.backupKeep, owner !== null);
    console.log(`Резервная копия: ${result.path} (${Math.round(result.bytes / 1024)} КБ)`);
    if (owner && result.telegram !== null) {
      try {
        await sendBackupToOwner(owner, result.telegram, Date.now());
      } finally {
        rmSync(result.telegram, { force: true });
      }
    }
  } catch (error) {
    console.error('Резервная копия не сделана:', error);
    owner?.alert('backup_failed', `Резервная копия не сделана: ${firstLine(error)}. Проверьте место на диске сервера.`);
  } finally {
    copying = false;
  }
}
const backupTimer = config.backupEveryHours > 0 ? setInterval(() => void backup(), config.backupEveryHours * 3_600_000) : null;
// A server that is restarted more often than the interval would never make a copy:
// at start one is made if the newest is older than the interval, or there is none.
if (backupTimer && store.totalCastles() > 0) {
  const newest = listBackups(backupDir).pop();
  const madeAt = newest ? backupTime(newest) : null;
  if (madeAt === null || Date.now() - madeAt >= config.backupEveryHours * 3_600_000) void backup();
}

// Close the database cleanly on Ctrl+C and on a stop signal from the host.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopping = true;
    clearInterval(ticker);
    clearInterval(sleepTimer);
    clearInterval(cheatTimer);
    clearInterval(pruneTimer);
    clearInterval(playtimeTimer);
    flushPlaytime();
    bot?.stop();
    if (backupTimer) clearInterval(backupTimer);
    // Open pages reconnect to the next server by themselves; the streams must not hold this one.
    live.closeAll();
    app.close();
    store.close();
    // Messages already queued for the bot get a moment to leave.
    const sent = Promise.all([notifier?.idle(), owner?.idle(), push.idle()]);
    const patience = new Promise<void>((done) => setTimeout(done, 3000));
    void Promise.race([sent, patience]).finally(() => process.exit(0));
  });
}
