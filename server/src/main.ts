import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { backupTime, listBackups, makeBackup } from './backup.ts';
import { resolve } from 'node:path';
import { configFromEnv } from './config.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { createBot } from './notify/bot.ts';
import { createTelegramNotifier } from './notify/telegram.ts';
import { openStore } from './store/store.ts';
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
// The bot writes to players only on a real server: with dev login a player id is not a Telegram id.
const notifier =
  config.botToken && !config.devAuth
    ? createTelegramNotifier({
        botToken: config.botToken,
        appUrl: config.appUrl,
        fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }),
        now,
        onError: (playerId, reason) => console.error(`notification to player ${playerId} was not sent: ${reason}`),
      })
    : null;
// The bot answers /start with the button that opens the game. Same condition as the notifier.
const bot =
  config.botToken && !config.devAuth
    ? createBot({
        botToken: config.botToken,
        appUrl: config.appUrl,
        // Telegram holds a poll open for 25 seconds; a request still silent after 40 is dead.
        fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(40_000) }),
        playerLang: (id) => {
          const lang = store.playerLang(id);
          return isLang(lang) ? lang : null;
        },
        log: (message) => console.error(message),
        support: (message) => {
          const taken = store.addSupport(message);
          if (taken) console.log(`Новое сообщение в поддержку (${message.kind}). Прочитать: npm run admin -- support`);
          return taken;
        },
        now,
      })
    : null;
if (bot) void bot.setup().then(() => bot.run());

const game = createGame({
  store,
  balance,
  worldSeed: config.worldSeed,
  now,
  onEventError: (march, error) => console.error(`march ${march.id} (${march.state}) failed and will be retried:`, error),
  onNoticeError: (playerId, error) => console.error(`city of player ${playerId} could not be brought up to date:`, error),
  // Nobody outside the server can compute a battle before it happens: the seed is keyed by the server secret.
  battleSeed: (march) =>
    createHmac('sha256', config.sessionSecret)
      .update(`battle:${march.id}:${march.toX}:${march.toY}:${march.arriveAt}`)
      .digest()
      .readUInt32BE(0),
  // Nobody outside the server knows the weeks before the astrologers proclaim them.
  weekSeed: (week) => createHmac('sha256', config.sessionSecret).update(`week:${week}`).digest().readUInt32BE(0),
  onWeekError: (week, error) => console.error(`week ${week} could not be drawn or begun and will be tried again:`, error),
  // The bot writes to each player in the language he plays in.
  notify: notifier ? (playerId, event) => notifier.notify(playerId, event, isLang(store.playerLang(playerId)) ? (store.playerLang(playerId) as Lang) : 'ru') : undefined,
});

const app = createApp({ config, game, balance, now, rootDir });
app.listen(config.port, config.host, () => {
  console.log(`TheGame: http://localhost:${config.port}`);
  console.log(`Зерно мира: ${config.worldSeed}. Баланс: версия ${balance.version}, уровни 1–${balance.maxLevel}.`);
  if (config.devAuth) console.log('Режим разработки: вход без Telegram разрешён (DEV_AUTH=1).');
  if (!config.botToken) console.log('BOT_TOKEN не задан: вход через Telegram выключен.');
  console.log(notifier ? 'Уведомления бота включены.' : 'Уведомления бота выключены (нужен BOT_TOKEN и DEV_AUTH=0).');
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
});

// Marches arrive and return on time even when nobody is sending requests.
const ticker = setInterval(() => {
  try {
    game.processDue();
  } catch (error) {
    console.error('Event processing failed', error);
  }
}, 1000);

// A copy of the database is put aside on a schedule: a broken disk or a bad update costs hours, not the world.
const backupDir = resolve(rootDir, config.backupDir);
function backup(): void {
  try {
    const result = makeBackup(store, backupDir, Date.now(), config.backupKeep);
    console.log(`Резервная копия: ${result.path} (${Math.round(result.bytes / 1024)} КБ)`);
  } catch (error) {
    console.error('Резервная копия не сделана:', error);
  }
}
const backupTimer = config.backupEveryHours > 0 ? setInterval(backup, config.backupEveryHours * 3_600_000) : null;
// A server that is restarted more often than the interval would never make a copy:
// at start one is made if the newest is older than the interval, or there is none.
if (backupTimer && store.totalCastles() > 0) {
  const newest = listBackups(backupDir).pop();
  const madeAt = newest ? backupTime(newest) : null;
  if (madeAt === null || Date.now() - madeAt >= config.backupEveryHours * 3_600_000) backup();
}

// Close the database cleanly on Ctrl+C and on a stop signal from the host.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(ticker);
    bot?.stop();
    if (backupTimer) clearInterval(backupTimer);
    app.close();
    store.close();
    // Messages already queued for the bot get a moment to leave.
    const sent = notifier ? notifier.idle() : Promise.resolve();
    const patience = new Promise<void>((done) => setTimeout(done, 3000));
    void Promise.race([sent, patience]).finally(() => process.exit(0));
  });
}
