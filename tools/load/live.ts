import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEventParser } from '../../client/src/live.ts';
import { CHUNKS_PER_SIDE, CHUNK_SIZE, DEFAULT_WORLD_SEED, MAP_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, RESOURCE_NODE_TYPES, tileObject, tileSubtype } from '../../shared/src/map/tiles.ts';
import { NEVER, isCaravanMarch } from '../../shared/src/march.ts';
import type { CityResponse, LiveMapChange, LoginResponse } from '../../shared/src/protocol.ts';

/**
 * The network load run of the live channel (Р-091): a real server in its own process, bot players
 * that talk to it over HTTP like the page does. Twice on the same world: first as the page polled
 * before the channel, then with the channel. The run measures requests, their time, how soon a
 * march event reaches the page, and what the server spends.
 *   npm run load:live                               -> 500 игроков, по 90 с на каждый способ
 *   npm run load:live -- --players 1000 --seconds 120
 *   npm run load:live -- --write                    -> записать отчёт в docs/load-live.md
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PORT = 3000 + Math.floor(Math.random() * 2000) + 1000;
const BASE = `http://127.0.0.1:${PORT}`;

// How the page asked before the channel (client/src/store.ts, screens/map.ts as they were).
const POLL = { cityIdleMs: 30_000, eventSlackMs: 700, eventGapMs: 2000, statesMs: 20_000, marchesMs: 5000 };
// How it asks with the channel open.
const LIVE = { cityIdleMs: 180_000, eventGraceMs: 3000, statesMs: 120_000, marchesMs: 60_000, marchesGapMs: 5000 };
/** A bot acts this often on average: sends a caravan, or builds. */
const ACT_EVERY_MS = 40_000;

type Mode = 'poll' | 'live';

interface Phase {
  mode: Mode;
  wallMs: number;
  requests: Map<string, number[]>;
  failed: number;
  pushes: Map<string, number>;
  /** From the moment a march event was due to the moment the page had its outcome. */
  eventDelays: number[];
  cpuMs: number;
  rssMb: number;
  streams: number;
}

interface Bot {
  id: number;
  token: string;
  home: { x: number; y: number };
  chunks: number[];
  area: { x0: number; y0: number; x1: number; y1: number };
  nodes: { x: number; y: number }[];
  view: CityResponse | null;
  /** March events this bot waits for: due time -> still pending. */
  pending: Set<number>;
  nextCityAt: number;
  lastCityAt: number;
  nextStatesAt: number;
  nextMarchesAt: number;
  lastMarchesAt: number;
  nextActAt: number;
  busy: Set<string>;
  again: Set<string>;
  stream: AbortController | null;
  /** The stream said hello: it is open. */
  heard: boolean;
}

function parseArgs(args: string[]): { players: number; seconds: number; write: boolean } {
  let players = 500;
  let seconds = 90;
  let write = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--write') write = true;
    else if (arg === '--players') players = Math.max(1, Math.floor(Number(args[++i])));
    else if (arg === '--seconds') seconds = Math.max(10, Number(args[++i]));
    else throw new Error(`Не понимаю «${arg}». Ключи: --players --seconds --write`);
  }
  return { players, seconds, write };
}

function startServer(dir: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['server/src/main.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      DEV_AUTH: '1',
      DB_PATH: join(dir, 'load.db'),
      BACKUP_EVERY_HOURS: '0',
      BOT_TOKEN: '',
      SESSION_SECRET: '',
      // One machine plays for hundreds: the limits per address would stop it, not the server.
      RATE_LIMIT: '0',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`server exited with ${code}`)));
    child.stdout!.on('data', (data: Buffer) => {
      if (String(data).includes('TheGame:')) resolve(child);
    });
  });
}

/** CPU time of the process so far, ms, and its resident memory, MB. */
function usage(pid: number): { cpuMs: number; rssMb: number } {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const ticks = Number(fields[11]) + Number(fields[12]);
  const rss = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
  return { cpuMs: ticks * 10, rssMb: rss ? Number(rss[1]) / 1024 : 0 };
}

