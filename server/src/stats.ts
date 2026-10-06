import { DAY_MS, FIRST_PAYMENT, RETENTION_DAYS, buildReport, dayOf } from './analytics.ts';
import type { AnalyticsReport, AnalyticsRows, Cohort, FunnelStep, SourceRow } from './analytics.ts';
import type { StatsRows } from './store/statsStore.ts';

/**
 * The owner's panel (Р-116): how players behave, whether they come back and whether they pay.
 * Built from the launch analytics (analytics.ts) and the tables the game keeps anyway; nothing
 * leaves the server. Everything here is for the owner only and is in Russian.
 */

/** A request after a pause longer than this starts a new sitting (the live channel pings every 25 s). */
export const SITTING_GAP_MS = 5 * 60_000;
/** What the developer gets for one Star, US dollars: Telegram's rate for withdrawing, for orientation only. */
export const STAR_USD = 0.013;
/** A player not seen this many days has left the game, as the panel counts. */
export const GONE_DAYS = 7;
/** The periods the panel offers, days. */
export const PANEL_DAYS: readonly number[] = [7, 30, 90];
/** The days after arrival the lifetime value is shown for. */
export const LTV_DAYS = [1, 7, 30, 90] as const;
/** How many of the biggest payers the panel names. */
const TOP_PAYERS = 10;

export interface DashboardSummary {
  /** Players with a castle, all time. */
  players: number;
  /** Came in the period. */
  newcomers: number;
  /** Active today so far, and yesterday. */
  dauToday: number;
  dauYesterday: number;
  /** Active in the last 7 and 30 days, today included. */
  wau: number;
  mau: number;
  /** Average active players of the last 7 whole days against MAU: how often a player comes. */
  stickiness: number | null;
  /** Of an active player's day in the period: minutes in the game and sittings. Null before play time was counted. */
  minutesPerActive: number | null;
  sittingsPerActive: number | null;
  /** Stars paid in the period, refunded ones not counted. */
  revenue: number;
  /** Stars of the period's payments that were given back. */
  refunded: number;
  /** Players who paid in the period, and of them those who paid for the first time. */
  payers: number;
  newPayers: number;
  /** Payers of the period against the players active in it. */
  payerShare: number | null;
  /** Revenue per active player-day and per payer. */
  arpdau: number | null;
  arppu: number | null;
  lifetimeRevenue: number;
  lifetimePayers: number;
  /** Payers ever against players ever. */
  lifetimeConversion: number | null;
}

export interface DashboardDay {
  day: number;
  active: number;
  newcomers: number;
  /** Average minutes of an active player that day; null when no play time was written for it. */
  minutes: number | null;
  stars: number;
  payers: number;
}

export interface Dashboard {
  generatedAt: number;
  days: number;
  starUsd: number;
  summary: DashboardSummary;
  daily: DashboardDay[];
  /** Cohorts of the period, by the day they came. */
  retention: { cohorts: Cohort[]; overall: Record<number, number | null> };
  /** Coming back on day k after arrival, players who ever paid against those who never did. */
  payerRetention: { payers: Record<number, number | null>; others: Record<number, number | null> };
  funnel: FunnelStep[];
  sources: (SourceRow & { payers: number; stars: number })[];
  /** Where players stop: castles by level, and how many of them have not been seen for GONE_DAYS. */
  churn: { level: number; players: number; gone: number }[];
  money: {
    /** Purchases of the period by the size of the pack. */
    packs: { stars: number; count: number }[];
    /** Bills asked for in the period, and how many were paid. */
    orders: { asked: number; paid: number };
    /** From arrival to the first payment, every payer ever. */
    firstPay: { medianMs: number | null; buckets: { label: string; players: number }[] };
    /** Payers ever, of them those who paid more than once, and purchases per payer. */
    repeat: { payers: number; repeaters: number; perPayer: number | null };
    /** Stars per player paid within k days of arrival, of players who came at least k days ago. */
    ltv: { days: number; stars: number | null; players: number }[];
    /** Crystals that came and went in the period, by reason. */
    crystals: StatsRows['crystals'];
    top: { playerId: number; name: string; stars: number; purchases: number; level: number | null; lastSeenAt: number | null }[];
  };
  /** What players did in the period, the most frequent first (the journal keeps 30 days). */
  actions: StatsRows['actions'];
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const share = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);

/**
 * @param days the period the panel looks at: the last `days` days, today included
 */
