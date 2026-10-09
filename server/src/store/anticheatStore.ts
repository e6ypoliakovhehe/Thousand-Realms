import type { DatabaseSync } from 'node:sqlite';

/**
 * The part of the storage that watches for cheating (Р-101): the journal of what players do, the
 * ways one player can make another stronger, and the pairs the search found. The server only
 * writes things down and points at them; any punishment is the owner's own hand.
 */

/** One action of a player: a request that changes something, or a login. */
export interface ActionRow {
  playerId: number;
  at: number;
  /** The address of the request without `/api/`: `march/attack`, `auth/guest`. */
  action: string;
  /** The HTTP status of the answer. */
  status: number;
  /** Why it was refused, when it was: the error code of the answer. */
  reason: string | null;
  /** The fingerprint of the network the request came from; never the address itself. */
  net: string | null;
}

/**
 * How one player made another stronger.
 * `battle`: an attack on a castle that came to a fight; `from` is the defender, `to` the attacker.
 * `help`: alliance help on an order; `from` helped `to`.
 * `reinforce`: an army sent to stand in an ally's castle; `from` sent it to `to`.
 * `points`: alliance points the leader gave from the treasury (Р-143); `from` is the leader, `to` got them.
 * `ship`: resources sent from the market (Р-150); `from` sent them to `to`, `amount` at the market's prices.
 * `earn`: alliance points a member brought to the treasury (Р-153); `from` earned them, `to` is the leader who holds the treasury.
 */
export type TransferKind = 'battle' | 'help' | 'reinforce' | 'points' | 'ship' | 'earn';

export interface TransferRow {
  at: number;
  kind: TransferKind;
  fromId: number;
  toId: number;
  /** Resources carried away (battle, ship), soldiers sent (reinforce), 1 (help), points given or earned (points, earn). */
  amount: number;
  /** Battle only: the defender's soldiers lost, the attacker's soldiers lost, the attacker's army. */
  fromLost?: number;
  toLost?: number;
  army?: number;
}

/** Transfers of one kind from one player to another, summed by the storage: the search needs no single rows of them. */
export interface TransferSum {
  kind: Exclude<TransferKind, 'battle'>;
  fromId: number;
  toId: number;
  /** How many transfers. */
  count: number;
  /** Their amounts together. */
  amount: number;
}

export type SuspectStatus = 'new' | 'told' | 'ok';

/** A pair the search found: `giverId` seems to feed `receiverId`. */
export interface SuspectRow {
  giverId: number;
  receiverId: number;
  score: number;
  reasons: string[];
  firstAt: number;
  lastAt: number;
  status: SuspectStatus;
  /** The score when the owner said "checked": the pair comes back only well above it. */
  okScore: number | null;
}

export interface AnticheatStore {
  logAction(row: ActionRow): void;
  logTransfer(row: TransferRow): void;
  /** The player's journal from `since`, newest first. */
  actionsOf(playerId: number, since: number, limit: number): ActionRow[];
  /** Transfers to or from the player from `since`, newest first. */
  transfersOf(playerId: number, since: number, limit: number): TransferRow[];
  transfersSince(since: number): TransferRow[];
  /** Battles from `since`, oldest first: the search reads each one, the loot and the losses matter. */
  battlesSince(since: number): TransferRow[];
  /** Every other transfer from `since`, summed per kind and pair (С-7): thousands of help taps make one row. */
  transferSums(since: number): TransferSum[];
  /** Every (player, network) seen from `since`: one row per pair in `player_nets`, kept beside the journal. */
  netsSince(since: number): { playerId: number; net: string }[];
  /** Who invited whom, and whether the inviter took a reward for him. */
  referrals(): { inviteeId: number; inviterId: number; rewarded: boolean }[];
  suspect(giverId: number, receiverId: number): SuspectRow | null;
  /** Pairs seen from `since`, the highest score first. */
  suspects(since: number): SuspectRow[];
  saveSuspect(row: SuspectRow): void;
  /** Drops what is older than the journal keeps; returns how many rows went. */
  prune(now: number): number;
}

/** The journal keeps 30 days and never more than this many rows: the oldest go first. */
export const ACTIONS_KEPT_MS = 30 * 24 * 3600_000;
export const ACTIONS_MAX_ROWS = 2_000_000;
/** Transfers are rarer and a slow feeder needs a longer look. */
export const TRANSFERS_KEPT_MS = 90 * 24 * 3600_000;
/** A pair the search no longer finds is forgotten after this, unless the owner marked it. */
export const SUSPECTS_KEPT_MS = 180 * 24 * 3600_000;

/** The tables of the journal (Р-101): the copy of the database for Telegram goes without them (С-5). */
export const JOURNAL_TABLES = ['action_log', 'transfers', 'player_nets'] as const;