function nodesNear(home: { x: number; y: number }): { x: number; y: number }[] {
  const found: { x: number; y: number; d: number }[] = [];
  for (let y = Math.max(0, home.y - 10); y <= Math.min(MAP_SIZE - 1, home.y + 10); y++) {
    for (let x = Math.max(0, home.x - 10); x <= Math.min(MAP_SIZE - 1, home.x + 10); x++) {
      const tile = tileAt(DEFAULT_WORLD_SEED, x, y);
      if (tileObject(tile) !== OBJECT.resource) continue;
      const kind = RESOURCE_NODE_TYPES[tileSubtype(tile)];
      if (kind !== 'food' && kind !== 'wood') continue;
      found.push({ x, y, d: Math.abs(x - home.x) + Math.abs(y - home.y) });
    }
  }
  return found.sort((a, b) => a.d - b.d).slice(0, 6);
}

/** The twelve chunks a phone shows around the castle at the near zoom, as the map asks for them. */
function chunksAround(home: { x: number; y: number }): number[] {
  const cx = Math.floor(home.x / CHUNK_SIZE);
  const cy = Math.floor(home.y / CHUNK_SIZE);
  const keys: number[] = [];
  for (let dy = -2; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (x >= 0 && y >= 0 && x < CHUNKS_PER_SIDE && y < CHUNKS_PER_SIDE) keys.push(y * CHUNKS_PER_SIDE + x);
    }
  }
  return keys;
}

const clampTile = (v: number): number => Math.min(MAP_SIZE - 1, Math.max(0, v));

function eventsOf(view: CityResponse): Set<number> {
  const due = new Set<number>();
  for (const march of view.marches) if (march.nextEventAt < NEVER) due.add(march.nextEventAt);
  return due;
}

