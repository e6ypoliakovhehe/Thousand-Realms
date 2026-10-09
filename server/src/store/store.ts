import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import type { ResourceBag, ResourceId, TroopBag } from '../../../shared/src/balance/types.ts';
import { castleOrder, nextOrderEnd } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import type { BossRecord } from '../../../shared/src/boss.ts';
import type { FortRecord } from '../../../shared/src/forts.ts';
import type { BattleHero } from '../../../shared/src/heroes.ts';
import { NEVER } from '../../../shared/src/march.ts';
import { removeVipPoints, vipPoints } from '../../../shared/src/vip.ts';
import type { March, MarchKind, MarchState, NodeState, Point } from '../../../shared/src/march.ts';
import type { Report, StoredReport } from '../../../shared/src/protocol.ts';
import type { Outbox } from '../notify/telegram.ts';
import { cityMilestones, dayOf } from '../analytics.ts';
import type { AnalyticsRows } from '../analytics.ts';
import type { SupportMessage } from '../notify/bot.ts';
import { ERASE_ACCOUNT, createAccountStore } from './accountStore.ts';
import type { AccountStore } from './accountStore.ts';
import { ERASE_ANTICHEAT, createAnticheatStore } from './anticheatStore.ts';
import { ERASE_FEEDBACK, createFeedbackStore } from './feedbackStore.ts';
import type { FeedbackStore } from './feedbackStore.ts';
import { ERASE_GIFTS, createGiftStore } from './giftStore.ts';
import type { GiftStore } from './giftStore.ts';
import type { AnticheatStore } from './anticheatStore.ts';
import { createStatsStore } from './statsStore.ts';
import type { StatsStore } from './statsStore.ts';
import { createAllianceStore } from './allianceStore.ts';
import { ERASE_DM, createDmStore } from './dmStore.ts';
import { ERASE_AVATAR, createAvatarStore } from './avatarStore.ts';
import { MIGRATIONS } from './migrations.ts';
import type { AvatarStore } from './avatarStore.ts';
import type { DmStore } from './dmStore.ts';
import type { AllianceStore, MessageRow } from './allianceStore.ts';

/**
 * Persistent storage on SQLite, which ships with Node.js.
 * Every method is synchronous, so a request handler that reads, changes and saves
 * without awaiting in between cannot interleave with another request.
 */

/** How many messages one person may send the owner in an hour. */
export const SUPPORT_PER_HOUR = 5;

export interface SupportRow extends SupportMessage {
  id: number;
  answer: string | null;
  answeredAt: number | null;
}

export interface ComplaintRow {
  id: number;
  messageId: number;
  allianceId: number;
  reporterId: number;
  authorId: number;
  authorName: string;
  text: string;
  at: number;
  resolvedAt: number | null;
}

export interface PlayerRow {
  id: number;
  name: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface CityRecord {
  city: CityState;
  x: number;
  y: number;
}

/** A castle row as the map needs it. `level` already counts an upgrade that has finished by `now`. */
export interface StoredCastle {
  playerId: number;
  name: string;
  /** What the owner shows as his avatar (Р-147); null for the first letter of his name. */
  avatar: string | null;
  x: number;
  y: number;
  level: number;
  /** When the castle's shield ends, if it has one. */
  shieldUntil: number | null;
  /** The shield is a newcomer's one, which also ends at a castle level. */
  shieldNewbie: boolean;
  /** The alliance of the owner, if he is in one. */
  allianceId: number | null;
  allianceTag: string | null;
}

export interface CrystalChange {
  playerId: number;
  /** Positive: crystals come in; negative: they are spent. Never zero. */
  delta: number;
  /** Why: 'admin', 'speedup', 'shield', 'vip', 'stars', 'item' (a pack of crystals from the inventory, Р-119), 'secret_shop' (Р-139), 'gift' (a gift in the mail, Р-144). */
  reason: string;
  /** What the change is about: an order, a payment. A payment reference is credited once. */
  ref?: string | null;
  /** Words for people: why the owner gave or took them. */
  note?: string | null;
  at: number;
  toFund?: number;
}

export type CrystalOutcome = { ok: true; balance: number } | { ok: false; reason: 'no_player' | 'not_enough' | 'duplicate' };

/** Ledger reasons that are money: their rows outlive the account, for refunds and disputes. */
export const PAYMENT_REASONS: readonly string[] = ['stars', 'stars_refund'];

export interface StarOrder {
  id: number;
  playerId: number;
  stars: number;
  crystals: number;
  createdAt: number;
  /** When it was first paid; null while open. */
  paidAt: number | null;
}

/** A payment Telegram told about, whatever came of it. */
export interface StarPayment {
  /** Telegram's id of the payment: the key of a refund. */
  chargeId: string;
  /** The Telegram user who paid: a refund goes back to him. */
  payerId: number;
  orderId: number | null;
  stars: number;
  /** Crystals it gave; 0 when it could not be credited. */
  credited: number;
  paidAt: number;
  refundedAt: number | null;
  /** Crystals taken back at the refund. */
  takenBack: number | null;
}

/**
 * What came of a payment. `duplicate` = Telegram told it before; `no_order` = it names no open
 * order of ours at this price; `not_his` = the order is another player's; `no_player` = the account
 * is gone. Every payment but a duplicate is written down, credited or not, so it can be refunded.
 */
export type StarPaymentOutcome =
  | { ok: true; balance: number; crystals: number }
  | { ok: false; reason: 'duplicate' | 'no_order' | 'no_player' | 'not_his' };

export interface ClientError {
  message: string;
  /** Where in the code: the first lines of the stack, or file and line. */
  source: string;
  /** The release of the page the latest one came from. */
  release: string;
  count: number;
  firstAt: number;
  lastAt: number;
}

/** Kinds of page errors kept; a new kind beyond them is not stored until the owner clears the list. */
export const CLIENT_ERROR_KINDS = 200;

export interface CrystalEntry {
  id: number;
  delta: number;
  /** The balance right after the change. */
  balance: number;
  reason: string;
  ref: string | null;
  note: string | null;
  at: number;
}

/** The city standing on a tile, with its owner. */
export interface CityOnTile {
  playerId: number;
  name: string;
  city: CityState;
}

export interface PlayerOnList extends PlayerRow {
  x: number;
  y: number;
  castleLevel: number;
}

/** A castle as the rankings read it. */
/** A castle without its state: enough to tell whether it changed since the rankings were last counted. */
export interface CityStamp {
  playerId: number;
  name: string;
  castleLevel: number;
  /** When the city was last saved (game time). */
  updatedAt: number;
}

/** A week of the astrologers as the database keeps it. */
export interface EventPlace {
  playerId: number;
  name: string;
  tag: string | null;
  place: number;
  points: number;
}

export interface WeekRow {
  week: number;
  kind: string;
  drawnAt: number;
  /** Set by the owner, not by lot. */
  byOwner: boolean;
  /** Drawn after it had begun (the server was down): never the plague. */
  late: boolean;
  announcedAt: number | null;
  /** When the server carried out its beginning (the plague). Null until then. */
  startedAt: number | null;
}

export interface StoreCounts {
  players: number;
  marches: Record<string, number>;
  reports: number;
  nodes: number;
  alliances: number;
  allianceMembers: number;
  chatMessages: number;
}

export interface StoredNode extends NodeState {
  x: number;
  y: number;
}

export interface Store {
  /** Alliances: members, requests, help, chat. */
  alliances: AllianceStore;
  /** Private conversations of two players (Р-142). */
  dms: DmStore;
  /** Ways into accounts, e-mail codes, browsers that take notifications (Р-092, Р-093). */
  accounts: AccountStore;
  /** The journal of actions, transfers between players and the pairs the search found (Р-101). */
  anticheat: AnticheatStore;
  /** Reports players send from the game (Р-109). */
  feedback: FeedbackStore;
  /** Gifts in the mail: resources, items, soldiers, crystals the player takes once (Р-144). */
  gifts: GiftStore;
  /** Avatars of players: the choice, uploaded pictures, complaints (Р-147). */
  avatars: AvatarStore;
  /** What the owner's panel reads: play time, money, crystals, castles, actions (stats.ts). */
  stats: StatsStore;
  /** Runs the function as one transaction: everything it writes is saved together or not at all. */
  transaction<T>(fn: () => T): T;
  /**
   * Like `transaction`, but inside another one it undoes only its own writes when `fn` throws:
   * one broken city in a pass over all of them is skipped, the rest of the pass is kept.
   */
  savepoint<T>(fn: () => T): T;
  getPlayer(id: number): PlayerRow | null;
  /** Creates the player and the city in one transaction. Throws if the tile or the id is taken. */
  createPlayerWithCity(id: number, name: string, city: CityState, x: number, y: number, now: number): void;
  touchPlayer(id: number, name: string, now: number): void;
  /** Notes that the player was in the game at `at` (without a new login). */
  touchSeen(id: number, at: number): void;
  /** The language the player chose, or null while he has chosen none. */
  playerLang(id: number): string | null;
  setPlayerLang(id: number, lang: string): void;
  getCity(playerId: number): CityRecord | null;
  /** Saves the city. The moment its first unfinished order ends is kept beside it (see nextCityNotice). */
  saveCity(playerId: number, city: CityState, now: number): void;
  /** The owner of the city whose order ended first, if that moment has come: he may want to hear about it. */
  nextCityNotice(now: number): number | null;
  /** Looks at the city's orders again no sooner than `at`. */
  postponeCityNotice(playerId: number, at: number): void;
  /** A castle or a banner of an alliance stands on the tile. */
  isOccupied(x: number, y: number): boolean;
  /** Castles inside the rectangle, borders included. */
  countCastles(x0: number, y0: number, x1: number, y1: number): number;
  castlesIn(x0: number, y0: number, x1: number, y1: number, now: number): StoredCastle[];
  /** The castle on the tile, or null if there is none. */
  cityAt(x: number, y: number): CityOnTile | null;
  /** Whose castle stands on the tile, without reading the city: a name on a march is all that is needed. */
  playerAt(x: number, y: number): { playerId: number; name: string } | null;
  totalCastles(): number;
  /** Players with their castles, the most recently seen first. For the admin tool. */
  listPlayers(limit: number): PlayerOnList[];
  /** How much of everything the database holds. For the admin tool and the load run. */
  counts(): StoreCounts;
  /** Keeps a message to the owner; false when the sender wrote `SUPPORT_PER_HOUR` already in the last hour. */
  addSupport(message: SupportMessage): boolean;
  /** Messages to the owner, the newest first; only those without an answer unless `all`. */
  listSupport(limit: number, all: boolean): SupportRow[];
  getSupport(id: number): SupportRow | null;
  answerSupport(id: number, answer: string, at: number): void;
  /** Until when the player may not play and may not write to the chat; null = free. */
  sanctions(id: number): { bannedUntil: number | null; mutedUntil: number | null };
  /** Closes the game to the player until the moment; null opens it. */
  setBan(id: number, until: number | null): void;
  /** Closes the chat to the player until the moment; null opens it. */
  setMute(id: number, until: number | null): void;
  /** Gives the player a name the owner chose; his account's name no longer replaces it at login. */
  lockName(id: number, name: string): void;
  /** Keeps a complaint about a chat message. False when this player has already reported it. */
  addComplaint(complaint: Omit<ComplaintRow, 'id' | 'resolvedAt'>): boolean;
  /** Complaints, the newest first; only those not dealt with unless `all`. */
  listComplaints(limit: number, all: boolean): ComplaintRow[];
  /** Marks every complaint about the message dealt with. */
  resolveComplaints(messageId: number, at: number): void;
  /** One chat message by its id, whatever alliance it is in. */
  chatMessage(id: number): (MessageRow & { allianceId: number }) | null;
  deleteChatMessage(id: number): void;
  /** The player's crystals; 0 for a player who is not there. */
  crystals(id: number): number;
  /**
   * Changes the player's crystals and writes the change in the ledger, in one step. When nothing
   * changed, says why: no such player, not enough crystals, or `ref` already used for this reason
   * (a payment told twice: already credited, so nothing more to do). `toFund` crystals of a
   * spending go to the reward fund.
   */
  changeCrystals(change: CrystalChange): CrystalOutcome;
  /** The player's latest ledger entries, the newest first. For the admin tool. */
  crystalLedger(playerId: number, limit: number): CrystalEntry[];
  /** Crystals in the reward fund. */
  crystalFund(): number;
  /**
   * Counts a page error. `new` = a kind not seen before, `seen` = counted again,
   * `full` = the list holds CLIENT_ERROR_KINDS kinds already and this new one was dropped.
   */
  recordClientError(error: { message: string; source: string; release: string; at: number }): 'new' | 'seen' | 'full';
  /** Page errors, the latest first. */
  clientErrors(limit: number): ClientError[];
  /** Forgets every page error. Returns how many kinds there were. */
  clearClientErrors(): number;
  /** Writes down a new order of a pack of crystals; returns its id. */
  createStarOrder(order: { playerId: number; stars: number; crystals: number; at: number }): number;
  starOrder(id: number): StarOrder | null;
  /** Unpaid orders the player made since the given moment: a page that keeps asking is stopped. */
  openStarOrdersSince(playerId: number, since: number): number;
  /**
   * Writes down a payment and credits it to its order, in one step: the payment, the crystals with
   * their ledger entry, and the order marked paid. A payment is counted once, however often
   * Telegram tells it; one that cannot be credited is still written down, for a refund.
   */
  recordStarPayment(payment: { orderId: number | null; payerId: number; chargeId: string; stars: number; at: number }): StarPaymentOutcome;
  /** Writes down a payment the server never managed to record (it broke on it), already refunded by the owner. */
  recordLostStarRefund(payment: { payerId: number; chargeId: string; at: number }): void;
  /** Payments, the latest first. For the owner. */
  starPayments(limit: number): StarPayment[];
  starPayment(chargeId: string): StarPayment | null;
  /**
   * Marks a payment refunded and takes back its crystals: as many as are left, up to what it gave,
   * and none from an account made after the payment (the one that paid was deleted). Its crystals
   * already spent may have bought VIP points (Р-118): of the missing crystals, as many as the account
   * spent on VIP since the payment, and no other refund has counted yet, are counted, and
   * `pointsPerCrystal` points for each are taken back too, in the same transaction. Null when the payment is unknown or refunded already.
   */
  refundStarPayment(chargeId: string, at: number, pointsPerCrystal: number): { taken: number; vipTaken: number; payment: StarPayment } | null;
  /** Erases the player and everything that is his. His marches must be dealt with first. */
  deletePlayer(id: number): void;
  /**
   * The player becomes somebody else (Р-148): a new name, locked; the castle on a new tile; his words in
   * the world chat and the alliances' chats gone; his private conversations and the blocks on either
   * side gone; his requests to alliances withdrawn; the invitations that tied him to others cut; his
   * invitation code dropped. The owner's record of the change is kept in `identity_changes`. His
   * marches and his alliance must be dealt with first. Says who had a conversation with him, and which
   * chats lost words, for the pages to look again.
   */
  changeIdentity(change: IdentityChange): { peers: number[]; chats: number[] };
  /** The player's past identities, the latest first. For the owner. */
  identityChanges(playerId: number): IdentityChangeRow[];
  /** The player asked the server something on this day (UTC day number, see analytics.ts). */
  markActive(playerId: number, day: number): void;
  /** player → on how many days (UTC) from `day` he came to the game. */
  activeDaysSince(day: number): Map<number, number>;
  /** Forgets the days of activity before `day` (Н-9): the panel looks back a year at most. Returns how many rows went. */
  pruneActivity(day: number): number;
  /** Forgets the tables of the events that ended before `at` (Н-9). Returns how many rows went. */
  pruneEventPoints(at: number): number;
  /** Everything the launch report is made of. For the admin tool. */
  analyticsRows(): AnalyticsRows;
  /** Writes down the first time the player did something the report counts (see analytics.ts). Later times are ignored. */
  markMilestone(playerId: number, key: string, at: number): void;
  /** Writes down the tag of the link the player came by. The first tag stays. */
  setPlayerSource(playerId: number, source: string): void;
  /** Keeps a tag the bot heard from somebody with no account yet, for when he opens the game. */
  setPendingSource(telegramId: number, source: string, at: number): void;
  /** The tag heard from this Telegram user not before `since`, forgotten as it is read. */
  takePendingSource(telegramId: number, since: number): string | null;

