import type { Balance } from '../../../shared/src/balance/types.ts';
import { castleOrder } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { fortDef, fortSiteAt } from '../../../shared/src/forts.ts';
import { CHUNK_SIZE } from '../../../shared/src/map/constants.ts';
import type { March } from '../../../shared/src/march.ts';
import type { AllianceStore } from '../store/allianceStore.ts';
import type { AvatarStore } from '../store/avatarStore.ts';
import { dmOfChat } from '../store/dmStore.ts';
import type { DmStore } from '../store/dmStore.ts';
import type { GiftStore } from '../store/giftStore.ts';
import type { Store } from '../store/store.ts';
import type { Live } from './hub.ts';
import type { FogCache } from '../fogCache.ts';

/**
 * The store as the game sees it, telling the live channel what each write changed. The game
 * does not know about the channel: whatever path a change takes (a request, a march event, the
 * plague), it ends in a write here. A write this file does not know is still saved; pages see it
 * at their next safety look. `watch.test.ts` checks that every writing method is wrapped here or
 * named there as one nobody watches: a new writer must do one or the other.
 */

/** Marches that stand at a castle or go to one: its owner sees them in his city. */
const AT_CASTLE = new Set<string>(['attack', 'scout', 'reinforce', 'rally']);

export function watchStore(store: Store, live: Live, balance: Balance, fogs?: FogCache): Store {
  /** What a player's fog is made of changed (Р-106): his own fog and his alliance's are counted anew (fogCache.ts). */
  function fogChanged(playerId: number, allianceId: number | null): void {
    fogs?.dropPlayer(playerId);
    if (allianceId !== null) fogs?.dropAlliance(allianceId);
  }

  /** player → his castle's tile. Kept for the life of the server: a castle moves only by the writes below. */
  const castles = new Map<number, { x: number; y: number }>();
  /** player → what the map shows of his castle, as it was last saved. */
  const looks = new Map<number, string>();

  function castleOf(playerId: number): { x: number; y: number } | null {
    let at = castles.get(playerId);
    if (!at) {
      const record = store.getCity(playerId);
      if (!record) return null;
      at = { x: record.x, y: record.y };
      castles.set(playerId, at);
    }
    return at;
  }

  function castleTile(playerId: number): void {
    const at = castleOf(playerId);
    if (at) live.tile(at.x, at.y);
  }

  /** The owner of the castle on the tile, if there is one. */
  function ownerAt(x: number, y: number): number | null {
    return store.castlesIn(x, y, x, y, 0)[0]?.playerId ?? null;
  }

  function allianceOf(playerId: number): number | null {
    return store.alliances.membership(playerId)?.allianceId ?? null;
  }

  /** The land a banner or a held fort paints (Р-087): every chunk the circle touches is drawn anew. */
  function landChanged(x: number, y: number, radius: number): void {
    const x0 = Math.floor((x - radius) / CHUNK_SIZE) * CHUNK_SIZE;
    const y0 = Math.floor((y - radius) / CHUNK_SIZE) * CHUNK_SIZE;
    for (let cx = x0; cx <= x + radius; cx += CHUNK_SIZE) {
      for (let cy = y0; cy <= y + radius; cy += CHUNK_SIZE) live.tile(cx, cy);
    }
  }

  /** How far the land of the fort on the tile reaches; 0 when there is no fort there. */
  function fortRadius(x: number, y: number): number {
    const site = fortSiteAt(x, y);
    return site ? fortDef(balance, site.type).radius : 0;
  }

  /** A banner went up or came down: the map, the alliance's screen and its fog (Р-106) change. */
  function flagChanged(flag: { allianceId: number; x: number; y: number; placedBy: number }): void {
    live.alliance(flag.allianceId);
    landChanged(flag.x, flag.y, balance.territory.flagRadius);
    live.fog(flag.placedBy, flag.allianceId);
    fogs?.dropAlliance(flag.allianceId);
  }

  /** The player a Stars payment or its refund belongs to: the order's owner, else the payer's own account. */
  function paidPlayer(orderId: number | null, payerId: number): number | null {
    const order = orderId === null ? null : store.starOrder(orderId);
    return order ? order.playerId : store.accounts.playerOfTelegram(payerId);
  }

  function marchChanged(march: March): void {
    live.march(march.playerId, march.fromX, march.fromY, march.toX, march.toY);
    // A scout opens the band along his road (Р-106): sent, arrived or called back, the fog is counted anew.
    if (march.kind === 'scout') fogChanged(march.playerId, allianceOf(march.playerId));
    if (AT_CASTLE.has(march.kind)) {
      const owner = ownerAt(march.toX, march.toY);
      if (owner !== null && owner !== march.playerId) live.player(owner);
    }
    // A guard in an ally's castle changes the room left there, which allies see on the map.
    if (march.kind === 'reinforce') live.tile(march.toX, march.toY);
    if (march.kind === 'rally' || march.rallyId !== undefined) {
      if (march.rallyId !== undefined) {
        const leader = store.getMarch(march.rallyId);
        if (leader) live.player(leader.playerId);
      }
      const alliance = allianceOf(march.playerId);
      if (alliance !== null) live.alliance(alliance);
    }
  }

  function memberChanged(playerId: number, allianceId: number | null): void {
    live.player(playerId);
    if (allianceId !== null) live.alliance(allianceId);
    // The tag and the colour of the banner on the map.
    castleTile(playerId);
    // Allies share what they have seen (Р-106): the fog changes for him and for them.
    live.fog(playerId, null);
    if (allianceId !== null) live.fog(playerId, allianceId);
    fogChanged(playerId, allianceId);
  }

  function helpChanged(helpId: number): void {
    const help = store.alliances.help(helpId);
    if (!help) return;
    live.alliance(help.allianceId);
    live.player(help.playerId);
  }

  const a = store.alliances;
  const alliances: AllianceStore = {
    ...a,
    create(input) {
      const id = a.create(input);
      live.alliance(id);
      return id;
    },
    update(id, open, notice) {
      a.update(id, open, notice);
      live.alliance(id);
    },
    rename(id, name, nameKey, tag, tagKey) {
      a.rename(id, name, nameKey, tag, tagKey);
      live.alliance(id);
      for (const member of a.members(id)) {
        live.player(member.playerId);
        live.tile(member.x, member.y);
      }
    },
    addMember(allianceId, playerId, rank, now) {
      a.addMember(allianceId, playerId, rank, now);
      memberChanged(playerId, allianceId);
    },
    removeMember(playerId) {
      const was = allianceOf(playerId);
      a.removeMember(playerId);
      memberChanged(playerId, was);
    },
    setRank(playerId, rank) {
      a.setRank(playerId, rank);
      memberChanged(playerId, allianceOf(playerId));
    },
    addRequest(allianceId, playerId, now) {
      a.addRequest(allianceId, playerId, now);
      live.alliance(allianceId);
      live.player(playerId);
    },
    removeRequest(allianceId, playerId) {
      a.removeRequest(allianceId, playerId);
      live.alliance(allianceId);
      live.player(playerId);
    },
    removeRequestsOf(playerId) {
      const asked = a.appliedTo(playerId);
      a.removeRequestsOf(playerId);
      for (const id of asked) live.alliance(id);
    },
    addHelp(help) {
      const id = a.addHelp(help);
      live.alliance(help.allianceId);
      return id;
    },
    bumpHelp(id, finishAt, count) {
      a.bumpHelp(id, finishAt, count);
      helpChanged(id);
    },
    removeHelp(id) {
      const help = a.help(id);
      a.removeHelp(id);
      if (help) live.alliance(help.allianceId);
    },
    removeHelpsOf(playerId) {
      a.removeHelpsOf(playerId);
      const alliance = allianceOf(playerId);
      if (alliance !== null) live.alliance(alliance);
    },
    removeHelpOfOrder(playerId, kind, startedAt) {
      a.removeHelpOfOrder(playerId, kind, startedAt);
      const alliance = allianceOf(playerId);
      if (alliance !== null) live.alliance(alliance);
    },
    markHelpGiven(helpId, helperId) {
      a.markHelpGiven(helpId, helperId);
      helpChanged(helpId);
      live.player(helperId);
    },
    addPoints(id, amount, line) {
      a.addPoints(id, amount, line);
      live.alliance(id);
    },
    addTrophies(id, trophies) {
      a.addTrophies(id, trophies);
      live.alliance(id);
    },
    setCenter(id, level, trophies) {
      a.setCenter(id, level, trophies);
      live.alliance(id);
    },
    // The last member has left: the banners come down and the forts are lost with the alliance.
    remove(id) {
      const flags = a.flagsOf(id);
      const forts = store.forts().filter((fort) => fort.allianceId === id);
      a.remove(id);
      fogs?.dropAlliance(id);
      live.alliance(id);
      for (const flag of flags) landChanged(flag.x, flag.y, balance.territory.flagRadius);
      for (const fort of forts) landChanged(fort.x, fort.y, fortRadius(fort.x, fort.y));
    },
    addFlag(flag) {
      const id = a.addFlag(flag);
      flagChanged(flag);
      return id;
    },
    removeFlag(id) {
      const flag = a.flag(id);
      a.removeFlag(id);
      if (flag) flagChanged(flag);
    },
    addMessage(allianceId, playerId, name, text, now, keep) {
      const id = a.addMessage(allianceId, playerId, name, text, now, keep);
      // A private conversation's words are told by `noteMessage` below, to its two sides only.
      if (dmOfChat(allianceId) === null) live.chat(allianceId);
      return id;
    },
  };

  // Private conversations (Р-142): the answer every screen gets carries the unread mark, so both
  // sides look again; a read conversation clears the mark on the reader's other devices.
  const d = store.dms;
  const dms: DmStore = {
    ...d,
    noteMessage(chatId, messageId, writerId, at) {
      d.noteMessage(chatId, messageId, writerId, at);
      const chat = d.get(chatId);
      if (!chat) return;
      live.player(chat.low);
      live.player(chat.high);
    },
    markRead(chatId, playerId, upTo) {
      d.markRead(chatId, playerId, upTo);
      live.player(playerId);
    },
    // A block changes what both sides may do in the conversation: each looks at it again.
    setBlock(playerId, other, on, now) {
      d.setBlock(playerId, other, on, now);
      live.player(playerId);
      live.player(other);
    },
  };

  // A gift in the mail (Р-144): every page it went to asks for its city and sees the new letter.
  const gifts: GiftStore = {
    ...store.gifts,
    send(gift) {
      const sent = store.gifts.send(gift);
      for (const playerId of sent.players) live.player(playerId);
      return sent;
    },
  };

  // An avatar (Р-147) is seen in the player's own screens, on his castle and in his alliance's roster.
  const av = store.avatars;
  const avatars: AvatarStore = {
    ...av,
    set(playerId, avatar) {
      av.set(playerId, avatar);
      live.player(playerId);
      castleTile(playerId);
      const alliance = allianceOf(playerId);
      if (alliance !== null) live.alliance(alliance);
    },
  };

  return {
    ...store,
    alliances,
    dms,
    gifts,
    avatars,

    createPlayerWithCity(id, name, city, x, y, now) {
      store.createPlayerWithCity(id, name, city, x, y, now);
      castles.set(id, { x, y });
      live.tile(x, y);
      fogChanged(id, null);
    },
    touchPlayer(id, name, now) {
      const before = store.getPlayer(id)?.name;
      store.touchPlayer(id, name, now);
      if (before !== undefined && before !== store.getPlayer(id)?.name) castleTile(id);
    },
    saveCity(playerId: number, city: CityState, now: number) {
      store.saveCity(playerId, city, now);
      live.player(playerId);
      const order = castleOrder(city);
      const look = `${city.buildings.castle ?? 0}|${order?.toLevel}|${order?.finishAt}|${city.shieldUntil}|${city.shieldNewbie}`;
      if (looks.get(playerId) === look) return;
      looks.set(playerId, look);
      const at = castleOf(playerId);
      if (!at) return;
      live.tile(at.x, at.y);
      live.tileAt(playerId, at.x, at.y, [order?.finishAt ?? 0, city.shieldUntil ?? 0]);
    },
    deletePlayer(id) {
      const at = castleOf(id);
      const alliance = allianceOf(id);
      store.deletePlayer(id);
      castles.delete(id);
      looks.delete(id);
      if (at) live.tile(at.x, at.y);
      if (alliance !== null) live.alliance(alliance);
      fogChanged(id, alliance);
    },
    changeIdentity(change) {
      const old = castleOf(change.playerId);
      const alliance = allianceOf(change.playerId);
      const touched = store.changeIdentity(change);
      castles.set(change.playerId, { x: change.x, y: change.y });
      if (old) live.tile(old.x, old.y);
      live.tile(change.x, change.y);
      live.player(change.playerId);
      // The chats that lost his words, and the other sides of his erased conversations, look again.
      for (const chat of touched.chats) live.chat(chat);
      for (const peer of touched.peers) live.player(peer);
      live.fog(change.playerId, null);
      // The castle moved and the alliance lost him: both fogs are counted anew.
      fogChanged(change.playerId, alliance);
      return touched;
    },
    putToSleep(playerId, at) {
      const tile = castleOf(playerId);
      store.putToSleep(playerId, at);
      castles.delete(playerId);
      if (tile) live.tile(tile.x, tile.y);
      // A castle asleep off the map opens nothing (Р-106).
      fogChanged(playerId, allianceOf(playerId));
    },
    wake(playerId, x, y) {
      store.wake(playerId, x, y);
      castles.set(playerId, { x, y });
      live.tile(x, y);
      live.player(playerId);
      // The land around the castle opens where it stands now (Р-106).
      const alliance = allianceOf(playerId);
      live.fog(playerId, alliance);
      fogChanged(playerId, alliance);
    },
    moveCastle(playerId, x, y) {
      const tile = castleOf(playerId);
      store.moveCastle(playerId, x, y);
      castles.set(playerId, { x, y });
      if (tile) live.tile(tile.x, tile.y);
      live.tile(x, y);
      live.player(playerId);
      // The land around the castle opens where it stands now (Р-106); allies see it there.
      const alliance = allianceOf(playerId);
      live.fog(playerId, alliance);
      if (alliance !== null) live.alliance(alliance);
      fogChanged(playerId, alliance);
    },
    exploreFog(playerId, masks) {
      store.exploreFog(playerId, masks);
      const alliance = allianceOf(playerId);
      live.fog(playerId, alliance);
      fogChanged(playerId, alliance);
    },

    insertMarch(march) {
      const made = store.insertMarch(march);
      marchChanged(made);
      return made;
    },
    updateMarch(march) {
      store.updateMarch(march);
      marchChanged(march);
    },
    deleteMarch(id) {
      const march = store.getMarch(id);
      store.deleteMarch(id);
      if (march) marchChanged(march);
    },

    saveNode(x, y, node) {
      store.saveNode(x, y, node);
      live.tile(x, y);
    },
    markMonsterKilled(x, y, at) {
      store.markMonsterKilled(x, y, at);
      live.tile(x, y);
    },
    // The health of a boss and the holder of a fort are drawn on the map: those looking at it see them change.
    saveBoss(x, y, record) {
      store.saveBoss(x, y, record);
      live.tile(x, y);
    },
    saveFort(x, y, record) {
      const before = store.fortRecord(x, y)?.allianceId ?? null;
      store.saveFort(x, y, record);
      live.tile(x, y);
      // The holder's land (Р-088) and the alliance screens of the old and the new holder.
      if (before !== record.allianceId) {
        landChanged(x, y, fortRadius(x, y));
        if (before !== null) live.alliance(before);
        if (record.allianceId !== null) live.alliance(record.allianceId);
        // A held fort opens the land around it to its holder (Р-106).
        if (before !== null) fogs?.dropAlliance(before);
        if (record.allianceId !== null) fogs?.dropAlliance(record.allianceId);
      }
    },
    addReport(playerId, at, report) {
      const id = store.addReport(playerId, at, report);
      live.player(playerId);
      return id;
    },
    changeCrystals(change) {
      const outcome = store.changeCrystals(change);
      live.player(change.playerId);
      return outcome;
    },
    // The owner took a message out of a chat: those reading the chat see it go.
    deleteChatMessage(id) {
      const message = store.chatMessage(id);
      store.deleteChatMessage(id);
      if (!message) return;
      const dm = dmOfChat(message.allianceId);
      if (dm === null) {
        live.chat(message.allianceId);
        return;
      }
      const chat = store.dms.get(dm);
      if (chat) {
        live.player(chat.low);
        live.player(chat.high);
      }
    },
    // Crystals paid for with Stars land through the store itself, not through `changeCrystals` above.
    recordStarPayment(payment) {
      const outcome = store.recordStarPayment(payment);
      const playerId = outcome.ok ? paidPlayer(payment.orderId, payment.payerId) : null;
      if (playerId !== null) live.player(playerId);
      return outcome;
    },
    refundStarPayment(chargeId, at, pointsPerCrystal) {
      const refund = store.refundStarPayment(chargeId, at, pointsPerCrystal);
      const playerId = refund ? paidPlayer(refund.payment.orderId, refund.payment.payerId) : null;
      if (playerId !== null) live.player(playerId);
      return refund;
    },
  };
}
