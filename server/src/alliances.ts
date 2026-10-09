import {
  CHAT_MAX,
  NOTICE_MAX,
  allianceNameKey,
  applyHelp,
  askHelp,
  closeHelp,
  canFound,
  canKick,
  canManage,
  cleanAllianceName,
  cleanAllianceTag,
  cleanText,
  canSetRank,
  isAllianceRank,
  isHelpKind,
  LEADER_RANK,
  NEWCOMER_RANK,
  upgradeCenter,
} from '../../shared/src/alliance.ts';
import { addAllyPoints, giftBlock, helpReward } from '../../shared/src/allianceShop.ts';
import type { AllianceRank } from '../../shared/src/alliance.ts';
import type { Balance, BuildingId, ResearchId } from '../../shared/src/balance/types.ts';
import { addBag, advance } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { MAP_SIZE } from '../../shared/src/map/constants.ts';
import { flagBlock, flagLimit } from '../../shared/src/territory.ts';
import type { Flag } from '../../shared/src/territory.ts';
import { fortSiteAt, holdPct } from '../../shared/src/forts.ts';
import type { FortType } from '../../shared/src/forts.ts';
import type { AllianceError, AllianceInfo, AllianceView, ChatMessageView, HelpView, MyAlliance } from '../../shared/src/protocol.ts';
import type { NotifyEvent } from './notify/messages.ts';
import { WORLD_CHAT } from './store/allianceStore.ts';
import { dmOfChat } from './store/dmStore.ts';
import type { AllianceListRow, HelpRow, PointsKind } from './store/allianceStore.ts';
import type { TransferRow } from './store/anticheatStore.ts';
import type { Store } from './store/store.ts';
import { avatarsOf } from './avatars.ts';
import { avatarField } from '../../shared/src/avatars.ts';

/**
 * Alliances on the server: founding, joining and leaving, ranks, help with orders, the chat.
 * A part of the game: it runs inside the game's own step (`act`), so everything an action
 * reads and writes is one transaction, and due events of the world are settled first.
 */

export interface AllianceContext {
  store: Store;
  balance: Balance;
  now: () => number;
  /** Runs a player's action as one step of the game (see `act` in game.ts). */
  act: <T>(fn: () => T) => T;
  /** The player is here right now. */
  seen: (playerId: number) => void;
  /** Settles the events of the world that are due. */
  settle: () => void;
  /** Saves a city the way the game does: its owner is told about orders that have ended. */
  saveCity: (playerId: number, city: CityState, at: number) => void;
  /** Queues a message of the bot; it leaves after the step is saved. */
  tell: (playerId: number, event: NotifyEvent) => void;
  /** Writes down how one player made another stronger (Р-101). The journal never stops the game. */
  noteTransfer: (row: TransferRow) => void;
  /** The player is no ally of anybody any more: reinforcements between him and the others go home. */
  partWays: (playerId: number) => void;
  /** The player has joined an alliance: its forts raise his production from now on. */
  joined: (playerId: number) => void;
  /** The forts held by alliances, as banners that paint the land (Р-088). */
  fortFlags: () => Flag[];
  /** Throws if the player does not exist. */
  requirePlayer: (playerId: number) => { name: string };
  /** The static tile of the map at (x, y), inside the map. */
  tileAt: (x: number, y: number) => number;
  /** Can the player see the tile through the fog of war (Р-106)? */
  canSee: (playerId: number, x: number, y: number) => boolean;
}

export type AllianceOutcome = { ok: true; view: AllianceView } | { ok: false; reason: AllianceError };
export type ChatOutcome = { ok: true; id: number } | { ok: false; reason: AllianceError };
export type HelpAllOutcome = { ok: true; view: AllianceView; helped: number } | { ok: false; reason: AllianceError };

