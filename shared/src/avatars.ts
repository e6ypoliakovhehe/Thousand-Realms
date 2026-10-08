/**
 * Avatars of players (Р-147). A player shows one of three things: the first letter of his name
 * (everybody who never chose), one of the stock pictures below, or a picture of his own. What the
 * server keeps and sends is a short string:
 *   - a stock id, like `helm`;
 *   - `u:` and the key of an uploaded picture, like `u:3f9a0c1d2b4e5f60`: the picture lies at
 *     `/avatars/<key>` and its key says nothing about the player.
 * Stock ids are never removed: a saved avatar must keep its picture.
 */

export const STOCK_AVATARS = [
  'helm',
  'crown',
  'shield',
  'swords',
  'tower',
  'bow',
  'wizard',
  'horse',
  'axe',
  'hammer',
  'moon',
  'sun',
  'tree',
  'torch',
  'key',
  'goblet',
] as const;

export type StockAvatar = (typeof STOCK_AVATARS)[number];

/** Side of an uploaded picture, in pixels: the page crops and shrinks it to exactly this square. */
export const AVATAR_PX = 128;
/** An uploaded picture larger than this is refused. A 128×128 WebP or JPEG is well below it. */
export const AVATAR_MAX_BYTES = 40_000;
/** Pictures one player may upload in a day: choosing a stock one is free. */
export const AVATAR_UPLOADS_PER_DAY = 5;

const UPLOAD = /^u:([0-9a-f]{16})$/;

export const isStockAvatar = (value: unknown): value is StockAvatar => typeof value === 'string' && (STOCK_AVATARS as readonly string[]).includes(value);

/** The key of an uploaded picture, or null for a stock one and for anything else. */
export function uploadKey(avatar: string | null | undefined): string | null {
  return avatar ? (UPLOAD.exec(avatar)?.[1] ?? null) : null;
}

/** The avatar as a field of a view: absent for the letter, so most views stay as short as they were. */
export const avatarField = (avatar: string | null | undefined): { avatar?: string } => (avatar ? { avatar } : {});

/** What the server sends: a stock id, an uploaded picture, or nothing (the letter). Anything unknown is the letter. */
export function readAvatar(raw: unknown): string | null {
  if (isStockAvatar(raw)) return raw;
  return typeof raw === 'string' && UPLOAD.test(raw) ? raw : null;
}
