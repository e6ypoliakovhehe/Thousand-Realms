import { CHAT_MAX, cleanText } from '../../shared/src/alliance.ts';
import type { Balance } from '../../shared/src/balance/types.ts';
import type { ChatMessageView, DmChatView, DmError } from '../../shared/src/protocol.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { WORLD_CHAT } from './store/allianceStore.ts';
import { chatOfDm, dmOfChat } from './store/dmStore.ts';
import type { DmListRow, DmRow } from './store/dmStore.ts';
import type { Store } from './store/store.ts';
import { avatarsOf } from './avatars.ts';
import { avatarField } from '../../shared/src/avatars.ts';

/**
 * Private conversations of two players (Р-142). A part of the game, like the alliances: it runs inside
 * the game's own step (`act`). A conversation is opened from the other player's castle on the map or
 * from his word in the world chat or the alliance chat; the page never learns the other player's id,
 * only the conversation's. Either side may close the way for the other one; complaints and the owner's
 * commands are the same as in the other chats, and nothing is punished without the owner.
 */

export interface DmContext {
  store: Store;
  balance: Balance;
  now: () => number;
  act: <T>(fn: () => T) => T;
  seen: (playerId: number) => void;
  requirePlayer: (playerId: number) => { name: string };
  tell: (playerId: number, event: NotifyEvent) => void;
  canSee: (playerId: number, x: number, y: number) => boolean;
}

export type DmOutcome<T> = ({ ok: true } & T) | { ok: false; reason: DmError };

export interface DmActions {
  list(playerId: number): DmChatView[];
  /** Opens a conversation with the owner of the castle on (x, y). */
  openAt(playerId: number, x: unknown, y: unknown): DmOutcome<{ chat: DmChatView }>;
  /** Opens a conversation with the writer of a message the player can read in the world chat or his alliance's. */
  openByMessage(playerId: number, messageId: unknown): DmOutcome<{ chat: DmChatView }>;
  say(playerId: number, chatId: unknown, text: unknown): DmOutcome<{ id: number }>;
  /** Messages newer than `afterId`; the player has read the conversation up to the newest of them. Null: no such conversation of his. */
  messages(playerId: number, chatId: unknown, afterId: unknown): ChatMessageView[] | null;
  block(playerId: number, chatId: unknown, on: unknown): DmOutcome<{ chat: DmChatView }>;
  /** What every screen's answer carries: how many conversations wait to be read. */
  news(playerId: number): { unread: number; lastId: number };
}