async function main(): Promise<void> {
  const { players, seconds, write } = parseArgs(process.argv.slice(2));
  // Each way of asking gets its own server and a new world, so both start from the same place.
  let dir = '';
  let server: ChildProcess | null = null;
  let pid = 0;
  let phase: Phase | null = null;

  async function call<T>(bot: Bot, name: string, path: string, body?: unknown): Promise<T | null> {
    const started = performance.now();
    try {
      const res = await fetch(BASE + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${bot.token}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      const list = phase?.requests.get(name) ?? [];
      list.push(performance.now() - started);
      phase?.requests.set(name, list);
      if (res.status >= 500 || res.status === 429) {
        if (phase) phase.failed++;
        return null;
      }
      return res.ok ? (JSON.parse(text) as T) : null;
    } catch {
      if (phase) phase.failed++;
      return null;
    }
  }

  function took(bot: Bot, view: CityResponse | null): void {
    if (!view) return;
    const at = Date.now();
    const still = eventsOf(view);
    for (const due of bot.pending) {
      if (due <= at && !still.has(due)) {
        phase?.eventDelays.push(at - due);
        bot.pending.delete(due);
      }
    }
    for (const due of still) bot.pending.add(due);
    for (const due of bot.pending) if (!still.has(due) && due > at) bot.pending.delete(due);
    bot.view = view;
    bot.lastCityAt = performance.now();
  }

  /** Runs one request of a kind per bot at a time; a request asked for meanwhile runs after it. */
  function once(bot: Bot, kind: string, run: () => Promise<void>): void {
    if (bot.busy.has(kind)) {
      bot.again.add(kind);
      return;
    }
    bot.busy.add(kind);
    void run().finally(() => {
      bot.busy.delete(kind);
      if (bot.again.delete(kind)) once(bot, kind, run);
    });
  }

  const refreshCity = (bot: Bot): void => once(bot, 'city', async () => took(bot, await call<CityResponse>(bot, 'city', '/api/city')));
  const refreshStates = (bot: Bot, keys: number[]): void => {
    for (const key of keys) {
      once(bot, `state${key}`, async () => {
        await call(bot, 'map state', `/api/map/state/${key % CHUNKS_PER_SIDE}/${Math.floor(key / CHUNKS_PER_SIDE)}`);
      });
    }
  };
  const refreshMarches = (bot: Bot): void => {
    bot.lastMarchesAt = performance.now();
    const { x0, y0, x1, y1 } = bot.area;
    once(bot, 'marches', async () => {
      await call(bot, 'map marches', `/api/map/marches?x0=${x0}&y0=${y0}&x1=${x1}&y1=${y1}`);
    });
  };

  async function act(bot: Bot): Promise<void> {
    const view = bot.view;
    if (!view) return;
    const caravans = view.marches.filter(isCaravanMarch).length;
    const node = bot.nodes[Math.floor(Math.random() * bot.nodes.length)];
    let answer: CityResponse | null = null;
    if (node && caravans === 0) answer = await call<CityResponse>(bot, 'send caravan', '/api/march/gather', { x: node.x, y: node.y });
    else answer = await call<CityResponse>(bot, 'upgrade', '/api/city/upgrade', { building: 'farm' });
    took(bot, answer);
  }

  function openStream(bot: Bot): void {
    const controller = new AbortController();
    bot.stream = controller;
    void (async () => {
      try {
        const res = await fetch(`${BASE}/api/live`, { headers: { authorization: `Bearer ${bot.token}` }, signal: controller.signal });
        if (!res.ok || !res.body) return;
        const parse = createEventParser((event, data) => {
          if (!phase) return;
          phase.pushes.set(event, (phase.pushes.get(event) ?? 0) + 1);
          if (event === 'hello') {
            bot.heard = true;
            refreshCity(bot);
            refreshStates(bot, bot.chunks);
            refreshMarches(bot);
          } else if (event === 'city' || event === 'alliance' || event === 'chat') {
            refreshCity(bot);
          } else if (event === 'map') {
            const named = (JSON.parse(data) as LiveMapChange).chunks;
            refreshStates(
              bot,
              named.filter((key) => bot.chunks.includes(key)),
            );
          } else if (event === 'marches') {
            bot.nextMarchesAt = Math.min(bot.nextMarchesAt, bot.lastMarchesAt + LIVE.marchesGapMs);
          }
        });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          parse(decoder.decode(value, { stream: true }));
        }
      } catch {
        // Closed at the end of the phase.
      }
    })();
  }

  const bots: Bot[] = [];
  /** A new world: the server starts, the players come in. */
  async function enter(): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), 'thegame-live-'));
  server = await startServer(dir);
  pid = server.pid!;
  console.log(`Сервер запущен (pid ${pid}). Входят ${players} игроков…`);
  bots.length = 0;
  for (let i = 0; i < players; i++) {
    const id = 5_000_000 + i;
    const res = await fetch(`${BASE}/api/auth/dev`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ playerId: id, name: `Бот ${i}`, lang: 'ru' }),
    });
    const login = (await res.json()) as LoginResponse;
    const bot: Bot = {
      id,
      token: login.token,
      home: { x: 0, y: 0 },
      chunks: [],
      area: { x0: 0, y0: 0, x1: 0, y1: 0 },
      nodes: [],
      view: null,
      pending: new Set(),
      nextCityAt: 0,
      lastCityAt: 0,
      nextStatesAt: 0,
      nextMarchesAt: 0,
      lastMarchesAt: -Infinity,
      nextActAt: 0,
      busy: new Set(),
      again: new Set(),
      stream: null,
      heard: false,
    };
    const view = await call<CityResponse>(bot, 'city', '/api/city');
    if (!view) throw new Error('a bot could not read its city');
    bot.view = view;
    bot.home = view.position;
    bot.chunks = chunksAround(view.position);
    bot.area = { x0: clampTile(view.position.x - 60), y0: clampTile(view.position.y - 60), x1: clampTile(view.position.x + 60), y1: clampTile(view.position.y + 60) };
    bot.nodes = nodesNear(view.position);
    bots.push(bot);
  }
  }

  async function leave(): Promise<void> {
    const stopping = server!;
    const exited = new Promise((resolve) => stopping.once('exit', resolve));
    stopping.kill('SIGTERM');
    await exited;
    rmSync(dir, { recursive: true, force: true });
  }

  async function runPhase(mode: Mode): Promise<Phase> {
    await enter();
    const current: Phase = { mode, wallMs: seconds * 1000, requests: new Map(), failed: 0, pushes: new Map(), eventDelays: [], cpuMs: 0, rssMb: 0, streams: 0 };
    phase = current;
    const start = performance.now();
    const before = usage(pid);
    // Pages open at scattered moments, not all in the same millisecond.
    for (const bot of bots) {
      const offset = Math.random();
      bot.pending = bot.view ? eventsOf(bot.view) : new Set();
      bot.nextCityAt = start + offset * POLL.cityIdleMs;
      bot.nextStatesAt = start + offset * POLL.statesMs;
      bot.nextMarchesAt = start + offset * POLL.marchesMs;
      bot.nextActAt = start + Math.random() * ACT_EVERY_MS;
      if (mode === 'live') {
        bot.nextCityAt = start + LIVE.cityIdleMs;
        bot.nextStatesAt = start + LIVE.statesMs;
        bot.nextMarchesAt = start + LIVE.marchesMs;
        setTimeout(() => openStream(bot), offset * 5000);
      }
    }
    const timer = setInterval(() => {
      const t = performance.now();
      const clock = Date.now();
      for (const bot of bots) {
        // A march event that is due: the old page asked soon after it; the live page waits for the word, then asks.
        const next = Math.min(...[...bot.pending].filter((due) => due < NEVER), Infinity);
        const slack = mode === 'poll' ? POLL.eventSlackMs : LIVE.eventGraceMs;
        const due = clock >= next + slack && t - bot.lastCityAt >= POLL.eventGapMs;
        if (due || t >= bot.nextCityAt) {
          bot.nextCityAt = t + (mode === 'poll' ? POLL.cityIdleMs : LIVE.cityIdleMs);
          refreshCity(bot);
        }
        if (t >= bot.nextStatesAt) {
          bot.nextStatesAt = t + (mode === 'poll' ? POLL.statesMs : LIVE.statesMs);
          refreshStates(bot, bot.chunks);
        }
        if (t >= bot.nextMarchesAt) {
          bot.nextMarchesAt = t + (mode === 'poll' ? POLL.marchesMs : LIVE.marchesMs);
          refreshMarches(bot);
        }
        if (t >= bot.nextActAt) {
          bot.nextActAt = t + ACT_EVERY_MS * (0.5 + Math.random());
          void act(bot);
        }
      }
    }, 100);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    clearInterval(timer);
    const afterUsage = usage(pid);
    current.cpuMs = afterUsage.cpuMs - before.cpuMs;
    current.rssMb = afterUsage.rssMb;
    if (mode === 'live') {
      current.streams = bots.filter((bot) => bot.heard).length;
      for (const bot of bots) bot.stream?.abort();
    }
    // Requests still on their way finish into the phase that sent them.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    phase = null;
    await leave();
    return current;
  }

  console.log(`Опрос, как было: ${seconds} с…`);
  const polled = await runPhase('poll');
  console.log(`Постоянное соединение: ${seconds} с…`);
  const lived = await runPhase('live');

  const report = renderReport(players, seconds, polled, lived);
  console.log(report);
  if (write) {
    const path = join(ROOT, 'docs', 'load-live.md');
    writeFileSync(path, report);
    console.log(`Записано: ${path}`);
  }
  process.exit(0);
}

