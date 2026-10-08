import type { DatabaseSync } from 'node:sqlite';

/**
 * Private conversations of two players (Р-142). A conversation is a row here; its words live in
 * `alliance_messages` beside the world chat and the alliances' ones, under the chat id `-id` (see
 * `chatOfDm`), so that complaints, the owner's `delmsg` and the erasing of a player see them too.
 * Each side remembers the newest message it has read: unread marks are the same on every device.
 */

export interface DmRow {
  id: number;
  /** The two players, the smaller id first. */
  low: number;
  high: number;
  /** Id of the newest message each side has read, 0 for none. */
  lowRead: number;
  highRead: number;
  /** Id and time of the newest message, 0 while the conversation is empty. */
  lastId: number;
  lastAt: number;
  /** Who opened the conversation, and when. */
  createdBy: number;
  createdAt: number;
}

/** A conversation as one of its sides sees it in his list. */
export interface DmListRow {
  id: number;
  peerId: number;
  peerName: string;
  lastId: number;
  lastAt: number;
  lastText: string;
  lastMine: boolean;
  unread: boolean;
}

export interface DmStore {
  get(id: number): DmRow | null;
  /** The conversation of the two players, if they have one. */
  between(a: number, b: number): DmRow | null;
  /** Opens a conversation of the two players; the existing one if they have it. */
  open(by: number, peer: number, now: number): DmRow;
  /** The player's conversations, the newest word first; those opened by the other side and still empty are left out. */
  listOf(playerId: number, limit: number): DmListRow[];
  /** Conversations the player opened since the moment. */
  openedSince(playerId: number, since: number): number;
  /** A new message of the conversation: it is the newest, and its writer has read up to it. */
  noteMessage(chatId: number, messageId: number, writerId: number, at: number): void;
  /** The player has read the conversation up to the message. Never goes back. */
  markRead(chatId: number, playerId: number, upTo: number): void;
  /** Conversations with words the player has not read yet, and the newest message of all of his. */
  unread(playerId: number): { chats: number; lastId: number };
  /** When the player last wrote to any conversation; null if never. */
  lastSaidAt(playerId: number): number | null;
  /** The player closes (or opens again) the way for the other one to write to him. */
  setBlock(playerId: number, other: number, on: boolean, now: number): void;
  /** Has the player closed the way for the other one? */
  blocks(playerId: number, other: number): boolean;
}

/** The chat id the messages of a private conversation are kept under. */
export const chatOfDm = (dmId: number): number => -dmId;
/** The conversation a chat id belongs to, or null for the world chat and the alliances' ones. */
export const dmOfChat = (chatId: number): number | null => (chatId < 0 ? -chatId : null);

export const DM_SCHEMA = `
  -- Private conversations of two players (Р-142). Their words are kept in alliance_messages under
  -- alliance_id = -id, beside the world chat (0) and the alliances' chats (their ids).
  CREATE TABLE IF NOT EXISTS dm_chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    low_id INTEGER NOT NULL,
    high_id INTEGER NOT NULL,
    low_read INTEGER NOT NULL DEFAULT 0,
    high_read INTEGER NOT NULL DEFAULT 0,
    last_id INTEGER NOT NULL DEFAULT 0,
    last_at INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (low_id, high_id)
  );
  CREATE INDEX IF NOT EXISTS dm_chats_high ON dm_chats (high_id);
  CREATE INDEX IF NOT EXISTS dm_chats_opened ON dm_chats (created_by, created_at);
  -- A player who does not want to hear from another one.
  CREATE TABLE IF NOT EXISTS dm_blocks (
    player_id INTEGER NOT NULL,
    blocked_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (player_id, blocked_id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS dm_blocks_blocked ON dm_blocks (blocked_id);
`;

/** Erasing a player takes his conversations with both sides' words, and his blocks. `?1` is the player. */
export const ERASE_DM = [
  'DELETE FROM alliance_messages WHERE alliance_id IN (SELECT -id FROM dm_chats WHERE low_id = ?1 OR high_id = ?1)',
  'DELETE FROM dm_chats WHERE low_id = ?1 OR high_id = ?1',
  'DELETE FROM dm_blocks WHERE player_id = ?1 OR blocked_id = ?1',
];

type Row = Record<string, unknown>;

const COLUMNS = 'id, low_id, high_id, low_read, high_read, last_id, last_at, created_by, created_at';

