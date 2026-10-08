import type { DatabaseSync } from 'node:sqlite';
import type { AllianceRank, HelpKind } from '../../../shared/src/alliance.ts';

/**
 * The part of the storage that keeps alliances: who is in which, who has asked to join,
 * who has asked for help, and what was said in the chat. Lives in the same database and the
 * same transactions as the rest; the game never keeps any of it in memory.
 */

export interface AllianceRow {
  id: number;
  name: string;
  tag: string;
  open: boolean;
  notice: string;
  createdAt: number;
  /** Level of the alliance centre: 0 until it is first raised. */
  centerLevel: number;
  /** Trophies from bosses in the treasury, not yet spent on the centre. */
  trophies: number;
  /** Alliance points in the treasury, not yet given out by the leader (Р-143). */
  points: number;
}

export interface AllianceListRow extends AllianceRow {
  members: number;
  leaderName: string;
}

export interface Membership {
  allianceId: number;
  rank: AllianceRank;
  joinedAt: number;
}

export interface MemberRow {
  playerId: number;
  name: string;
  rank: AllianceRank;
  joinedAt: number;
  x: number;
  y: number;
  castleLevel: number;
}

export interface RequestRow {
  playerId: number;
  name: string;
  x: number;
  y: number;
  castleLevel: number;
  createdAt: number;
}

export interface HelpRow {
  id: number;
  allianceId: number;
  playerId: number;
  ownerName: string;
  kind: HelpKind;
  startedAt: number;
  finishAt: number;
  count: number;
  max: number;
  /** Id of the building or the research the order is about. */
  what: string;
  level: number;
}

/** The world chat keeps its messages beside the alliances' ones under this alliance id: no alliance has it. */
export const WORLD_CHAT = 0;

export interface MessageRow {
  id: number;
  playerId: number;
  name: string;
  text: string;
  at: number;
}

/**
 * A line of the journal of the alliance's points (Р-143): what came into the treasury and from whom
 * (`boss`, `fort`, `event`), or what the leader gave to whom (`gift`).
 */
export type PointsKind = 'boss' | 'fort' | 'event' | 'gift';

export interface PointsLogRow {
  at: number;
  kind: PointsKind;
  /** Who earned the points, or who got them. */
  name: string;
  amount: number;
}

/** Lines of the journal an alliance keeps. */
export const POINTS_LOG_KEPT = 30;

/** A banner of an alliance on the map (Р-087), with the tag the map writes under it. */
export interface FlagRow {
  id: number;
  allianceId: number;
  tag: string;
  x: number;
  y: number;
  placedBy: number;
  placedAt: number;
  readyAt: number;
}

export interface AllianceStore {
  create(input: { name: string; nameKey: string; tag: string; tagKey: string; open: boolean; now: number }): number;
  byId(id: number): AllianceRow | null;
  nameTaken(nameKey: string): boolean;
  tagTaken(tagKey: string): boolean;
  update(id: number, open: boolean, notice: string): void;
  /** Adds trophies from a killed boss to the treasury. */
  addTrophies(id: number, trophies: number): void;
  /** Adds alliance points to the treasury, or takes them out when negative, and writes the line of the journal. */
  addPoints(id: number, amount: number, line: PointsLogRow): void;
  /** The journal of the alliance's points, the newest first. */
  pointsLog(id: number): PointsLogRow[];
  /** Writes the centre's new level and what is left in the treasury after paying for it. */
  setCenter(id: number, level: number, trophies: number): void;
  /** The owner of the game renames an alliance. The keys must be free. */
  rename(id: number, name: string, nameKey: string, tag: string, tagKey: string): void;
  /** Ids of the alliances whose name has the name key or whose tag has the tag key. */
  byKey(nameKey: string, tagKey: string): number[];
  /** Removes the alliance and everything that hangs on it. Its members must be removed first. */
  remove(id: number): void;
  /** Alliances whose name key or tag key holds this key (all, if it is empty), the biggest first. */
  list(key: string, limit: number): AllianceListRow[];
  total(): number;

