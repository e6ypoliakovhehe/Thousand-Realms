import type { DatabaseSync } from 'node:sqlite';
import type { GiftBag } from '../../../shared/src/gifts.ts';

/**
 * Gifts in the mail (Р-144): one row per sending, one letter per player it went to. A letter is
 * taken once: `claimed_at` is set in the same transaction that gives the player what it carries.
 */

export interface GiftText {
  title: string;
  text: string;
}

export interface Gift {
  id: number;
  createdAt: number;
  /** After this moment the letter can no longer be taken; null = never. */
  expiresAt: number | null;
  /** Who sent it: 'owner', or the rule of the game that did. */
  source: string;
  ru: GiftText;
  /** Empty when the sender wrote only in Russian. */
  en: GiftText;
  bag: GiftBag;
  /** 'all' (everyone who had a castle then) or 'list'. */
  audience: 'all' | 'list';
}

export interface GiftLetterRow {
  gift: Gift;
  playerId: number;
  claimedAt: number | null;
}

export interface GiftSummary {
  gift: Gift;
  /** Letters sent and letters taken. */
  letters: number;
  claimed: number;
}

export interface NewGift {
  /** Player numbers, or everyone who has a castle now. */
  to: number[] | 'all';
  at: number;
  expiresAt: number | null;
  source: string;
  ru: GiftText;
  en: GiftText;
  bag: GiftBag;
}

export interface GiftStore {
  /** Sends the letters. Numbers of players who do not exist are skipped. Returns the players reached. */
  send(gift: NewGift): { id: number; players: number[] };
  /** The player's letters, the newest first. */
  lettersOf(playerId: number, limit: number): GiftLetterRow[];
  letter(playerId: number, giftId: number): GiftLetterRow | null;
  /** Marks the letter taken. False when it had been taken already. */
  markClaimed(playerId: number, giftId: number, at: number): boolean;
  /** Letters with something still to take at `at`, and the id of the newest letter (0 without any). */
  waiting(playerId: number, at: number): { waiting: number; last: number };
  get(id: number): GiftSummary | null;
  /** Sendings, the newest first, with how many took them. */
  list(limit: number): GiftSummary[];
  /** Nobody can take it from `at` on. False when there is no such gift or it was over already. */
  close(id: number, at: number): boolean;
}

export const GIFT_SCHEMA = `
  -- Gifts in the mail (Р-144): what a letter carries (JSON), its texts in both languages and
  -- until when it can be taken; one letter per player it went to, marked when taken.
  CREATE TABLE gifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    source TEXT NOT NULL,
    audience TEXT NOT NULL,
    title_ru TEXT NOT NULL,
    text_ru TEXT NOT NULL,
    title_en TEXT NOT NULL DEFAULT '',
    text_en TEXT NOT NULL DEFAULT '',
    bag TEXT NOT NULL
  );
  CREATE TABLE gift_letters (
    gift_id INTEGER NOT NULL REFERENCES gifts (id),
    player_id INTEGER NOT NULL,
    claimed_at INTEGER,
    PRIMARY KEY (player_id, gift_id)
  );
  CREATE INDEX gift_letters_gift ON gift_letters (gift_id);
`;

export const ERASE_GIFTS = ['DELETE FROM gift_letters WHERE player_id = ?'];

type Row = Record<string, unknown>;

const GIFT_COLUMNS = 'g.id, g.created_at, g.expires_at, g.source, g.audience, g.title_ru, g.text_ru, g.title_en, g.text_en, g.bag';

function parseBag(raw: unknown): GiftBag {
  try {
    const parsed: unknown = JSON.parse(String(raw));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as GiftBag) : {};
  } catch {
    return {};
  }
}

function toGift(row: Row): Gift {
  return {
    id: Number(row.id),
    createdAt: Number(row.created_at),
    expiresAt: row.expires_at === null ? null : Number(row.expires_at),
    source: String(row.source),
    audience: row.audience === 'all' ? 'all' : 'list',
    ru: { title: String(row.title_ru), text: String(row.text_ru) },
    en: { title: String(row.title_en), text: String(row.text_en) },
    bag: parseBag(row.bag),
  };
}