/** The schema: one migration, see MIGRATIONS in migrations.ts; `player_nets` came with a later one. */
export const ANTICHEAT_SCHEMA = `
  -- What players do (Р-101): requests that change something, and logins. Kept 30 days.
  CREATE TABLE action_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL,
    at INTEGER NOT NULL,
    action TEXT NOT NULL,
    status INTEGER NOT NULL,
    reason TEXT,
    net TEXT
  );
  CREATE INDEX action_log_player ON action_log (player_id, at);
  CREATE INDEX action_log_net ON action_log (at, net, player_id);
  -- How one player made another stronger: battles at castles, alliance help, reinforcements. Kept 90 days.
  CREATE TABLE transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    from_id INTEGER NOT NULL,
    to_id INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    from_lost INTEGER,
    to_lost INTEGER,
    army INTEGER
  );
  CREATE INDEX transfers_at ON transfers (at);
  CREATE INDEX transfers_from ON transfers (from_id, at);
  CREATE INDEX transfers_to ON transfers (to_id, at);
  -- Pairs the search found: the giver seems to feed the receiver. Only the owner acts on them.
  CREATE TABLE suspects (
    giver_id INTEGER NOT NULL,
    receiver_id INTEGER NOT NULL,
    score INTEGER NOT NULL,
    reasons TEXT NOT NULL,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    ok_score INTEGER,
    PRIMARY KEY (giver_id, receiver_id)
  );
  CREATE INDEX suspects_last ON suspects (last_at);
`;

/** What a deleted account leaves behind here: nothing. */
export const ERASE_ANTICHEAT = [
  'DELETE FROM action_log WHERE player_id = ?',
  'DELETE FROM player_nets WHERE player_id = ?',
  'DELETE FROM transfers WHERE from_id = ?',
  'DELETE FROM transfers WHERE to_id = ?',
  'DELETE FROM suspects WHERE giver_id = ?',
  'DELETE FROM suspects WHERE receiver_id = ?',
];

type Row = Record<string, unknown>;

const optional = (value: unknown): number | undefined => (value === null || value === undefined ? undefined : Number(value));

function toAction(row: Row): ActionRow {
  return {
    playerId: Number(row.player_id),
    at: Number(row.at),
    action: String(row.action),
    status: Number(row.status),
    reason: row.reason === null ? null : String(row.reason),
    net: row.net === null ? null : String(row.net),
  };
}

function toTransfer(row: Row): TransferRow {
  const transfer: TransferRow = {
    at: Number(row.at),
    kind: String(row.kind) as TransferKind,
    fromId: Number(row.from_id),
    toId: Number(row.to_id),
    amount: Number(row.amount),
  };
  const fromLost = optional(row.from_lost);
  const toLost = optional(row.to_lost);
  const army = optional(row.army);
  if (fromLost !== undefined) transfer.fromLost = fromLost;
  if (toLost !== undefined) transfer.toLost = toLost;
  if (army !== undefined) transfer.army = army;
  return transfer;
}

function toSuspect(row: Row): SuspectRow {
  let reasons: string[] = [];
  try {
    const parsed: unknown = JSON.parse(String(row.reasons));
    if (Array.isArray(parsed)) reasons = parsed.map(String);
  } catch {
    // A broken line still shows the pair.
  }
  return {
    giverId: Number(row.giver_id),
    receiverId: Number(row.receiver_id),
    score: Number(row.score),
    reasons,
    firstAt: Number(row.first_at),
    lastAt: Number(row.last_at),
    status: String(row.status) as SuspectStatus,
    okScore: row.ok_score === null ? null : Number(row.ok_score),
  };
}