const pct = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
const num = (n: number, digits = 0): string => n.toFixed(digits).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

function renderReport(players: number, seconds: number, polled: Phase, lived: Phase): string {
  const lines: string[] = [];
  const total = (p: Phase): number => [...p.requests.values()].reduce((s, l) => s + l.length, 0);
  const all = (p: Phase): number[] => [...p.requests.values()].flat().sort((a, b) => a - b);
  const delays = (p: Phase): number[] => [...p.eventDelays].sort((a, b) => a - b);
  lines.push('# Нагрузочный прогон по сети: постоянное соединение');
  lines.push('');
  lines.push('> Файл создаётся командой `npm run load:live -- --write`. Цифры зависят от компьютера, на котором шёл прогон.');
  lines.push('');
  lines.push(
    `Бот-игроков онлайн: ${players}, все сразу, с открытой картой. Сервер — отдельный процесс, боты говорят с ним по HTTP, ` +
      `как страница. Каждый способ шёл ${seconds} с на своём новом мире (сервер запускался заново): сначала опрос, как страница ` +
      `спрашивала до Р-091, потом с постоянным соединением; страницы открывались вразброс за первые 5 с. Бот раз в ~${ACT_EVERY_MS / 1000} с отправляет обоз или строит ферму.`,
  );
  lines.push('');
  lines.push(`Компьютер: ${cpus()[0]?.model ?? 'неизвестный процессор'}, Node.js ${process.version}.`);
  lines.push('');
  lines.push('| | Опрос (как было) | Постоянное соединение |');
  lines.push('| --- | ---: | ---: |');
  const row = (name: string, a: string, b: string): void => void lines.push(`| ${name} | ${a} | ${b} |`);
  row('Запросов всего', num(total(polled)), num(total(lived)));
  row('Запросов в секунду', num(total(polled) / seconds, 1), num(total(lived) / seconds, 1));
  row('Запросов на игрока в минуту', num((total(polled) / players / seconds) * 60, 1), num((total(lived) / players / seconds) * 60, 1));
  row('Время ответа: половина быстрее, мс', num(pct(all(polled), 0.5), 1), num(pct(all(lived), 0.5), 1));
  row('Время ответа: 95 % быстрее, мс', num(pct(all(polled), 0.95), 1), num(pct(all(lived), 0.95), 1));
  row('Событие марша дошло до страницы: половина за, с', num(pct(delays(polled), 0.5) / 1000, 2), num(pct(delays(lived), 0.5) / 1000, 2));
  row('Событие марша дошло до страницы: 95 % за, с', num(pct(delays(polled), 0.95) / 1000, 2), num(pct(delays(lived), 0.95) / 1000, 2));
  row('Событий марша замерено', num(polled.eventDelays.length), num(lived.eventDelays.length));
  row('Процессор сервера, % одного ядра', num((polled.cpuMs / polled.wallMs) * 100, 1), num((lived.cpuMs / lived.wallMs) * 100, 1));
  row('Память сервера в конце, МБ', num(polled.rssMb), num(lived.rssMb));
  row('Открытых соединений', '—', num(lived.streams));
  row('Сбоев и отказов 429/5xx', num(polled.failed), num(lived.failed));
  lines.push('');
  lines.push('Событие марша — обоз дошёл, загрузился, вернулся: время от момента события до ответа сервера, в котором оно уже исполнено. ' +
    'Сервер исполняет события раз в секунду, поэтому меньше половины секунды в среднем не бывает.');
  lines.push('');
  lines.push('## Запросы по видам');
  lines.push('');
  lines.push('| Запрос | Опрос | Соединение |');
  lines.push('| --- | ---: | ---: |');
  const names = [...new Set([...polled.requests.keys(), ...lived.requests.keys()])].sort();
  for (const name of names) row(name, num(polled.requests.get(name)?.length ?? 0), num(lived.requests.get(name)?.length ?? 0));
  lines.push('');
  lines.push('## Что сказал канал');
  lines.push('');
  lines.push('| Сообщение | Сколько |');
  lines.push('| --- | ---: |');
  for (const [kind, count] of [...lived.pushes].sort()) lines.push(`| ${kind} | ${num(count)} |`);
  lines.push('');
  return lines.join('\n');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
