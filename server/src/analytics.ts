import type { CityState } from '../../shared/src/city.ts';
import type { Store } from './store/store.ts';

/**
 * What the owner needs to know from the first day of a launch: do players come back, and where
 * do newcomers stop. Kept in the game's own database; nothing leaves the server.
 *
 * A player is active on a day (UTC) when he asked the server anything that day. A milestone is
 * the first time he did something; it is written once and never changes.
 */

export const DAY_MS = 86_400_000;

export function dayOf(ms: number): number {
  return Math.floor(ms / DAY_MS);
}

/** A start parameter that names where the player came from: `src_` and the tag (an ad, a catalog, a post). */
const SOURCE_PARAM = /^src_([A-Za-z0-9_-]{1,32})$/;

/** The source tag in a start parameter, lower case, or null if the parameter is something else. */
export function sourceOf(param: unknown): string | null {
  return typeof param === 'string' ? (SOURCE_PARAM.exec(param)?.[1]?.toLowerCase() ?? null) : null;
}

/** Report rows for players who came with no tag: by a friend's invitation, or by no link at all. */
export const SOURCE_INVITE = 'приглашение';
export const SOURCE_NONE = 'без метки';

/** Milestones of sharing the game: a story with the invitation, a ready message to a friend. */
export const SHARE_STORY = 'share:story';
export const SHARE_MESSAGE = 'share:message';
/** The player opened the shop of crystals. */
export const SHOP_OPENED = 'shop';
/** The first payment: not kept as a milestone, the owner's panel takes it from the payments (stats.ts). */
export const FIRST_PAYMENT = 'pay';

/** Milestones a city shows by itself. Marches and alliances are written where they happen. */
export function cityMilestones(city: CityState): string[] {
  const keys: string[] = [];
  const castle = city.buildings.castle ?? 0;
  if (city.buildQueue || castle > 1 || (city.plots ?? []).some((p) => p !== null)) keys.push('build');
  if (castle >= 2) keys.push(`castle:${castle}`);
  if (city.researchQueue || Object.values(city.research ?? {}).some((level) => (level ?? 0) > 0)) keys.push('research');
  if ((city.troopsTrained ?? 0) > 0 || Object.keys(city.training ?? {}).length > 0) keys.push('train');
  if ((city.questsDone?.length ?? 0) > 0 || (city.questIndex ?? 0) > 0) keys.push('quest');
  return keys;
}

export interface AnalyticsRows {
  /** Every player: when he came. */
  players: { id: number; createdAt: number }[];
  /** Every (player, day) he was active on. */
  activity: { playerId: number; day: number }[];
  /** Every first time. */
  milestones: { playerId: number; key: string; at: number }[];
  /** The tag of the link each tagged player came by. */
  sources: { playerId: number; source: string }[];
  /** Players who came by a friend's invitation. */
  invited: number[];
}

export interface Cohort {
  day: number;
  players: number;
  /** Day after arrival → share of the cohort active on it; null while that day has not ended. */
  retention: Record<number, number | null>;
}

export interface FunnelStep {
  key: string;
  label: string;
  players: number;
  share: number;
  /** Median time from arrival to the step, ms; null when nobody got there. */
  medianMs: number | null;
}

export interface AnalyticsReport {
  players: number;
  /** Active players on each of the last days, the newest last. */
  daily: { day: number; active: number; newcomers: number }[];
  cohorts: Cohort[];
  /** Weighted over every cohort old enough for that day. */
  overall: Record<number, number | null>;
  funnel: FunnelStep[];
  /** Where the players came from, the biggest source first. */
  sources: SourceRow[];
}

export interface SourceRow {
  source: string;
  players: number;
  /** Reached castle 3. */
  castle3: number;
  /** Came back on day 1 and day 7 after arrival, of those whose day has ended; null while none has. */
  d1: number | null;
  d7: number | null;
}

export const RETENTION_DAYS = [1, 3, 7, 14, 30] as const;

/**
 * Days of activity the database keeps (Р-162): the panel looks back a year at most, and a cohort needs
 * the month after its arrival. Older days are dropped by `pruneOld`, so the table does not grow for ever.
 */
export const ACTIVITY_KEPT_DAYS = 400;
/** How long the table of an event is kept after the event ended (Р-162): the places are given out at once. */
export const EVENT_POINTS_KEPT_MS = 90 * DAY_MS;

