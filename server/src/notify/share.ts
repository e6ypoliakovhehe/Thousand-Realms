import { t, withLang } from '../../../shared/src/i18n.ts';
import type { Lang } from '../../../shared/src/i18n.ts';
import type { TelegramCall } from './payments.ts';

/**
 * A ready invitation for a friend (backlog З-7и): the bot prepares a message with the game's
 * picture, a line of text and a «Играть» button that carries the player's invitation link, and
 * the page hands it to Telegram's own "send to a chat" window (`shareMessage`). Telegram keeps a
 * prepared message for a while; the same one is handed out again until shortly before it expires.
 */

/** Text of the message, in Russian: it is translated when read, in the player's language. */
const INVITE_TEXT = 'Играем вместе в Thousand Realms: замок, войско и альянсы на одной карте. По этой ссылке в новом замке ждёт подарок.';
/** A prepared message is not handed out this close to its end: the player may still be choosing a chat. */
const SPARE_MS = 10 * 60_000;

export interface InviteShare {
  /** The id of a prepared message for `shareMessage`, or null when Telegram did not prepare one. */
  prepare(telegramId: number, link: string, lang: Lang): Promise<string | null>;
}

export function createInviteShare(deps: { call: TelegramCall; appUrl: string; now: () => number; log?: (message: string) => void }): InviteShare {
  const prepared = new Map<string, { id: string; until: number }>();

  return {
    async prepare(telegramId, link, lang) {
      const key = `${telegramId}|${lang}|${link}`;
      const now = deps.now();
      const kept = prepared.get(key);
      if (kept && kept.until > now) return kept.id;
      for (const [k, v] of prepared) if (v.until <= now) prepared.delete(k);
      const photo = new URL(`/client/share/invite-${lang}.jpg`, deps.appUrl).href;
      const result = await deps.call('savePreparedInlineMessage', {
        user_id: telegramId,
        result: {
          type: 'photo',
          id: 'invite',
          photo_url: photo,
          thumbnail_url: photo,
          photo_width: 1280,
          photo_height: 720,
          caption: withLang(lang, () => t(INVITE_TEXT)),
          reply_markup: { inline_keyboard: [[{ text: withLang(lang, () => t('Играть')), url: link }]] },
        },
        allow_user_chats: true,
        allow_group_chats: true,
        allow_channel_chats: true,
      });
      const answer = result.result as { id?: unknown; expiration_date?: unknown } | null;
      if (!result.ok || typeof answer?.id !== 'string') {
        deps.log?.(`bot: an invitation message was not prepared (${result.description})`);
        return null;
      }
      const until = typeof answer.expiration_date === 'number' ? answer.expiration_date * 1000 - SPARE_MS : now;
      if (until > now) prepared.set(key, { id: answer.id, until });
      return answer.id;
    },
  };
}
