import type { AllianceRank, AskHelpBlock, HelpKind } from './alliance.ts';
import type { ItemBag, ResourceBag, TroopBag } from './balance/types.ts';
import type { CityState, DemolishBlock, UpgradeBlock } from './city.ts';
import type { TradeBlock } from './market.ts';
import type { SecretShopBlock } from './secretShop.ts';
import type { ShipBlock, ShipReport } from './shipment.ts';
import type { IdentityBlock } from './identity.ts';
import type { ForgeBlock, HeroBlock, HireBlock } from './heroes.ts';
import type { Lang } from './i18n.ts';
import type { HealBlock } from './hospital.ts';
import type { BossReport } from './boss.ts';
import type { FortReport, FortType } from './forts.ts';
import type { GiftBag } from './gifts.ts';
import type { HuntReport } from './hunt.ts';
import type { GatherReport, March } from './march.ts';
import type { ReinforceReport } from './reinforce.ts';
import type { AttackReport, DefenseReport, ExploreReport, ScoutReport, ScoutedReport } from './siege.ts';
import type { TrainBlock } from './troops.ts';
import type { ResearchBlock } from './research.ts';

/** Shapes of the HTTP API. The server and the client import the same types. */

export interface PlayerInfo {
  id: number;
  name: string;
  /** The avatar (Р-147): a stock id or `u:<key>` of an uploaded picture; absent for the first letter of the name. */
  avatar?: string;
}

/** Why the server would not change an avatar or take a report about one (Р-147). */
export type AvatarError =
  | 'bad_avatar'
  | 'bad_image'
  | 'too_many'
  | 'upload_closed'
  | 'no_photo'
  | 'no_player'
  | 'self'
  | 'not_uploaded';

export interface LoginResponse {
  token: string;
  player: PlayerInfo;
  /** The language the server keeps for the player: the bot writes to him in it. */
  lang: Lang;
  /** A guest account was just made: the device keeps this secret to come back to it. */
  guestSecret?: string;
  /** Something about the login the player should be told (a Telegram link that worked or did not). */
  notice?: LoginNotice;
}

/**
 * A Telegram login that came by somebody's link to tie this Telegram to his account (Р-092): no
 * session yet. The page names the account, and logs in again with `link: 'yes'` or `'no'`.
 */
export interface LinkOfferResponse {
  linkOffer: { name: string };
}

/**
 * What came of a link into the bot that ties Telegram to an account (Р-092). `telegram_taken`:
 * this Telegram has a castle of its own, and the player came into it. `link_expired`: the link was old.
 */
export type LoginNotice = 'telegram_linked' | 'telegram_taken' | 'link_expired';

/** Ways into an account (Р-092). */
export type LoginKind = 'telegram' | 'email' | 'guest';

/** The ways into the player's account, and what this server can do about them. */
export interface AccountView {
  logins: {
    kind: LoginKind;
    /** The address for e-mail; empty for the others. */
    label: string;
    /** The player came in this way now: it cannot be unlinked from here. */
    current: boolean;
  }[];
  /** The server sends codes by e-mail. */
  emailLogin: boolean;
  /** A link into the bot can be made to tie Telegram to this account. */
  telegramLink: boolean;
  /** The public key of Web Push (Р-093); null when the server sends no notifications to browsers. */
  push: string | null;
}

/** What a page outside Telegram may log in with. */
export interface AuthMethodsResponse {
  guest: boolean;
  email: boolean;
}

/** An answer that brings a new session: after unlinking a way in, all older sessions end. */
export interface AccountResponse {
  account: AccountView;
  token?: string;
}

export interface LangResponse {
  lang: Lang;
}

/** The player's own place in an alliance, as much as every screen needs. */
export interface MyAlliance {
  id: number;
  name: string;
  tag: string;
  rank: AllianceRank;
  /** Requests for help of the allies the player has not answered yet. */
  toHelp: number;
  /** Players asking to join; 0 for those who do not decide. */
  waiting: number;
  /** Id of the newest message in the chat, 0 when there is none: a bigger one means news. */
  lastMessageId: number;
  /** Rallies of allies still gathering that the player has not joined. Absent when there are none. */
  rallies?: number;
  /** Level of the alliance centre: it makes every member's march bigger. */
  centerLevel: number;
}