export function createGiftStore(db: DatabaseSync): GiftStore {
  const insertGift = db.prepare(
    'INSERT INTO gifts (created_at, expires_at, source, audience, title_ru, text_ru, title_en, text_en, bag) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const insertLetter = db.prepare('INSERT OR IGNORE INTO gift_letters (gift_id, player_id) SELECT ?, id FROM players WHERE id = ?');
  const insertEveryone = db.prepare('INSERT INTO gift_letters (gift_id, player_id) SELECT ?, id FROM players');
  const selectPlayersOf = db.prepare('SELECT player_id FROM gift_letters WHERE gift_id = ? ORDER BY player_id');
  const selectLetters = db.prepare(
    `SELECT ${GIFT_COLUMNS}, l.player_id, l.claimed_at FROM gift_letters l JOIN gifts g ON g.id = l.gift_id
       WHERE l.player_id = ? ORDER BY g.id DESC LIMIT ?`,
  );
  const selectLetter = db.prepare(
    `SELECT ${GIFT_COLUMNS}, l.player_id, l.claimed_at FROM gift_letters l JOIN gifts g ON g.id = l.gift_id
       WHERE l.player_id = ? AND l.gift_id = ?`,
  );
  const claim = db.prepare('UPDATE gift_letters SET claimed_at = ? WHERE player_id = ? AND gift_id = ? AND claimed_at IS NULL');
  const selectWaiting = db.prepare(
    `SELECT COUNT(*) AS n FROM gift_letters l JOIN gifts g ON g.id = l.gift_id
       WHERE l.player_id = ? AND l.claimed_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?)`,
  );
  const selectLast = db.prepare('SELECT MAX(gift_id) AS id FROM gift_letters WHERE player_id = ?');
  const summary = `SELECT ${GIFT_COLUMNS}, (SELECT COUNT(*) FROM gift_letters l WHERE l.gift_id = g.id) AS letters,
       (SELECT COUNT(*) FROM gift_letters l WHERE l.gift_id = g.id AND l.claimed_at IS NOT NULL) AS claimed FROM gifts g`;
  const selectSummary = db.prepare(`${summary} WHERE g.id = ?`);
  const selectList = db.prepare(`${summary} ORDER BY g.id DESC LIMIT ?`);
  const closeGift = db.prepare('UPDATE gifts SET expires_at = ? WHERE id = ? AND (expires_at IS NULL OR expires_at > ?)');

  const toLetter = (row: Row): GiftLetterRow => ({
    gift: toGift(row),
    playerId: Number(row.player_id),
    claimedAt: row.claimed_at === null ? null : Number(row.claimed_at),
  });
  const toSummary = (row: Row): GiftSummary => ({ gift: toGift(row), letters: Number(row.letters), claimed: Number(row.claimed) });

  return {
    send(gift) {
      const audience = gift.to === 'all' ? 'all' : 'list';
      const id = Number(
        insertGift.run(gift.at, gift.expiresAt, gift.source, audience, gift.ru.title, gift.ru.text, gift.en.title, gift.en.text, JSON.stringify(gift.bag)).lastInsertRowid,
      );
      if (gift.to === 'all') insertEveryone.run(id);
      else for (const playerId of gift.to) insertLetter.run(id, playerId);
      return { id, players: (selectPlayersOf.all(id) as Row[]).map((row) => Number(row.player_id)) };
    },

    lettersOf(playerId, limit) {
      return (selectLetters.all(playerId, limit) as Row[]).map(toLetter);
    },

    letter(playerId, giftId) {
      const row = selectLetter.get(playerId, giftId) as Row | undefined;
      return row ? toLetter(row) : null;
    },

    markClaimed(playerId, giftId, at) {
      return Number(claim.run(at, playerId, giftId).changes) === 1;
    },

    waiting(playerId, at) {
      return {
        waiting: Number((selectWaiting.get(playerId, at) as Row).n),
        last: Number((selectLast.get(playerId) as Row).id ?? 0),
      };
    },

    get(id) {
      const row = selectSummary.get(id) as Row | undefined;
      return row ? toSummary(row) : null;
    },

    list(limit) {
      return (selectList.all(limit) as Row[]).map(toSummary);
    },

    close(id, at) {
      return Number(closeGift.run(at, id, at).changes) === 1;
    },
  };
}