/** Drops what the tables of activity and events no longer need (Н-9). Returns how many rows went. */
export function pruneOld(store: Store, now: number): { activity: number; eventPoints: number } {
  return {
    activity: store.pruneActivity(dayOf(now) - ACTIVITY_KEPT_DAYS + 1),
    eventPoints: store.pruneEventPoints(now - EVENT_POINTS_KEPT_MS),
  };
}

/** The path of a newcomer, in the order he usually walks it. */
const FUNNEL: { key: string; label: string }[] = [
  { key: 'build', label: 'первая стройка' },
  { key: 'quest', label: 'первое задание' },
  { key: 'castle>=2', label: 'замок 2' },
  { key: 'castle>=3', label: 'замок 3' },
  { key: 'castle>=4', label: 'замок 4' },
  { key: 'march:gather', label: 'первый обоз' },
  { key: 'research', label: 'первое исследование' },
  { key: 'train', label: 'первые воины' },
  { key: 'march:hunt', label: 'первая охота' },
  { key: 'castle>=6', label: 'замок 6' },
  { key: 'alliance', label: 'вступил в альянс' },
  { key: 'march:attack', label: 'первое нападение' },
  { key: 'castle>=10', label: 'замок 10' },
  { key: SHARE_MESSAGE, label: 'позвал друга сообщением' },
  { key: SHARE_STORY, label: 'выложил историю' },
  { key: SHOP_OPENED, label: 'открыл магазин' },
  { key: FIRST_PAYMENT, label: 'первая покупка' },
];

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * @param since only players who came on this day or later count in the cohorts and the funnel
 * @param lastDays how many recent days the daily line shows
 */
export function buildReport(rows: AnalyticsRows, now: number, since = 0, lastDays = 14): AnalyticsReport {
  const today = dayOf(now);
  // A cohort whose days of activity are dropped already (Р-162) would show nobody coming back: it is left out.
  since = Math.max(since, today - ACTIVITY_KEPT_DAYS + 1);
  const arrival = new Map<number, number>();
  for (const p of rows.players) arrival.set(p.id, p.createdAt);
  const activeOn = new Map<number, Set<number>>();
  for (const a of rows.activity) {
    let set = activeOn.get(a.day);
    if (!set) activeOn.set(a.day, (set = new Set()));
    set.add(a.playerId);
  }

  const daily: AnalyticsReport['daily'] = [];
  for (let d = today - lastDays + 1; d <= today; d++) {
    const newcomers = rows.players.filter((p) => dayOf(p.createdAt) === d).length;
    daily.push({ day: d, active: activeOn.get(d)?.size ?? 0, newcomers });
  }

  const counted = rows.players.filter((p) => dayOf(p.createdAt) >= since);
  const byDay = new Map<number, number[]>();
  for (const p of counted) {
    const d = dayOf(p.createdAt);
    const list = byDay.get(d) ?? [];
    list.push(p.id);
    byDay.set(d, list);
  }
  const cohorts: Cohort[] = [];
  const totals: Record<number, { back: number; of: number }> = {};
  for (const [day, ids] of [...byDay].sort((a, b) => a[0] - b[0])) {
    const retention: Record<number, number | null> = {};
    for (const k of RETENTION_DAYS) {
      // A day is counted once it is over: today's share would only grow.
      if (day + k >= today) {
        retention[k] = null;
        continue;
      }
      const active = activeOn.get(day + k);
      const back = ids.filter((id) => active?.has(id)).length;
      retention[k] = back / ids.length;
      const total = (totals[k] ??= { back: 0, of: 0 });
      total.back += back;
      total.of += ids.length;
    }
    cohorts.push({ day, players: ids.length, retention });
  }
  const overall: Record<number, number | null> = {};
  for (const k of RETENTION_DAYS) overall[k] = totals[k] ? totals[k].back / totals[k].of : null;

  // The first moment of each milestone, per player. "castle>=N" is the first castle level N or above.
  const first = new Map<number, Map<string, number>>();
  const mark = (playerId: number, key: string, at: number): void => {
    let map = first.get(playerId);
    if (!map) first.set(playerId, (map = new Map()));
    const was = map.get(key);
    if (was === undefined || at < was) map.set(key, at);
  };
  for (const m of rows.milestones) {
    const castle = /^castle:(\d+)$/.exec(m.key);
    if (castle) {
      for (let level = 2; level <= Number(castle[1]); level++) mark(m.playerId, `castle>=${level}`, m.at);
    } else {
      mark(m.playerId, m.key, m.at);
    }
  }
  const funnel = FUNNEL.map((step) => {
    const times: number[] = [];
    for (const p of counted) {
      const at = first.get(p.id)?.get(step.key);
      if (at !== undefined) times.push(Math.max(0, at - p.createdAt));
    }
    return {
      key: step.key,
      label: step.label,
      players: times.length,
      share: counted.length > 0 ? times.length / counted.length : 0,
      medianMs: median(times),
    };
  });

  const tagOf = new Map(rows.sources.map((r) => [r.playerId, r.source]));
  const invited = new Set(rows.invited);
  const groups = new Map<string, number[]>();
  for (const p of counted) {
    const source = tagOf.get(p.id) ?? (invited.has(p.id) ? SOURCE_INVITE : SOURCE_NONE);
    const list = groups.get(source) ?? [];
    list.push(p.id);
    groups.set(source, list);
  }
  /** Of the players whose day `k` has ended, the share active on it. */
  const back = (ids: number[], k: number): number | null => {
    const due = ids.filter((id) => dayOf(arrival.get(id)!) + k < today);
    if (due.length === 0) return null;
    return due.filter((id) => activeOn.get(dayOf(arrival.get(id)!) + k)?.has(id)).length / due.length;
  };
  const sources: SourceRow[] = [...groups]
    .map(([source, ids]) => ({
      source,
      players: ids.length,
      castle3: ids.filter((id) => first.get(id)?.has('castle>=3')).length,
      d1: back(ids, 1),
      d7: back(ids, 7),
    }))
    .sort((a, b) => b.players - a.players || a.source.localeCompare(b.source));

  return { players: counted.length, daily, cohorts, overall, funnel, sources };
}