export interface AllianceActions {
  view(playerId: number): AllianceView;
  /** The player's alliance in short, for the answers every screen gets. */
  mine(playerId: number): MyAlliance | null;
  /** Are the two players in one alliance? */
  allied(a: number, b: number): boolean;
  /**
   * Does a march sent at `departAt` turn back from the target without a fight? Only when its owner
   * has come over to the target's alliance after sending it. A target who joins the alliance of
   * an army already on its way is not saved by that: otherwise joining would be a free shield.
   */
  turnsBack(ownerId: number, targetId: number, departAt: number): boolean;
  list(playerId: number, query: unknown): AllianceInfo[];
  create(playerId: number, name: unknown, tag: unknown, open: unknown): AllianceOutcome;
  /** Joins an open alliance at once; asks to join a closed one. */
  join(playerId: number, allianceId: unknown): AllianceOutcome;
  /** Takes back a request to join. */
  withdraw(playerId: number, allianceId: unknown): AllianceOutcome;
  leave(playerId: number): AllianceOutcome;
  kick(playerId: number, x: unknown, y: unknown): AllianceOutcome;
  setRank(playerId: number, x: unknown, y: unknown, rank: unknown): AllianceOutcome;
  transfer(playerId: number, x: unknown, y: unknown): AllianceOutcome;
  accept(playerId: number, x: unknown, y: unknown): AllianceOutcome;
  decline(playerId: number, x: unknown, y: unknown): AllianceOutcome;
  settings(playerId: number, open: unknown, notice: unknown): AllianceOutcome;
  askHelp(playerId: number, kind: unknown): AllianceOutcome;
  help(playerId: number, helpId: unknown): AllianceOutcome;
  helpAll(playerId: number): HelpAllOutcome;
  /** The leader or an officer raises the alliance centre by one level for trophies from the treasury. */
  upgradeCenter(playerId: number): AllianceOutcome;
  /** Trophies of a killed boss go to the treasury of the alliance. */
  addTrophies(allianceId: number, trophies: number): void;
  /** Alliance points the alliance earned go to its treasury (Р-143); `earnerId` is who earned them. */
  earnPoints(allianceId: number, kind: Exclude<PointsKind, 'gift'>, amount: number, earnerId: number): void;
  /** The leader gives points from the treasury to the member on (x, y). */
  givePoints(playerId: number, x: unknown, y: unknown, amount: unknown): AllianceOutcome;
  /** The leader gives each member, himself included, the same number of points from the treasury. */
  givePointsAll(playerId: number, amount: unknown): AllianceOutcome;
  say(playerId: number, text: unknown): ChatOutcome;
  /** The player reports a message of his alliance's chat, of the world chat or of his private conversation to the owner of the game. */
  report(playerId: number, messageId: unknown): { ok: true } | { ok: false; reason: AllianceError };
  messages(playerId: number, afterId: unknown): ChatMessageView[] | null;
  /** The world chat: every player reads it and writes to it, alliance or not. */
  sayWorld(playerId: number, text: unknown): ChatOutcome;
  worldMessages(playerId: number, afterId: unknown): ChatMessageView[];
  /** A leader or an officer puts up a banner of the alliance on (x, y), paying from his own city (Р-087). */
  placeFlag(playerId: number, x: unknown, y: unknown): AllianceOutcome;
  /** A leader or an officer pulls down a banner of the alliance: at once, nothing is paid back. */
  removeFlag(playerId: number, flagId: unknown): AllianceOutcome;
}

/** Requests to join one player may have open at once, and one alliance may have waiting. */
const MAX_OWN_REQUESTS = 5;
const MAX_WAITING = 100;
const LIST_LIMIT = 30;
/** A player writes to the chat no more often than this. */
const CHAT_GAP_MS = 1500;
/** The world chat is read by everybody: one player writes to it no more often than this. */
const WORLD_GAP_MS = 5000;