  insertMarch(march: Omit<March, 'id'>): March;
  updateMarch(march: March): void;
  deleteMarch(id: number): void;
  /** Moves the march's next event to a later time without touching anything else. */
  postponeMarch(id: number, nextEventAt: number): void;
  marchesOf(playerId: number): March[];
  /** One march by its id, whoever's it is. */
  getMarch(id: number): March | null;
  /** Marches the player has out: caravans (gathering or carrying to an ally), armies (hunts, attacks, reinforcements and rallies together) and scouts have separate slots. */
  countMarches(playerId: number, group: 'gather' | 'army' | 'scout'): number;
  /** Attacks, rallies and scouts on their way to the castle on the tile. A rally is listed once: by its caller's march. */
  incomingAttacks(x: number, y: number): March[];
  /** Rallies called against the castle on the tile that still gather at their callers' castles, by the callers' marches. */
  waitingRalliesAt(x: number, y: number): March[];
  /** Reinforcements on their way to the castle on the tile and standing in it, oldest first. */
  reinforcementsAt(x: number, y: number): March[];
  /**
   * Caravans and armies of players other than `viewerId` on the road, whose straight path may
   * cross the rectangle (by bounding box). The newest `limit` of them. Scouts are never listed.
   */
  marchesNear(viewerId: number, x0: number, y0: number, x1: number, y1: number, limit: number): March[];
  /** The march whose stage ends first, if that moment has come. */
  nextDueMarch(now: number): March | null;
  /** The marches of the allies who joined the rally of the caller's march `rallyId`, in the order they joined. */
  rallyMembers(rallyId: number): March[];
  /** The callers' marches of the rallies of an alliance's members that gather or are on their way to the battle, oldest first. */
  openRalliesOfAlliance(allianceId: number): March[];

  getNode(x: number, y: number): NodeState | null;
  saveNode(x: number, y: number, node: NodeState): void;
  /** Stored node states inside the rectangle, borders included. */
  nodesIn(x0: number, y0: number, x1: number, y1: number): StoredNode[];

  /** When the monster camp on the tile was destroyed, or null if it never was. */
  monsterKilledAt(x: number, y: number): number | null;
  markMonsterKilled(x: number, y: number, at: number): void;
  /** Camps inside the rectangle destroyed at `since` or later. */
  killedMonstersIn(x0: number, y0: number, x1: number, y1: number, since: number): { x: number; y: number }[];

  /** What is kept of the boss on the tile since it was last fought, or null if it never was. */
  bossRecord(x: number, y: number): BossRecord | null;
  saveBoss(x: number, y: number, record: BossRecord): void;
  /** Bosses inside the rectangle fought at `since` or later, or killed then. */
  bossesIn(x0: number, y0: number, x1: number, y1: number, since: number): ({ x: number; y: number } & BossRecord)[];

  /** What is kept of the fort on the tile since it was first fought, or null if it never was (Р-088). */
  fortRecord(x: number, y: number): FortRecord | null;
  saveFort(x: number, y: number, record: FortRecord): void;
  /** Every fort that has been fought, with the tag of its holder's alliance. There are a few dozen at most. */
  forts(): ({ x: number; y: number; tag: string | null } & FortRecord)[];

  /** Saves a report for the player and returns its id. It stays until the player deletes it. */
  addReport(playerId: number, at: number, report: Report): number;
  /** The player's latest reports, newest first; with `beforeId`, those older than that report. */
  reportsOf(playerId: number, limit: number, beforeId?: number): StoredReport[];
  /** Every report the player keeps, newest first. For the owner's tools, not for the game's requests. */
  allReportsOf(playerId: number): StoredReport[];
  /** How many reports the player keeps. */
  countReports(playerId: number): number;
  /** The player deletes his letters: ids that are not his are left alone. Returns how many went. */
  deleteReports(playerId: number, ids: readonly number[]): number;
  /** Id of the player's newest report, or 0. */
  lastReportId(playerId: number): number;

  /** The week of the astrologers with this number, if it has been drawn (see weeks.ts). */
  getWeek(week: number): WeekRow | null;
  /** Every week drawn so far, oldest first. */
  weekHistory(): WeekRow[];
  /**
   * Writes the week drawn by lot, or set by the owner. A week that has begun is never changed:
   * then nothing is written and false comes back.
   */
  setWeek(week: number, kind: string, at: number, byOwner: boolean, late: boolean): boolean;
  markWeekAnnounced(week: number, at: number): void;
  markWeekStarted(week: number, at: number): void;
  /** The earliest week whose beginning has not been carried out yet. */
  nextUnstartedWeek(): WeekRow | null;
  /** Every player who has a castle, by id. */
  cityPlayerIds(): number[];
  /** Every march that carries soldiers. */
  armyMarches(): March[];
  /** Every castle by its owner's number: the name, the level and when it was last saved, without the state. */
  cityStamps(): CityStamp[];
  /** Every alliance with its members. */
  rankingAlliances(): { id: number; name: string; tag: string; members: number[] }[];
  /** Writes the player's points in the event; the moment they were reached changes only with them. */
  setEventPoints(event: number, playerId: number, points: number, at: number): void;
  /** The best of the event: more points first, then who reached them first. */
  eventTop(event: number, limit: number): EventPlace[];
  /** The player's place in the event, if he has points in it. */
  eventPlace(event: number, playerId: number): EventPlace | null;
  /** The latest event whose places were given out. */
  lastEndedEvent(): number | null;
  markEventEnded(event: number, kind: string, at: number): void;

  /** The player's invitation code; made with `fresh` the first time it is asked for. */
  inviteCode(playerId: number, fresh: () => string): string;
  /** Whose code it is, or null. */
  inviterOfCode(code: string): number | null;
  /** Writes down that the player came by the inviter's code. False if he came by someone's before. */
  addReferral(inviteeId: number, inviterId: number, at: number): boolean;
  /** Who invited the player, if anybody did and is still in the game. */
  referrerOf(inviteeId: number): { inviterId: number; name: string } | null;
  /** The friends who came by the player's code, with their castles at `now`, the first first. */
  invitedFriends(inviterId: number, now: number): InvitedFriend[];
  /** Marks the friends whose reward the inviter has taken. */
  markFriendsRewarded(inviterId: number, inviteeIds: number[], at: number): void;
  /** Keeps a code the bot heard from somebody with no account yet, for when he opens the game. */
  setPendingInvite(telegramId: number, inviterId: number, at: number): void;
  /** The inviter of a code heard from this Telegram user not before `since`, forgotten as it is read. */
  takePendingInvite(telegramId: number, since: number): number | null;

  /** Messages of the bot waiting to be sent, oldest first (see notify/telegram.ts). */
  outbox: Outbox;

  /** Writes down an announcement of the owner. Returns its number. */
  addAnnouncement(announcement: { ru: string; en: string; at: number; endsAt: number }): number;
  /** The newest announcement still on at `now`. */
  currentAnnouncement(now: number): Announcement | null;
  /** The latest announcements, the newest first. */
  announcements(limit: number): Announcement[];
  announcement(id: number): Announcement | null;
  /** Takes the announcement off at `at`. False when there is no such announcement. */
  endAnnouncement(id: number, at: number): boolean;
  /** Notes that the announcement went out through the bot. */
  markAnnouncementBroadcast(id: number, at: number): void;
  /** Players seen in the game since `since`, with their language. */
  playersSeenSince(since: number): { id: number; lang: string | null }[];