/** An alliance in a list. Ids of alliances are public; ids of players never are. */
export interface AllianceInfo {
  id: number;
  name: string;
  tag: string;
  /** Open: anyone may join. Closed: one asks, an officer lets in. */
  open: boolean;
  members: number;
  maxMembers: number;
  leaderName: string;
}

/** A member or an applicant. He is told from the others by where his castle stands. */
export interface AllianceMemberView {
  name: string;
  /** The avatar (Р-147): a stock id or `u:<key>` of an uploaded picture; absent for the first letter of the name. */
  avatar?: string;
  rank: AllianceRank;
  x: number;
  y: number;
  castleLevel: number;
  me: boolean;
}

export interface AllianceApplicantView {
  name: string;
  x: number;
  y: number;
  castleLevel: number;
}

/** A request for help with an order, as an ally sees it. */
export interface HelpView {
  id: number;
  ownerName: string;
  kind: HelpKind;
  /** Name of the building or of the research. */
  what: string;
  level: number;
  count: number;
  max: number;
  finishAt: number;
  mine: boolean;
  /** The viewer has helped with this one already. */
  helped: boolean;
}

export interface AllianceView {
  /** Server time in milliseconds. */
  now: number;
  /** Null when the player is in no alliance. */
  alliance:
    | (AllianceInfo & {
        notice: string;
        rank: AllianceRank;
        /** Everybody in the alliance: from R5 down to R1, then by the day of joining. */
        roster: AllianceMemberView[];
        /** Those who asked to join. Shown to the leader and the officers only. */
        requests: AllianceApplicantView[];
        helps: HelpView[];
        /** The alliance's banners on the map, the oldest first. */
        flags: FlagView[];
        /** How many banners the alliance may have with its members now. */
        flagLimit: number;
        /** Level of the alliance centre, 0 until it is first raised. */
        centerLevel: number;
        /** Trophies from bosses in the treasury, not yet spent on the centre. */
        trophies: number;
        /** The forts the alliance holds, and how much they raise the production of every member, in percent. */
        forts: { x: number; y: number; type: FortType; takenAt: number | null }[];
        fortPct: number;
        /** Alliance points in the treasury, not yet given out by the leader (Р-143). */
        points: number;
        /** What came into the treasury and what the leader gave, the newest first. A gift to everybody has no name. */
        pointsLog: { at: number; kind: 'boss' | 'fort' | 'event' | 'gift'; name: string; amount: number }[];
      })
    | null;
  /** Ids of the alliances the player has asked to join. */
  applied: number[];
  /** The player has the embassy an alliance is founded with. */
  canFound: boolean;
}

export interface AllianceListResponse {
  alliances: AllianceInfo[];
}

export interface ChatMessageView {
  id: number;
  name: string;
  /** The avatar (Р-147): a stock id or `u:<key>` of an uploaded picture; absent for the first letter of the name. */
  avatar?: string;
  text: string;
  /** Server time, milliseconds. */
  at: number;
  mine: boolean;
}

export interface ChatResponse {
  messages: ChatMessageView[];
}

/**
 * A private conversation (Р-142) as one of its sides sees it. It is named by its own id: the other
 * player's id never reaches the page.
 */
export interface DmChatView {
  id: number;
  /** The other player's name. */
  name: string;
  /** The avatar (Р-147): a stock id or `u:<key>` of an uploaded picture; absent for the first letter of the name. */
  avatar?: string;
  /** The newest word, empty while there is none. */
  text: string;
  at: number;
  mine: boolean;
  unread: boolean;
  /** The player has closed the way for the other one to write to him. */
  blocked: boolean;
}

export interface DmListResponse {
  chats: DmChatView[];
}

export interface DmChatResponse {
  chat: DmChatView;
}