const isTile = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function createAllianceActions(ctx: AllianceContext): AllianceActions {
  const { store, balance, now } = ctx;
  const db = store.alliances;

  const info = (row: AllianceListRow): AllianceInfo => ({
    id: row.id,
    name: row.name,
    tag: row.tag,
    open: row.open,
    members: row.members,
    maxMembers: balance.alliance.maxMembers,
    leaderName: row.leaderName,
  });

  function helpView(row: HelpRow, viewerId: number, given: Set<number>): HelpView {
    const what =
      row.kind === 'build' ? balance.buildings[row.what as BuildingId]?.name : balance.research[row.what as ResearchId]?.name;
    return {
      id: row.id,
      ownerName: row.ownerName,
      kind: row.kind,
      what: what ?? row.what,
      level: row.level,
      count: row.count,
      max: row.max,
      finishAt: row.finishAt,
      mine: row.playerId === viewerId,
      helped: given.has(row.id),
    };
  }

  function viewOf(playerId: number): AllianceView {
    const at = now();
    const record = store.getCity(playerId);
    const founding = record ? canFound(advance(record.city, balance, at), balance) : false;
    const membership = db.membership(playerId);
    const row = membership ? db.byId(membership.allianceId) : null;
    if (!membership || !row) return { now: at, alliance: null, applied: db.appliedTo(playerId), canFound: founding };
    const members = db.members(row.id);
    const helps = db.helpsOf(row.id, at);
    const given = db.helpedBy(playerId, helps.map((h) => h.id));
    return {
      now: at,
      alliance: {
        id: row.id,
        name: row.name,
        tag: row.tag,
        open: row.open,
        members: members.length,
        maxMembers: balance.alliance.maxMembers,
        leaderName: members.find((m) => m.rank === LEADER_RANK)?.name ?? '',
        notice: row.notice,
        rank: membership.rank,
        roster: members.map((m) => ({ name: m.name, ...avatarField(store.avatars.of(m.playerId)), rank: m.rank, x: m.x, y: m.y, castleLevel: m.castleLevel, me: m.playerId === playerId })),
        requests: canManage(membership.rank)
          ? db.requestsOf(row.id).map((r) => ({ name: r.name, x: r.x, y: r.y, castleLevel: r.castleLevel }))
          : [],
        helps: helps.map((h) => helpView(h, playerId, given)),
        flags: db.flagsOf(row.id).map((f) => ({ id: f.id, x: f.x, y: f.y, readyAt: f.readyAt })),
        flagLimit: flagLimit(balance, members.length),
        forts: heldForts(row.id),
        fortPct: holdPct(balance, heldForts(row.id).map((fort) => fort.type)),
        centerLevel: row.centerLevel,
        trophies: row.trophies,
        points: row.points,
        pointsLog: db.pointsLog(row.id),
      },
      applied: [],
      canFound: founding,
    };
  }

  const done = (playerId: number): AllianceOutcome => ({ ok: true, view: viewOf(playerId) });
  const refuse = (reason: AllianceError): { ok: false; reason: AllianceError } => ({ ok: false, reason });

  /** Writes the player's words to a chat: its own alliance's or the world's. */
  function write(playerId: number, chatId: number, rawText: unknown, gapMs: number): ChatOutcome {
    const player = ctx.requirePlayer(playerId);
    const text = cleanText(rawText, CHAT_MAX);
    if (!text) return refuse('bad_text');
    // The owner closed the chat to him for a while.
    const muted = store.sanctions(playerId).mutedUntil;
    if (muted !== null && muted > now()) return refuse('muted');
    const last = db.lastMessageAt(chatId, playerId);
    // A clock that stepped back must not silence a player for ever.
    if (last !== null && now() >= last && now() - last < gapMs) return refuse('too_fast');
    const id = db.addMessage(chatId, playerId, player.name, text, now(), balance.alliance.chatKeep);
    return { ok: true, id };
  }

  function read(playerId: number, chatId: number, afterId: unknown): ChatMessageView[] {
    const after = isTile(afterId) ? afterId : 0;
    const messages = db.messagesOf(chatId, after, balance.alliance.chatKeep);
    const avatars = avatarsOf(store, messages);
    return messages.map((m) => ({ id: m.id, name: m.name, ...avatarField(avatars.get(m.playerId)), text: m.text, at: m.at, mine: m.playerId === playerId }));
  }

  /** The forts the alliance holds, from the oldest capture. */
  function heldForts(allianceId: number): { x: number; y: number; type: FortType; takenAt: number | null }[] {
    return store
      .forts()
      .filter((row) => row.allianceId === allianceId)
      .flatMap((row) => {
        const site = fortSiteAt(row.x, row.y);
        return site ? [{ x: site.x, y: site.y, type: site.type, takenAt: row.takenAt }] : [];
      })
      .sort((a, b) => (a.takenAt ?? 0) - (b.takenAt ?? 0));
  }

  /** Whose castle stands on the tile, if anybody's. */
  function ownerAt(x: unknown, y: unknown): number | null {
    if (!isTile(x) || !isTile(y)) return null;
    return store.cityAt(x, y)?.playerId ?? null;
  }

  /**
   * The player is out of his alliance: his requests for help go with him. His running orders keep
   * their marks, closed: an order is asked about once, however many times its owner changes alliances.
   */
  function detach(playerId: number): void {
    db.removeMember(playerId);
    db.removeHelpsOf(playerId);
    ctx.partWays(playerId);
    const record = store.getCity(playerId);
    if (!record) return;
    const at = now();
    const current = advance(record.city, balance, at);
    const closed = closeHelp(current);
    if (closed !== current) ctx.saveCity(playerId, closed, at);
  }

  /** One ally helps with one request. False when there was nothing left to help with. */
  function give(row: HelpRow, helperId: number): boolean {
    const at = now();
    const record = store.getCity(row.playerId);
    const applied = record ? applyHelp(advance(record.city, balance, at), balance, row.kind, row.startedAt, at) : null;
    if (!applied) {
      db.removeHelp(row.id);
      return false;
    }
    ctx.saveCity(row.playerId, applied.city, at);
    db.markHelpGiven(row.id, helperId);
    // For the search of second accounts (Р-101): only written down.
    ctx.noteTransfer({ at, kind: 'help', fromId: helperId, toId: row.playerId, amount: 1 });
    // The helper's own count, for the day's tasks, and his own alliance points for it, up to a cap a day (Р-143).
    const helper = store.getCity(helperId);
    if (helper) ctx.saveCity(helperId, helpReward({ ...helper.city, helpsGiven: (helper.city.helpsGiven ?? 0) + 1 }, balance, at), at);
    if (applied.count >= applied.max || applied.finishAt <= at) db.removeHelp(row.id);
    else db.bumpHelp(row.id, applied.finishAt, applied.count);
    return true;
  }

  /** The action of a member on another member: both found, both in one alliance. */
  function pair(playerId: number, x: unknown, y: unknown): { ok: true; allianceId: number; rank: AllianceRank; targetId: number; targetRank: AllianceRank } | { ok: false; reason: AllianceError } {
    const mine = db.membership(playerId);
    if (!mine) return refuse('not_in_alliance');
    const targetId = ownerAt(x, y);
    const theirs = targetId === null ? null : db.membership(targetId);
    if (targetId === null || !theirs || theirs.allianceId !== mine.allianceId || targetId === playerId) return refuse('no_member');
    return { ok: true, allianceId: mine.allianceId, rank: mine.rank, targetId, targetRank: theirs.rank };
  }

  return {
    view(playerId) {
      ctx.seen(playerId);
      ctx.requirePlayer(playerId);
      ctx.settle();
      return viewOf(playerId);
    },

    mine(playerId) {
      const membership = db.membership(playerId);
      const row = membership ? db.byId(membership.allianceId) : null;
      if (!membership || !row) return null;
      const news = db.news(row.id, playerId, now());
      return {
        id: row.id,
        name: row.name,
        tag: row.tag,
        rank: membership.rank,
        toHelp: news.toHelp,
        waiting: canManage(membership.rank) ? news.waiting : 0,
        lastMessageId: news.lastMessageId,
        centerLevel: row.centerLevel,
      };
    },

    allied(a, b) {
      const first = db.membership(a);
      return first !== null && first.allianceId === db.membership(b)?.allianceId;
    },

    turnsBack(ownerId, targetId, departAt) {
      const owner = db.membership(ownerId);
      return owner !== null && owner.allianceId === db.membership(targetId)?.allianceId && owner.joinedAt > departAt;
    },

    list(playerId, query) {
      ctx.seen(playerId);
      ctx.requirePlayer(playerId);
      const text = typeof query === 'string' ? Array.from(query).slice(0, 20).join('') : '';
      return db.list(allianceNameKey(text), LIST_LIMIT).map(info);
    },

    create(playerId, rawName, rawTag, open) {
      ctx.seen(playerId);
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        if (db.membership(playerId)) return refuse('in_alliance');
        if (open !== undefined && typeof open !== 'boolean') return refuse('bad_text');
        const record = store.getCity(playerId);
        if (!record || !canFound(advance(record.city, balance, now()), balance)) return refuse('no_embassy');
        const name = cleanAllianceName(rawName);
        if (!name) return refuse('bad_name');
        const tag = cleanAllianceTag(rawTag);
        if (!tag) return refuse('bad_tag');
        const nameKey = allianceNameKey(name);
        if (db.nameTaken(nameKey)) return refuse('name_taken');
        const tagKey = allianceNameKey(tag);
        if (db.tagTaken(tagKey)) return refuse('tag_taken');
        const id = db.create({ name, nameKey, tag, tagKey, open: open !== false, now: now() });
        db.addMember(id, playerId, LEADER_RANK, now());
        db.removeRequestsOf(playerId);
        return done(playerId);
      });
    },

    join(playerId, allianceId) {
      ctx.seen(playerId);
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        if (db.membership(playerId)) return refuse('in_alliance');
        const row = isTile(allianceId) ? db.byId(allianceId) : null;
        if (!row) return refuse('no_alliance');
        if (db.bannedUntil(row.id, playerId, now()) !== null) return refuse('banned');
        if (db.countMembers(row.id) >= balance.alliance.maxMembers) return refuse('full');
        if (row.open) {
          db.addMember(row.id, playerId, NEWCOMER_RANK, now());
          db.removeRequestsOf(playerId);
          ctx.joined(playerId);
          return done(playerId);
        }
        if (db.hasRequest(row.id, playerId)) return refuse('already_applied');
        if (db.appliedTo(playerId).length >= MAX_OWN_REQUESTS) return refuse('too_many_requests');
        if (db.requestsOf(row.id).length >= MAX_WAITING) return refuse('full');
        db.addRequest(row.id, playerId, now());
        return done(playerId);
      });
    },

    withdraw(playerId, allianceId) {
      ctx.seen(playerId);
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        if (!isTile(allianceId) || !db.hasRequest(allianceId, playerId)) return refuse('no_request');
        db.removeRequest(allianceId, playerId);
        return done(playerId);
      });
    },

    leave(playerId) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const membership = db.membership(playerId);
        if (!membership) return refuse('not_in_alliance');
        if (membership.rank === LEADER_RANK) {
          // The leader leaves last: an alliance is never left without one.
          if (db.countMembers(membership.allianceId) > 1) return refuse('leader_must_transfer');
          detach(playerId);
          db.remove(membership.allianceId);
          return done(playerId);
        }
        detach(playerId);
        return done(playerId);
      });
    },

    kick(playerId, x, y) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const found = pair(playerId, x, y);
        if (!found.ok) return found;
        if (!canKick(found.rank, found.targetRank)) return refuse('no_rights');
        const row = db.byId(found.allianceId);
        detach(found.targetId);
        // Shown the door, he does not walk back in through it: an open alliance would otherwise never get rid of anyone.
        db.ban(found.allianceId, found.targetId, now() + balance.alliance.kickBanHours * 3_600_000);
        if (row) ctx.tell(found.targetId, { kind: 'alliance_kicked', alliance: row.name, tag: row.tag });
        return done(playerId);
      });
    },

    setRank(playerId, x, y, rank) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const found = pair(playerId, x, y);
        if (!found.ok) return found;
        // R5 is passed on only whole, by `transfer`.
        if (!isAllianceRank(rank) || rank === LEADER_RANK) return refuse('bad_rank');
        if (!canSetRank(found.rank, found.targetRank, rank)) return refuse('no_rights');
        db.setRank(found.targetId, rank);
        return done(playerId);
      });
    },

    transfer(playerId, x, y) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const found = pair(playerId, x, y);
        if (!found.ok) return found;
        if (found.rank !== LEADER_RANK) return refuse('no_rights');
        // The old leader steps down to R4 first: there are never two.
        db.setRank(playerId, 4);
        db.setRank(found.targetId, LEADER_RANK);
        return done(playerId);
      });
    },

    accept(playerId, x, y) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const membership = db.membership(playerId);
        if (!membership) return refuse('not_in_alliance');
        if (!canManage(membership.rank)) return refuse('no_rights');
        const targetId = ownerAt(x, y);
        if (targetId === null || !db.hasRequest(membership.allianceId, targetId)) return refuse('no_request');
        if (db.membership(targetId)) {
          // He has found another alliance meanwhile.
          db.removeRequestsOf(targetId);
          return refuse('no_request');
        }
        if (db.countMembers(membership.allianceId) >= balance.alliance.maxMembers) return refuse('full');
        db.addMember(membership.allianceId, targetId, NEWCOMER_RANK, now());
        db.removeRequestsOf(targetId);
        ctx.joined(targetId);
        const row = db.byId(membership.allianceId);
        if (row) ctx.tell(targetId, { kind: 'alliance_accepted', alliance: row.name, tag: row.tag });
        return done(playerId);
      });
    },

    decline(playerId, x, y) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const membership = db.membership(playerId);
        if (!membership) return refuse('not_in_alliance');
        if (!canManage(membership.rank)) return refuse('no_rights');
        const targetId = ownerAt(x, y);
        if (targetId === null || !db.hasRequest(membership.allianceId, targetId)) return refuse('no_request');
        db.removeRequest(membership.allianceId, targetId);
        return done(playerId);
      });
    },

    settings(playerId, open, rawNotice) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const membership = db.membership(playerId);
        if (!membership) return refuse('not_in_alliance');
        if (!canManage(membership.rank)) return refuse('no_rights');
        const row = db.byId(membership.allianceId);
        if (!row) return refuse('not_in_alliance');
        const notice = rawNotice === undefined ? row.notice : cleanText(rawNotice, NOTICE_MAX);
        if (notice === null || (open !== undefined && typeof open !== 'boolean')) return refuse('bad_text');
        db.update(row.id, open === undefined ? row.open : open, notice);
        return done(playerId);
      });
    },

    askHelp(playerId, kind) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const membership = db.membership(playerId);
        if (!membership) return refuse('not_in_alliance');
        if (!isHelpKind(kind)) return refuse('no_order');
        const record = store.getCity(playerId);
        if (!record) return refuse('no_order');
        const at = now();
        const city = advance(record.city, balance, at);
        const asked = askHelp(city, balance, kind);
        if (!asked.ok) return refuse(asked.reason);
        const order = kind === 'build' ? city.buildQueue! : city.researchQueue!;
        ctx.saveCity(playerId, asked.city, at);
        db.addHelp({
          allianceId: membership.allianceId,
          playerId,
          kind,
          startedAt: asked.startedAt,
          finishAt: asked.finishAt,
          max: asked.max,
          what: 'building' in order ? order.building : order.research,
          level: order.toLevel,
        });
        return done(playerId);
      });
    },

    help(playerId, helpId) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const membership = db.membership(playerId);
        if (!membership) return refuse('not_in_alliance');
        const row = isTile(helpId) ? db.help(helpId) : null;
        if (!row || row.allianceId !== membership.allianceId) return refuse('no_such_help');
        if (row.playerId === playerId) return refuse('own_help');
        if (db.helpGiven(row.id, playerId)) return refuse('already_helped');
        if (!give(row, playerId)) return refuse('no_such_help');
        return done(playerId);
      });
    },

    helpAll(playerId) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const membership = db.membership(playerId);
        if (!membership) return refuse('not_in_alliance');
        const open = db.helpsOf(membership.allianceId, now());
        const given = db.helpedBy(playerId, open.map((h) => h.id));
        let helped = 0;
        for (const row of open) {
          if (row.playerId === playerId || given.has(row.id)) continue;
          if (give(row, playerId)) helped++;
        }
        return { ok: true, view: viewOf(playerId), helped };
      });
    },

    upgradeCenter(playerId) {
      ctx.seen(playerId);
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        const membership = db.membership(playerId);
        const row = membership ? db.byId(membership.allianceId) : null;
        if (!membership || !row) return refuse('not_in_alliance');
        const result = upgradeCenter(balance, membership.rank, row.centerLevel, row.trophies);
        if (!result.ok) return refuse(result.reason);
        db.setCenter(row.id, result.level, result.trophies);
        return done(playerId);
      });
    },

    addTrophies(allianceId, trophies) {
      if (trophies > 0 && db.byId(allianceId)) db.addTrophies(allianceId, trophies);
    },

    earnPoints(allianceId, kind, amount, earnerId) {
      if (amount <= 0 || !db.byId(allianceId)) return;
      const at = now();
      db.addPoints(allianceId, amount, { at, kind, name: store.getPlayer(earnerId)?.name ?? '', amount });
      // The treasury is the leader's to give, so what a member brings to it is a transfer to the leader
      // for the search of second accounts (Р-153): a leader fed by his own alts and taking the points himself.
      const leader = db.members(allianceId).find((member) => member.rank === LEADER_RANK);
      if (leader && leader.playerId !== earnerId) ctx.noteTransfer({ at, kind: 'earn', fromId: earnerId, toId: leader.playerId, amount });
    },

    givePoints(playerId, x, y, amount) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const mine = db.membership(playerId);
        const row = mine ? db.byId(mine.allianceId) : null;
        if (!mine || !row) return refuse('not_in_alliance');
        // The leader may give to himself too: he is a member like the others.
        const targetId = ownerAt(x, y);
        if (targetId === null || db.membership(targetId)?.allianceId !== row.id) return refuse('no_member');
        const block = giftBlock(mine.rank, row.points, amount, 1);
        if (block) return refuse(block);
        const points = amount as number;
        const target = store.getCity(targetId);
        if (!target) return refuse('no_member');
        const at = now();
        db.addPoints(row.id, -points, { at, kind: 'gift', name: ctx.requirePlayer(targetId).name, amount: points });
        ctx.saveCity(targetId, addAllyPoints(advance(target.city, balance, at), points), at);
        // For the search of second accounts (Р-101): only written down.
        ctx.noteTransfer({ at, kind: 'points', fromId: playerId, toId: targetId, amount: points });
        return done(playerId);
      });
    },

    givePointsAll(playerId, amount) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const mine = db.membership(playerId);
        const row = mine ? db.byId(mine.allianceId) : null;
        if (!mine || !row) return refuse('not_in_alliance');
        const members = db.members(row.id);
        const block = giftBlock(mine.rank, row.points, amount, members.length);
        if (block) return refuse(block);
        const points = amount as number;
        const at = now();
        // A gift to everybody is one line of the journal, with no name.
        db.addPoints(row.id, -points * members.length, { at, kind: 'gift', name: '', amount: points });
        for (const member of members) {
          const target = store.getCity(member.playerId);
          if (!target) continue;
          ctx.saveCity(member.playerId, addAllyPoints(advance(target.city, balance, at), points), at);
          ctx.noteTransfer({ at, kind: 'points', fromId: playerId, toId: member.playerId, amount: points });
        }
        return done(playerId);
      });
    },

    say(playerId, rawText) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const membership = db.membership(playerId);
        if (!membership) return refuse('not_in_alliance');
        return write(playerId, membership.allianceId, rawText, CHAT_GAP_MS);
      });
    },

    sayWorld(playerId, rawText) {
      ctx.seen(playerId);
      return ctx.act(() => write(playerId, WORLD_CHAT, rawText, WORLD_GAP_MS));
    },

    report(playerId, messageId) {
      ctx.seen(playerId);
      return ctx.act(() => {
        const message = isTile(messageId) ? store.chatMessage(messageId) : null;
        if (!message) return refuse('no_message');
        // The world chat is open to all; an alliance's one only to its members, a private conversation
        // only to its two sides (Р-142): the others never saw it.
        const dm = dmOfChat(message.allianceId);
        if (dm !== null) {
          const chat = store.dms.get(dm);
          if (!chat || (chat.low !== playerId && chat.high !== playerId)) return refuse('no_message');
        } else if (message.allianceId !== WORLD_CHAT) {
          const membership = db.membership(playerId);
          if (!membership) return refuse('not_in_alliance');
          if (message.allianceId !== membership.allianceId) return refuse('no_message');
        }
        if (message.playerId === playerId) return refuse('own_message');
        const kept = store.addComplaint({
          messageId: message.id,
          allianceId: message.allianceId,
          reporterId: playerId,
          authorId: message.playerId,
          authorName: message.name,
          text: message.text,
          at: now(),
        });
        return kept ? { ok: true as const } : refuse('already_reported');
      });
    },

    messages(playerId, afterId) {
      ctx.seen(playerId);
      const membership = db.membership(playerId);
      if (!membership) return null;
      return read(playerId, membership.allianceId, afterId);
    },

    worldMessages(playerId, afterId) {
      ctx.seen(playerId);
      return read(playerId, WORLD_CHAT, afterId);
    },

    placeFlag(playerId, x, y) {
      ctx.seen(playerId);
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        const membership = db.membership(playerId);
        const record = store.getCity(playerId);
        if (!membership || !record) return refuse('not_in_alliance');
        if (!isTile(x) || !isTile(y)) return refuse('bad_tile');
        if (!ctx.canSee(playerId, x, y)) return refuse('fogged');
        const at = now();
        const city = advance(record.city, balance, at);
        const r = balance.territory.flagRadius;
        // The banners that could paint the tile, and all of the alliance's own: the new one must touch them.
        const near = db.flagsIn(x - r, y - r, x + r, y + r);
        const own = db.flagsOf(membership.allianceId).filter((f) => !near.some((n) => n.id === f.id));
        const inMap = x < MAP_SIZE && y < MAP_SIZE;
        const block = flagBlock(balance, {
          allianceId: membership.allianceId,
          rank: membership.rank,
          members: db.countMembers(membership.allianceId),
          x,
          y,
          tile: inMap ? ctx.tileAt(x, y) : 0,
          occupied: inMap && store.isOccupied(x, y),
          // Held forts paint the land too: a banner may grow the land out of one.
          flags: [...near, ...own, ...ctx.fortFlags()],
          resources: city.resources,
          now: at,
        });
        if (block === 'no_alliance') return refuse('not_in_alliance');
        if (block === 'not_allowed') return refuse('no_rights');
        if (block) return refuse(block);
        const price = Object.fromEntries(Object.entries(balance.territory.flagCost).map(([id, amount]) => [id, -(amount ?? 0)]));
        ctx.saveCity(playerId, { ...city, resources: addBag(city.resources, price) }, at);
        db.addFlag({ allianceId: membership.allianceId, x, y, placedBy: playerId, placedAt: at, readyAt: at + balance.territory.flagBuildSec * 1000 });
        return done(playerId);
      });
    },

    removeFlag(playerId, flagId) {
      ctx.seen(playerId);
      return ctx.act(() => {
        ctx.requirePlayer(playerId);
        const membership = db.membership(playerId);
        if (!membership) return refuse('not_in_alliance');
        if (!canManage(membership.rank)) return refuse('no_rights');
        const flag = isTile(flagId) ? db.flag(flagId) : null;
        if (!flag || flag.allianceId !== membership.allianceId) return refuse('no_such_flag');
        db.removeFlag(flag.id);
        return done(playerId);
      });
    },
  };
}
