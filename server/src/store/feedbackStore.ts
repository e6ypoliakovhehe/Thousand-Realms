import type { DatabaseSync } from 'node:sqlite';

/**
 * Reports players send from the game (Р-108): a bug, an idea or anything else, with what the page
 * knew at that moment and, if the player added one, a picture. The owner reads them with the admin
 * tool and answers; the answer is shown in the game and, when the player has Telegram, sent by the bot.
 */

export type FeedbackKind = 'bug' | 'idea' | 'other';
export const FEEDBACK_KINDS: readonly FeedbackKind[] = ['bug', 'idea', 'other'];

/** How many reports one player may send in an hour. */
export const FEEDBACK_PER_HOUR = 5;
/** Pictures kept: the newest reports keep theirs, older ones lose the picture but keep the words. */
export const FEEDBACK_IMAGES_KEPT = 300;

/** What the page knew when the report was sent. Every field is checked and cut by the server. */
export interface FeedbackContext {
  release?: string;
  /** Where the game was opened: Telegram, the installed app, a browser tab. */
  platform?: 'telegram' | 'app' | 'browser';
  /** Telegram's name of the device's app: ios, android, tdesktop, weba… */
  client?: string;
  screen?: { w: number; h: number; dpr: number };
  /** The tab that was open. */
  view?: string;
  /** The tile in the middle of the map. */
  x?: number;
  y?: number;
  lang?: string;
  agent?: string;
  /** The last errors the page ran into. */
  errors?: string[];
}

export interface FeedbackImage {
  type: 'image/jpeg' | 'image/png';
  bytes: Uint8Array;
}

export interface FeedbackRow {
  id: number;
  playerId: number;
  kind: FeedbackKind;
  text: string;
  context: FeedbackContext;
  /** The picture was attached (it may have been dropped since, see FEEDBACK_IMAGES_KEPT). */
  hasImage: boolean;
  at: number;
  answer: string | null;
  answeredAt: number | null;
}

export interface FeedbackStore {
  /** Keeps a report; null when the player sent FEEDBACK_PER_HOUR in the last hour already. */
  add(report: { playerId: number; kind: FeedbackKind; text: string; context: FeedbackContext; image: FeedbackImage | null; at: number }): number | null;
  /** Reports, the newest first; only those without an answer unless `all`. */
  list(limit: number, all: boolean): FeedbackRow[];
  /** The player's own reports, the newest first. */
  of(playerId: number, limit: number): FeedbackRow[];
  get(id: number): FeedbackRow | null;
  image(id: number): FeedbackImage | null;
  answer(id: number, answer: string, at: number): void;
}

export const FEEDBACK_SCHEMA = `
  -- Reports players send from the game (Р-108): a bug, an idea or anything else.
  CREATE TABLE feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    context TEXT NOT NULL,
    image BLOB,
    image_type TEXT,
    had_image INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    answer TEXT,
    answered_at INTEGER
  );
  CREATE INDEX feedback_player ON feedback (player_id, created_at);
  CREATE INDEX feedback_open ON feedback (answered_at, id);
`;

export const ERASE_FEEDBACK = ['DELETE FROM feedback WHERE player_id = ?'];

type Row = Record<string, unknown>;

const COLUMNS = 'id, player_id, kind, text, context, had_image, created_at, answer, answered_at';

function parseContext(raw: unknown): FeedbackContext {
  try {
    const parsed: unknown = JSON.parse(String(raw));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as FeedbackContext) : {};
  } catch {
    return {};
  }
}

export function createFeedbackStore(db: DatabaseSync): FeedbackStore {
  const insert = db.prepare(
    'INSERT INTO feedback (player_id, kind, text, context, image, image_type, had_image, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const countRecent = db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE player_id = ? AND created_at > ?');
  // Only the newest pictures stay: a flood of reports cannot fill the disk.
  const dropOldImages = db.prepare(
    `UPDATE feedback SET image = NULL, image_type = NULL WHERE image IS NOT NULL AND id <= (
       SELECT id FROM feedback WHERE image IS NOT NULL ORDER BY id DESC LIMIT 1 OFFSET ?)`,
  );
  const listOpen = db.prepare(`SELECT ${COLUMNS} FROM feedback WHERE answered_at IS NULL ORDER BY id DESC LIMIT ?`);
  const listAll = db.prepare(`SELECT ${COLUMNS} FROM feedback ORDER BY id DESC LIMIT ?`);
  const listOf = db.prepare(`SELECT ${COLUMNS} FROM feedback WHERE player_id = ? ORDER BY id DESC LIMIT ?`);
  const selectOne = db.prepare(`SELECT ${COLUMNS} FROM feedback WHERE id = ?`);
  const selectImage = db.prepare('SELECT image, image_type FROM feedback WHERE id = ?');
  const update = db.prepare('UPDATE feedback SET answer = ?, answered_at = ? WHERE id = ?');

  const toRow = (row: Row): FeedbackRow => ({
    id: Number(row.id),
    playerId: Number(row.player_id),
    kind: FEEDBACK_KINDS.includes(row.kind as FeedbackKind) ? (row.kind as FeedbackKind) : 'other',
    text: String(row.text),
    context: parseContext(row.context),
    hasImage: Number(row.had_image) === 1,
    at: Number(row.created_at),
    answer: row.answer === null ? null : String(row.answer),
    answeredAt: row.answered_at === null ? null : Number(row.answered_at),
  });

  return {
    add({ playerId, kind, text, context, image, at }) {
      const recent = Number((countRecent.get(playerId, at - 3_600_000) as Row).n);
      if (recent >= FEEDBACK_PER_HOUR) return null;
      const result = insert.run(playerId, kind, text, JSON.stringify(context), image?.bytes ?? null, image?.type ?? null, image ? 1 : 0, at);
      if (image) dropOldImages.run(FEEDBACK_IMAGES_KEPT);
      return Number(result.lastInsertRowid);
    },

    list(limit, all) {
      return ((all ? listAll : listOpen).all(limit) as Row[]).map(toRow);
    },

    of(playerId, limit) {
      return (listOf.all(playerId, limit) as Row[]).map(toRow);
    },

    get(id) {
      const row = selectOne.get(id) as Row | undefined;
      return row ? toRow(row) : null;
    },

    image(id) {
      const row = selectImage.get(id) as Row | undefined;
      if (!row || row.image === null || row.image === undefined) return null;
      return { type: row.image_type === 'image/png' ? 'image/png' : 'image/jpeg', bytes: new Uint8Array(row.image as Uint8Array) };
    },

    answer(id, answer, at) {
      update.run(answer, at, id);
    },
  };
}