/** Error codes of the /api/dm requests with status 409 (400 for the `bad_` ones, 404 for `no_chat`). */
export type DmError =
  | 'bad_text'
  | 'bad_target'
  | 'no_chat'
  /** There is no castle on the tile, or no such message any more. */
  | 'no_player'
  | 'self'
  | 'fogged'
  | 'too_fast'
  | 'muted'
  /** The other player has closed the way for the player. */
  | 'blocked'
  /** The player himself has closed the way for the other one: he opens it first. */
  | 'you_blocked'
  /** Too many new conversations today. */
  | 'too_many_new';

/** Error codes of the /api/alliance/* requests with status 409 (400 for the `bad_` ones). */
export type AllianceError =
  | 'in_alliance'
  | 'not_in_alliance'
  | 'no_embassy'
  | 'bad_name'
  | 'bad_tag'
  | 'name_taken'
  | 'tag_taken'
  | 'no_alliance'
  | 'full'
  | 'already_applied'
  | 'too_many_requests'
  | 'leader_must_transfer'
  | 'no_rights'
  | 'no_member'
  | 'bad_rank'
  | 'no_request'
  | 'bad_text'
  | 'too_fast'
  | 'no_such_help'
  | 'own_help'
  | 'already_helped'
  | 'banned'
  | 'muted'
  | 'no_message'
  | 'own_message'
  | 'already_reported'
  /** The alliance centre is at its top level. */
  | 'center_max'
  /** The treasury has fewer trophies than the next level of the centre costs. */
  | 'not_enough_trophies'
  | AskHelpBlock
  /** Banners (Р-087): see FlagBlock in territory.ts. */
  | 'bad_tile'
  | 'occupied'
  | 'foreign_land'
  | 'too_far'
  | 'too_many'
  | 'not_enough_resources'
  | 'no_such_flag'
  /** The tile of the banner is under the fog of war (Р-106). */
  | 'fogged'
  /** Alliance points (Р-143): a gift that is not a whole positive number, or more than the treasury holds. */
  | 'bad_amount'
  | 'not_enough_points';

/** A banner of the player's alliance, as its members see it in the alliance. */
export interface FlagView {
  id: number;
  x: number;
  y: number;
  /** When it is built and paints the land. */
  readyAt: number;
}

/** A banner of an alliance as everybody sees it on the map (Р-087). */
export interface FlagOnMap {
  id: number;
  /** Alliance ids are public: the map paints the land of one alliance in one piece. */
  allianceId: number;
  x: number;
  y: number;
  /** Tag of the alliance. */
  tag: string;
  /** Color index of the alliance: the same as on its castles. */
  banner: number;
  /** When it is built; until then it paints no land. */
  readyAt: number;
  /** The banner of the viewer's own alliance. */
  ours: boolean;
  /** A held fort paints the land like a banner, with a square of its own size. */
  radius?: number;
  fort?: true;
}

/** A player's castle as other players see it on the map. Account ids never leave the server. */
export interface CastleOnMap {
  name: string;
  /** The avatar (Р-147): a stock id or `u:<key>` of an uploaded picture; absent for the first letter of the name. */
  avatar?: string;
  x: number;
  y: number;
  level: number;
  /** Banner color index, stable for a player. */
  banner: number;
  /** True for the castle of the player who asked. */
  mine: boolean;
  /** Under a shield: it cannot be attacked right now. */
  shielded: boolean;
  /** Tag of the owner's alliance, or null. */
  tag: string | null;
  /** The owner is in the viewer's alliance: he cannot be attacked or scouted. */
  ally: boolean;
  /** Allies only: how many more soldiers the castle takes in as reinforcements. */
  guardRoom?: number;
}

/** The player's own march. The account id stays on the server. */
export type MarchView = Omit<March, 'playerId'> & {
  /** Attacks and rallies: the name of the castle's owner, or of the boss (in Russian, from the table). */
  targetName?: string;
  /** A rally on a boss, not on a castle. */
  targetBoss?: true;
  /** A rally on a fort, or a reinforcement standing in one: `targetName` is its Russian name. */
  targetFort?: true;
  /** An ally's army in a rally: who called it and the castle it is called on. */
  rallyLeader?: string;
  rallyX?: number;
  rallyY?: number;
};

