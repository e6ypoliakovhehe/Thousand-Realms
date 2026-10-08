import { AVATAR_PX } from '../../../shared/src/avatars.ts';
import type { TelegramCall } from './payments.ts';

/**
 * The player's Telegram profile photo for his avatar (Р-147). The bot asks for the newest photo,
 * takes its smallest size that is still at least AVATAR_PX wide and downloads it. The page then crops
 * and shrinks it and uploads it like any picture, so it passes the same checks.
 */

/** A photo larger than this is not downloaded: Telegram's small sizes are a few kilobytes. */
export const TELEGRAM_PHOTO_MAX_BYTES = 200_000;

interface PhotoSize {
  file_id: string;
  width: number;
  height: number;
}

/** `download` gets a file by its Telegram path; the bot token stays inside it. */
export function createTelegramPhoto(call: TelegramCall, download: (filePath: string) => Promise<Uint8Array | null>): (telegramId: number) => Promise<Uint8Array | null> {
  return async (telegramId) => {
    const photos = await call('getUserProfilePhotos', { user_id: telegramId, limit: 1 });
    const sizes = (photos.result as { photos?: PhotoSize[][] } | null)?.photos?.[0];
    if (!photos.ok || !Array.isArray(sizes) || sizes.length === 0) return null;
    const byWidth = [...sizes].sort((a, b) => a.width - b.width);
    const size = byWidth.find((s) => s.width >= AVATAR_PX && s.height >= AVATAR_PX) ?? byWidth[byWidth.length - 1]!;
    const file = await call('getFile', { file_id: size.file_id });
    const path = (file.result as { file_path?: unknown } | null)?.file_path;
    if (!file.ok || typeof path !== 'string' || !/^[\w./-]{1,200}$/.test(path)) return null;
    const bytes = await download(path);
    // Telegram keeps profile photos as JPEG.
    if (!bytes || bytes.length > TELEGRAM_PHOTO_MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    return bytes;
  };
}

/** Downloads a file of the bot by its path. */
export function telegramDownload(botToken: string, fetchImpl: typeof fetch = fetch): (filePath: string) => Promise<Uint8Array | null> {
  return async (filePath) => {
    try {
      const response = await fetchImpl(`https://api.telegram.org/file/bot${botToken}/${filePath}`, { signal: AbortSignal.timeout(15_000) });
      if (response.status !== 200) return null;
      const body = new Uint8Array(await response.arrayBuffer());
      return body.length <= TELEGRAM_PHOTO_MAX_BYTES ? body : null;
    } catch {
      return null;
    }
  };
}