export function createDmStore(db: DatabaseSync): DmStore {
  const selectOne = db.prepare(`SELECT ${COLUMNS} FROM dm_chats WHERE id = ?`);
  const selectBetween = db.prepare(`SELECT ${COLUMNS} FROM dm_chats WHERE low_id = ? AND high_id = ?`);
  const insert = db.prepare('INSERT INTO dm_chats (low_id, high_id, created_by, created_at) VALUES (?, ?, ?, ?)');
  const selectList = db.prepare(
    `SELECT c.id, c.low_id, c.high_id, c.low_read, c.high_read, c.last_id, c.last_at, p.name AS peer_name,
            m.text AS last_text, m.player_id AS last_by
       FROM dm_chats c
       JOIN players p ON p.id = CASE WHEN c.low_id = ?1 THEN c.high_id ELSE c.low_id END
       LEFT JOIN alliance_messages m ON m.id = c.last_id
      WHERE (c.low_id = ?1 OR c.high_id = ?1) AND (c.last_id > 0 OR c.created_by = ?1)
      ORDER BY c.last_id DESC, c.id DESC
      LIMIT ?2`,
  );
  const countOpened = db.prepare('SELECT COUNT(*) AS n FROM dm_chats WHERE created_by = ? AND created_at > ?');
  const updateLowLast = db.prepare('UPDATE dm_chats SET last_id = ?, last_at = ?, low_read = MAX(low_read, ?) WHERE id = ?');
  const updateHighLast = db.prepare('UPDATE dm_chats SET last_id = ?, last_at = ?, high_read = MAX(high_read, ?) WHERE id = ?');
  const updateLowRead = db.prepare('UPDATE dm_chats SET low_read = MAX(low_read, ?) WHERE id = ? AND low_id = ?');
  const updateHighRead = db.prepare('UPDATE dm_chats SET high_read = MAX(high_read, ?) WHERE id = ? AND high_id = ?');
  const selectUnread = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM dm_chats WHERE low_id = ?1 AND last_id > low_read) +
       (SELECT COUNT(*) FROM dm_chats WHERE high_id = ?1 AND last_id > high_read) AS chats,
       MAX((SELECT COALESCE(MAX(last_id), 0) FROM dm_chats WHERE low_id = ?1),
           (SELECT COALESCE(MAX(last_id), 0) FROM dm_chats WHERE high_id = ?1)) AS last_id`,
  );
  const selectLastSaid = db.prepare(
    `SELECT MAX(created_at) AS at FROM alliance_messages
      WHERE player_id = ?1 AND alliance_id IN (SELECT -id FROM dm_chats WHERE low_id = ?1 OR high_id = ?1)`,
  );
  const insertBlock = db.prepare('INSERT OR IGNORE INTO dm_blocks (player_id, blocked_id, created_at) VALUES (?, ?, ?)');
  const deleteBlock = db.prepare('DELETE FROM dm_blocks WHERE player_id = ? AND blocked_id = ?');
  const selectBlock = db.prepare('SELECT 1 AS yes FROM dm_blocks WHERE player_id = ? AND blocked_id = ?');

  const toRow = (row: Row): DmRow => ({
    id: Number(row.id),
    low: Number(row.low_id),
    high: Number(row.high_id),
    lowRead: Number(row.low_read),
    highRead: Number(row.high_read),
    lastId: Number(row.last_id),
    lastAt: Number(row.last_at),
    createdBy: Number(row.created_by),
    createdAt: Number(row.created_at),
  });
  const pair = (a: number, b: number): [number, number] => (a < b ? [a, b] : [b, a]);

  const store: DmStore = {
    get(id) {
      const row = selectOne.get(id) as Row | undefined;
      return row ? toRow(row) : null;
    },
    between(a, b) {
      const row = selectBetween.get(...pair(a, b)) as Row | undefined;
      return row ? toRow(row) : null;
    },
    open(by, peer, now) {
      const known = store.between(by, peer);
      if (known) return known;
      const [low, high] = pair(by, peer);
      const id = Number(insert.run(low, high, by, now).lastInsertRowid);
      return store.get(id)!;
    },
    listOf(playerId, limit) {
      return (selectList.all(playerId, limit) as Row[]).map((row) => {
        const low = Number(row.low_id) === playerId;
        const lastId = Number(row.last_id);
        return {
          id: Number(row.id),
          peerId: low ? Number(row.high_id) : Number(row.low_id),
          peerName: String(row.peer_name),
          lastId,
          lastAt: Number(row.last_at),
          // The newest word may have been removed by the owner: the conversation stays, without it.
          lastText: row.last_text === null || row.last_text === undefined ? '' : String(row.last_text),
          lastMine: Number(row.last_by) === playerId,
          unread: lastId > Number(low ? row.low_read : row.high_read),
        };
      });
    },
    openedSince(playerId, since) {
      return Number((countOpened.get(playerId, since) as Row).n);
    },
    noteMessage(chatId, messageId, writerId, at) {
      const chat = store.get(chatId);
      if (!chat) return;
      (chat.low === writerId ? updateLowLast : updateHighLast).run(messageId, at, messageId, chatId);
    },
    markRead(chatId, playerId, upTo) {
      updateLowRead.run(upTo, chatId, playerId);
      updateHighRead.run(upTo, chatId, playerId);
    },
    unread(playerId) {
      const row = selectUnread.get(playerId) as Row;
      return { chats: Number(row.chats), lastId: Number(row.last_id) };
    },
    lastSaidAt(playerId) {
      const at = (selectLastSaid.get(playerId) as Row).at;
      return at === null || at === undefined ? null : Number(at);
    },
    setBlock(playerId, other, on, now) {
      if (on) insertBlock.run(playerId, other, now);
      else deleteBlock.run(playerId, other);
    },
    blocks(playerId, other) {
      return selectBlock.get(playerId, other) !== undefined;
    },
  };
  return store;
}