/** An army or a scout of another player on the way to the viewer's castle. */
export interface IncomingAttack {
  /** Scouts are listed only for a castle with a watchtower. */
  kind: 'attack' | 'scout';
  attackerName: string;
  fromX: number;
  fromY: number;
  /** The turning points of its road through the gates (Р-128); absent when it is straight. */
  via?: { x: number; y: number }[];
  departAt: number;
  arriveAt: number;
  /** Soldiers in the army. Known only with a watchtower. */
  soldiers: number | null;
  /** The army is a rally of several players; `attackerName` called it. */
  rally?: boolean;
}

/** Everything a player can find in the reports list. */
export type Report = HuntReport | AttackReport | DefenseReport | ScoutReport | ScoutedReport | ExploreReport | ReinforceReport | PlagueReport | EventReport | BossReport | FortReport | ShipReport | GatherReport;

export interface StoredReport {
  id: number;
  /** Server time of the event, milliseconds. */
  at: number;
  report: Report;
}

/** A page of the mail, newest first. `more`: older letters wait for the next page (`?before=` the last id). */
export interface ReportsResponse {
  reports: StoredReport[];
  more: boolean;
}

export interface DeleteReportsResponse {
  deleted: number;
}

/** A resource node that differs from its untouched state. */
export interface NodeOnMap {
  x: number;
  y: number;
  remaining: number;
  busy: boolean;
  depleted: boolean;
}

/** GET /api/shop/status: what the shop can do on this server. */
export interface ShopStatusResponse {
  /** Crystals are sold for Telegram Stars. */
  payments: boolean;
  /** The account has Telegram linked: only then can Stars be paid (Р-092). */
  telegram: boolean;
}

/** POST /api/shop/invoice: the link Telegram opens to pay for a pack. */
export interface InvoiceResponse {
  link: string;
}

export interface CityResponse {
  /** Server time in milliseconds: the moment `city` is valid for. */
  now: number;
  city: CityState;
  /** The player's caravans and armies on the map. */
  marches: MarchView[];
  /** Id of the newest report: when it grows, there is something new to read. */
  lastReportId: number;
  /** Armies marching on the player's castle right now. */
  incoming: IncomingAttack[];
  /**
   * The gates another alliance holds (Р-128): the player's armies and caravans go round them. The
   * middle of each gate's way. Absent from older servers.
   */
  shutGates?: { x: number; y: number }[];
  /** Where the castle stands on the world map. */
  position: { x: number; y: number };
  player: PlayerInfo;
  /** The player's alliance, or null. */
  alliance: MyAlliance | null;
  /**
   * Private conversations (Р-142): how many have words the player has not read, and the newest message
   * of all of them, so a page knows when to ask again. Absent from an older server.
   */
  dm?: { unread: number; lastId: number };
  /** Soldiers of allies standing in the player's castle. */
  guests: GuestView[];
  /** How many soldiers of allies the castle holds at most: its embassy decides. */
  guestRoom: number;
  /** The player's crystals. */
  crystals: number;
  /** The week of the astrologers. */
  week: WeekView;
  /** The owner's announcement in the player's language, while it is on. */
  announcement?: { id: number; text: string } | null;
  /**
   * Gifts in the mail (Р-144): letters with something still to take, and the id of the newest
   * letter (0 without any). When `last` grows, the mail asks for its letters. Absent from older servers.
   */
  gifts?: { waiting: number; last: number };
}

/** A letter of the mail with a gift (Р-144), in the player's language. */
export interface GiftLetter {
  id: number;
  at: number;
  title: string;
  text: string;
  gift: GiftBag;
  /** After this moment it can no longer be taken; null = never. */
  expiresAt: number | null;
  /** When the player took it; null while not taken. */
  claimedAt: number | null;
}

/** GET /api/gifts: the player's letters with gifts, the newest first. */
export interface GiftsResponse {
  letters: GiftLetter[];
}