  /**
   * Castles on the map of levels `fromLevel`…`toLevel` whose owners were last seen before
   * `seenBefore`, have no march out and are in no alliance; the longest gone first.
   */
  sleepCandidates(fromLevel: number, toLevel: number, seenBefore: number, limit: number): number[];
  /**
   * Takes the castle off the map, keeping the city whole: the row moves off the map (x = -id, y = -1),
   * so nothing that reads a city by player changes, and the tile it stood on is remembered.
   */
  putToSleep(playerId: number, at: number): void;
  /** Where the castle stood before it went to sleep; null when it is on the map. */
  asleepAt(playerId: number): { x: number; y: number; since: number } | null;
  /** Puts a sleeping castle back on the map at a free tile. */
  wake(playerId: number, x: number, y: number): void;
  /** Moves a castle on the map to a free tile: a teleport (Р-146). */
  moveCastle(playerId: number, x: number, y: number): void;
  /** How many castles are asleep. */
  countAsleep(): number;

  /**
   * The fog of war (Р-106): opens cells the player's scouts saw. `masks` is chunk → the cells of
   * the chunk as 25 bits (fog.ts); a cell once open stays open.
   */
  exploreFog(playerId: number, masks: ReadonlyMap<number, number>): void;
  /** What the scouts of these players saw, chunk by chunk: one row per player and chunk. */
  fogRows(playerIds: readonly number[]): { chunk: number; mask: number }[];

  /** Writes a whole, consistent copy of the database into a new file. The file must not exist. */
  backupTo(path: string): void;
  /**
   * Copies the database to `target` without stopping the game (С-5): a worker thread reads it over its
   * own connection. With `telegram` given, a second copy without the journal of the anticheat is written
   * there. A database in memory is copied on the spot.
   */
  copyTo(target: string, telegram?: string | null): Promise<void>;

  close(): void;
}


/** An announcement of the owner, in both languages of the game. */
export interface Announcement {
  id: number;
  ru: string;
  en: string;
  createdAt: number;
  endsAt: number;
  broadcastAt: number | null;
}

/** A friend who came by a player's invitation, as the inviter sees him. */
export interface InvitedFriend {
  playerId: number;
  name: string;
  /** His castle level now. */
  castle: number;
  at: number;
  rewardedAt: number | null;
}

/** A change of identity (Р-148), as the game asks the store for it. */
export interface IdentityChange {
  playerId: number;
  name: string;
  x: number;
  y: number;
  at: number;
}

/** A past identity, as the owner sees it. */
export interface IdentityChangeRow {
  at: number;
  oldName: string;
  newName: string;
  oldX: number;
  oldY: number;
  newX: number;
  newY: number;
}

/** A code the bot heard is kept this long for its sender to open the game. */
export const PENDING_INVITE_MS = 7 * 24 * 3600_000;

type Row = Record<string, unknown>;

/** Opens the database, creating the file and the tables when needed. ':memory:' is for tests. */
/** Runs `backupWorker.ts` for the copy and settles when it is done, or fails with its words. */
function copyInWorker(path: string, target: string, telegram: string | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./backupWorker.ts', import.meta.url), { workerData: { path, target, telegram } });
    let settled = false;
    worker.once('message', (message: { ok: true } | { ok: false; error: string }) => {
      settled = true;
      if (message.ok) resolve();
      else reject(new Error(message.error));
    });
    worker.once('error', (error) => {
      settled = true;
      reject(error);
    });
    worker.once('exit', (code) => {
      if (!settled) reject(new Error(`backup worker exited with code ${code}`));
    });
  });
}

