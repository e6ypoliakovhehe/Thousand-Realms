import { randomBytes } from 'node:crypto';
import { AVATAR_UPLOADS_PER_DAY, isStockAvatar, uploadKey } from '../../shared/src/avatars.ts';
import type { AvatarError } from '../../shared/src/protocol.ts';
import { readAvatarUpload } from './avatarImage.ts';
import type { AvatarImage } from './avatarImage.ts';
import { WORLD_CHAT } from './store/allianceStore.ts';
import { dmOfChat } from './store/dmStore.ts';
import type { Store } from './store/store.ts';

/**
 * Avatars of players (Р-146): a stock picture, a picture of one's own, or a photo from Telegram.
 * Choosing is free; uploads are counted per day. A player reports the picture of another one from
 * the castle on the map or from a message in a chat; the owner looks at it with the admin tool and
 * puts the avatar back to the letter (`admin.ts`). No rule punishes anybody by itself.
 */

export interface AvatarContext {
  store: Store;
  now: () => number;
  act: <T>(fn: () => T) => T;
  seen: (playerId: number) => void;
  requirePlayer: (playerId: number) => unknown;
  canSee: (playerId: number, x: number, y: number) => boolean;
  /** The smallest profile photo of the Telegram user at least 128 pixels wide, as JPEG; null when there is none. Absent without a bot. */
  telegramPhoto?: (telegramId: number) => Promise<Uint8Array | null>;
}

export type AvatarOutcome = { ok: true } | { ok: false; reason: AvatarError };

export interface AvatarActions {
  /** Shows a stock avatar, or the letter for null. */
  choose(playerId: number, avatar: unknown): AvatarOutcome;
  /** Shows a picture of the player's own, sent as a `data:` address. */
  upload(playerId: number, image: unknown): AvatarOutcome;
  /** The player's Telegram photo as a `data:` address: the page crops it and uploads it like any picture. */
  telegramPhoto(playerId: number): Promise<{ ok: true; image: string } | { ok: false; reason: AvatarError }>;
  /** An uploaded picture by its key, for `/avatars/<key>`. */
  image(key: string): AvatarImage | null;
  /** Reports the picture of the owner of the castle on (x, y), or of the writer of a chat message. */
  report(playerId: number, target: { x?: unknown; y?: unknown; message?: unknown }): AvatarOutcome;
}

const DAY_MS = 24 * 3600_000;

/** The avatars of the writers of some messages: each writer is asked for once. */
export function avatarsOf(store: Store, rows: readonly { playerId: number }[]): Map<number, string | null> {
  const avatars = new Map<number, string | null>();
  for (const row of rows) if (!avatars.has(row.playerId)) avatars.set(row.playerId, store.avatars.of(row.playerId));
  return avatars;
}
const isTile = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

export function createAvatarActions(ctx: AvatarContext): AvatarActions {
  const { store, now } = ctx;
  const refuse = (reason: AvatarError): { ok: false; reason: AvatarError } => ({ ok: false, reason });

  /** Whose picture a report names: the owner of a castle the player sees, or the writer of a message he can read. */
  function targetOf(playerId: number, target: { x?: unknown; y?: unknown; message?: unknown }): number | null {
    if (target.message !== undefined) {
      const message = isId(target.message) ? store.chatMessage(target.message) : null;
      if (!message) return null;
      if (message.allianceId !== WORLD_CHAT) {
        const dm = dmOfChat(message.allianceId);
        if (dm !== null) {
          const chat = store.dms.get(dm);
          if (!chat || (chat.low !== playerId && chat.high !== playerId)) return null;
        } else if (store.alliances.membership(playerId)?.allianceId !== message.allianceId) {
          return null;
        }
      }
      return message.playerId;
    }
    if (!isTile(target.x) || !isTile(target.y)) return null;
    // Under the fog of war there is nothing to report, and the answer does not say whether a castle is there.
    if (!ctx.canSee(playerId, target.x, target.y)) return null;
    return store.cityAt(target.x, target.y)?.playerId ?? null;
  }

  return {
    choose(playerId, avatar) {
      ctx.seen(playerId);
      if (avatar !== null && !isStockAvatar(avatar)) return refuse('bad_avatar');
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        store.avatars.set(playerId, avatar);
        return { ok: true };
      });
    },

    upload(playerId, raw) {
      ctx.seen(playerId);
      const image = readAvatarUpload(raw);
      if (!image) return refuse('bad_image');
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        const at = now();
        const banned = store.avatars.bannedUntil(playerId);
        if (banned !== null && banned > at) return refuse('upload_closed');
        if (store.avatars.uploadsSince(playerId, at - DAY_MS) >= AVATAR_UPLOADS_PER_DAY) return refuse('too_many');
        const key = randomBytes(8).toString('hex');
        store.avatars.addImage(playerId, key, image, at);
        store.avatars.set(playerId, `u:${key}`);
        return { ok: true };
      });
    },

    async telegramPhoto(playerId) {
      ctx.seen(playerId);
      const telegramId = store.accounts.telegramOf(playerId);
      if (telegramId === null || !ctx.telegramPhoto) return refuse('no_photo');
      const bytes = await ctx.telegramPhoto(telegramId);
      if (!bytes) return refuse('no_photo');
      return { ok: true, image: `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}` };
    },

    image(key) {
      return /^[0-9a-f]{16}$/.test(key) ? store.avatars.image(key) : null;
    },

    report(playerId, target) {
      ctx.seen(playerId);
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        const author = targetOf(playerId, target);
        if (author === null) return refuse('no_player');
        if (author === playerId) return refuse('self');
        const key = uploadKey(store.avatars.of(author));
        // Stock pictures and letters are the game's own: nothing to report.
        if (key === null) return refuse('not_uploaded');
        store.avatars.report(key, author, playerId, now());
        return { ok: true };
      });
    },
  };
}