/** The week of the astrologers now, and the next one once it is proclaimed (see weeks.ts). Kinds are ids of `balance.weeks.list`. */
export interface WeekView {
  kind: string;
  endsAt: number;
  next: { kind: string; startsAt: number } | null;
}

/** The plague of a week has struck: the soldiers the player lost, at home, on the road and in the hospital. */
export interface PlagueReport {
  kind: 'plague';
  lost: TroopBag;
}

/** The event has ended and the player took a rewarded place in it. */
export interface EventReport {
  kind: 'event';
  /** Id of the event in the balance tables. */
  event: string;
  place: number;
  points: number;
  /** Resources: reports from before the inventory. Newer ones give `reward` empty and everything as items. */
  reward: ResourceBag;
  /** Items into the inventory: resource packs and speedups (Р-113). */
  items?: ItemBag;
}

/** A reinforcement of an ally in the player's castle, or on its way there. Account ids never leave the server: the march id names it. */
export interface GuestView {
  /** Id of the march: what the host names when he sends it home. */
  id: number;
  ownerName: string;
  troops: TroopBag;
  /** False while it is still on the road. */
  arrived: boolean;
  arriveAt: number;
}

/** A march of another player as everyone sees it on the map: where it goes, not whose it is or what is in it. */
export interface PublicMarch {
  kind: 'gather' | 'forage' | 'hunt' | 'attack' | 'reinforce' | 'rally';
  state: 'going' | 'returning';
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** The turning points of its road through the gates (Р-128), those in sight; absent when it is straight. */
  via?: { x: number; y: number }[];
  departAt: number;
  arriveAt: number;
  returnAt: number | null;
}

export interface MapMarchesResponse {
  marches: PublicMarch[];
}

/** Everything in a map chunk that changes over time. */
export interface MapStateResponse {
  castles: CastleOnMap[];
  /** Banners that paint any tile of the chunk: also those standing in the chunks next to it. */
  flags: FlagOnMap[];
  nodes: NodeOnMap[];
  /** Monster camps that are destroyed right now. */
  deadMonsters: { x: number; y: number }[];
  /** Bosses that are dead or wounded right now; the others are whole. Absent from older servers. */
  bosses?: BossOnMap[];
  /** Forts and fortresses standing in the chunk (Р-088). Absent from older servers. */
  forts?: FortOnMap[];
}

/** A fort or a fortress as everybody sees it on the map. */
export interface FortOnMap {
  x: number;
  y: number;
  type: FortType;
  /** Tag of the alliance that holds it; null while it is nobody's. */
  tag: string | null;
  /** Color index of the holder's alliance, as on its castles and banners. */
  banner: number | null;
  /** The viewer's alliance holds it. */
  ours: boolean;
  /** Nobody may attack it until then: its new holder brings his guards. */
  peaceUntil: number | null;
  /** The monsters left in a fort nobody holds; 0 once it is held. */
  guards: number;
  /** The holder's members only: how many more soldiers it takes in. */
  room?: number;
}

/** A boss that is not whole: dead until `backAt`, or wounded with `left` of its `count` fighters. */
export interface BossOnMap {
  x: number;
  y: number;
  left: number;
  count: number;
  /** While it is dead: when it comes back. */
  backAt: number | null;
}

/**
 * What the live channel (`GET /api/live`, decision Р-091) says. It carries no state, only which
 * part of it to ask for again: the city, the alliance, its chat, the world chat, chunks of the map,
 * other players' marches.
 */
export type LiveKind = 'city' | 'alliance' | 'chat' | 'world' | 'map' | 'marches' | 'fog';

/** The first message of the live channel. */
export interface LiveHello {
  /** A comment comes down the stream at least this often; a longer silence means it is dead. */
  heartbeatMs: number;
  release: string;
}

/** A `map` message of the live channel: the chunks whose state changed, as `cy * 40 + cx`. */
export interface LiveMapChange {
  chunks: number[];
}

export interface ErrorResponse {
  error: string;
}

/** Error codes of POST /api/city/upgrade with status 409 (400 for `bad_plot`). */
export type UpgradeError = UpgradeBlock;