const pct = (share: number | null): string => (share === null ? '—' : `${Math.round(share * 100)} %`);

function dateOf(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function span(ms: number | null): string {
  if (ms === null) return '—';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} мин`;
  if (min < 48 * 60) return `${Math.round(min / 6) / 10} ч`.replace('.', ',');
  return `${Math.round(min / 144) / 10} дн`.replace('.', ',');
}

/** The report as the admin tool prints it. */
export function formatReport(report: AnalyticsReport): string[] {
  const lines: string[] = [];
  lines.push(`Игроков в выборке: ${report.players}`);
  lines.push('');
  lines.push('По дням (UTC): дата · заходили · новых');
  for (const d of report.daily) lines.push(`  ${dateOf(d.day)}  ${String(d.active).padStart(6)}  ${String(d.newcomers).padStart(6)}`);
  lines.push('');
  lines.push(`Удержание: доля пришедших в этот день, кто заходил на день ${RETENTION_DAYS.join(', ')}`);
  lines.push(`  день прихода  игроков ${RETENTION_DAYS.map((k) => `д${k}`.padStart(6)).join('')}`);
  for (const c of report.cohorts) {
    lines.push(`  ${dateOf(c.day)}  ${String(c.players).padStart(8)} ${RETENTION_DAYS.map((k) => pct(c.retention[k] ?? null).padStart(6)).join('')}`);
  }
  lines.push(`  ${'все'.padEnd(10)}  ${String(report.players).padStart(8)} ${RETENTION_DAYS.map((k) => pct(report.overall[k] ?? null).padStart(6)).join('')}`);
  lines.push('');
  lines.push('Первые шаги: сколько дошло · за сколько от прихода (медиана)');
  for (const step of report.funnel) {
    lines.push(`  ${step.label.padEnd(24)} ${String(step.players).padStart(6)}  ${pct(step.share).padStart(5)}  ${span(step.medianMs)}`);
  }
  lines.push('');
  lines.push('Откуда пришли (метка src_… в ссылке): игроков · дошли до замка 3 · вернулись на день 1 и 7');
  lines.push(`  ${'источник'.padEnd(20)} ${'игроков'.padStart(8)} ${'замок 3'.padStart(8)} ${'д1'.padStart(6)} ${'д7'.padStart(6)}`);
  for (const row of report.sources) {
    lines.push(`  ${row.source.padEnd(20)} ${String(row.players).padStart(8)} ${String(row.castle3).padStart(8)} ${pct(row.d1).padStart(6)} ${pct(row.d7).padStart(6)}`);
  }
  if (report.sources.length === 0) lines.push('  пока никого');
  return lines;
}