  membership(playerId: number): Membership | null;
  members(allianceId: number): MemberRow[];
  countMembers(allianceId: number): number;
  addMember(allianceId: number, playerId: number, rank: AllianceRank, now: number): void;
  removeMember(playerId: number): void;
  setRank(playerId: number, rank: AllianceRank): void;

  /** A player shown the door does not come back before `until`. */
  ban(allianceId: number, playerId: number, until: number): void;
  /** Until when the player is kept out of the alliance, or null. Bans that have run out are swept away. */
  bannedUntil(allianceId: number, playerId: number, now: number): number | null;

  addRequest(allianceId: number, playerId: number, now: number): void;
  hasRequest(allianceId: number, playerId: number): boolean;
  removeRequest(allianceId: number, playerId: number): void;
  /** A player who has found an alliance is waited for nowhere else. */
  removeRequestsOf(playerId: number): void;
  requestsOf(allianceId: number): RequestRow[];
  /** Ids of the alliances the player has asked to join. */
  appliedTo(playerId: number): number[];

  addHelp(help: Omit<HelpRow, 'id' | 'ownerName' | 'count'>): number;
  help(id: number): HelpRow | null;
  /** Requests for help of the alliance whose orders are still running at `now`; the ended ones are swept away. */
  helpsOf(allianceId: number, now: number): HelpRow[];
  /** Every stored request for help of the alliance, as it is: nothing is swept. For inspections. */
  storedHelps(allianceId: number): HelpRow[];
  bumpHelp(id: number, finishAt: number, count: number): void;
  removeHelp(id: number): void;
  removeHelpsOf(playerId: number): void;
  /** Removes the request for help with one order of the player, if there is one: the order is over. */
  removeHelpOfOrder(playerId: number, kind: string, startedAt: number): void;
  helpGiven(helpId: number, helperId: number): boolean;
  markHelpGiven(helpId: number, helperId: number): void;
  /** Of these requests, the ones this player has already helped with. */
  helpedBy(helperId: number, helpIds: number[]): Set<number>;

  /**
   * What waits for the player in his alliance: requests he can still help with, players asking to
   * join, and the id of the newest message in the chat (0 when the chat is empty).
   */
  news(allianceId: number, playerId: number, now: number): { toHelp: number; waiting: number; lastMessageId: number };

  /** Saves a message and drops the oldest ones beyond `keep`. Returns its id. */
  addMessage(allianceId: number, playerId: number, name: string, text: string, now: number, keep: number): number;
  /** Messages newer than `afterId`, oldest first, at most `limit` of the latest. */
  messagesOf(allianceId: number, afterId: number, limit: number): MessageRow[];
  /** When the player last wrote to the chat of this alliance, or null. */
  lastMessageAt(allianceId: number, playerId: number): number | null;

  addFlag(flag: Omit<FlagRow, 'id' | 'tag'>): number;
  flag(id: number): FlagRow | null;
  /** The banners of the alliance, the oldest first. */
  flagsOf(allianceId: number): FlagRow[];
  /** Banners standing inside the rectangle, borders included. */
  flagsIn(x0: number, y0: number, x1: number, y1: number): FlagRow[];
  removeFlag(id: number): void;
}