/** Error codes of POST /api/city/demolish with status 409 (400 for `bad_plot`). */
export type DemolishError = DemolishBlock;

/** Error codes of POST /api/market/trade with status 409 (400 for `bad_trade`). */
export type TradeError = TradeBlock;

/** POST /api/market/trade: the city after the trade and what the market gave. */
export type TradeResponse = CityResponse & { got: number };
/** The alliance shop sold these items (Р-143); they are in the city's inventory already. */
/** `bought` is the items of an item lot; `got` the resources of a resource lot (Р-153), already in the city. */
export type AllianceShopResponse = CityResponse & { bought: ItemBag; got: ResourceBag };

/** Error codes of POST /api/secret-shop/* with status 409 (400 for `bad_lot`). */
export type SecretShopError = SecretShopBlock | 'not_enough_crystals';

/** Error codes of POST /api/identity with status 409 (Р-148); 400 `not_confirmed` without the word. */
export type IdentityError = IdentityBlock | 'army_out' | 'under_attack' | 'leader_must_transfer' | 'map_full';

/** Error codes of POST /api/research/start with status 409. */
export type ResearchError = ResearchBlock;

/** Error codes of POST /api/march/recall with status 409. */
export type RecallError =
  | 'no_such_march'
  | 'already_returning'
  /** The march is in a rally that has set out: nobody turns back on the way to the battle. */
  | 'rally_marching';

/** Error codes of POST /api/troops/train with status 409. */
export type TrainError = TrainBlock;

/** Error codes of POST /api/march/hunt with status 409. */
export type HuntError =
  /** The tile is under the fog of war: a scout must see it first (Р-106). */
  | 'fogged'
  /** Every road there passes a gate another alliance holds (Р-128). */
  | 'gates_shut'
  | 'not_a_monster'
  /** A boss is attacked only by a rally of an alliance. */
  | 'boss_rally_only'
  | 'bad_army'
  | 'no_troops'
  | 'march_size'
  | 'no_free_march'
  | 'monster_dead'
  | 'no_stamina'
  | HeroBlock;

/** Error codes of POST /api/march/attack with status 409. */
export type AttackError =
  /** The tile is under the fog of war: a scout must see it first (Р-106). */
  | 'fogged'
  /** Every road there passes a gate another alliance holds (Р-128). */
  | 'gates_shut'
  | 'not_a_castle'
  | 'own_castle'
  | 'shielded'
  | 'cooldown'
  | 'ally'
  | 'no_free_scout'
  /** Scouts: mountains and water close the castle off, no road leads to it (Р-106). */
  | 'unreachable'
  | 'bad_army'
  | 'no_troops'
  | 'march_size'
  | 'no_free_march'
  | HeroBlock;

/** Error codes of POST /api/march/reinforce with status 409 (400 for `bad_army`). */
export type ReinforceError =
  /** The tile is under the fog of war: a scout must see it first (Р-106). */
  | 'fogged'
  /** Every road there passes a gate another alliance holds (Р-128). */
  | 'gates_shut'
  | 'not_a_castle'
  | 'own_castle'
  /** The owner of the castle is not in the player's alliance. */
  | 'not_ally'
  /** The castle holds no more soldiers of allies: its embassy decides how many. */
  | 'no_room'
  /** An army of the player already stands in that castle or is on its way there. */
  | 'already_there'
  | 'bad_army'
  | 'no_troops'
  | 'march_size'
  | 'no_free_march';

/** Error codes of POST /api/market/ship (Р-150): 400 for `bad_cargo`, 409 for the rest. */
export type ShipError =
  | ShipBlock
  /** The tile is under the fog of war (Р-106). */
  | 'fogged'
  /** Every road there passes a gate another alliance holds (Р-128). */
  | 'gates_shut'
  | 'not_a_castle'
  | 'own_castle'
  /** The owner of the castle is not in the player's alliance. */
  | 'not_ally'
  | 'no_free_caravan';

/** Error codes of POST /api/guest/dismiss with status 409. */
export type DismissError = 'no_such_guest';

/** Error codes of POST /api/hospital/heal with status 409. */
export type HealError = HealBlock;