export function createAnticheatStore(db: DatabaseSync): AnticheatStore {
  const insertAction = db.prepare('INSERT INTO action_log (player_id, at, action, status, reason, net) VALUES (?, ?, ?, ?, ?, ?)');
  const insertTransfer = db.prepare(
    'INSERT INTO transfers (at, kind, from_id, to_id, amount, from_lost, to_lost, army) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const selectActions = db.prepare(
    'SELECT player_id, at, action, status, reason, net FROM action_log WHERE player_id = ? AND at >= ? ORDER BY at DESC, id DESC LIMIT ?',
  );
  const TRANSFER_COLUMNS = 'at, kind, from_id, to_id, amount, from_lost, to_lost, army';
  const selectTransfersOf = db.prepare(
    `SELECT ${TRANSFER_COLUMNS} FROM transfers WHERE (from_id = ? OR to_id = ?) AND at >= ? ORDER BY at DESC, id DESC LIMIT ?`,
  );
  const selectTransfersSince = db.prepare(`SELECT ${TRANSFER_COLUMNS} FROM transfers WHERE at >= ? ORDER BY at, id`);
  const selectBattlesSince = db.prepare(`SELECT ${TRANSFER_COLUMNS} FROM transfers WHERE at >= ? AND kind = 'battle' ORDER BY at, id`);
  const selectTransferSums = db.prepare(
    `SELECT kind, from_id, to_id, COUNT(*) AS n, SUM(amount) AS amount FROM transfers
     WHERE at >= ? AND kind != 'battle' GROUP BY kind, from_id, to_id ORDER BY kind, from_id, to_id`,
  );
  const upsertNet = db.prepare(
    `INSERT INTO player_nets (player_id, net, first_at, last_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (player_id, net) DO UPDATE SET first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at)`,
  );
  const selectNets = db.prepare('SELECT player_id, net FROM player_nets WHERE last_at >= ? ORDER BY player_id, net');
  const deleteOldNets = db.prepare('DELETE FROM player_nets WHERE last_at < ?');
  const selectReferrals = db.prepare('SELECT invitee_id, inviter_id, rewarded_at FROM referrals');
  const SUSPECT_COLUMNS = 'giver_id, receiver_id, score, reasons, first_at, last_at, status, ok_score';
  const selectSuspect = db.prepare(`SELECT ${SUSPECT_COLUMNS} FROM suspects WHERE giver_id = ? AND receiver_id = ?`);
  const selectSuspects = db.prepare(`SELECT ${SUSPECT_COLUMNS} FROM suspects WHERE last_at >= ? ORDER BY score DESC, last_at DESC`);
  const upsertSuspect = db.prepare(
    `INSERT INTO suspects (${SUSPECT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (giver_id, receiver_id) DO UPDATE SET score = excluded.score, reasons = excluded.reasons,
       first_at = excluded.first_at, last_at = excluded.last_at, status = excluded.status, ok_score = excluded.ok_score`,
  );
  const deleteOldActions = db.prepare('DELETE FROM action_log WHERE at < ?');
  const countActions = db.prepare('SELECT COUNT(*) AS n FROM action_log');
  // The rows past the limit are the oldest by id: ids grow with time.
  const deleteExtraActions = db.prepare('DELETE FROM action_log WHERE id <= (SELECT id FROM action_log ORDER BY id LIMIT 1 OFFSET ?)');
  const deleteOldTransfers = db.prepare('DELETE FROM transfers WHERE at < ?');
  const deleteOldSuspects = db.prepare("DELETE FROM suspects WHERE last_at < ? AND status != 'ok'");

  return {
    logAction(row) {
      insertAction.run(row.playerId, row.at, row.action.slice(0, 64), row.status, row.reason?.slice(0, 64) ?? null, row.net);
      if (row.net !== null) upsertNet.run(row.playerId, row.net, row.at, row.at);
    },

    logTransfer(row) {
      insertTransfer.run(row.at, row.kind, row.fromId, row.toId, Math.round(row.amount), row.fromLost ?? null, row.toLost ?? null, row.army ?? null);
    },

    actionsOf(playerId, since, limit) {
      return (selectActions.all(playerId, since, limit) as Row[]).map(toAction);
    },

    transfersOf(playerId, since, limit) {
      return (selectTransfersOf.all(playerId, playerId, since, limit) as Row[]).map(toTransfer);
    },

    transfersSince(since) {
      return (selectTransfersSince.all(since) as Row[]).map(toTransfer);
    },

    battlesSince(since) {
      return (selectBattlesSince.all(since) as Row[]).map(toTransfer);
    },

    transferSums(since) {
      return (selectTransferSums.all(since) as Row[]).map((row) => ({
        kind: String(row.kind) as TransferSum['kind'],
        fromId: Number(row.from_id),
        toId: Number(row.to_id),
        count: Number(row.n),
        amount: Number(row.amount),
      }));
    },

    netsSince(since) {
      return (selectNets.all(since) as Row[]).map((row) => ({ playerId: Number(row.player_id), net: String(row.net) }));
    },

    referrals() {
      return (selectReferrals.all() as Row[]).map((row) => ({
        inviteeId: Number(row.invitee_id),
        inviterId: Number(row.inviter_id),
        rewarded: row.rewarded_at !== null,
      }));
    },

    suspect(giverId, receiverId) {
      const row = selectSuspect.get(giverId, receiverId) as Row | undefined;
      return row ? toSuspect(row) : null;
    },

    suspects(since) {
      return (selectSuspects.all(since) as Row[]).map(toSuspect);
    },

    saveSuspect(row) {
      upsertSuspect.run(row.giverId, row.receiverId, row.score, JSON.stringify(row.reasons), row.firstAt, row.lastAt, row.status, row.okScore);
    },

    prune(now) {
      let gone = Number(deleteOldActions.run(now - ACTIONS_KEPT_MS).changes);
      const extra = Number((countActions.get() as Row).n) - ACTIONS_MAX_ROWS;
      if (extra > 0) gone += Number(deleteExtraActions.run(extra - 1).changes);
      gone += Number(deleteOldNets.run(now - ACTIONS_KEPT_MS).changes);
      gone += Number(deleteOldTransfers.run(now - TRANSFERS_KEPT_MS).changes);
      gone += Number(deleteOldSuspects.run(now - SUSPECTS_KEPT_MS).changes);
      return gone;
    },
  };
}