/** Schema of the alliances: the seventh migration of the database. */
export const ALLIANCE_SCHEMA = `
  CREATE TABLE alliances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    tag TEXT NOT NULL UNIQUE,
    tag_key TEXT NOT NULL UNIQUE,
    open INTEGER NOT NULL DEFAULT 1,
    notice TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE alliance_members (
    player_id INTEGER PRIMARY KEY REFERENCES players(id),
    alliance_id INTEGER NOT NULL REFERENCES alliances(id),
    rank TEXT NOT NULL,
    joined_at INTEGER NOT NULL
  );
  CREATE INDEX alliance_members_of ON alliance_members (alliance_id);
  CREATE TABLE alliance_requests (
    alliance_id INTEGER NOT NULL REFERENCES alliances(id),
    player_id INTEGER NOT NULL REFERENCES players(id),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (alliance_id, player_id)
  );
  CREATE INDEX alliance_requests_player ON alliance_requests (player_id);
  CREATE TABLE alliance_helps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alliance_id INTEGER NOT NULL REFERENCES alliances(id),
    player_id INTEGER NOT NULL REFERENCES players(id),
    kind TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finish_at INTEGER NOT NULL,
    count INTEGER NOT NULL,
    max INTEGER NOT NULL,
    what TEXT NOT NULL,
    level INTEGER NOT NULL
  );
  CREATE INDEX alliance_helps_of ON alliance_helps (alliance_id);
  CREATE UNIQUE INDEX alliance_helps_order ON alliance_helps (player_id, kind, started_at);
  CREATE TABLE alliance_help_given (
    help_id INTEGER NOT NULL REFERENCES alliance_helps(id) ON DELETE CASCADE,
    helper_id INTEGER NOT NULL,
    PRIMARY KEY (help_id, helper_id)
  );
  CREATE TABLE alliance_bans (
    alliance_id INTEGER NOT NULL REFERENCES alliances(id),
    player_id INTEGER NOT NULL REFERENCES players(id),
    until INTEGER NOT NULL,
    PRIMARY KEY (alliance_id, player_id)
  );
  CREATE TABLE alliance_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alliance_id INTEGER NOT NULL REFERENCES alliances(id),
    player_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX alliance_messages_of ON alliance_messages (alliance_id, id);
`;

type Row = Record<string, unknown>;