/** Error codes of POST /api/heroes/hire (400 for `unknown_hero`, 409 for the rest). */
export type HireError = HireBlock;

/** Error codes of POST /api/heroes/forge (400 for `unknown_hero` and `bad_slot`, 409 for the rest). */
export type ForgeError = ForgeBlock;

/** Error codes of POST /api/march/explore (400 for `bad_tile`, 409 for the rest). */
export type ExploreError = 'bad_tile' | 'no_free_scout';

/**
 * The fog of war as the player sees it (Р-106): what he, his allies and their scouts have seen.
 * `cells` is a bitset of `side` × `side` cells of `cell` × `cell` tiles, row by row, lowest bit
 * first, in base64 (fog.ts). A set bit is a cell that is seen.
 */
export interface FogResponse {
  cell: number;
  side: number;
  cells: string;
}

/** Error codes of POST /api/march/gather with status 409. */
export type GatherError =
  /** The tile is under the fog of war: a scout must see it first (Р-106). */
  | 'fogged'
  /** Every road there passes a gate another alliance holds (Р-128). */
  | 'gates_shut'
  | 'not_a_node'
  | 'resource_locked'
  | 'no_free_caravan'
  | 'already_sent'
  | 'node_busy'
  | 'node_depleted';

/** Error codes of POST /api/march/forage: an army sent to gather at a node (А-10). */
export type ForageError =
  /** The tile is under the fog of war: a scout must see it first (Р-106). */
  | 'fogged'
  /** Every road there passes a gate another alliance holds (Р-128). */
  | 'gates_shut'
  | 'not_a_node'
  | 'resource_locked'
  | 'already_sent'
  | 'node_busy'
  | 'node_depleted'
  | 'bad_army'
  | 'no_troops'
  | 'march_size'
  | 'no_free_march'
  | HeroBlock;

/** One of the armies in a rally, as the allies see it. */
export interface RallyMemberView {
  name: string;
  soldiers: number;
  /** False while it is still on its way to the caller's castle. */
  arrived: boolean;
  me: boolean;
}

/** A rally of the player's alliance, as its members see it. Account ids never leave the server: the id of the caller's march names it. */
export interface RallyView {
  id: number;
  leaderName: string;
  /** Where the caller's castle stands: the armies of the allies gather there. */
  fromX: number;
  fromY: number;
  /** The castle under attack, or the lair of the boss. */
  x: number;
  y: number;
  targetName: string;
  targetLevel: number;
  /** The rally goes against a boss, not a castle. Absent for a castle. */
  boss?: true;
  /** The rally goes against a fort of this type: `targetName` is its Russian name. */
  fort?: FortType;
  /** `waiting` until it sets out at `departAt`, then `marching` until the battle at `arriveAt`. */
  state: 'waiting' | 'marching';
  departAt: number;
  /** Known once it has set out; until then, as if the caller went alone. */
  arriveAt: number;
  /** Soldiers in the rally and on their way to it. */
  soldiers: number;
  /** How many it can take: the caller's embassy decides. */
  capacity: number;
  /** The caller first. */
  members: RallyMemberView[];
  /** The player called it. */
  mine: boolean;
  /** The player's army is in it or on its way there. */
  joined: boolean;
}

export interface RalliesResponse {
  /** Server time in milliseconds. */
  now: number;
  rallies: RallyView[];
}

/** Error codes of POST /api/rally/call with status 409 (400 for `bad_army` and `bad_wait`). */
export type CallRallyError =
  | AttackError
  /** The boss on the tile is dead: it comes back later. */
  | 'boss_dead'
  /** The player's alliance holds the fort already. */
  | 'fort_ours'
  /** The fort was taken not long ago: its new holder has a peace to bring his guards. */
  | 'fort_peace'
  /** The fort is too far from the alliance's land: forts are taken from the approaches. */
  | 'fort_far'
  | 'not_in_alliance'
  /** A rally is called from the embassy. */
  | 'no_embassy'
  | 'bad_wait';

