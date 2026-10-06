import type { DatabaseSync } from 'node:sqlite';
import { DAY_MS } from '../analytics.ts';

/**
 * What the owner's panel reads besides the launch analytics (stats.ts): time in the game, money,
 * crystals, castles and the journal of actions. Everything is counted from tables the game keeps
 * anyway; the only new thing written is play time, beside the days of activity.
 */

export const STATS_SCHEMA = `
  -- The owner's panel (stats.ts): how many sittings and seconds a player spent in the game on a day.
  ALTER TABLE activity ADD COLUMN sessions INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE activity ADD COLUMN seconds INTEGER NOT NULL DEFAULT 0;
`;

export interface PlaytimeRow {
  playerId: number;
  day: number;
  sessions: number;
  seconds: number;
}

export interface PaymentRow {
  /** The account the crystals went to (Telegram's id of the payer for a payment with no order). */
  playerId: number;
  stars: number;
  paidAt: number;
  refunded: boolean;
}

export interface StatsRows {
  /** Play time on each day since the asked one. */
  playtime: PlaytimeRow[];
  /** Every payment ever: there are few, and the lifetime value needs all of them. */
  payments: PaymentRow[];
  /** Orders of crystals made since the asked day: a bill asked for, paid or not. */
  orders: { playerId: number; stars: number; createdAt: number; paid: boolean }[];
  /** Crystals that came and went since the asked day, by reason. */
  crystals: { reason: string; gained: number; spent: number; players: number }[];
  /** Every castle: its level and when its owner was last here. */
  castles: { playerId: number; name: string; level: number; lastSeenAt: number; createdAt: number }[];
  /** Answered requests since the asked day, by what was asked (the journal of actions keeps 30 days). */
  actions: { action: string; count: number; players: number }[];
}

export interface StatsStore {
  /** Adds sittings and seconds to the days they were spent on. A day the player was not active on is made. */
  addPlaytime(rows: readonly PlaytimeRow[]): void;
  rows(sinceDay: number): StatsRows;
}

type Row = Record<string, unknown>;

export function createStatsStore(db: DatabaseSync): StatsStore {
  const upsertPlaytime = db.prepare(`
    INSERT INTO activity (player_id, day, sessions, seconds) SELECT id, ?, ?, ? FROM players WHERE id = ?
    ON CONFLICT (player_id, day) DO UPDATE SET sessions = sessions + excluded.sessions, seconds = seconds + excluded.seconds
  `);
  const selectPlaytime = db.prepare('SELECT player_id, day, sessions, seconds FROM activity WHERE day >= ?');
  const selectPayments = db.prepare(`
    SELECT COALESCE(o.player_id, p.payer_id) AS player_id, p.stars, p.paid_at, p.refunded_at, p.credited
    FROM star_payments p LEFT JOIN star_orders o ON o.id = p.order_id
  `);
  const selectOrders = db.prepare('SELECT player_id, stars, created_at, paid_at FROM star_orders WHERE created_at >= ?');
  const selectCrystals = db.prepare(`
    SELECT reason,
      SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS gained,
      SUM(CASE WHEN delta < 0 THEN -delta ELSE 0 END) AS spent,
      COUNT(DISTINCT player_id) AS players
    FROM crystal_ledger WHERE at >= ? GROUP BY reason
  `);
  const selectCastles = db.prepare('SELECT p.id, p.name, p.created_at, p.last_seen_at, c.castle_level FROM players p JOIN cities c ON c.player_id = p.id');
  const selectActions = db.prepare(
    'SELECT action, COUNT(*) AS n, COUNT(DISTINCT player_id) AS players FROM action_log WHERE at >= ? AND status < 300 GROUP BY action',
  );

  return {
    addPlaytime(rows) {
      if (rows.length === 0) return;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const r of rows) upsertPlaytime.run(r.day, r.sessions, r.seconds, r.playerId);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    rows(sinceDay) {
      const since = sinceDay * DAY_MS;
      return {
        playtime: (selectPlaytime.all(sinceDay) as Row[]).map((r) => ({
          playerId: Number(r.player_id),
          day: Number(r.day),
          sessions: Number(r.sessions),
          seconds: Number(r.seconds),
        })),
        // A payment the server could not credit was given back by hand: it is no money.
        payments: (selectPayments.all() as Row[])
          .filter((r) => Number(r.credited) > 0 || r.refunded_at !== null)
          .map((r) => ({ playerId: Number(r.player_id), stars: Number(r.stars), paidAt: Number(r.paid_at), refunded: r.refunded_at !== null })),
        orders: (selectOrders.all(since) as Row[]).map((r) => ({
          playerId: Number(r.player_id),
          stars: Number(r.stars),
          createdAt: Number(r.created_at),
          paid: r.paid_at !== null,
        })),
        crystals: (selectCrystals.all(since) as Row[]).map((r) => ({
          reason: String(r.reason),
          gained: Number(r.gained),
          spent: Number(r.spent),
          players: Number(r.players),
        })),
        castles: (selectCastles.all() as Row[]).map((r) => ({
          playerId: Number(r.id),
          name: String(r.name),
          level: Number(r.castle_level),
          lastSeenAt: Number(r.last_seen_at),
          createdAt: Number(r.created_at),
        })),
        actions: (selectActions.all(since) as Row[]).map((r) => ({ action: String(r.action), count: Number(r.n), players: Number(r.players) })),
      };
    },
  };
}