export function createAllianceStore(db: DatabaseSync): AllianceStore {
  const toAlliance = (row: Row): AllianceRow => ({
    id: Number(row.id),
    name: String(row.name),
    tag: String(row.tag),
    open: Number(row.open) === 1,
    notice: String(row.notice),
    createdAt: Number(row.created_at),
    centerLevel: Number(row.center_level ?? 0),
    trophies: Number(row.trophies ?? 0),
    points: Number(row.points ?? 0),
  });
  const toHelp = (row: Row): HelpRow => ({
    id: Number(row.id),
    allianceId: Number(row.alliance_id),
    playerId: Number(row.player_id),
    ownerName: String(row.owner_name),
    kind: String(row.kind) as HelpKind,
    startedAt: Number(row.started_at),
    finishAt: Number(row.finish_at),
    count: Number(row.count),
    max: Number(row.max),
    what: String(row.what),
    level: Number(row.level),
  });

  const insertAlliance = db.prepare('INSERT INTO alliances (name, name_key, tag, tag_key, open, notice, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const selectAlliance = db.prepare('SELECT id, name, tag, open, notice, created_at, center_level, trophies, points FROM alliances WHERE id = ?');
  const addAllianceTrophies = db.prepare('UPDATE alliances SET trophies = trophies + ? WHERE id = ?');
  const addAlliancePoints = db.prepare('UPDATE alliances SET points = points + ? WHERE id = ?');
  const insertPointsLine = db.prepare('INSERT INTO alliance_points_log (alliance_id, at, kind, name, amount) VALUES (?, ?, ?, ?, ?)');
  const trimPointsLog = db.prepare(
    `DELETE FROM alliance_points_log WHERE alliance_id = ? AND id NOT IN
       (SELECT id FROM alliance_points_log WHERE alliance_id = ? ORDER BY id DESC LIMIT ?)`,
  );
  const selectPointsLog = db.prepare('SELECT at, kind, name, amount FROM alliance_points_log WHERE alliance_id = ? ORDER BY id DESC');
  const updateCenter = db.prepare('UPDATE alliances SET center_level = ?, trophies = ? WHERE id = ?');
  const selectByKey = db.prepare('SELECT 1 AS hit FROM alliances WHERE name_key = ?');
  const selectByTag = db.prepare('SELECT 1 AS hit FROM alliances WHERE tag_key = ?');
  const updateAlliance = db.prepare('UPDATE alliances SET open = ?, notice = ? WHERE id = ?');
  const renameAlliance = db.prepare('UPDATE alliances SET name = ?, name_key = ?, tag = ?, tag_key = ? WHERE id = ?');
  const selectByEither = db.prepare('SELECT id FROM alliances WHERE name_key = ? OR tag_key = ?');
  const LIST = `SELECT a.id, a.name, a.tag, a.open, a.notice, a.created_at, a.center_level, a.trophies, a.points,
                       (SELECT COUNT(*) FROM alliance_members m WHERE m.alliance_id = a.id) AS members,
                       COALESCE((SELECT p.name FROM alliance_members m JOIN players p ON p.id = m.player_id
                                  WHERE m.alliance_id = a.id AND m.rank = '5' LIMIT 1), '') AS leader_name
                  FROM alliances a`;
  const listAll = db.prepare(`${LIST} ORDER BY members DESC, a.id LIMIT ?`);
  // The query is matched as plain text: % and _ in it mean themselves.
  const listLike = db.prepare(`${LIST} WHERE a.name_key LIKE ? ESCAPE '\\' OR a.tag_key LIKE ? ESCAPE '\\' ORDER BY members DESC, a.id LIMIT ?`);
  const countAlliances = db.prepare('SELECT COUNT(*) AS n FROM alliances');

  const selectMembership = db.prepare('SELECT alliance_id, rank, joined_at FROM alliance_members WHERE player_id = ?');
  const selectMembers = db.prepare(
    `SELECT m.player_id, p.name, m.rank, m.joined_at, c.x, c.y, c.castle_level
       FROM alliance_members m JOIN players p ON p.id = m.player_id JOIN cities c ON c.player_id = m.player_id
      WHERE m.alliance_id = ?
      ORDER BY CAST(m.rank AS INTEGER) DESC, m.joined_at, m.player_id`,
  );
  const countMembersOf = db.prepare('SELECT COUNT(*) AS n FROM alliance_members WHERE alliance_id = ?');
  const insertMember = db.prepare('INSERT INTO alliance_members (player_id, alliance_id, rank, joined_at) VALUES (?, ?, ?, ?)');
  const deleteMember = db.prepare('DELETE FROM alliance_members WHERE player_id = ?');
  // Launch analytics: the first time the player is in an alliance (see analytics.ts).
  const firstAlliance = db.prepare("INSERT OR IGNORE INTO milestones (player_id, key, at) VALUES (?, 'alliance', ?)");
  const updateRank = db.prepare('UPDATE alliance_members SET rank = ? WHERE player_id = ?');

  const upsertBan = db.prepare('INSERT INTO alliance_bans (alliance_id, player_id, until) VALUES (?, ?, ?) ON CONFLICT (alliance_id, player_id) DO UPDATE SET until = excluded.until');
  const sweepBans = db.prepare('DELETE FROM alliance_bans WHERE alliance_id = ? AND until <= ?');
  const selectBan = db.prepare('SELECT until FROM alliance_bans WHERE alliance_id = ? AND player_id = ?');

  const insertRequest = db.prepare('INSERT OR IGNORE INTO alliance_requests (alliance_id, player_id, created_at) VALUES (?, ?, ?)');
  const selectRequest = db.prepare('SELECT 1 AS hit FROM alliance_requests WHERE alliance_id = ? AND player_id = ?');
  const deleteRequest = db.prepare('DELETE FROM alliance_requests WHERE alliance_id = ? AND player_id = ?');
  const deleteRequestsOfPlayer = db.prepare('DELETE FROM alliance_requests WHERE player_id = ?');
  const selectRequests = db.prepare(
    `SELECT r.player_id, p.name, c.x, c.y, c.castle_level, r.created_at
       FROM alliance_requests r JOIN players p ON p.id = r.player_id JOIN cities c ON c.player_id = r.player_id
      WHERE r.alliance_id = ? ORDER BY r.created_at, r.player_id`,
  );
  const selectApplied = db.prepare('SELECT alliance_id FROM alliance_requests WHERE player_id = ? ORDER BY alliance_id');

  const HELP = `SELECT h.id, h.alliance_id, h.player_id, p.name AS owner_name, h.kind, h.started_at, h.finish_at, h.count, h.max, h.what, h.level
                  FROM alliance_helps h JOIN players p ON p.id = h.player_id`;
  const insertHelp = db.prepare(
    'INSERT INTO alliance_helps (alliance_id, player_id, kind, started_at, finish_at, count, max, what, level) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)',
  );
  const selectHelp = db.prepare(`${HELP} WHERE h.id = ?`);
  const selectHelps = db.prepare(`${HELP} WHERE h.alliance_id = ? ORDER BY h.id`);
  const sweepHelps = db.prepare('DELETE FROM alliance_helps WHERE alliance_id = ? AND (finish_at <= ? OR count >= max)');
  const updateHelp = db.prepare('UPDATE alliance_helps SET finish_at = ?, count = ? WHERE id = ?');
  const deleteHelp = db.prepare('DELETE FROM alliance_helps WHERE id = ?');
  const deleteHelpsOfPlayer = db.prepare('DELETE FROM alliance_helps WHERE player_id = ?');
  const deleteHelpOfOrder = db.prepare('DELETE FROM alliance_helps WHERE player_id = ? AND kind = ? AND started_at = ?');
  const selectGiven = db.prepare('SELECT 1 AS hit FROM alliance_help_given WHERE help_id = ? AND helper_id = ?');
  const insertGiven = db.prepare('INSERT INTO alliance_help_given (help_id, helper_id) VALUES (?, ?)');
  const selectGivenBy = db.prepare('SELECT help_id FROM alliance_help_given WHERE helper_id = ?');

  const selectNews = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM alliance_helps h
         WHERE h.alliance_id = ? AND h.player_id != ? AND h.finish_at > ? AND h.count < h.max
           AND NOT EXISTS (SELECT 1 FROM alliance_help_given g WHERE g.help_id = h.id AND g.helper_id = ?)) AS to_help,
       (SELECT COUNT(*) FROM alliance_requests WHERE alliance_id = ?) AS waiting,
       (SELECT COALESCE(MAX(id), 0) FROM alliance_messages WHERE alliance_id = ?) AS last_message`,
  );

  const insertMessage = db.prepare('INSERT INTO alliance_messages (alliance_id, player_id, name, text, created_at) VALUES (?, ?, ?, ?, ?)');
  const trimMessages = db.prepare(
    `DELETE FROM alliance_messages WHERE alliance_id = ? AND id NOT IN
       (SELECT id FROM alliance_messages WHERE alliance_id = ? ORDER BY id DESC LIMIT ?)`,
  );
  const selectMessages = db.prepare(
    `SELECT id, player_id, name, text, created_at FROM
       (SELECT id, player_id, name, text, created_at FROM alliance_messages WHERE alliance_id = ? AND id > ? ORDER BY id DESC LIMIT ?)
      ORDER BY id`,
  );
  const selectLastMessage = db.prepare('SELECT MAX(created_at) AS at FROM alliance_messages WHERE alliance_id = ? AND player_id = ?');

  const FLAG = `SELECT f.id, f.alliance_id, a.tag, f.x, f.y, f.placed_by, f.placed_at, f.ready_at
                  FROM alliance_flags f JOIN alliances a ON a.id = f.alliance_id`;
  const insertFlag = db.prepare('INSERT INTO alliance_flags (alliance_id, x, y, placed_by, placed_at, ready_at) VALUES (?, ?, ?, ?, ?, ?)');
  const selectFlag = db.prepare(`${FLAG} WHERE f.id = ?`);
  const selectFlagsOf = db.prepare(`${FLAG} WHERE f.alliance_id = ? ORDER BY f.id`);
  const selectFlagsIn = db.prepare(`${FLAG} WHERE f.x BETWEEN ? AND ? AND f.y BETWEEN ? AND ? ORDER BY f.id`);
  const deleteFlag = db.prepare('DELETE FROM alliance_flags WHERE id = ?');
  const toFlag = (row: Row): FlagRow => ({
    id: Number(row.id),
    allianceId: Number(row.alliance_id),
    tag: String(row.tag),
    x: Number(row.x),
    y: Number(row.y),
    placedBy: Number(row.placed_by),
    placedAt: Number(row.placed_at),
    readyAt: Number(row.ready_at),
  });

  const wipe = ['alliance_requests', 'alliance_helps', 'alliance_messages', 'alliance_bans', 'alliance_flags', 'alliance_points_log', 'forts'].map((table) => db.prepare(`DELETE FROM ${table} WHERE alliance_id = ?`));
  const deleteAlliance = db.prepare('DELETE FROM alliances WHERE id = ?');

  return {
    create({ name, nameKey, tag, tagKey, open, now }) {
      return Number(insertAlliance.run(name, nameKey, tag, tagKey, open ? 1 : 0, '', now).lastInsertRowid);
    },
    byId(id) {
      const row = selectAlliance.get(id) as Row | undefined;
      return row ? toAlliance(row) : null;
    },
    nameTaken: (nameKey) => selectByKey.get(nameKey) !== undefined,
    tagTaken: (tagKey) => selectByTag.get(tagKey) !== undefined,
    update(id, open, notice) {
      updateAlliance.run(open ? 1 : 0, notice, id);
    },
    rename(id, name, nameKey, tag, tagKey) {
      renameAlliance.run(name, nameKey, tag, tagKey, id);
    },
    addTrophies(id, trophies) {
      addAllianceTrophies.run(trophies, id);
    },
    addPoints(id, amount, line) {
      addAlliancePoints.run(amount, id);
      insertPointsLine.run(id, line.at, line.kind, line.name, line.amount);
      trimPointsLog.run(id, id, POINTS_LOG_KEPT);
    },
    pointsLog: (id) =>
      (selectPointsLog.all(id) as Row[]).map((row) => ({ at: Number(row.at), kind: String(row.kind) as PointsKind, name: String(row.name), amount: Number(row.amount) })),
    setCenter(id, level, trophies) {
      updateCenter.run(level, trophies, id);
    },
    byKey(nameKey, tagKey) {
      return (selectByEither.all(nameKey, tagKey) as Row[]).map((row) => Number(row.id));
    },
    remove(id) {
      for (const statement of wipe) statement.run(id);
      deleteAlliance.run(id);
    },
    list(key, limit) {
      const pattern = `%${key.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      const rows = key ? (listLike.all(pattern, pattern, limit) as Row[]) : (listAll.all(limit) as Row[]);
      return rows.map((row) => ({ ...toAlliance(row), members: Number(row.members), leaderName: String(row.leader_name) }));
    },
    total: () => Number((countAlliances.get() as Row).n),

    membership(playerId) {
      const row = selectMembership.get(playerId) as Row | undefined;
      return row ? { allianceId: Number(row.alliance_id), rank: Number(row.rank) as AllianceRank, joinedAt: Number(row.joined_at) } : null;
    },
    members(allianceId) {
      return (selectMembers.all(allianceId) as Row[]).map((row) => ({
        playerId: Number(row.player_id),
        name: String(row.name),
        rank: Number(row.rank) as AllianceRank,
        joinedAt: Number(row.joined_at),
        x: Number(row.x),
        y: Number(row.y),
        castleLevel: Number(row.castle_level),
      }));
    },
    countMembers: (allianceId) => Number((countMembersOf.get(allianceId) as Row).n),
    addMember(allianceId, playerId, rank, now) {
      // Kept as text, '1'…'5': a number of JavaScript would be written as '5.0'.
      insertMember.run(playerId, allianceId, String(rank), now);
      firstAlliance.run(playerId, now);
    },
    removeMember(playerId) {
      deleteMember.run(playerId);
    },
    setRank(playerId, rank) {
      updateRank.run(String(rank), playerId);
    },

    ban(allianceId, playerId, until) {
      upsertBan.run(allianceId, playerId, until);
    },
    bannedUntil(allianceId, playerId, now) {
      sweepBans.run(allianceId, now);
      const row = selectBan.get(allianceId, playerId) as Row | undefined;
      return row ? Number(row.until) : null;
    },

    addRequest(allianceId, playerId, now) {
      insertRequest.run(allianceId, playerId, now);
    },
    hasRequest: (allianceId, playerId) => selectRequest.get(allianceId, playerId) !== undefined,
    removeRequest(allianceId, playerId) {
      deleteRequest.run(allianceId, playerId);
    },
    removeRequestsOf(playerId) {
      deleteRequestsOfPlayer.run(playerId);
    },
    requestsOf(allianceId) {
      return (selectRequests.all(allianceId) as Row[]).map((row) => ({
        playerId: Number(row.player_id),
        name: String(row.name),
        x: Number(row.x),
        y: Number(row.y),
        castleLevel: Number(row.castle_level),
        createdAt: Number(row.created_at),
      }));
    },
    appliedTo: (playerId) => (selectApplied.all(playerId) as Row[]).map((row) => Number(row.alliance_id)),

    addHelp(help) {
      return Number(
        insertHelp.run(help.allianceId, help.playerId, help.kind, help.startedAt, help.finishAt, help.max, help.what, help.level).lastInsertRowid,
      );
    },
    help(id) {
      const row = selectHelp.get(id) as Row | undefined;
      return row ? toHelp(row) : null;
    },
    helpsOf(allianceId, now) {
      sweepHelps.run(allianceId, now);
      return (selectHelps.all(allianceId) as Row[]).map(toHelp);
    },
    storedHelps: (allianceId) => (selectHelps.all(allianceId) as Row[]).map(toHelp),
    bumpHelp(id, finishAt, count) {
      updateHelp.run(finishAt, count, id);
    },
    removeHelp(id) {
      deleteHelp.run(id);
    },
    removeHelpsOf(playerId) {
      deleteHelpsOfPlayer.run(playerId);
    },
    removeHelpOfOrder(playerId, kind, startedAt) {
      deleteHelpOfOrder.run(playerId, kind, startedAt);
    },
    helpGiven: (helpId, helperId) => selectGiven.get(helpId, helperId) !== undefined,
    markHelpGiven(helpId, helperId) {
      insertGiven.run(helpId, helperId);
    },
    helpedBy(helperId, helpIds) {
      const wanted = new Set(helpIds);
      const given = new Set<number>();
      for (const row of selectGivenBy.all(helperId) as Row[]) {
        const id = Number(row.help_id);
        if (wanted.has(id)) given.add(id);
      }
      return given;
    },

    news(allianceId, playerId, now) {
      const row = selectNews.get(allianceId, playerId, now, playerId, allianceId, allianceId) as Row;
      return { toHelp: Number(row.to_help), waiting: Number(row.waiting), lastMessageId: Number(row.last_message) };
    },

    addMessage(allianceId, playerId, name, text, now, keep) {
      const id = Number(insertMessage.run(allianceId, playerId, name, text, now).lastInsertRowid);
      trimMessages.run(allianceId, allianceId, keep);
      return id;
    },
    messagesOf(allianceId, afterId, limit) {
      return (selectMessages.all(allianceId, afterId, limit) as Row[]).map((row) => ({
        id: Number(row.id),
        playerId: Number(row.player_id),
        name: String(row.name),
        text: String(row.text),
        at: Number(row.created_at),
      }));
    },
    lastMessageAt(allianceId, playerId) {
      const at = (selectLastMessage.get(allianceId, playerId) as Row).at;
      return at === null || at === undefined ? null : Number(at);
    },

    addFlag({ allianceId, x, y, placedBy, placedAt, readyAt }) {
      return Number(insertFlag.run(allianceId, x, y, placedBy, placedAt, readyAt).lastInsertRowid);
    },
    flag(id) {
      const row = selectFlag.get(id) as Row | undefined;
      return row ? toFlag(row) : null;
    },
    flagsOf: (allianceId) => (selectFlagsOf.all(allianceId) as Row[]).map(toFlag),
    flagsIn: (x0, y0, x1, y1) => (selectFlagsIn.all(x0, x1, y0, y1) as Row[]).map(toFlag),
    removeFlag(id) {
      deleteFlag.run(id);
    },
  };
}