export function buildDashboard(rows: AnalyticsRows, stats: StatsRows, now: number, days: number): Dashboard {
  const today = dayOf(now);
  const from = today - days + 1;
  const arrival = new Map(rows.players.map((p) => [p.id, p.createdAt]));

  const activeOn = new Map<number, Set<number>>();
  for (const a of rows.activity) {
    let set = activeOn.get(a.day);
    if (!set) activeOn.set(a.day, (set = new Set()));
    set.add(a.playerId);
  }
  const activeBetween = (first: number, last: number): Set<number> => {
    const all = new Set<number>();
    for (let d = first; d <= last; d++) for (const id of activeOn.get(d) ?? []) all.add(id);
    return all;
  };

  const paid = stats.payments.filter((p) => !p.refunded);
  const firstPaidAt = new Map<number, number>();
  const lifetime = new Map<number, { stars: number; purchases: number }>();
  for (const p of paid) {
    const was = firstPaidAt.get(p.playerId);
    if (was === undefined || p.paidAt < was) firstPaidAt.set(p.playerId, p.paidAt);
    const sum = lifetime.get(p.playerId) ?? { stars: 0, purchases: 0 };
    sum.stars += p.stars;
    sum.purchases++;
    lifetime.set(p.playerId, sum);
  }
  const inPeriod = (at: number): boolean => dayOf(at) >= from && dayOf(at) <= today;
  const periodPaid = paid.filter((p) => inPeriod(p.paidAt));

  // The report of the launch analytics, with the first payment as one more step of the funnel.
  const withPay: AnalyticsRows = {
    ...rows,
    milestones: [...rows.milestones, ...[...firstPaidAt].map(([playerId, at]) => ({ playerId, key: FIRST_PAYMENT, at }))],
  };
  const report: AnalyticsReport = buildReport(withPay, now, from, days);

  const play = new Map<number, { sessions: number; seconds: number }>();
  for (const r of stats.playtime) {
    const sum = play.get(r.day) ?? { sessions: 0, seconds: 0 };
    sum.sessions += r.sessions;
    sum.seconds += r.seconds;
    play.set(r.day, sum);
  }

  const daily: DashboardDay[] = report.daily.map((d) => {
    const time = play.get(d.day);
    const ofDay = paid.filter((p) => dayOf(p.paidAt) === d.day);
    return {
      day: d.day,
      active: d.active,
      newcomers: d.newcomers,
      minutes: time && time.sessions > 0 && d.active > 0 ? time.seconds / 60 / d.active : null,
      stars: ofDay.reduce((sum, p) => sum + p.stars, 0),
      payers: new Set(ofDay.map((p) => p.playerId)).size,
    };
  });

  const activePeriod = activeBetween(from, today);
  const playerDays = daily.reduce((sum, d) => sum + d.active, 0);
  let timedDays = 0;
  let seconds = 0;
  let sittings = 0;
  for (const d of daily) {
    const time = play.get(d.day);
    if (!time || time.sessions === 0) continue;
    timedDays += d.active;
    seconds += time.seconds;
    sittings += time.sessions;
  }
  const revenue = periodPaid.reduce((sum, p) => sum + p.stars, 0);
  const payers = new Set(periodPaid.map((p) => p.playerId));
  const lastWeek = [1, 2, 3, 4, 5, 6, 7].map((k) => activeOn.get(today - k)?.size ?? 0);
  const mau = activeBetween(today - 29, today).size;
  const lifetimeRevenue = paid.reduce((sum, p) => sum + p.stars, 0);
  const summary: DashboardSummary = {
    players: rows.players.length,
    newcomers: rows.players.filter((p) => dayOf(p.createdAt) >= from).length,
    dauToday: activeOn.get(today)?.size ?? 0,
    dauYesterday: activeOn.get(today - 1)?.size ?? 0,
    wau: activeBetween(today - 6, today).size,
    mau,
    stickiness: share(lastWeek.reduce((a, b) => a + b, 0) / 7, mau),
    minutesPerActive: timedDays > 0 ? seconds / 60 / timedDays : null,
    sittingsPerActive: timedDays > 0 ? sittings / timedDays : null,
    revenue,
    refunded: stats.payments.filter((p) => p.refunded && inPeriod(p.paidAt)).reduce((sum, p) => sum + p.stars, 0),
    payers: payers.size,
    newPayers: [...payers].filter((id) => inPeriod(firstPaidAt.get(id)!)).length,
    payerShare: share(payers.size, activePeriod.size),
    arpdau: share(revenue, playerDays),
    arppu: share(revenue, payers.size),
    lifetimeRevenue,
    lifetimePayers: firstPaidAt.size,
    lifetimeConversion: share(firstPaidAt.size, rows.players.length),
  };

  // Coming back on day k: players who paid, against those who never did, over every cohort old enough.
  const backOn = (ids: number[], k: number): number | null => {
    const due = ids.filter((id) => dayOf(arrival.get(id)!) + k < today);
    if (due.length === 0) return null;
    return due.filter((id) => activeOn.get(dayOf(arrival.get(id)!) + k)?.has(id)).length / due.length;
  };
  const payerIds = rows.players.filter((p) => firstPaidAt.has(p.id)).map((p) => p.id);
  const otherIds = rows.players.filter((p) => !firstPaidAt.has(p.id)).map((p) => p.id);
  const payerRetention = { payers: {} as Record<number, number | null>, others: {} as Record<number, number | null> };
  for (const k of RETENTION_DAYS) {
    payerRetention.payers[k] = backOn(payerIds, k);
    payerRetention.others[k] = backOn(otherIds, k);
  }

  // Money by source: the report groups players by where they came from; the groups are found again here.
  const tagOf = new Map(rows.sources.map((r) => [r.playerId, r.source]));
  const invited = new Set(rows.invited);
  const bySource = new Map<string, { payers: number; stars: number }>();
  for (const p of rows.players) {
    if (dayOf(p.createdAt) < from) continue;
    const money = lifetime.get(p.id);
    if (!money) continue;
    const source = tagOf.get(p.id) ?? (invited.has(p.id) ? 'приглашение' : 'без метки');
    const sum = bySource.get(source) ?? { payers: 0, stars: 0 };
    sum.payers++;
    sum.stars += money.stars;
    bySource.set(source, sum);
  }
  const sources = report.sources.map((row) => ({ ...row, payers: bySource.get(row.source)?.payers ?? 0, stars: bySource.get(row.source)?.stars ?? 0 }));

  const levels = new Map<number, { players: number; gone: number }>();
  const castleOf = new Map<number, StatsRows['castles'][number]>();
  for (const c of stats.castles) {
    castleOf.set(c.playerId, c);
    const row = levels.get(c.level) ?? { players: 0, gone: 0 };
    row.players++;
    if (now - c.lastSeenAt >= GONE_DAYS * DAY_MS) row.gone++;
    levels.set(c.level, row);
  }
  const churn = [...levels].map(([level, row]) => ({ level, ...row })).sort((a, b) => a.level - b.level);

  const packs = new Map<number, number>();
  for (const p of periodPaid) packs.set(p.stars, (packs.get(p.stars) ?? 0) + 1);

  const waits: number[] = [];
  for (const [id, at] of firstPaidAt) {
    const came = arrival.get(id);
    if (came !== undefined) waits.push(Math.max(0, at - came));
  }
  const BUCKETS: { label: string; maxDays: number }[] = [
    { label: 'в первые сутки', maxDays: 1 },
    { label: 'на 2–3 сутки', maxDays: 3 },
    { label: 'на 4–7 сутки', maxDays: 7 },
    { label: 'на 8–30 сутки', maxDays: 30 },
    { label: 'позже месяца', maxDays: Infinity },
  ];
  const counts = BUCKETS.map(() => 0);
  for (const ms of waits) counts[BUCKETS.findIndex((b) => ms < b.maxDays * DAY_MS)]!++;
  const buckets = BUCKETS.map((b, i) => ({ label: b.label, players: counts[i]! }));

  const purchases = [...lifetime.values()];
  const ltv = LTV_DAYS.map((k) => {
    const old = rows.players.filter((p) => dayOf(p.createdAt) + k <= today);
    if (old.length === 0) return { days: k, stars: null, players: 0 };
    let stars = 0;
    for (const p of paid) {
      const came = arrival.get(p.playerId);
      if (came !== undefined && dayOf(came) + k <= today && p.paidAt - came < k * DAY_MS) stars += p.stars;
    }
    return { days: k, stars: stars / old.length, players: old.length };
  });

  const top = [...lifetime]
    .sort((a, b) => b[1].stars - a[1].stars || a[0] - b[0])
    .slice(0, TOP_PAYERS)
    .map(([playerId, sum]) => {
      const castle = castleOf.get(playerId);
      return { playerId, name: castle?.name ?? '—', stars: sum.stars, purchases: sum.purchases, level: castle?.level ?? null, lastSeenAt: castle?.lastSeenAt ?? null };
    });

  const periodOrders = stats.orders.filter((o) => inPeriod(o.createdAt));

  return {
    generatedAt: now,
    days,
    starUsd: STAR_USD,
    summary,
    daily,
    retention: { cohorts: report.cohorts, overall: report.overall },
    payerRetention,
    funnel: report.funnel,
    sources,
    churn,
    money: {
      packs: [...packs].map(([stars, count]) => ({ stars, count })).sort((a, b) => a.stars - b.stars),
      orders: { asked: periodOrders.length, paid: periodOrders.filter((o) => o.paid).length },
      firstPay: { medianMs: median(waits), buckets },
      repeat: { payers: purchases.length, repeaters: purchases.filter((p) => p.purchases > 1).length, perPayer: share(paid.length, purchases.length) },
      ltv,
      crystals: [...stats.crystals].sort((a, b) => b.spent + b.gained - (a.spent + a.gained)),
      top,
    },
    actions: [...stats.actions].sort((a, b) => b.count - a.count || a.action.localeCompare(b.action)),
  };
}

/** The address of the panel with its key: after #, so the key stays in the browser and out of every log. */
export function panelLink(base: string, key: string): string {
  return `${base.replace(/\/+$/, '')}/admin#key=${encodeURIComponent(key)}`;
}