/** One player writes to private conversations no more often than this. */
const DM_GAP_MS = 1500;
/** New conversations one player may open in a day: a sender of advertisements soon runs out of them. */
const NEW_PER_DAY = 20;
const DAY_MS = 24 * 3600_000;
const LIST_LIMIT = 50;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
const isTile = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function createDmActions(ctx: DmContext): DmActions {
  const { store, balance, now } = ctx;
  const db = store.dms;
  const refuse = (reason: DmError): { ok: false; reason: DmError } => ({ ok: false, reason });

  const peerOf = (chat: DmRow, playerId: number): number => (chat.low === playerId ? chat.high : chat.low);
  const isSide = (chat: DmRow, playerId: number): boolean => chat.low === playerId || chat.high === playerId;

  function chatOf(playerId: number, chatId: unknown): DmRow | null {
    const chat = isId(chatId) ? db.get(chatId) : null;
    return chat && isSide(chat, playerId) ? chat : null;
  }

  const fromRow = (playerId: number, row: DmListRow): DmChatView => ({
    id: row.id,
    name: row.peerName,
    ...avatarField(store.avatars.of(row.peerId)),
    text: row.lastText,
    at: row.lastAt,
    mine: row.lastMine,
    unread: row.unread,
    blocked: db.blocks(playerId, row.peerId),
  });

  /** The conversation as the player sees it in his list, even while it is empty. */
  function viewOf(playerId: number, chat: DmRow): DmChatView {
    const row = db.listOf(playerId, LIST_LIMIT).find((r) => r.id === chat.id);
    if (row) return fromRow(playerId, row);
    const peer = peerOf(chat, playerId);
    return { id: chat.id, name: store.getPlayer(peer)?.name ?? '', ...avatarField(store.avatars.of(peer)), text: '', at: chat.lastAt, mine: false, unread: false, blocked: db.blocks(playerId, peer) };
  }

  function open(playerId: number, peer: number): DmOutcome<{ chat: DmChatView }> {
    if (peer === playerId) return refuse('self');
    if (!store.getPlayer(peer)) return refuse('no_player');
    if (!db.between(playerId, peer) && db.openedSince(playerId, now() - DAY_MS) >= NEW_PER_DAY) return refuse('too_many_new');
    return { ok: true, chat: viewOf(playerId, db.open(playerId, peer, now())) };
  }

  return {
    list(playerId) {
      ctx.seen(playerId);
      return db.listOf(playerId, LIST_LIMIT).map((row) => fromRow(playerId, row));
    },

    openAt(playerId, x, y) {
      ctx.seen(playerId);
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        if (!isTile(x) || !isTile(y)) return refuse('bad_target');
        // Under the fog nothing is told, not even whether a castle stands there.
        if (!ctx.canSee(playerId, x, y)) return refuse('fogged');
        const castle = store.castlesIn(x, y, x, y, now())[0];
        if (!castle) return refuse('no_player');
        return open(playerId, castle.playerId);
      });
    },

    openByMessage(playerId, messageId) {
      ctx.seen(playerId);
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        const message = isId(messageId) ? store.chatMessage(messageId) : null;
        if (!message) return refuse('no_player');
        // The world chat is read by all, an alliance's chat only by its members.
        if (message.allianceId !== WORLD_CHAT) {
          const dm = dmOfChat(message.allianceId);
          if (dm !== null) {
            if (!chatOf(playerId, dm)) return refuse('no_player');
          } else if (store.alliances.membership(playerId)?.allianceId !== message.allianceId) {
            return refuse('no_player');
          }
        }
        return open(playerId, message.playerId);
      });
    },

    say(playerId, chatId, rawText) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const player = ctx.requirePlayer(playerId);
        const chat = chatOf(playerId, chatId);
        if (!chat) return refuse('no_chat');
        const text = cleanText(rawText, CHAT_MAX);
        if (!text) return refuse('bad_text');
        const muted = store.sanctions(playerId).mutedUntil;
        if (muted !== null && muted > now()) return refuse('muted');
        const peer = peerOf(chat, playerId);
        if (db.blocks(playerId, peer)) return refuse('you_blocked');
        if (db.blocks(peer, playerId)) return refuse('blocked');
        const last = db.lastSaidAt(playerId);
        // A clock that stepped back must not silence a player for ever.
        if (last !== null && now() >= last && now() - last < DM_GAP_MS) return refuse('too_fast');
        const id = store.alliances.addMessage(chatOfDm(chat.id), playerId, player.name, text, now(), balance.alliance.chatKeep);
        db.noteMessage(chat.id, id, playerId, now());
        // Only who is away hears it from the bot, and never the words themselves.
        ctx.tell(peer, { kind: 'letter', fromName: player.name });
        return { ok: true, id };
      });
    },

    messages(playerId, chatId, afterId) {
      ctx.seen(playerId);
      const chat = chatOf(playerId, chatId);
      if (!chat) return null;
      const after = isTile(afterId) ? afterId : 0;
      const messages = store.alliances.messagesOf(chatOfDm(chat.id), after, balance.alliance.chatKeep);
      const newest = messages[messages.length - 1]?.id ?? 0;
      if (newest > (chat.low === playerId ? chat.lowRead : chat.highRead)) ctx.act(() => db.markRead(chat.id, playerId, newest));
      const avatars = avatarsOf(store, messages);
      return messages.map((m) => ({ id: m.id, name: m.name, ...avatarField(avatars.get(m.playerId)), text: m.text, at: m.at, mine: m.playerId === playerId }));
    },

    block(playerId, chatId, on) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const chat = chatOf(playerId, chatId);
        if (!chat) return refuse('no_chat');
        if (typeof on !== 'boolean') return refuse('bad_target');
        db.setBlock(playerId, peerOf(chat, playerId), on, now());
        return { ok: true, chat: viewOf(playerId, chat) };
      });
    },

    news(playerId) {
      const { chats, lastId } = db.unread(playerId);
      return { unread: chats, lastId };
    },
  };
}