export function openStore(path: string): Store {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // The admin tool may open the file while the server runs: a writer waits for the other one instead of failing.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000; PRAGMA journal_size_limit = 67108864;');

  const version = Number((db.prepare('PRAGMA user_version').get() as Row).user_version);
  if (version > MIGRATIONS.length) {
    db.close();
    throw new Error(`Database schema version ${version} is newer than this build supports (${MIGRATIONS.length})`);
  }
  for (let v = version; v < MIGRATIONS.length; v++) {
    try {
      db.exec(`BEGIN; ${MIGRATIONS[v]} PRAGMA user_version = ${v + 1}; COMMIT;`);
    } catch (error) {
      // A failed step leaves nothing behind and lets the file go: the rehearsal removes its copy next.
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
      throw error;
    }
  }

  const selectPlayer = db.prepare('SELECT id, name, created_at, last_seen_at FROM players WHERE id = ?');
  const insertPlayer = db.prepare('INSERT INTO players (id, name, created_at, last_seen_at) VALUES (?, ?, ?, ?)');
  // A name the owner gave stays: the account's own name no longer replaces it.
  const updatePlayer = db.prepare('UPDATE players SET name = CASE WHEN name_locked = 1 THEN name ELSE ? END, last_seen_at = ? WHERE id = ?');
  const selectLang = db.prepare('SELECT lang FROM players WHERE id = ?');
  const selectSanctions = db.prepare('SELECT banned_until, muted_until FROM players WHERE id = ?');
  const updateBan = db.prepare('UPDATE players SET banned_until = ? WHERE id = ?');
  const updateMute = db.prepare('UPDATE players SET muted_until = ? WHERE id = ?');
  const updateLockedName = db.prepare('UPDATE players SET name = ?, name_locked = 1 WHERE id = ?');
  const insertComplaint = db.prepare(
    `INSERT OR IGNORE INTO chat_complaints (message_id, alliance_id, reporter_id, author_id, author_name, text, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const COMPLAINT_COLUMNS = 'id, message_id, alliance_id, reporter_id, author_id, author_name, text, created_at, resolved_at';
  const listComplaintsOpen = db.prepare(`SELECT ${COMPLAINT_COLUMNS} FROM chat_complaints WHERE resolved_at IS NULL ORDER BY id DESC LIMIT ?`);
  const listComplaintsAll = db.prepare(`SELECT ${COMPLAINT_COLUMNS} FROM chat_complaints ORDER BY id DESC LIMIT ?`);
  const updateComplaints = db.prepare('UPDATE chat_complaints SET resolved_at = ? WHERE message_id = ? AND resolved_at IS NULL');
  const selectChatMessage = db.prepare('SELECT id, alliance_id, player_id, name, text, created_at FROM alliance_messages WHERE id = ?');
  const deleteChatMessageStmt = db.prepare('DELETE FROM alliance_messages WHERE id = ?');
  const insertSupport = db.prepare('INSERT INTO support_messages (telegram_id, name, kind, text, created_at) VALUES (?, ?, ?, ?, ?)');
  const countSupport = db.prepare('SELECT COUNT(*) AS n FROM support_messages WHERE telegram_id = ? AND created_at > ?');
  const SUPPORT_COLUMNS = 'id, telegram_id, name, kind, text, created_at, answer, answered_at';
  const listSupportOpen = db.prepare(`SELECT ${SUPPORT_COLUMNS} FROM support_messages WHERE answered_at IS NULL ORDER BY id DESC LIMIT ?`);
  const listSupportAll = db.prepare(`SELECT ${SUPPORT_COLUMNS} FROM support_messages ORDER BY id DESC LIMIT ?`);
  const selectSupport = db.prepare(`SELECT ${SUPPORT_COLUMNS} FROM support_messages WHERE id = ?`);
  const updateSupport = db.prepare('UPDATE support_messages SET answer = ?, answered_at = ? WHERE id = ?');
  const toSupport = (row: Row): SupportRow => ({
    id: Number(row.id),
    telegramId: Number(row.telegram_id),
    name: String(row.name),
    kind: row.kind === 'pay' ? 'pay' : 'support',
    text: String(row.text),
    at: Number(row.created_at),
    answer: row.answer === null ? null : String(row.answer),
    answeredAt: row.answered_at === null ? null : Number(row.answered_at),
  });
  const selectCrystals = db.prepare('SELECT crystals FROM players WHERE id = ?');
  const updateCrystals = db.prepare('UPDATE players SET crystals = ? WHERE id = ?');
  const selectVipBuysSince = db.prepare(
    "SELECT id, -delta - refund_claimed AS open FROM crystal_ledger WHERE player_id = ? AND reason = 'vip' AND at >= ? AND -delta > refund_claimed ORDER BY id",
  );
  const claimVipBuy = db.prepare('UPDATE crystal_ledger SET refund_claimed = refund_claimed + ? WHERE id = ?');
  const selectLedgerRef = db.prepare('SELECT 1 AS hit FROM crystal_ledger WHERE reason = ? AND ref = ?');
  const insertLedger = db.prepare('INSERT INTO crystal_ledger (player_id, delta, balance, reason, ref, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const selectLedger = db.prepare('SELECT id, delta, balance, reason, ref, note, at FROM crystal_ledger WHERE player_id = ? ORDER BY id DESC LIMIT ?');
  const selectFund = db.prepare('SELECT amount FROM crystal_fund WHERE id = 1');
  const updateFund = db.prepare('UPDATE crystal_fund SET amount = amount + ? WHERE id = 1');
  const bumpClientError = db.prepare('UPDATE client_errors SET count = count + 1, last_at = ?, release = ? WHERE key = ?');
  const countClientErrors = db.prepare('SELECT COUNT(*) AS n FROM client_errors');
  const insertClientError = db.prepare(
    'INSERT INTO client_errors (key, message, source, release, count, first_at, last_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
  );
  const selectClientErrors = db.prepare('SELECT * FROM client_errors ORDER BY last_at DESC, id DESC LIMIT ?');
  const deleteClientErrors = db.prepare('DELETE FROM client_errors');
  const selectInviteCode = db.prepare('SELECT code FROM invite_codes WHERE player_id = ?');
  const insertInviteCode = db.prepare('INSERT OR IGNORE INTO invite_codes (player_id, code) VALUES (?, ?)');
  const selectCodeOwner = db.prepare('SELECT player_id FROM invite_codes WHERE code = ?');
  const insertReferral = db.prepare('INSERT OR IGNORE INTO referrals (invitee_id, inviter_id, at) VALUES (?, ?, ?)');
  const selectReferrer = db.prepare(
    'SELECT r.inviter_id, p.name FROM referrals r JOIN players p ON p.id = r.inviter_id WHERE r.invitee_id = ? AND r.severed_at IS NULL',
  );
  const selectFriends = db.prepare(
    `SELECT r.invitee_id, p.name, r.at, r.rewarded_at,
            CASE WHEN c.castle_next_at IS NOT NULL AND c.castle_next_at <= ?
                 THEN c.castle_next_level ELSE c.castle_level END AS castle
       FROM referrals r JOIN players p ON p.id = r.invitee_id JOIN cities c ON c.player_id = r.invitee_id
      WHERE r.inviter_id = ? AND r.severed_at IS NULL
      ORDER BY r.at, r.invitee_id`,
  );
  const markReferralRewarded = db.prepare('UPDATE referrals SET rewarded_at = ? WHERE inviter_id = ? AND invitee_id = ? AND rewarded_at IS NULL');
  const deleteOldPending = db.prepare('DELETE FROM invite_pending WHERE at < ?');
  const upsertPending = db.prepare(
    'INSERT INTO invite_pending (telegram_id, inviter_id, at) VALUES (?, ?, ?) ON CONFLICT (telegram_id) DO UPDATE SET inviter_id = excluded.inviter_id, at = excluded.at',
  );
  const selectPending = db.prepare('SELECT inviter_id, at FROM invite_pending WHERE telegram_id = ?');
  const deletePending = db.prepare('DELETE FROM invite_pending WHERE telegram_id = ?');
  const insertSource = db.prepare('INSERT OR IGNORE INTO player_sources (player_id, source) VALUES (?, ?)');
  const deleteOldPendingSources = db.prepare('DELETE FROM source_pending WHERE at < ?');
  const upsertPendingSource = db.prepare(
    'INSERT INTO source_pending (telegram_id, source, at) VALUES (?, ?, ?) ON CONFLICT (telegram_id) DO UPDATE SET source = excluded.source, at = excluded.at',
  );
  const selectPendingSource = db.prepare('SELECT source, at FROM source_pending WHERE telegram_id = ?');
  const deletePendingSource = db.prepare('DELETE FROM source_pending WHERE telegram_id = ?');
  const insertAnnouncement = db.prepare('INSERT INTO announcements (text_ru, text_en, created_at, ends_at) VALUES (?, ?, ?, ?)');
  const selectCurrentAnnouncement = db.prepare('SELECT * FROM announcements WHERE created_at <= ? AND ends_at > ? ORDER BY id DESC LIMIT 1');
  const selectAnnouncements = db.prepare('SELECT * FROM announcements ORDER BY id DESC LIMIT ?');
  const selectAnnouncement = db.prepare('SELECT * FROM announcements WHERE id = ?');
  const updateAnnouncementEnd = db.prepare('UPDATE announcements SET ends_at = MIN(ends_at, ?) WHERE id = ?');
  const updateAnnouncementBroadcast = db.prepare('UPDATE announcements SET broadcast_at = ? WHERE id = ?');
  const selectSleepCandidates = db.prepare(
    `SELECT p.id
       FROM players p JOIN cities c ON c.player_id = p.id
      WHERE c.castle_level BETWEEN ? AND ? AND p.last_seen_at < ? AND c.x >= 0
        AND NOT EXISTS (SELECT 1 FROM marches m WHERE m.player_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM alliance_members a WHERE a.player_id = p.id)
      ORDER BY p.last_seen_at, p.id LIMIT ?`,
  );
  const insertAsleep = db.prepare('INSERT INTO asleep (player_id, x, y, since) VALUES (?, ?, ?, ?)');
  const selectAsleep = db.prepare('SELECT x, y, since FROM asleep WHERE player_id = ?');
  const deleteAsleep = db.prepare('DELETE FROM asleep WHERE player_id = ?');
  const countAsleepRows = db.prepare('SELECT COUNT(*) AS n FROM asleep');
  const updateSeen = db.prepare('UPDATE players SET last_seen_at = MAX(last_seen_at, ?) WHERE id = ?');
  const moveCity = db.prepare('UPDATE cities SET x = ?, y = ? WHERE player_id = ?');
  const selectPlayersSeen = db.prepare('SELECT id, lang FROM players WHERE last_seen_at >= ? ORDER BY id');
  const announcementOf = (row: Row | undefined): Announcement | null =>
    row
      ? {
          id: Number(row.id),
          ru: String(row.text_ru),
          en: String(row.text_en),
          createdAt: Number(row.created_at),
          endsAt: Number(row.ends_at),
          broadcastAt: row.broadcast_at === null ? null : Number(row.broadcast_at),
        }
      : null;
  const insertOutbox = db.prepare('INSERT INTO bot_outbox (player_id, text, open_text, retried, expires_at) VALUES (?, ?, ?, ?, ?)');
  const selectOutboxFirst = db.prepare('SELECT * FROM bot_outbox ORDER BY id LIMIT 1');
  const deleteOutbox = db.prepare('DELETE FROM bot_outbox WHERE id = ?');
  const markOutboxRetried = db.prepare('UPDATE bot_outbox SET retried = 1 WHERE id = ?');
  const countOutbox = db.prepare('SELECT COUNT(*) AS n FROM bot_outbox');
  const insertStarOrder = db.prepare('INSERT INTO star_orders (player_id, stars, crystals, created_at) VALUES (?, ?, ?, ?)');
  const selectStarOrder = db.prepare('SELECT * FROM star_orders WHERE id = ?');
  const countOpenStarOrders = db.prepare('SELECT COUNT(*) AS n FROM star_orders WHERE player_id = ? AND paid_at IS NULL AND created_at >= ?');
  const markStarOrderPaid = db.prepare('UPDATE star_orders SET paid_at = ? WHERE id = ? AND paid_at IS NULL');
  const insertStarPayment = db.prepare(
    'INSERT INTO star_payments (charge_id, payer_id, order_id, stars, credited, paid_at, refunded_at, taken_back) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const selectStarPayment = db.prepare('SELECT * FROM star_payments WHERE charge_id = ?');
  const selectStarPayments = db.prepare('SELECT * FROM star_payments ORDER BY paid_at DESC, rowid DESC LIMIT ?');
  const markStarPaymentRefunded = db.prepare('UPDATE star_payments SET refunded_at = ?, taken_back = ? WHERE charge_id = ?');
  const starPaymentOf = (row: Row | undefined): StarPayment | null =>
    row
      ? {
          chargeId: String(row.charge_id),
          payerId: Number(row.payer_id),
          orderId: row.order_id === null ? null : Number(row.order_id),
          stars: Number(row.stars),
          credited: Number(row.credited),
          paidAt: Number(row.paid_at),
          refundedAt: row.refunded_at === null ? null : Number(row.refunded_at),
          takenBack: row.taken_back === null ? null : Number(row.taken_back),
        }
      : null;
  const starOrderOf = (row: Row | undefined): StarOrder | null =>
    row
      ? {
          id: Number(row.id),
          playerId: Number(row.player_id),
          stars: Number(row.stars),
          crystals: Number(row.crystals),
          createdAt: Number(row.created_at),
          paidAt: row.paid_at === null ? null : Number(row.paid_at),
        }
      : null;
  // Everything that names the player, children first: the foreign keys are on.
  const erasePlayer = [
    // Payments stay on record: a refund or a dispute needs them, and a payment told again must still be known.
    `DELETE FROM crystal_ledger WHERE player_id = ? AND reason NOT IN (${PAYMENT_REASONS.map((r) => `'${r}'`).join(', ')})`,
    'DELETE FROM star_orders WHERE player_id = ? AND paid_at IS NULL',
    'DELETE FROM alliance_help_given WHERE helper_id = ?',
    'DELETE FROM alliance_helps WHERE player_id = ?',
    'DELETE FROM alliance_requests WHERE player_id = ?',
    'DELETE FROM alliance_bans WHERE player_id = ?',
    'DELETE FROM alliance_messages WHERE player_id = ?',
    'DELETE FROM alliance_members WHERE player_id = ?',
    'DELETE FROM event_points WHERE player_id = ?',
    'DELETE FROM invite_codes WHERE player_id = ?',
    'DELETE FROM referrals WHERE invitee_id = ?',
    'DELETE FROM referrals WHERE inviter_id = ?',
    'DELETE FROM invite_pending WHERE telegram_id = ?',
    'DELETE FROM invite_pending WHERE inviter_id = ?',
    'DELETE FROM player_sources WHERE player_id = ?',
    'DELETE FROM source_pending WHERE telegram_id = ?',
    'DELETE FROM bot_outbox WHERE player_id = ?',
    'DELETE FROM reports WHERE player_id = ?',
    'DELETE FROM marches WHERE player_id = ?',
    'DELETE FROM activity WHERE player_id = ?',
    'DELETE FROM milestones WHERE player_id = ?',
    'DELETE FROM support_messages WHERE telegram_id = ?',
    'DELETE FROM chat_complaints WHERE reporter_id = ? AND resolved_at IS NOT NULL',
    'DELETE FROM asleep WHERE player_id = ?',
    'DELETE FROM fog WHERE player_id = ?',
    'DELETE FROM identity_changes WHERE player_id = ?',
    ...ERASE_ACCOUNT,
    ...ERASE_ANTICHEAT,
    ...ERASE_FEEDBACK,
    ...ERASE_DM,
    ...ERASE_GIFTS,
    ...ERASE_AVATAR,
    'DELETE FROM cities WHERE player_id = ?',
    'DELETE FROM players WHERE id = ?',
  ].map((sql) => db.prepare(sql));
  // A change of identity (Р-148): what other players could tie to the old name goes, the owner's record stays.
  const insertIdentityChange = db.prepare(
    'INSERT INTO identity_changes (player_id, at, old_name, new_name, old_x, old_y, new_x, new_y) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const selectIdentityChanges = db.prepare('SELECT * FROM identity_changes WHERE player_id = ? ORDER BY id DESC');
  const selectDmPeers = db.prepare('SELECT CASE WHEN low_id = ?1 THEN high_id ELSE low_id END AS peer FROM dm_chats WHERE low_id = ?1 OR high_id = ?1');
  const selectSaidIn = db.prepare('SELECT DISTINCT alliance_id FROM alliance_messages WHERE player_id = ? AND alliance_id >= 0');
  const forgetIdentity = [
    // His words in the world chat (0) and the alliances' chats; private conversations are erased whole below.
    'DELETE FROM alliance_messages WHERE player_id = ?1 AND alliance_id >= 0',
    ...ERASE_DM,
    'DELETE FROM alliance_requests WHERE player_id = ?1',
    'UPDATE referrals SET severed_at = ?2 WHERE (invitee_id = ?1 OR inviter_id = ?1) AND severed_at IS NULL',
    'DELETE FROM invite_codes WHERE player_id = ?1',
    'DELETE FROM invite_pending WHERE inviter_id = ?1',
    // His avatar goes back to the first letter of the new name; a picture he uploaded is no longer served.
    'UPDATE player_avatars SET avatar = NULL WHERE player_id = ?1',
    'UPDATE avatar_images SET bytes = NULL WHERE player_id = ?1',
  ].map((sql) => ({ statement: db.prepare(sql), withTime: sql.includes('?2') }));
  // A session of an account that is gone leaves no trace.
  const insertActivity = db.prepare('INSERT OR IGNORE INTO activity (player_id, day) SELECT id, ? FROM players WHERE id = ?');
  const upsertFog = db.prepare('INSERT INTO fog (player_id, chunk, mask) VALUES (?, ?, ?) ON CONFLICT (player_id, chunk) DO UPDATE SET mask = mask | excluded.mask');
  const selectFog = db.prepare('SELECT chunk, mask FROM fog WHERE player_id = ?');
  const insertMilestone = db.prepare('INSERT OR IGNORE INTO milestones (player_id, key, at) VALUES (?, ?, ?)');
  /** Writes the milestones the city shows. Each is kept from the first save that showed it. */
  const cityMilestonesOf = (playerId: number, city: CityState, now: number): void => {
    for (const key of cityMilestones(city)) insertMilestone.run(playerId, key, now);
  };
  const updateLang = db.prepare('UPDATE players SET lang = ? WHERE id = ?');
  const selectCity = db.prepare('SELECT state, x, y FROM cities WHERE player_id = ?');
  const selectCityAt = db.prepare(
    'SELECT c.player_id, p.name, c.state FROM cities c JOIN players p ON p.id = c.player_id WHERE c.x = ? AND c.y = ?',
  );
  const selectPlayerAt = db.prepare('SELECT c.player_id, p.name FROM cities c JOIN players p ON p.id = c.player_id WHERE c.x = ? AND c.y = ?');
  const insertCity = db.prepare(
    `INSERT INTO cities (player_id, x, y, castle_level, castle_next_level, castle_next_at, shield_until, shield_newbie,
                         state, updated_at, notice_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateCity = db.prepare(
    `UPDATE cities SET castle_level = ?, castle_next_level = ?, castle_next_at = ?, shield_until = ?, shield_newbie = ?,
                       state = ?, updated_at = ?, notice_at = ?
      WHERE player_id = ?`,
  );
  const selectPlayers = db.prepare(
    `SELECT p.id, p.name, p.created_at, p.last_seen_at, c.x, c.y, c.castle_level
       FROM players p JOIN cities c ON c.player_id = p.id
      ORDER BY p.last_seen_at DESC, p.id LIMIT ?`,
  );
  const countMarchKinds = db.prepare('SELECT kind, COUNT(*) AS n FROM marches GROUP BY kind');
  const selectNotice = db.prepare(
    'SELECT player_id FROM cities WHERE notice_at IS NOT NULL AND notice_at <= ? ORDER BY notice_at, player_id LIMIT 1',
  );
  const updateNotice = db.prepare('UPDATE cities SET notice_at = ? WHERE player_id = ?');
  const selectOccupied = db.prepare(
    'SELECT 1 AS hit FROM cities WHERE x = ?1 AND y = ?2 UNION ALL SELECT 1 FROM alliance_flags WHERE x = ?1 AND y = ?2 LIMIT 1',
  );
  const countIn = db.prepare('SELECT COUNT(*) AS n FROM cities WHERE x BETWEEN ? AND ? AND y BETWEEN ? AND ?');
  const selectIn = db.prepare(
    `SELECT c.player_id, p.name, pa.avatar, c.x, c.y, c.shield_until, c.shield_newbie,
            CASE WHEN c.castle_next_at IS NOT NULL AND c.castle_next_at <= ?
                 THEN c.castle_next_level ELSE c.castle_level END AS level,
            m.alliance_id, a.tag AS alliance_tag
       FROM cities c JOIN players p ON p.id = c.player_id
       LEFT JOIN player_avatars pa ON pa.player_id = c.player_id
       LEFT JOIN alliance_members m ON m.player_id = c.player_id
       LEFT JOIN alliances a ON a.id = m.alliance_id
      WHERE c.x BETWEEN ? AND ? AND c.y BETWEEN ? AND ?
      ORDER BY c.y, c.x`,
  );
  const countAll = db.prepare('SELECT COUNT(*) AS n FROM cities');

  const MARCH_COLUMNS =
    'id, player_id, kind, state, from_x, from_y, to_x, to_y, resource, node_level, capacity, amount, troops, loot, hero, rally_id, via, depart_at, arrive_at, gather_until, return_at, next_event_at';
  const insertMarchStmt = db.prepare(
    `INSERT INTO marches (player_id, kind, state, from_x, from_y, to_x, to_y, resource, node_level, capacity, amount,
                          troops, loot, hero, rally_id, via, depart_at, arrive_at, gather_until, return_at, next_event_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateMarchStmt = db.prepare(
    // A rally moves its marches: where they go from and to, by which road, and when, changes with the stage.
    `UPDATE marches SET state = ?, from_x = ?, from_y = ?, to_x = ?, to_y = ?, via = ?, amount = ?, troops = ?, loot = ?,
                        depart_at = ?, arrive_at = ?, gather_until = ?, return_at = ?, next_event_at = ?
      WHERE id = ?`,
  );
  const deleteMarchStmt = db.prepare('DELETE FROM marches WHERE id = ?');
  const postponeMarchStmt = db.prepare('UPDATE marches SET next_event_at = ? WHERE id = ?');
  const selectMarchesOf = db.prepare(`SELECT ${MARCH_COLUMNS} FROM marches WHERE player_id = ? ORDER BY id`);
  const countCaravansOf = db.prepare("SELECT COUNT(*) AS n FROM marches WHERE player_id = ? AND kind IN ('gather', 'ship')");
  const selectMarchById = db.prepare(`SELECT ${MARCH_COLUMNS} FROM marches WHERE id = ?`);
  const countArmiesOf = db.prepare("SELECT COUNT(*) AS n FROM marches WHERE player_id = ? AND kind IN ('hunt', 'attack', 'reinforce', 'rally', 'forage')");
  const countScoutsOf = db.prepare("SELECT COUNT(*) AS n FROM marches WHERE player_id = ? AND kind = 'scout'");
  const selectIncoming = db.prepare(
    `SELECT ${MARCH_COLUMNS} FROM marches
      WHERE to_x = ? AND to_y = ? AND (kind IN ('attack', 'scout') OR (kind = 'rally' AND rally_id IS NULL)) AND state = 'going'
      ORDER BY arrive_at, id`,
  );
  const selectWaitingRallies = db.prepare(
    `SELECT ${MARCH_COLUMNS} FROM marches
      WHERE to_x = ? AND to_y = ? AND kind = 'rally' AND rally_id IS NULL AND state = 'waiting'
      ORDER BY id`,
  );
  const selectReinforcements = db.prepare(
    `SELECT ${MARCH_COLUMNS} FROM marches
      WHERE to_x = ? AND to_y = ? AND kind = 'reinforce' AND state IN ('going', 'stationed')
      ORDER BY id`,
  );
  const selectNear = db.prepare(
    `SELECT ${MARCH_COLUMNS} FROM marches
      WHERE state NOT IN ('gathering', 'stationed', 'waiting') AND kind <> 'scout' AND player_id <> ?
        AND NOT (rally_id IS NOT NULL AND state = 'going' AND next_event_at >= ${NEVER})
        AND id IN (SELECT id FROM march_boxes WHERE x0 <= ? AND x1 >= ? AND y0 <= ? AND y1 >= ?)
      ORDER BY id DESC LIMIT ?`,
  );
  const selectRallyMembers = db.prepare(`SELECT ${MARCH_COLUMNS} FROM marches WHERE rally_id = ? ORDER BY id`);
  const selectOpenRallies = db.prepare(
    `SELECT ${MARCH_COLUMNS} FROM marches
      WHERE kind = 'rally' AND rally_id IS NULL AND state IN ('waiting', 'going')
        AND player_id IN (SELECT player_id FROM alliance_members WHERE alliance_id = ?)
      ORDER BY id`,
  );
  const selectMonster = db.prepare('SELECT killed_at FROM monsters WHERE x = ? AND y = ?');
  const upsertMonster = db.prepare(
    `INSERT INTO monsters (x, y, killed_at) VALUES (?, ?, ?)
     ON CONFLICT (x, y) DO UPDATE SET killed_at = excluded.killed_at`,
  );
  const selectMonstersIn = db.prepare(
    'SELECT x, y FROM monsters WHERE x BETWEEN ? AND ? AND y BETWEEN ? AND ? AND killed_at >= ?',
  );
  const selectBoss = db.prepare('SELECT fighters_left, hit_at, killed_at FROM bosses WHERE x = ? AND y = ?');
  const upsertBoss = db.prepare(
    `INSERT INTO bosses (x, y, fighters_left, hit_at, killed_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (x, y) DO UPDATE SET fighters_left = excluded.fighters_left, hit_at = excluded.hit_at, killed_at = excluded.killed_at`,
  );
  const selectBossesIn = db.prepare(
    `SELECT x, y, fighters_left, hit_at, killed_at FROM bosses
      WHERE x BETWEEN ? AND ? AND y BETWEEN ? AND ? AND (hit_at >= ? OR killed_at >= ?)`,
  );
  const toBoss = (row: Row): BossRecord => ({
    left: Number(row.fighters_left),
    hitAt: Number(row.hit_at),
    killedAt: row.killed_at === null || row.killed_at === undefined ? null : Number(row.killed_at),
  });
  const selectFort = db.prepare('SELECT alliance_id, taken_at, guards FROM forts WHERE x = ? AND y = ?');
  const upsertFort = db.prepare(
    `INSERT INTO forts (x, y, alliance_id, taken_at, guards) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (x, y) DO UPDATE SET alliance_id = excluded.alliance_id, taken_at = excluded.taken_at, guards = excluded.guards`,
  );
  const selectForts = db.prepare(
    'SELECT f.x, f.y, f.alliance_id, f.taken_at, f.guards, a.tag FROM forts f LEFT JOIN alliances a ON a.id = f.alliance_id ORDER BY f.y, f.x',
  );
  const toFort = (row: Row): FortRecord => {
    // A holder that is gone (its row deleted without the forts) leaves the fort nobody's.
    const held = row.alliance_id !== null && row.alliance_id !== undefined && (row.tag === undefined || row.tag !== null);
    return {
      allianceId: held ? Number(row.alliance_id) : null,
      takenAt: held && row.taken_at !== null && row.taken_at !== undefined ? Number(row.taken_at) : null,
      guards: !held && typeof row.guards === 'string' ? (JSON.parse(row.guards) as TroopBag) : null,
    };
  };
  const insertReport = db.prepare('INSERT INTO reports (player_id, created_at, data) VALUES (?, ?, ?)');
  const selectReports = db.prepare('SELECT id, created_at, data FROM reports WHERE player_id = ? AND id < ? ORDER BY id DESC LIMIT ?');
  const selectAllReports = db.prepare('SELECT id, created_at, data FROM reports WHERE player_id = ? ORDER BY id DESC');
  const countReportsOf = db.prepare('SELECT COUNT(*) AS n FROM reports WHERE player_id = ?');
  const deleteOwnReport = db.prepare('DELETE FROM reports WHERE id = ? AND player_id = ?');
  const selectLastReport = db.prepare('SELECT MAX(id) AS id FROM reports WHERE player_id = ?');
  const toStoredReport = (row: Row): StoredReport => ({ id: Number(row.id), at: Number(row.created_at), report: JSON.parse(String(row.data)) as Report });
  const jsonOrNull = <T>(value: unknown): T | null => (value === null || value === undefined ? null : (JSON.parse(String(value)) as T));
  const selectDueMarch = db.prepare(
    // At the same instant a caravan that leaves a node is settled before one that arrives there.
    `SELECT ${MARCH_COLUMNS} FROM marches WHERE next_event_at <= ?
      ORDER BY next_event_at, CASE state WHEN 'going' THEN 1 ELSE 0 END, id LIMIT 1`,
  );
  const WEEK_COLUMNS = 'week, kind, drawn_at, by_owner, late, announced_at, started_at';
  const selectWeek = db.prepare(`SELECT ${WEEK_COLUMNS} FROM weeks WHERE week = ?`);
  const selectWeeks = db.prepare(`SELECT ${WEEK_COLUMNS} FROM weeks ORDER BY week`);
  const selectPendingWeek = db.prepare(`SELECT ${WEEK_COLUMNS} FROM weeks WHERE started_at IS NULL ORDER BY week LIMIT 1`);
  // A new kind is a new proclamation: it is told again.
  const upsertWeek = db.prepare(
    `INSERT INTO weeks (week, kind, drawn_at, by_owner, late) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (week) DO UPDATE SET kind = excluded.kind, drawn_at = excluded.drawn_at, by_owner = excluded.by_owner,
                                     announced_at = CASE WHEN weeks.kind = excluded.kind THEN weeks.announced_at END
      WHERE weeks.started_at IS NULL`,
  );
  const updateWeekAnnounced = db.prepare('UPDATE weeks SET announced_at = ? WHERE week = ?');
  const updateWeekStarted = db.prepare('UPDATE weeks SET started_at = ? WHERE week = ? AND started_at IS NULL');
  const toWeek = (row: Row): WeekRow => ({
    week: Number(row.week),
    kind: String(row.kind),
    drawnAt: Number(row.drawn_at),
    byOwner: Number(row.by_owner) === 1,
    late: Number(row.late) === 1,
    announcedAt: row.announced_at === null ? null : Number(row.announced_at),
    startedAt: row.started_at === null ? null : Number(row.started_at),
  });
  const selectCityPlayers = db.prepare('SELECT player_id FROM cities ORDER BY player_id');
  const selectArmyMarches = db.prepare(`SELECT ${MARCH_COLUMNS} FROM marches WHERE troops IS NOT NULL ORDER BY id`);
  // The level as stored, which an upgrade finished since the last save does not show yet: close enough for a list.
  const selectCityStamps = db.prepare(
    'SELECT c.player_id, p.name, c.castle_level, c.updated_at FROM cities c JOIN players p ON p.id = c.player_id ORDER BY c.player_id',
  );
  const selectRankingAlliances = db.prepare(
    'SELECT a.id, a.name, a.tag, m.player_id FROM alliances a JOIN alliance_members m ON m.alliance_id = a.id ORDER BY a.id, m.player_id',
  );
  const upsertEventPoints = db.prepare(
    `INSERT INTO event_points (event, player_id, points, reached_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (event, player_id) DO UPDATE SET points = excluded.points, reached_at = excluded.reached_at
     WHERE points <> excluded.points`,
  );
  const EVENT_ROW = `SELECT e.player_id, e.points, e.reached_at, p.name, a.tag FROM event_points e
     JOIN players p ON p.id = e.player_id
     LEFT JOIN alliance_members m ON m.player_id = e.player_id LEFT JOIN alliances a ON a.id = m.alliance_id`;
  const selectEventTop = db.prepare(`${EVENT_ROW} WHERE e.event = ? AND e.points > 0 ORDER BY e.points DESC, e.reached_at, e.player_id LIMIT ?`);
  const selectEventOne = db.prepare(`${EVENT_ROW} WHERE e.event = ? AND e.player_id = ? AND e.points > 0`);
  const countEventAhead = db.prepare(
    `SELECT COUNT(*) AS n FROM event_points WHERE event = ?
     AND (points > ? OR (points = ? AND (reached_at < ? OR (reached_at = ? AND player_id < ?))))`,
  );
  const selectLastEnded = db.prepare('SELECT MAX(event) AS event FROM events_ended');
  const insertEventEnded = db.prepare('INSERT OR IGNORE INTO events_ended (event, kind, ended_at) VALUES (?, ?, ?)');
  const selectNode = db.prepare('SELECT remaining, busy_by, depleted_at FROM nodes WHERE x = ? AND y = ?');
  const upsertNode = db.prepare(
    `INSERT INTO nodes (x, y, remaining, busy_by, depleted_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (x, y) DO UPDATE SET remaining = excluded.remaining, busy_by = excluded.busy_by,
                                      depleted_at = excluded.depleted_at`,
  );
  const selectNodesIn = db.prepare(
    'SELECT x, y, remaining, busy_by, depleted_at FROM nodes WHERE x BETWEEN ? AND ? AND y BETWEEN ? AND ?',
  );

  const nullable = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
  const toMarch = (row: Row): March => ({
    id: Number(row.id),
    playerId: Number(row.player_id),
    kind: String(row.kind) as MarchKind,
    state: String(row.state) as MarchState,
    fromX: Number(row.from_x),
    fromY: Number(row.from_y),
    toX: Number(row.to_x),
    toY: Number(row.to_y),
    resource: String(row.resource) as ResourceId,
    nodeLevel: Number(row.node_level),
    capacity: Number(row.capacity),
    amount: Number(row.amount),
    troops: jsonOrNull<TroopBag>(row.troops),
    loot: jsonOrNull<ResourceBag>(row.loot),
    // Present only when a hero leads the march, as in a march that has not been saved yet.
    ...(row.hero === null || row.hero === undefined ? {} : { hero: JSON.parse(String(row.hero)) as BattleHero }),
    ...(row.rally_id === null || row.rally_id === undefined ? {} : { rallyId: Number(row.rally_id) }),
    ...(row.via === null || row.via === undefined ? {} : { via: JSON.parse(String(row.via)) as Point[] }),
    departAt: Number(row.depart_at),
    arriveAt: Number(row.arrive_at),
    gatherUntil: nullable(row.gather_until),
    returnAt: nullable(row.return_at),
    nextEventAt: Number(row.next_event_at),
  });
  const viaText = (via: readonly Point[] | undefined): string | null => (via && via.length > 0 ? JSON.stringify(via.map((p) => ({ x: p.x, y: p.y }))) : null);
  const toNode = (row: Row): NodeState => ({
    remaining: Number(row.remaining),
    busyBy: nullable(row.busy_by),
    depletedAt: nullable(row.depleted_at),
  });

  let transactionDepth = 0;
  function transaction<T>(fn: () => T): T {
    // Nested calls join the outer transaction: SQLite has one transaction per connection.
    if (transactionDepth > 0) return fn();
    db.exec('BEGIN IMMEDIATE');
    transactionDepth++;
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    } finally {
      transactionDepth--;
    }
  }

  let savepoints = 0;
  function savepoint<T>(fn: () => T): T {
    if (transactionDepth === 0) return transaction(fn);
    const name = `part_${++savepoints}`;
    db.exec(`SAVEPOINT ${name}`);
    try {
      const result = fn();
      db.exec(`RELEASE ${name}`);
      return result;
    } catch (error) {
      db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
      throw error;
    }
  }

  const castleLevelOf = (city: CityState): number => city.buildings.castle ?? 0;
  // A castle upgrade in the queue is stored next to the level, so the map shows the new
  // level from the moment it is finished, even if the owner is away.
  const nextLevelOf = (city: CityState): number | null => castleOrder(city)?.toLevel ?? null;
  const nextAtOf = (city: CityState): number | null => castleOrder(city)?.finishAt ?? null;

  const store: Store = {
    alliances: createAllianceStore(db),
    dms: createDmStore(db),
    accounts: createAccountStore(db),
    anticheat: createAnticheatStore(db),
    feedback: createFeedbackStore(db),
    gifts: createGiftStore(db),
    avatars: createAvatarStore(db),
    stats: createStatsStore(db),
    transaction,
    savepoint,

    getPlayer(id) {
      const row = selectPlayer.get(id) as Row | undefined;
      if (!row) return null;
      return {
        id: Number(row.id),
        name: String(row.name),
        createdAt: Number(row.created_at),
        lastSeenAt: Number(row.last_seen_at),
      };
    },

    createPlayerWithCity(id, name, city, x, y, now) {
      transaction(() => {
        insertPlayer.run(id, name, now, now);
        insertActivity.run(dayOf(now), id);
        insertCity.run(
          id,
          x,
          y,
          castleLevelOf(city),
          nextLevelOf(city),
          nextAtOf(city),
          city.shieldUntil ?? null,
          city.shieldNewbie ? 1 : 0,
          JSON.stringify(city),
          now,
          nextOrderEnd(city),
        );
      });
    },

    touchPlayer(id, name, now) {
      updatePlayer.run(name, now, id);
    },

    touchSeen(id, at) {
      updateSeen.run(at, id);
    },

    playerLang(id) {
      const row = selectLang.get(id) as Row | undefined;
      return typeof row?.lang === 'string' ? row.lang : null;
    },

    setPlayerLang(id, lang) {
      updateLang.run(lang, id);
    },

    getCity(playerId) {
      const row = selectCity.get(playerId) as Row | undefined;
      if (!row) return null;
      return { city: JSON.parse(String(row.state)) as CityState, x: Number(row.x), y: Number(row.y) };
    },

    saveCity(playerId, city, now) {
      const result = updateCity.run(
        castleLevelOf(city),
        nextLevelOf(city),
        nextAtOf(city),
        city.shieldUntil ?? null,
        city.shieldNewbie ? 1 : 0,
        JSON.stringify(city),
        now,
        nextOrderEnd(city),
        playerId,
      );
      if (Number(result.changes) !== 1) throw new Error(`city of player ${playerId} does not exist`);
      cityMilestonesOf(playerId, city, now);
    },

    nextCityNotice(now) {
      const row = selectNotice.get(now) as Row | undefined;
      return row ? Number(row.player_id) : null;
    },

    postponeCityNotice(playerId, at) {
      updateNotice.run(at, playerId);
    },

    isOccupied(x, y) {
      return selectOccupied.get(x, y) !== undefined;
    },

    countCastles(x0, y0, x1, y1) {
      return Number((countIn.get(x0, x1, y0, y1) as Row).n);
    },

    castlesIn(x0, y0, x1, y1, now) {
      return (selectIn.all(now, x0, x1, y0, y1) as Row[]).map((row) => ({
        playerId: Number(row.player_id),
        name: String(row.name),
        avatar: typeof row.avatar === 'string' ? row.avatar : null,
        x: Number(row.x),
        y: Number(row.y),
        level: Number(row.level),
        shieldUntil: nullable(row.shield_until),
        shieldNewbie: Number(row.shield_newbie) === 1,
        allianceId: nullable(row.alliance_id),
        allianceTag: row.alliance_tag === null || row.alliance_tag === undefined ? null : String(row.alliance_tag),
      }));
    },

    cityAt(x, y) {
      const row = selectCityAt.get(x, y) as Row | undefined;
      if (!row) return null;
      return { playerId: Number(row.player_id), name: String(row.name), city: JSON.parse(String(row.state)) as CityState };
    },

    playerAt(x, y) {
      const row = selectPlayerAt.get(x, y) as Row | undefined;
      return row ? { playerId: Number(row.player_id), name: String(row.name) } : null;
    },

    addSupport(message) {
      const recent = Number((countSupport.get(message.telegramId, message.at - 3_600_000) as Row).n);
      if (recent >= SUPPORT_PER_HOUR) return false;
      insertSupport.run(message.telegramId, message.name, message.kind, message.text, message.at);
      return true;
    },

    listSupport(limit, all) {
      return ((all ? listSupportAll : listSupportOpen).all(limit) as Row[]).map(toSupport);
    },

    getSupport(id) {
      const row = selectSupport.get(id) as Row | undefined;
      return row ? toSupport(row) : null;
    },

    answerSupport(id, answer, at) {
      updateSupport.run(answer, at, id);
    },

    sanctions(id) {
      const row = selectSanctions.get(id) as Row | undefined;
      return { bannedUntil: nullable(row?.banned_until), mutedUntil: nullable(row?.muted_until) };
    },

    setBan(id, until) {
      updateBan.run(until, id);
    },

    setMute(id, until) {
      updateMute.run(until, id);
    },

    lockName(id, name) {
      updateLockedName.run(name, id);
    },

    addComplaint(c) {
      return Number(insertComplaint.run(c.messageId, c.allianceId, c.reporterId, c.authorId, c.authorName, c.text, c.at).changes) === 1;
    },

    listComplaints(limit, all) {
      return ((all ? listComplaintsAll : listComplaintsOpen).all(limit) as Row[]).map((row) => ({
        id: Number(row.id),
        messageId: Number(row.message_id),
        allianceId: Number(row.alliance_id),
        reporterId: Number(row.reporter_id),
        authorId: Number(row.author_id),
        authorName: String(row.author_name),
        text: String(row.text),
        at: Number(row.created_at),
        resolvedAt: nullable(row.resolved_at),
      }));
    },

    resolveComplaints(messageId, at) {
      updateComplaints.run(at, messageId);
    },

    chatMessage(id) {
      const row = selectChatMessage.get(id) as Row | undefined;
      if (!row) return null;
      return {
        id: Number(row.id),
        allianceId: Number(row.alliance_id),
        playerId: Number(row.player_id),
        name: String(row.name),
        text: String(row.text),
        at: Number(row.created_at),
      };
    },

    deleteChatMessage(id) {
      deleteChatMessageStmt.run(id);
    },

    crystals(id) {
      const row = selectCrystals.get(id) as Row | undefined;
      return row ? Number(row.crystals) : 0;
    },

    changeCrystals({ playerId, delta, reason, ref = null, note = null, at, toFund = 0 }) {
      if (!Number.isSafeInteger(delta) || delta === 0) throw new Error('changeCrystals: delta must be a whole number, not zero');
      if (!Number.isSafeInteger(toFund) || toFund < 0 || (toFund > 0 && toFund > -delta)) throw new Error('changeCrystals: bad fund share');
      return transaction(() => {
        if (ref !== null && selectLedgerRef.get(reason, ref)) return { ok: false, reason: 'duplicate' };
        const row = selectCrystals.get(playerId) as Row | undefined;
        if (!row) return { ok: false, reason: 'no_player' };
        const balance = Number(row.crystals) + delta;
        if (balance < 0) return { ok: false, reason: 'not_enough' };
        updateCrystals.run(balance, playerId);
        insertLedger.run(playerId, delta, balance, reason, ref, note, at);
        if (toFund > 0) updateFund.run(toFund);
        return { ok: true, balance };
      });
    },

    crystalLedger(playerId, limit) {
      return (selectLedger.all(playerId, limit) as Row[]).map((row) => ({
        id: Number(row.id),
        delta: Number(row.delta),
        balance: Number(row.balance),
        reason: String(row.reason),
        ref: row.ref === null ? null : String(row.ref),
        note: row.note === null ? null : String(row.note),
        at: Number(row.at),
      }));
    },

    crystalFund() {
      return Number((selectFund.get() as Row).amount);
    },

    recordClientError({ message, source, release, at }) {
      // The same mistake in the same place is one kind, whatever page release met it.
      const key = `${message}\n${source}`;
      return transaction(() => {
        if (Number(bumpClientError.run(at, release, key).changes) > 0) return 'seen';
        if (Number((countClientErrors.get() as Row).n) >= CLIENT_ERROR_KINDS) return 'full';
        insertClientError.run(key, message, source, release, at, at);
        return 'new';
      });
    },

    clientErrors(limit) {
      return (selectClientErrors.all(limit) as Row[]).map((row) => ({
        message: String(row.message),
        source: String(row.source),
        release: String(row.release),
        count: Number(row.count),
        firstAt: Number(row.first_at),
        lastAt: Number(row.last_at),
      }));
    },

    createStarOrder({ playerId, stars, crystals, at }) {
      return Number(insertStarOrder.run(playerId, stars, crystals, at).lastInsertRowid);
    },

    starOrder(id) {
      return starOrderOf(selectStarOrder.get(id) as Row | undefined);
    },

    openStarOrdersSince(playerId, since) {
      return Number((countOpenStarOrders.get(playerId, since) as Row).n);
    },

    recordStarPayment({ orderId, payerId, chargeId, stars, at }) {
      return transaction((): StarPaymentOutcome => {
        if (selectStarPayment.get(chargeId) || selectLedgerRef.get('stars', chargeId)) return { ok: false, reason: 'duplicate' };
        const order = orderId === null ? null : starOrderOf(selectStarOrder.get(orderId) as Row | undefined);
        // Telegram checked the amount against the order before taking it; a payment that does not match is not ours.
        // The payer is a Telegram user; the crystals go to the account his Telegram is linked to (Р-092).
        const account = store.accounts.playerOfTelegram(payerId);
        const why = !order || order.stars !== stars ? 'no_order' : account === null || order.playerId !== account ? 'not_his' : null;
        const credited =
          why === null ? store.changeCrystals({ playerId: account!, delta: order!.crystals, reason: 'stars', ref: chargeId, note: `заказ ${order!.id}`, at }) : null;
        // Credited or not, the payment is written down: a refund or a dispute starts from it.
        insertStarPayment.run(chargeId, payerId, order?.id ?? null, stars, credited?.ok ? order!.crystals : 0, at, null, null);
        if (why !== null) return { ok: false, reason: why };
        if (!credited!.ok) return { ok: false, reason: 'no_player' };
        // An order paid twice (one link, two payments) stays paid from the first; each payment has its row.
        markStarOrderPaid.run(at, order!.id);
        return { ok: true, balance: credited!.balance, crystals: order!.crystals };
      });
    },

    recordLostStarRefund({ payerId, chargeId, at }) {
      insertStarPayment.run(chargeId, payerId, null, 0, 0, at, at, 0);
    },

    starPayments(limit) {
      return (selectStarPayments.all(limit) as Row[]).map((row) => starPaymentOf(row)!);
    },

    starPayment(chargeId) {
      return starPaymentOf(selectStarPayment.get(chargeId) as Row | undefined);
    },

    refundStarPayment(chargeId, at, pointsPerCrystal) {
      return transaction(() => {
        const payment = starPaymentOf(selectStarPayment.get(chargeId) as Row | undefined);
        if (!payment || payment.refundedAt !== null) return null;
        // The crystals went to the account of the order; a payment with no order, to the payer's account.
        const order = payment.orderId === null ? null : starOrderOf(selectStarOrder.get(payment.orderId) as Row | undefined);
        const accountId = order?.playerId ?? store.accounts.playerOfTelegram(payment.payerId) ?? payment.payerId;
        const player = store.getPlayer(accountId);
        // An account made after the payment is another account: it never had these crystals.
        const same = player !== null && player.createdAt <= payment.paidAt;
        const taken = same ? Math.min(payment.credited, store.crystals(accountId)) : 0;
        if (taken > 0) store.changeCrystals({ playerId: accountId, delta: -taken, reason: 'stars_refund', ref: chargeId, note: payment.orderId === null ? null : `заказ ${payment.orderId}`, at });
        // The crystals not found on the balance were spent; those spent on VIP since bought points (Р-118).
        let vipTaken = 0;
        const record = same ? store.getCity(accountId) : null;
        if (record) {
          // Each VIP purchase is counted by one refund at most: the oldest open ones first.
          let missing = payment.credited - taken;
          let onVip = 0;
          for (const buy of selectVipBuysSince.all(accountId, payment.paidAt) as Row[]) {
            if (missing <= 0) break;
            const claim = Math.min(missing, Number(buy.open));
            claimVipBuy.run(claim, Number(buy.id));
            missing -= claim;
            onVip += claim;
          }
          const before = vipPoints(record.city);
          const city = removeVipPoints(record.city, Math.floor(onVip * pointsPerCrystal));
          vipTaken = before - vipPoints(city);
          if (vipTaken > 0) store.saveCity(accountId, city, at);
        }
        markStarPaymentRefunded.run(at, taken, chargeId);
        return { taken, vipTaken, payment: { ...payment, refundedAt: at, takenBack: taken } };
      });
    },

    clearClientErrors() {
      return Number(deleteClientErrors.run().changes);
    },

    deletePlayer(id) {
      transaction(() => {
        for (const statement of erasePlayer) statement.run(id);
      });
    },

    changeIdentity({ playerId, name, x, y, at }) {
      return transaction(() => {
        const player = selectPlayer.get(playerId) as Row | undefined;
        const city = selectCity.get(playerId) as Row | undefined;
        if (!player || !city) throw new Error(`No player ${playerId}`);
        const peers = (selectDmPeers.all(playerId) as Row[]).map((row) => Number(row.peer));
        const chats = (selectSaidIn.all(playerId) as Row[]).map((row) => Number(row.alliance_id));
        insertIdentityChange.run(playerId, at, String(player.name), name, Number(city.x), Number(city.y), x, y);
        updateLockedName.run(name, playerId);
        moveCity.run(x, y, playerId);
        for (const { statement, withTime } of forgetIdentity) withTime ? statement.run(playerId, at) : statement.run(playerId);
        return { peers, chats };
      });
    },

    identityChanges(playerId) {
      return (selectIdentityChanges.all(playerId) as Row[]).map((row) => ({
        at: Number(row.at),
        oldName: String(row.old_name),
        newName: String(row.new_name),
        oldX: Number(row.old_x),
        oldY: Number(row.old_y),
        newX: Number(row.new_x),
        newY: Number(row.new_y),
      }));
    },

    markActive(playerId, day) {
      insertActivity.run(day, playerId);
    },

    activeDaysSince(day) {
      const rows = db.prepare('SELECT player_id, COUNT(*) AS n FROM activity WHERE day >= ? GROUP BY player_id').all(day) as Row[];
      return new Map(rows.map((row) => [Number(row.player_id), Number(row.n)]));
    },

    pruneActivity(day) {
      return Number(db.prepare('DELETE FROM activity WHERE day < ?').run(day).changes);
    },

    pruneEventPoints(at) {
      return Number(db.prepare('DELETE FROM event_points WHERE event IN (SELECT event FROM events_ended WHERE ended_at < ?)').run(at).changes);
    },

    analyticsRows() {
      return {
        players: (db.prepare('SELECT id, created_at FROM players').all() as Row[]).map((r) => ({ id: Number(r.id), createdAt: Number(r.created_at) })),
        activity: (db.prepare('SELECT player_id, day FROM activity').all() as Row[]).map((r) => ({ playerId: Number(r.player_id), day: Number(r.day) })),
        milestones: (db.prepare('SELECT player_id, key, at FROM milestones').all() as Row[]).map((r) => ({
          playerId: Number(r.player_id),
          key: String(r.key),
          at: Number(r.at),
        })),
        sources: (db.prepare('SELECT player_id, source FROM player_sources').all() as Row[]).map((r) => ({ playerId: Number(r.player_id), source: String(r.source) })),
        invited: (db.prepare('SELECT invitee_id FROM referrals').all() as Row[]).map((r) => Number(r.invitee_id)),
      };
    },

    markMilestone(playerId, key, at) {
      insertMilestone.run(playerId, key, at);
    },

    setPlayerSource(playerId, source) {
      insertSource.run(playerId, source);
    },

    setPendingSource(telegramId, source, at) {
      transaction(() => {
        deleteOldPendingSources.run(at - PENDING_INVITE_MS);
        upsertPendingSource.run(telegramId, source, at);
      });
    },

    takePendingSource(telegramId, since) {
      const row = selectPendingSource.get(telegramId) as Row | undefined;
      if (!row) return null;
      deletePendingSource.run(telegramId);
      return Number(row.at) >= since ? String(row.source) : null;
    },

    totalCastles() {
      return Number((countAll.get() as Row).n);
    },

    listPlayers(limit) {
      return (selectPlayers.all(limit) as Row[]).map((row) => ({
        id: Number(row.id),
        name: String(row.name),
        createdAt: Number(row.created_at),
        lastSeenAt: Number(row.last_seen_at),
        x: Number(row.x),
        y: Number(row.y),
        castleLevel: Number(row.castle_level),
      }));
    },

    counts() {
      const marches: Record<string, number> = {};
      for (const row of countMarchKinds.all() as Row[]) marches[String(row.kind)] = Number(row.n);
      const one = (sql: string): number => Number((db.prepare(sql).get() as Row).n);
      return {
        players: one('SELECT COUNT(*) AS n FROM players'),
        marches,
        reports: one('SELECT COUNT(*) AS n FROM reports'),
        nodes: one('SELECT COUNT(*) AS n FROM nodes'),
        alliances: one('SELECT COUNT(*) AS n FROM alliances'),
        allianceMembers: one('SELECT COUNT(*) AS n FROM alliance_members'),
        chatMessages: one('SELECT COUNT(*) AS n FROM alliance_messages'),
      };
    },

    insertMarch(march) {
      const result = insertMarchStmt.run(
        march.playerId,
        march.kind,
        march.state,
        march.fromX,
        march.fromY,
        march.toX,
        march.toY,
        march.resource,
        march.nodeLevel,
        march.capacity,
        march.amount,
        march.troops ? JSON.stringify(march.troops) : null,
        march.loot ? JSON.stringify(march.loot) : null,
        march.hero ? JSON.stringify(march.hero) : null,
        march.rallyId ?? null,
        viaText(march.via),
        march.departAt,
        march.arriveAt,
        march.gatherUntil,
        march.returnAt,
        march.nextEventAt,
      );
      insertMilestone.run(march.playerId, `march:${march.kind}`, march.departAt);
      return { ...march, id: Number(result.lastInsertRowid) };
    },

    updateMarch(march) {
      const result = updateMarchStmt.run(
        march.state,
        march.fromX,
        march.fromY,
        march.toX,
        march.toY,
        viaText(march.via),
        march.amount,
        march.troops ? JSON.stringify(march.troops) : null,
        march.loot ? JSON.stringify(march.loot) : null,
        march.departAt,
        march.arriveAt,
        march.gatherUntil,
        march.returnAt,
        march.nextEventAt,
        march.id,
      );
      if (Number(result.changes) !== 1) throw new Error(`march ${march.id} does not exist`);
    },

    postponeMarch(id, nextEventAt) {
      postponeMarchStmt.run(nextEventAt, id);
    },
    deleteMarch(id) {
      deleteMarchStmt.run(id);
    },

    marchesOf(playerId) {
      return (selectMarchesOf.all(playerId) as Row[]).map(toMarch);
    },

    getMarch(id) {
      const row = selectMarchById.get(id) as Row | undefined;
      return row ? toMarch(row) : null;
    },

    countMarches(playerId, group) {
      const stmt = group === 'gather' ? countCaravansOf : group === 'army' ? countArmiesOf : countScoutsOf;
      return Number((stmt.get(playerId) as Row).n);
    },

    marchesNear(viewerId, x0, y0, x1, y1, limit) {
      return (selectNear.all(viewerId, x1, x0, y1, y0, limit) as Row[]).map(toMarch);
    },

    incomingAttacks(x, y) {
      return (selectIncoming.all(x, y) as Row[]).map(toMarch);
    },

    waitingRalliesAt(x, y) {
      return (selectWaitingRallies.all(x, y) as Row[]).map(toMarch);
    },

    reinforcementsAt(x, y) {
      return (selectReinforcements.all(x, y) as Row[]).map(toMarch);
    },

    nextDueMarch(now) {
      const row = selectDueMarch.get(now) as Row | undefined;
      return row ? toMarch(row) : null;
    },

    rallyMembers(rallyId) {
      return (selectRallyMembers.all(rallyId) as Row[]).map(toMarch);
    },

    openRalliesOfAlliance(allianceId) {
      return (selectOpenRallies.all(allianceId) as Row[]).map(toMarch);
    },

    getNode(x, y) {
      const row = selectNode.get(x, y) as Row | undefined;
      return row ? toNode(row) : null;
    },

    saveNode(x, y, node) {
      upsertNode.run(x, y, node.remaining, node.busyBy, node.depletedAt);
    },

    nodesIn(x0, y0, x1, y1) {
      return (selectNodesIn.all(x0, x1, y0, y1) as Row[]).map((row) => ({
        x: Number(row.x),
        y: Number(row.y),
        ...toNode(row),
      }));
    },

    monsterKilledAt(x, y) {
      const row = selectMonster.get(x, y) as Row | undefined;
      return row ? Number(row.killed_at) : null;
    },

    markMonsterKilled(x, y, at) {
      upsertMonster.run(x, y, at);
    },

    killedMonstersIn(x0, y0, x1, y1, since) {
      return (selectMonstersIn.all(x0, x1, y0, y1, since) as Row[]).map((row) => ({ x: Number(row.x), y: Number(row.y) }));
    },

    bossRecord(x, y) {
      const row = selectBoss.get(x, y) as Row | undefined;
      return row ? toBoss(row) : null;
    },

    saveBoss(x, y, record) {
      upsertBoss.run(x, y, record.left, record.hitAt, record.killedAt);
    },

    bossesIn(x0, y0, x1, y1, since) {
      return (selectBossesIn.all(x0, x1, y0, y1, since, since) as Row[]).map((row) => ({ x: Number(row.x), y: Number(row.y), ...toBoss(row) }));
    },

    fortRecord(x, y) {
      const row = selectFort.get(x, y) as Row | undefined;
      return row ? toFort(row) : null;
    },

    saveFort(x, y, record) {
      upsertFort.run(x, y, record.allianceId, record.takenAt, record.guards ? JSON.stringify(record.guards) : null);
    },

    forts() {
      return (selectForts.all() as Row[]).map((row) => ({
        x: Number(row.x),
        y: Number(row.y),
        tag: typeof row.tag === 'string' ? row.tag : null,
        ...toFort(row),
      }));
    },

    addReport(playerId, at, report) {
      return Number(insertReport.run(playerId, at, JSON.stringify(report)).lastInsertRowid);
    },

    reportsOf(playerId, limit, beforeId = Number.MAX_SAFE_INTEGER) {
      return (selectReports.all(playerId, beforeId, limit) as Row[]).map(toStoredReport);
    },

    allReportsOf(playerId) {
      return (selectAllReports.all(playerId) as Row[]).map(toStoredReport);
    },

    countReports(playerId) {
      return Number((countReportsOf.get(playerId) as Row).n);
    },

    deleteReports(playerId, ids) {
      return transaction(() => ids.reduce((sum, id) => sum + Number(deleteOwnReport.run(id, playerId).changes), 0));
    },

    lastReportId(playerId) {
      return Number((selectLastReport.get(playerId) as Row).id ?? 0);
    },

    getWeek(week) {
      const row = selectWeek.get(week) as Row | undefined;
      return row ? toWeek(row) : null;
    },

    weekHistory() {
      return (selectWeeks.all() as Row[]).map(toWeek);
    },

    setWeek(week, kind, at, byOwner, late) {
      return Number(upsertWeek.run(week, kind, at, byOwner ? 1 : 0, late ? 1 : 0).changes) === 1;
    },

    markWeekAnnounced(week, at) {
      updateWeekAnnounced.run(at, week);
    },

    markWeekStarted(week, at) {
      updateWeekStarted.run(at, week);
    },

    nextUnstartedWeek() {
      const row = selectPendingWeek.get() as Row | undefined;
      return row ? toWeek(row) : null;
    },

    cityPlayerIds() {
      return (selectCityPlayers.all() as Row[]).map((row) => Number(row.player_id));
    },

    armyMarches() {
      return (selectArmyMarches.all() as Row[]).map(toMarch);
    },

    cityStamps() {
      return (selectCityStamps.all() as Row[]).map((row) => ({
        playerId: Number(row.player_id),
        name: String(row.name),
        castleLevel: Number(row.castle_level),
        updatedAt: Number(row.updated_at),
      }));
    },

    setEventPoints(event, playerId, points, at) {
      upsertEventPoints.run(event, playerId, points, at);
    },

    eventTop(event, limit) {
      return (selectEventTop.all(event, limit) as Row[]).map((row, i) => ({
        playerId: Number(row.player_id),
        name: String(row.name),
        tag: row.tag === null || row.tag === undefined ? null : String(row.tag),
        place: i + 1,
        points: Number(row.points),
      }));
    },

    eventPlace(event, playerId) {
      const row = selectEventOne.get(event, playerId) as Row | undefined;
      if (!row) return null;
      const points = Number(row.points);
      const reached = Number(row.reached_at);
      const ahead = Number((countEventAhead.get(event, points, points, reached, reached, playerId) as Row).n);
      return { playerId, name: String(row.name), tag: row.tag === null || row.tag === undefined ? null : String(row.tag), place: ahead + 1, points };
    },

    lastEndedEvent() {
      const value = (selectLastEnded.get() as Row).event;
      return value === null || value === undefined ? null : Number(value);
    },

    markEventEnded(event, kind, at) {
      insertEventEnded.run(event, kind, at);
    },

    rankingAlliances() {
      const out: { id: number; name: string; tag: string; members: number[] }[] = [];
      for (const row of selectRankingAlliances.all() as Row[]) {
        const id = Number(row.id);
        let last = out[out.length - 1];
        if (!last || last.id !== id) {
          last = { id, name: String(row.name), tag: String(row.tag), members: [] };
          out.push(last);
        }
        last.members.push(Number(row.player_id));
      }
      return out;
    },

    inviteCode(playerId, fresh) {
      const have = selectInviteCode.get(playerId) as Row | undefined;
      if (have) return String(have.code);
      // A code another player already holds is drawn again; a handful of tries is plenty.
      for (let attempt = 0; attempt < 5; attempt++) {
        insertInviteCode.run(playerId, fresh());
        const made = selectInviteCode.get(playerId) as Row | undefined;
        if (made) return String(made.code);
      }
      throw new Error('could not make an invitation code');
    },

    inviterOfCode(code) {
      const row = selectCodeOwner.get(code) as Row | undefined;
      return row ? Number(row.player_id) : null;
    },

    addReferral(inviteeId, inviterId, at) {
      return Number(insertReferral.run(inviteeId, inviterId, at).changes) > 0;
    },

    referrerOf(inviteeId) {
      const row = selectReferrer.get(inviteeId) as Row | undefined;
      return row ? { inviterId: Number(row.inviter_id), name: String(row.name) } : null;
    },

    invitedFriends(inviterId, now) {
      return (selectFriends.all(now, inviterId) as Row[]).map((row) => ({
        playerId: Number(row.invitee_id),
        name: String(row.name),
        castle: Number(row.castle),
        at: Number(row.at),
        rewardedAt: row.rewarded_at === null ? null : Number(row.rewarded_at),
      }));
    },

    markFriendsRewarded(inviterId, inviteeIds, at) {
      transaction(() => {
        for (const id of inviteeIds) markReferralRewarded.run(at, inviterId, id);
      });
    },

    setPendingInvite(telegramId, inviterId, at) {
      transaction(() => {
        deleteOldPending.run(at - PENDING_INVITE_MS);
        upsertPending.run(telegramId, inviterId, at);
      });
    },

    takePendingInvite(telegramId, since) {
      const row = selectPending.get(telegramId) as Row | undefined;
      if (!row) return null;
      deletePending.run(telegramId);
      return Number(row.at) >= since ? Number(row.inviter_id) : null;
    },

    outbox: {
      add(item) {
        insertOutbox.run(item.playerId, item.text, item.openText, item.retried ? 1 : 0, item.expiresAt);
      },
      first() {
        const row = selectOutboxFirst.get() as Row | undefined;
        return row
          ? {
              id: Number(row.id),
              playerId: Number(row.player_id),
              text: String(row.text),
              openText: String(row.open_text),
              retried: Number(row.retried) === 1,
              expiresAt: Number(row.expires_at),
            }
          : null;
      },
      remove(id) {
        deleteOutbox.run(id);
      },
      markRetried(id) {
        markOutboxRetried.run(id);
      },
      size() {
        return Number((countOutbox.get() as Row).n);
      },
    },

    addAnnouncement({ ru, en, at, endsAt }) {
      return Number(insertAnnouncement.run(ru, en, at, endsAt).lastInsertRowid);
    },

    currentAnnouncement(now) {
      return announcementOf(selectCurrentAnnouncement.get(now, now) as Row | undefined);
    },

    announcements(limit) {
      return (selectAnnouncements.all(limit) as Row[]).map((row) => announcementOf(row)!);
    },

    announcement(id) {
      return announcementOf(selectAnnouncement.get(id) as Row | undefined);
    },

    endAnnouncement(id, at) {
      return Number(updateAnnouncementEnd.run(at, id).changes) > 0;
    },

    markAnnouncementBroadcast(id, at) {
      updateAnnouncementBroadcast.run(at, id);
    },

    playersSeenSince(since) {
      return (selectPlayersSeen.all(since) as Row[]).map((row) => ({ id: Number(row.id), lang: row.lang === null ? null : String(row.lang) }));
    },

    sleepCandidates(fromLevel, toLevel, seenBefore, limit) {
      return (selectSleepCandidates.all(fromLevel, toLevel, seenBefore, limit) as Row[]).map((row) => Number(row.id));
    },

    putToSleep(playerId, at) {
      transaction(() => {
        const row = selectCity.get(playerId) as Row | undefined;
        if (!row || Number(row.x) < 0) return;
        insertAsleep.run(playerId, Number(row.x), Number(row.y), at);
        moveCity.run(-playerId, -1, playerId);
      });
    },

    asleepAt(playerId) {
      const row = selectAsleep.get(playerId) as Row | undefined;
      return row ? { x: Number(row.x), y: Number(row.y), since: Number(row.since) } : null;
    },

    wake(playerId, x, y) {
      transaction(() => {
        deleteAsleep.run(playerId);
        moveCity.run(x, y, playerId);
      });
    },

    moveCastle(playerId, x, y) {
      moveCity.run(x, y, playerId);
    },

    countAsleep() {
      return Number((countAsleepRows.get() as Row).n);
    },

    exploreFog(playerId, masks) {
      transaction(() => {
        for (const [chunk, mask] of masks) if (mask !== 0) upsertFog.run(playerId, chunk, mask);
      });
    },

    fogRows(playerIds) {
      const rows: { chunk: number; mask: number }[] = [];
      for (const playerId of playerIds) {
        for (const row of selectFog.all(playerId) as Row[]) rows.push({ chunk: Number(row.chunk), mask: Number(row.mask) });
      }
      return rows;
    },

    backupTo(path) {
      // The path goes into the statement as text: a quote in it is doubled, as SQL wants.
      db.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
      // A copy is a quiet moment to fold the write-ahead log back into the file and give its room back.
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    },

    async copyTo(target, telegram = null) {
      if (path === ':memory:') {
        this.backupTo(target);
        if (telegram !== null) this.backupTo(telegram);
        return;
      }
      await copyInWorker(path, target, telegram);
      // A copy is a quiet moment to fold the write-ahead log back into the file and give its room back.
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    },

    close() {
      db.close();
    },
  };
  return store;
}