/** Error codes of POST /api/rally/join with status 409 (400 for `bad_army`). */
export type JoinRallyError =
  /** Every road there passes a gate another alliance holds (Р-128). */
  | 'gates_shut'
  /** No such rally among those of the player's alliance that still gather. */
  | 'no_rally'
  | 'own_rally'
  | 'already_joined'
  /** The rally gathers no more soldiers: the caller's embassy decides how many. */
  | 'rally_full'
  /** The army would not reach the caller's castle before the rally sets out. */
  | 'too_late'
  | 'ally'
  | 'cooldown'
  | 'bad_army'
  | 'no_troops'
  | 'march_size'
  | 'no_free_march';

/** A player in the rankings. Account ids never leave the server: a player is named, not numbered. */
export interface RankedPlayer {
  rank: number;
  name: string;
  /** The avatar (Р-147): a stock id or `u:<key>` of an uploaded picture; absent for the first letter of the name. */
  avatar?: string;
  /** Tag of his alliance, or null. */
  tag: string | null;
  castle: number;
  power: number;
}

/** An alliance in the rankings: its power is the power of its members together. Alliance ids are open. */
export interface RankedAlliance {
  rank: number;
  id: number;
  name: string;
  tag: string;
  members: number;
  power: number;
}

/** The lists of the strongest players and alliances, counted at `at`, and where the viewer stands. */
export interface RankingsResponse {
  at: number;
  players: RankedPlayer[];
  alliances: RankedAlliance[];
  /** The viewer's place among all players, or null until the next count knows him. */
  me: { rank: number; power: number } | null;
  /** The place of the viewer's alliance, or null without one. */
  myAlliance: { rank: number; power: number } | null;
}

/** A line of an event's table. Account ids never leave the server. */
export interface EventRow {
  place: number;
  name: string;
  tag: string | null;
  points: number;
}

/** The last event that has begun: its best and the viewer's place. */
export interface EventResponse {
  /** The week of the event (see shared/src/events.ts). */
  id: number;
  top: EventRow[];
  me: EventRow | null;
}

/** GET /api/invites: the player's invitation link and the friends who came by it. */
export interface InvitesResponse {
  /** The link to share; null while the server does not know its bot (a test server). */
  link: string | null;
  /** Friends in the order they came. Numbers of players are not given out. */
  friends: { name: string; castle: number; rewarded: boolean }[];
  /** Friends whose reward can be taken now. */
  ready: number;
  /** Friends already rewarded, counting toward `invites.maxRewarded`. */
  rewarded: number;
  /** The name of whoever invited the player, if anybody did. */
  invitedBy: string | null;
  /** The bot can prepare a ready invitation message (`POST /api/invites/message`); absent from an older server. */
  message?: boolean;
}

/** POST /api/invites/message: a prepared message for Telegram's `shareMessage`. */
export interface InvitesMessageResponse {
  id: string;
}

/** How the player shared the game, for the owner's report: POST /api/invites/shared. */
export type ShareKind = 'story' | 'message';

/** POST /api/invites/claim: the city with the reward in it. */
export interface InvitesClaimResponse extends CityResponse {
  reward: ResourceBag;
  friends: number;
}

/** Kinds of a report sent from the game (Р-109). */
export type FeedbackKindView = 'bug' | 'idea' | 'other';

/** What the page knew when the player wrote: the server checks and cuts every field. */
export interface FeedbackContextView {
  release?: string;
  platform?: 'telegram' | 'app' | 'browser';
  client?: string;
  screen?: { w: number; h: number; dpr: number };
  view?: string;
  x?: number;
  y?: number;
  lang?: string;
  agent?: string;
  errors?: string[];
}

/** POST /api/feedback. `image` is a data URL of a JPEG or PNG. */
export interface FeedbackRequest {
  kind: FeedbackKindView;
  text: string;
  context: FeedbackContextView;
  image?: string;
}

/** GET /api/feedback: the player's latest reports, the newest first, with the owner's answers. */
export interface FeedbackListResponse {
  reports: { id: number; kind: FeedbackKindView; text: string; at: number; answer: string | null; answeredAt: number | null }[];
}
