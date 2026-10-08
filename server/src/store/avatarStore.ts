import type { DatabaseSync } from 'node:sqlite';
import type { AvatarImage, AvatarType } from '../avatarImage.ts';

/**
 * Avatars of players (Р-146). The player's choice lies in `player_avatars` (no row or null: the first
 * letter of his name). An uploaded picture lies in `avatar_images` under a random key; when the player
 * chooses another avatar, its bytes are dropped and the row stays a day to count uploads. Players
 * report pictures of others; the owner looks at them and puts the avatar back to the letter.
 */

export interface AvatarComplaint {
  key: string;
  authorId: number;
  /** How many players reported this picture. */
  reports: number;
  firstAt: number;
  resolvedAt: number | null;
}

export interface AvatarStore {
  /** The avatar the player shows, as `shared/src/avatars.ts` writes it; null for the letter. */
  of(playerId: number): string | null;
  /** Shows another avatar; the bytes of an uploaded picture the player no longer shows are dropped. */
  set(playerId: number, avatar: string | null): void;
  /** Keeps an uploaded picture under its key. */
  addImage(playerId: number, key: string, image: AvatarImage, at: number): void;
  /** Pictures the player uploaded since the moment. */
  uploadsSince(playerId: number, at: number): number;
  image(key: string): AvatarImage | null;
  /** Whose picture it is, while it is kept. */
  authorOf(key: string): number | null;
  /** Until when the owner forbade the player to upload; null = he may. */
  bannedUntil(playerId: number): number | null;
  setBan(playerId: number, until: number | null): void;
  /** Keeps a complaint; false when this player has already reported this picture. */
  report(key: string, authorId: number, reporterId: number, at: number): boolean;
  /** Pictures reported, the newest first; only those not dealt with unless `all`. */
  complaints(limit: number, all: boolean): AvatarComplaint[];
  /** Every complaint about the pictures of this player counts as dealt with. */
  resolve(authorId: number, at: number): void;
}

export const AVATAR_SCHEMA = `
  -- Avatars of players (Р-146): a stock id or "u:<key>" of an uploaded picture; null = the first letter.
  -- banned_until: the owner forbade the player to upload pictures until then.
  CREATE TABLE IF NOT EXISTS player_avatars (
    player_id INTEGER PRIMARY KEY,
    avatar TEXT,
    banned_until INTEGER
  );
  CREATE TABLE IF NOT EXISTS avatar_images (
    key TEXT PRIMARY KEY,
    player_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    -- Null once the player shows another avatar: the row only counts his uploads.
    bytes BLOB,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS avatar_images_player ON avatar_images (player_id, created_at);
  CREATE TABLE IF NOT EXISTS avatar_complaints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL,
    author_id INTEGER NOT NULL,
    reporter_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    UNIQUE (key, reporter_id)
  );
  CREATE INDEX IF NOT EXISTS avatar_complaints_open ON avatar_complaints (resolved_at, id);
`;

export const ERASE_AVATAR = [
  'DELETE FROM player_avatars WHERE player_id = ?',
  'DELETE FROM avatar_images WHERE player_id = ?',
  'DELETE FROM avatar_complaints WHERE author_id = ?',
  'DELETE FROM avatar_complaints WHERE reporter_id = ? AND resolved_at IS NOT NULL',
];

const DAY_MS = 24 * 3600_000;

type Row = Record<string, unknown>;

export function createAvatarStore(db: DatabaseSync): AvatarStore {
  const selectAvatar = db.prepare('SELECT avatar, banned_until FROM player_avatars WHERE player_id = ?');
  const updateAvatar = db.prepare(
    'INSERT INTO player_avatars (player_id, avatar) VALUES (?, ?) ON CONFLICT (player_id) DO UPDATE SET avatar = excluded.avatar',
  );
  const updateBan = db.prepare(
    'INSERT INTO player_avatars (player_id, banned_until) VALUES (?, ?) ON CONFLICT (player_id) DO UPDATE SET banned_until = excluded.banned_until',
  );
  const insertImage = db.prepare('INSERT INTO avatar_images (key, player_id, type, bytes, created_at) VALUES (?, ?, ?, ?, ?)');
  // Every picture of the player but the one he shows loses its bytes; rows older than a day go.
  const dropOthers = db.prepare('UPDATE avatar_images SET bytes = NULL WHERE player_id = ? AND key IS NOT ? AND bytes IS NOT NULL');
  const dropOld = db.prepare('DELETE FROM avatar_images WHERE player_id = ? AND bytes IS NULL AND created_at < ?');
  const countSince = db.prepare('SELECT COUNT(*) AS n FROM avatar_images WHERE player_id = ? AND created_at >= ?');
  const selectImage = db.prepare('SELECT type, bytes, player_id FROM avatar_images WHERE key = ?');
  const insertComplaint = db.prepare(
    'INSERT OR IGNORE INTO avatar_complaints (key, author_id, reporter_id, created_at) VALUES (?, ?, ?, ?)',
  );
  const COLUMNS = 'key, author_id, COUNT(*) AS reports, MIN(created_at) AS first_at, MAX(resolved_at) AS resolved_at, MAX(id) AS last_id';
  const listOpen = db.prepare(`SELECT ${COLUMNS} FROM avatar_complaints WHERE resolved_at IS NULL GROUP BY key ORDER BY last_id DESC LIMIT ?`);
  const listAll = db.prepare(`SELECT ${COLUMNS} FROM avatar_complaints GROUP BY key, resolved_at IS NULL ORDER BY last_id DESC LIMIT ?`);
  const updateResolved = db.prepare('UPDATE avatar_complaints SET resolved_at = ? WHERE author_id = ? AND resolved_at IS NULL');

  const keyOf = (avatar: string | null): string | null => (avatar?.startsWith('u:') ? avatar.slice(2) : null);
  const nullable = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

  return {
    of(playerId) {
      const row = selectAvatar.get(playerId) as Row | undefined;
      return typeof row?.avatar === 'string' ? row.avatar : null;
    },

    set(playerId, avatar) {
      updateAvatar.run(playerId, avatar);
      dropOthers.run(playerId, keyOf(avatar));
    },

    addImage(playerId, key, image, at) {
      insertImage.run(key, playerId, image.type, image.bytes, at);
      dropOld.run(playerId, at - DAY_MS);
    },

    uploadsSince(playerId, at) {
      return Number((countSince.get(playerId, at) as Row).n);
    },

    image(key) {
      const row = selectImage.get(key) as Row | undefined;
      if (!row || row.bytes === null || row.bytes === undefined) return null;
      return { type: String(row.type) as AvatarType, bytes: new Uint8Array(row.bytes as Uint8Array) };
    },

    authorOf(key) {
      const row = selectImage.get(key) as Row | undefined;
      return row && row.bytes !== null ? Number(row.player_id) : null;
    },

    bannedUntil(playerId) {
      return nullable((selectAvatar.get(playerId) as Row | undefined)?.banned_until);
    },

    setBan(playerId, until) {
      updateBan.run(playerId, until);
    },

    report(key, authorId, reporterId, at) {
      return insertComplaint.run(key, authorId, reporterId, at).changes > 0;
    },

    complaints(limit, all) {
      return ((all ? listAll : listOpen).all(limit) as Row[]).map((row) => ({
        key: String(row.key),
        authorId: Number(row.author_id),
        reports: Number(row.reports),
        firstAt: Number(row.first_at),
        resolvedAt: nullable(row.resolved_at),
      }));
    },

    resolve(authorId, at) {
      updateResolved.run(at, authorId);
    },
  };
}
