import { randomBytes } from 'node:crypto';
import { LEADER_RANK } from '../../shared/src/alliance.ts';
import { bossPoints, buyShopLot, fortPoints, goalPoints } from '../../shared/src/allianceShop.ts';
import type { BuyBlock } from '../../shared/src/allianceShop.ts';
import { BUILDING_IDS, RESEARCH_IDS, RESOURCE_IDS, TROOP_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, BuildingId, ItemBag, ResearchId, ResourceBag, TroopBag, TroopId } from '../../shared/src/balance/types.ts';
import { CALM_WEEK } from '../../shared/src/balance/validate.ts';
import { applyWeek, drawWeek, plagueCity, plagueLossPct, thinOut, weekAnnounceAt, weekIndex, weekStart } from '../../shared/src/weeks.ts';
import { addBag, advance, castleLevel, buildOrders, createCity, demolishPlot, finishedOrders, nextOrderEnd, startUpgrade } from '../../shared/src/city.ts';
import type { CityState, DemolishBlock, UpgradeBlock } from '../../shared/src/city.ts';
import { trade } from '../../shared/src/market.ts';
import type { TradeBlock } from '../../shared/src/market.ts';
import { arriveWithShipment, bagValue, loadShipment, parseCargo, planShipment } from '../../shared/src/shipment.ts';
import type { ShipReport } from '../../shared/src/shipment.ts';
import { buyFixed, buyLot, openShop, refreshShop } from '../../shared/src/secretShop.ts';
import type { SecretShopBlock, ShelfSeen, ShopSeed } from '../../shared/src/secretShop.ts';
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from '../../shared/src/map/constants.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { areaRoute, scoutRoute } from '../../shared/src/map/route.ts';
import { gateWay } from '../../shared/src/map/ways.ts';
import type { Route } from '../../shared/src/map/route.ts';
import { OBJECT, RESOURCE_NODE_TYPES, tileLevel, tileObject, tileSubtype } from '../../shared/src/map/tiles.ts';
import { checkHero, forgeGear, grantHeroXp, heroComesHome, hireHero, sendHero } from '../../shared/src/heroes.ts';
import type { BattleHero, ForgeBlock, HeroBlock, HireBlock } from '../../shared/src/heroes.ts';
import { admitWounded, hospitalFree, splitLosses, startHealing } from '../../shared/src/hospital.ts';
import type { HealBlock } from '../../shared/src/hospital.ts';
import { arriveAtMonster, monsterOf, planHunt } from '../../shared/src/hunt.ts';
import { bossNow, bossOf, fightBoss } from '../../shared/src/boss.ts';
import type { BossReport } from '../../shared/src/boss.ts';
import { planForage } from '../../shared/src/forage.ts';
import { inBounds, zoneAt } from '../../shared/src/map/zones.ts';
import {
  arrive,
  caravanSlots,
  currentNode,
  finishGathering,
  isGatherMarch,
  nodeAvailability,
  nodeCapacity,
  planGather,
  recall,
} from '../../shared/src/march.ts';
import type { March, Point } from '../../shared/src/march.ts';
import type {
  AttackError,
  BossOnMap,
  CallRallyError,
  CastleOnMap,
  DismissError,
  ExploreError,
  FlagOnMap,
  FogResponse,
  ForageError,
  FortOnMap,
  GatherError,
  GuestView,
  IncomingAttack,
  HuntError,
  IdentityError,
  JoinRallyError,
  MapStateResponse,
  MarchView,
  MyAlliance,
  PublicMarch,
  NodeOnMap,
  PlayerInfo,
  RalliesResponse,
  RallyView,
  RecallError,
  ReinforceError,
  ShipError,
  RankingsResponse,
  EventResponse,
  InvitesResponse,
  GiftLetter,
  StoredReport,
  WeekView,
} from '../../shared/src/protocol.ts';
import { cleanGift, takeGift } from '../../shared/src/gifts.ts';
import { arriveAsReinforcement, leaveCastle, planReinforce, reinforceCapacity } from '../../shared/src/reinforce.ts';
import {
  arriveAtRally,
  isRallyWait,
  leaveRally,
  planJoin,
  planRally,
  rallyCapacity,
  rallyTroops,
  ridesWithRally,
  setOut,
  shareRally,
  walkHome,
} from '../../shared/src/rally.ts';
import type { AttackReport, GuestInput, SiegeStep } from '../../shared/src/siege.ts';
import { claimQuest } from '../../shared/src/quests.ts';
import { claimFeat } from '../../shared/src/feats.ts';
import { claimLogin, openChest, rollDaily, utcDay } from '../../shared/src/daily.ts';
import { activeEvent, eventOf, eventPoints, lastEvent, placeReward, rewardedPlaces, rollEvent, takeGoal } from '../../shared/src/events.ts';
import type { EventTime } from '../../shared/src/events.ts';
import { startResearch } from '../../shared/src/research.ts';
import {
  arriveAsScout,
  arriveAtCastle,
  arriveExploring,
  exploreReport,
  dropShield,
  isExplorer,
  isHiddenFromScouts,
  isShielded,
  noteRaid,
  noticesScouts,
  planAttack,
  planExplore,
  planExploreArea,
  isAreaExplorer,
  scoutRoad,
  planScout,
  revealRidden,
  scoutSight,
  raidCooldownLeftMs,
} from '../../shared/src/siege.ts';
import type { NotifyEvent, RallyOffReason } from './notify/messages.ts';
import type { ResearchBlock } from '../../shared/src/research.ts';
import { spendStamina } from '../../shared/src/stamina.ts';
import { friendsReward, inviteCodeOf, inviteGift, inviteParam, rewardableFriends } from '../../shared/src/invites.ts';
import {
  addTroops,
  marchSizeOf,
  armyMarchSlots,
  armySize,
  parseArmy,
  pickArmy,
  startTraining,
  takeTroops,
} from '../../shared/src/troops.ts';
import type { TrainBlock } from '../../shared/src/troops.ts';
import { NO_BOOST, armyBoost, scoutSightBonus, scoutSlots } from '../../shared/src/bonus.ts';
import { isLang, langFromCode, withLang } from '../../shared/src/i18n.ts';
import { identityBlock, identityName, takeIdentity } from '../../shared/src/identity.ts';
import { DAY_MS, SHARE_MESSAGE, SHARE_STORY, SHOP_OPENED, dayOf, sourceOf } from './analytics.ts';
import { SITTING_GAP_MS } from './stats.ts';
import type { PlaytimeRow } from './store/statsStore.ts';
import { buyItem, buyShield, fundShare, isSpeedupTarget, speedUp } from '../../shared/src/crystals.ts';
import { addItems, isCrystalPack, isItemTarget, itemDef, monsterDrop, openCrystals, openPacks, useBoost, useSpeedups, useTeleport } from '../../shared/src/items.ts';
import type { OpenPacksBlock, UseBoostBlock, UseSpeedupsBlock, UseTeleportBlock } from '../../shared/src/items.ts';
import { teleportTileBlock } from '../../shared/src/teleport.ts';
import type { TeleportTileBlock } from '../../shared/src/teleport.ts';
import { buyVipPoints } from '../../shared/src/vip.ts';
import type { VipBuyBlock } from '../../shared/src/vip.ts';
import type { ShieldBlock, SpeedupBlock } from '../../shared/src/crystals.ts';
import type { Lang } from '../../shared/src/i18n.ts';
import { createRng, hashCoords } from '../../shared/src/rng.ts';
import { createAccounts } from './accounts.ts';
import type { Accounts } from './accounts.ts';
import { createAllianceActions } from './alliances.ts';
import type { Mailer } from './notify/mail.ts';
import { RANKED_ALLIANCES, RANKED_PLAYERS, buildRankings } from './rankings.ts';
import type { Rankings } from './rankings.ts';
import type { AllianceActions } from './alliances.ts';
import { avatarField } from '../../shared/src/avatars.ts';
import { createAvatarActions } from './avatars.ts';
import type { AvatarActions } from './avatars.ts';
import { createDmActions } from './dms.ts';
import type { DmActions } from './dms.ts';
import { ACCOUNT_ID_FROM } from './store/accountStore.ts';
import { PENDING_INVITE_MS } from './store/store.ts';
import type { InvitedFriend, Store } from './store/store.ts';
import type { TransferRow } from './store/anticheatStore.ts';
import { findCastleSpot, findSpotInZone, findSpotNear } from './world/placement.ts';
import { landDistance, roadLandShare, landTravelMs, territoryOf } from '../../shared/src/territory.ts';
import type { Flag } from '../../shared/src/territory.ts';
import { FOG_CELL, FOG_SIDE, addChunkMask, chunkMasks, clipToSight, emptyFog, encodeFog, revealCircle, sees } from '../../shared/src/fog.ts';
import type { Fog } from '../../shared/src/fog.ts';
import { FORT_NAMES, FORT_SITES, FORT_TYPES, isGateType, fightFort, fortDef, fortFlag, fortGuards, fortPeaceUntil, fortSiteAt, holdPct } from '../../shared/src/forts.ts';
import type { FortReport, FortSite } from '../../shared/src/forts.ts';

/**
 * The game itself, between the HTTP layer and the storage.
 * Every method is synchronous on purpose: read, apply the rules, save — as one step.
 * Every method first settles the world events that are due, so it always acts on the present.
 */

export interface GameDeps {
  store: Store;
  balance: Balance;
  worldSeed: number;
  /** Current time in milliseconds. */
  now: () => number;
  /** Told about a march event that could not be settled. The event is retried later. */
  onEventError?: (march: March, error: unknown) => void;
  /**
   * The seed of the battle a march fights on arrival. It must depend on a secret the players
   * do not have: a player who can compute the seed can call the army back from every battle
   * it would lose. The same march always gets the same seed. Tests may leave it out.
   */
  battleSeed?: (march: March) => number;
  /**
   * Told what a player should hear about while he is away: an army on its way to his castle,
   * the outcome of a siege. Called after the change is saved, never from inside a transaction.
   */
  notify?: (playerId: number, event: NotifyEvent) => void;
  /** Told about a week of the astrologers that could not be drawn or begun. It is tried again later. */
  onWeekError?: (week: number, error: unknown) => void;
  /** Giving out the places of an event failed; it is tried again on the next pass. */
  onPlacesError?: (event: number, error: unknown) => void;
  /**
   * One city could not take its part of a pass over many (the plague, the places of an event).
   * It is skipped for good, so that one broken city does not hold up the world.
   */
  onCityError?: (playerId: number, what: 'plague' | 'event_place', error: unknown) => void;
  /**
   * The seed the week is drawn with. Like the battle seed, it must depend on a secret the players
   * do not have: nobody may know the weeks before the astrologers proclaim them. Tests may leave it out.
   */
  weekSeed?: (week: number) => number;
  /**
   * The seed of a player's assortment in the secret shop (Р-139). Like the week's, it must depend on
   * a secret: a player who knew it would know what an early refresh brings. Tests may leave it out.
   */
  shopSeed?: (playerId: number, window: number, refreshes: number) => number;
  /**
   * The seed a new identity is drawn with (Р-148): the name and the place. It must depend on a secret,
   * or whoever knows the player's number and the minute could tell the new name. Tests may leave it out.
   */
  identitySeed?: (playerId: number, at: number) => number;
  /** Told about a city whose finished orders could not be written down. It is looked at again later. */
  onNoticeError?: (playerId: number, error: unknown) => void;
  /** The link that opens the game with a start parameter; absent or null while the bot is unknown. */
  gameLink?: (startParam: string) => string | null;
  /** Sends the codes of e-mail login (Р-092). Absent = no mail. */
  mailer?: Mailer | null;
  /** Fetches a Telegram user's profile photo for his avatar (Р-147). Absent = no bot. */
  telegramPhoto?: (telegramId: number) => Promise<Uint8Array | null>;
  /** Local development: with no mailer an e-mail code goes to the log and back to the page. */
  devCodes?: boolean;
  /** Keys the hashes of e-mail codes. Tests may leave it out: a random one is made. */
  codeSecret?: string;
  /** Lines for the server's log (development e-mail codes). */
  log?: (line: string) => void;
}

export interface CityView {
  now: number;
  city: CityState;
  marches: MarchView[];
  lastReportId: number;
  incoming: IncomingAttack[];
  /** The gates another alliance holds (Р-128). */
  shutGates: Point[];
  position: { x: number; y: number };
  player: PlayerInfo;
  alliance: MyAlliance | null;
  /** Private conversations not read yet (Р-142). */
  dm: { unread: number; lastId: number };
  guests: GuestView[];
  guestRoom: number;
  crystals: number;
  week: WeekView;
  announcement: { id: number; text: string } | null;
  gifts: { waiting: number; last: number };
}

export type UpgradeOutcome = { ok: true; view: CityView } | { ok: false; reason: UpgradeBlock | 'unknown_building' };
export type DemolishOutcome = { ok: true; view: CityView } | { ok: false; reason: DemolishBlock };
export type IdentityOutcome = { ok: true; view: CityView } | { ok: false; reason: IdentityError };
export type SecretShopOutcome = { ok: true; view: CityView } | { ok: false; reason: SecretShopBlock | 'not_enough_crystals' };
export type AllianceShopOutcome = { ok: true; view: CityView; items: ItemBag } | { ok: false; reason: BuyBlock | 'not_in_alliance' };
export type TradeOutcome = { ok: true; view: CityView; got: number } | { ok: false; reason: TradeBlock };
export type ResearchOutcome = { ok: true; view: CityView } | { ok: false; reason: ResearchBlock | 'unknown_research' };
export type RecallOutcome = { ok: true; view: CityView } | { ok: false; reason: RecallError };
export type TrainOutcome = { ok: true; view: CityView } | { ok: false; reason: TrainBlock | 'unknown_troop' };
export type HuntOutcome = { ok: true; view: CityView } | { ok: false; reason: HuntError };
export type AttackOutcome = { ok: true; view: CityView } | { ok: false; reason: AttackError };
export type ReinforceOutcome = { ok: true; view: CityView } | { ok: false; reason: ReinforceError };
export type ShipOutcome = { ok: true; view: CityView } | { ok: false; reason: ShipError };
export type DismissOutcome = { ok: true; view: CityView } | { ok: false; reason: DismissError };
export type CallRallyOutcome = { ok: true; view: CityView } | { ok: false; reason: CallRallyError };
export type JoinRallyOutcome = { ok: true; view: CityView } | { ok: false; reason: JoinRallyError };
export type HealOutcome = { ok: true; view: CityView } | { ok: false; reason: HealBlock };
export type HireOutcome = { ok: true; view: CityView } | { ok: false; reason: HireBlock };
export type ForgeOutcome = { ok: true; view: CityView } | { ok: false; reason: ForgeBlock };
export type GatherOutcome = { ok: true; view: CityView } | { ok: false; reason: GatherError };
export type ForageOutcome = { ok: true; view: CityView } | { ok: false; reason: ForageError };
export type ExploreOutcome = { ok: true; view: CityView } | { ok: false; reason: ExploreError };
export type GoalOutcome = { ok: true; view: CityView; items: ItemBag } | { ok: false; reason: 'bad_goal' | 'taken' | 'not_enough_points' };
export type FeatOutcome = { ok: true; view: CityView; reward: ResourceBag } | { ok: false; reason: 'bad_feat' | 'climbed' | 'not_done' };
export type ChestOutcome = { ok: true; view: CityView; reward: ResourceBag } | { ok: false; reason: 'bad_chest' | 'opened' | 'not_enough_points' };
export type InvitesOutcome = { ok: true; view: CityView; reward: ResourceBag; friends: number } | { ok: false; reason: 'nothing_ready' };
export type LoginOutcome = { ok: true; view: CityView; reward: ResourceBag } | { ok: false; reason: 'claimed' };
export type ClaimOutcome = { ok: true; view: CityView } | { ok: false; reason: 'no_quest' | 'not_done' };
/** Refusals of a gift in the mail: no such letter, taken already, its time is over. */
export type GiftOutcome = { ok: true; view: CityView } | { ok: false; reason: 'no_gift' | 'claimed' | 'expired' };
/** Refusals of the shop: `bad_price` = the request named no price; `price_changed` = it is higher than the one named. */
type ShopBlock = 'not_enough_crystals' | 'bad_price' | 'price_changed';
export type SpeedupOutcome = { ok: true; view: CityView; price: number } | { ok: false; reason: SpeedupBlock | 'unknown_order' | ShopBlock };
export type ItemOutcome =
  | { ok: true; view: CityView }
  | { ok: false; reason: UseSpeedupsBlock | OpenPacksBlock | UseBoostBlock | 'unknown_order' | 'under_attack' | 'army_out' };
export type VipOutcome = { ok: true; view: CityView; price: number } | { ok: false; reason: VipBuyBlock | ShopBlock };
export type ShieldOutcome =
  | { ok: true; view: CityView; price: number }
  | { ok: false; reason: ShieldBlock | 'under_attack' | 'army_out' | ShopBlock };
/**
 * Refusals of a teleport (Р-146): of the item, of the moment (an army out, one on its way here), of the
 * tile picked, of a random tile none of which was found.
 */
export type CastleMoveBlock = 'army_out' | 'under_attack';
export type TeleportOutcome =
  | { ok: true; view: CityView; x: number; y: number }
  | { ok: false; reason: UseTeleportBlock | CastleMoveBlock | TeleportTileBlock | 'fogged' | 'no_room' };
export type BuyItemOutcome = { ok: true; view: CityView; price: number } | { ok: false; reason: 'bad_offer' | ShopBlock };
export type DeleteAccountOutcome = { ok: true } | { ok: false; reason: 'leader_must_transfer' | 'rally_marching' };

export class GameError extends Error {
  code: 'unknown_player' | 'map_full';
  constructor(code: 'unknown_player' | 'map_full') {
    super(code);
    this.code = code;
  }
}

export interface Game {
  /** Alliances: founding, joining, ranks, help, chat. */
  alliance: AllianceActions;
  /** Private conversations of two players (Р-142). */
  dm: DmActions;
  /** Avatars: stock, uploaded, from Telegram; complaints about them (Р-147). */
  avatar: AvatarActions;
  /** Accounts: the ways into an account, e-mail codes, links to Telegram (Р-092). */
  accounts: Accounts;
  /**
   * The player leaves the game for good: his castle, army, reports, chat messages and every
   * trace of his account are erased. A leader of allies must hand the alliance over first, and an
   * army riding with a rally cannot be called off, so then nothing happens.
   */
  deleteAccount(playerId: number): DeleteAccountOutcome;
  /** Until when the owner closed the game to the player; null when it is open to him. */
  bannedUntil(playerId: number): number | null;
  /**
   * Makes sure the player exists: a first login creates the city and puts the castle on the map.
   * `langCode` is the language of the account he came with (Telegram's `language_code`): a new
   * player starts in Russian if it is Russian and in English otherwise. Later logins do not change it.
   */
  /**
   * The player, made with a castle if he is new. `startParam` is the start parameter the game was
   * opened with: an invitation in it counts for a new player only.
   */
  ensurePlayer(id: number, name: string, langCode?: string, startParam?: unknown): PlayerInfo;
  /**
   * Takes off the map the castles whose owners have been away too long (the `asleep` table of
   * the balance), at most `limit` of them. A castle with an army out, with guests, or in an alliance
   * stays. The city is kept whole and comes back to the map the next time its owner is seen.
   */
  sleepAbandoned(limit?: number): number;
  /** The bot heard /start with a start parameter from this Telegram user. */
  heardStart(telegramId: number, startParam: string): void;
  /** The player's invitation link and the friends who came by it. */
  invites(playerId: number): InvitesResponse;
  /** Takes the rewards for the friends whose castles have grown tall enough. */
  claimInvites(playerId: number): InvitesOutcome;
  /** The player shared the game in a story or by a ready message: the owner's report counts it. Anything else is refused. */
  markShared(playerId: number, how: unknown): boolean;
  /** The language the game and the bot speak to the player in. Russian until something else is known. */
  lang(playerId: number): Lang;
  /** The player picks a language in the game. Anything but a known language is refused. */
  setLang(playerId: number, lang: unknown): { ok: true; lang: Lang } | { ok: false; reason: 'bad_lang' };
  getCity(playerId: number): CityView;
  /**
   * Starts the next level of a building. A production building goes to the plot of the yard
   * named with it; without a plot it is the player's best one of the kind, or the first empty plot.
   */
  upgrade(playerId: number, building: string, plot?: number): UpgradeOutcome;
  /** Pulls down the production building on a plot of the yard: at once, nothing is paid back. */
  demolish(playerId: number, plot: number): DemolishOutcome;
  /** Gives the market `amount` of one resource for another (Р-136). The inputs are the player's: anything odd is refused. */
  trade(playerId: number, give: unknown, get: unknown, amount: unknown): TradeOutcome;
  /**
   * Sends `cargo` (a bag of resources) from the market to the castle of an ally on tile (x, y) (Р-150): the
   * market keeps its fee at once, a caravan carries the rest there.
   */
  sendShipment(playerId: number, x: number, y: number, cargo: unknown): ShipOutcome;
  /** Buys `count` (1 without it) of an item in the alliance shop for the player's own alliance points (Р-143). */
  buyAllianceItem(playerId: number, item: unknown, count: unknown): AllianceShopOutcome;
  /** Shows the secret shop's assortment: rolls and keeps a new one when the old one's time is over (Р-139). */
  openSecretShop(playerId: number): SecretShopOutcome;
  /** Buys lot `index` of the secret shop, which the player saw as `offer` for at most `maxPrice`. */
  buySecretLot(playerId: number, shelf: ShelfSeen, index: unknown, offer: unknown, maxPrice: unknown): SecretShopOutcome;
  /** New items in the secret shop now, for crystals; the bundles stay. */
  refreshSecretShop(playerId: number, shelf: ShelfSeen, maxPrice: unknown): SecretShopOutcome;
  /** Buys a lot always on the secret shop's shelf (Р-148) for at most `maxPrice` crystals. */
  buySecretFixed(playerId: number, offer: unknown, maxPrice: unknown): SecretShopOutcome;
  /**
   * The player uses a change of identity (Р-148): a new name, the castle far away on land like its old
   * one, out of his alliance, his words in the shared chats and his private conversations erased. Not
   * while an army of his is out or one is on its way to his castle; a leader of allies hands over first.
   */
  changeIdentity(playerId: number, item: unknown): IdentityOutcome;
  /** Starts the next level of a research in the academy. */
  research(playerId: number, research: string): ResearchOutcome;
  /** Calls a march home before it has finished its trip; a reinforcement also from the castle it stands in. */
  recallMarch(playerId: number, marchId: number): RecallOutcome;
  /** Puts a batch of soldiers into training. */
  train(playerId: number, troop: string, count: number): TrainOutcome;
  /**
   * Sends an army against the monster camp on tile (x, y). `troops` is the army the player
   * picked; without it the strongest soldiers go, up to the march size. `hero` is the id of
   * the hero who leads it; without it the army goes alone.
   */
  sendHunt(playerId: number, x: number, y: number, troops?: unknown, hero?: unknown): HuntOutcome;
  /**
   * Sends an army against the castle of another player on tile (x, y). `troops` as in sendHunt.
   * The attacker gives up his own shield.
   */
  sendAttack(playerId: number, x: number, y: number, troops?: unknown, hero?: unknown): AttackOutcome;
  /** Sends a scout to look at the castle of another player on tile (x, y). */
  sendScout(playerId: number, x: number, y: number): AttackOutcome;
  /** Sends a scout into the fog of war to tile (x, y): he opens the land on his way and around it (Р-106). */
  /** A scout into the fog: to the tile, or (`area`) through the square around it (Р-106). */
  sendExplore(playerId: number, x: number, y: number, area?: boolean): ExploreOutcome;
  /** The fog of war as the player sees it: what he and his allies have seen (Р-106). */
  fog(playerId: number): FogResponse;
  /** Sends an army to stand in the castle of an ally on tile (x, y) and defend it. `troops` as in sendHunt. */
  sendReinforce(playerId: number, x: number, y: number, troops?: unknown): ReinforceOutcome;
  /** The host sends home a reinforcement that stands in his castle or is on its way there. */
  dismissGuest(playerId: number, marchId: number): DismissOutcome;
  /**
   * Calls a rally on the castle of another player on tile (x, y): the army waits at home for
   * `wait` minutes (one of the balance table's), allies join it, then all of them march together.
   * `troops` and `hero` as in sendAttack.
   */
  callRally(playerId: number, x: number, y: number, troops: unknown, hero: unknown, wait: unknown): CallRallyOutcome;
  /** Sends an army to the castle of the ally who called the rally `rallyId`, to march with it. `troops` as in sendHunt. */
  joinRally(playerId: number, rallyId: number, troops?: unknown): JoinRallyOutcome;
  /** The rallies of the player's alliance that gather or march, as its members see them. */
  rallies(playerId: number): RalliesResponse;
  /** Marches of other players on the road near the rectangle, as everyone may see them. */
  mapMarches(viewerId: number, x0: number, y0: number, x1: number, y1: number): PublicMarch[];
  /** Starts healing every wounded soldier waiting in the hospital. */
  heal(playerId: number): HealOutcome;
  /** Hires a hero for hire in the hall of heroes, for resources. */
  hireHero(playerId: number, hero: unknown): HireOutcome;
  /** Forges the next level of a hero's weapon or armour, for resources. */
  forgeGear(playerId: number, hero: unknown, slot: unknown): ForgeOutcome;
  /**
   * Finishes a running order at once for crystals: the build, the research, the healing, or the
   * training in one building (its id). The price is that of the moment, never above `maxPrice`:
   * the price the player saw and agreed to.
   */
  speedup(playerId: number, target: unknown, maxPrice: unknown): SpeedupOutcome;
  /** Puts up the shield the shop offers at index `offer`, for crystals, at no more than `maxPrice`. */
  buyShield(playerId: number, offer: unknown, maxPrice: unknown): ShieldOutcome;
  /** Buys the VIP points the shop offers at index `offer`, for crystals, at no more than `maxPrice` (Р-118). */
  buyVip(playerId: number, offer: unknown, maxPrice: unknown): VipOutcome;
  /** Uses speedups of the inventory on a running order: `uses` is a list of `{ item, count }`. */
  useSpeedups(playerId: number, target: unknown, uses: unknown): ItemOutcome;
  /** Opens `count` resource packs of one kind from the inventory. */
  openPacks(playerId: number, item: unknown, count: unknown): ItemOutcome;
  /** Uses one shield or extra queue from the inventory (Р-119). */
  useBoost(playerId: number, item: unknown): ItemOutcome;
  /**
   * Uses a teleport from the inventory (Р-146): the random one moves the castle to a free tile of its
   * zone, the other to (x, y). Only with every army at home and nothing on its way to the castle.
   */
  teleport(playerId: number, item: unknown, x?: unknown, y?: unknown): TeleportOutcome;
  /** Buys the item the shop offers at index `offer` (a teleport), for crystals, at no more than `maxPrice` (Р-146). */
  buyItem(playerId: number, offer: unknown, maxPrice: unknown): BuyItemOutcome;
  /** The player's latest reports, newest first. */
  reports(playerId: number): StoredReport[];
  /** Sends a caravan to the resource node on tile (x, y). */
  sendGather(playerId: number, x: number, y: number): GatherOutcome;
  /**
   * Sends an army to gather at the resource node on tile (x, y) (А-10): slower than a caravan, it
   * takes an army slot instead of a caravan. `troops` and `hero` as in sendHunt.
   */
  sendForage(playerId: number, x: number, y: number, troops?: unknown, hero?: unknown): ForageOutcome;
  /** Pays the reward of the finished quest and opens the next one. */
  claimQuest(playerId: number): ClaimOutcome;
  /** The player's letters with gifts, the newest first, in his language (Р-144). */
  gifts(playerId: number): GiftLetter[];
  /** Takes what the letter of gift `id` carries: once, while its time lasts. */
  claimGift(playerId: number, id: unknown): GiftOutcome;
  /** Opens the day's chest number `index`, if the day's tasks have earned it. */
  openChest(playerId: number, index: unknown): ChestOutcome;
  /** Pays the next step of the feat `id`, if the city's counter has reached it. */
  claimFeat(playerId: number, id: unknown): FeatOutcome;
  /** Takes the day's reward for coming to the game. */
  claimLogin(playerId: number): LoginOutcome;
  /** Castles and touched resource nodes of a chunk as the given player sees them. */
  mapState(cx: number, cy: number, viewerId: number): MapStateResponse;
  /** Settles every march event whose time has come. Safe to call as often as needed. */
  processDue(): void;
  /** Writes down the play time counted in memory since the last call (stats.ts). The server calls it every minute and on stop. */
  flushPlaytime(): void;
  /** The player opened the shop of crystals: the first time is a step of the panel's funnel. */
  shopOpened(playerId: number): void;
  /** The player has the game open (the live channel holds his page): he is in the game, not away. */
  here(playerId: number): void;
  /** The strongest players and alliances, and where the player and his alliance stand. */
  rankings(playerId: number): RankingsResponse;
  /** The last event that has begun: its best players and the player's place. */
  eventTable(playerId: number): EventResponse;
  /** Takes the reward of the event's goal number `index`, if the player's points have reached it. */
  takeEventGoal(playerId: number, index: unknown): GoalOutcome;
}

const MAX_NAME_LENGTH = 32;
const PLACEMENT_ATTEMPTS = 5;
const BANNER_COUNT = 5;
/** A march event that failed is tried again after this pause, so one bad event never blocks the rest. */
const EVENT_RETRY_MS = 60_000;
const REPORTS_SHOWN = 20;
/** Letters with gifts the mail shows (Р-144): those still to take and the latest taken ones. */
const GIFT_LETTERS_SHOWN = 30;
/** Letters of scouts in the fog kept in the mail: the newest ones (Р-106). */
const EXPLORE_LETTERS_KEPT = 5;
/** Other players' marches sent to the map in one answer. */
const PUBLIC_MARCHES_LIMIT = 200;
/**
 * A player who asked the server for anything this recently is looking at the game: he needs no
 * message from the bot. An idle client asks for the city every 30 seconds, and an action resets its timer.
 */
const ONLINE_MS = 90_000;
/**
 * A player who stays away is told about armies on the way with growing pauses: the first one at once,
 * the next ones no sooner than this after the last, twice as long each time, up to the longest pause.
 * Coming back to the game starts the count again. So feints cannot ring his phone all night.
 */
const ALARM_FIRST_GAP_MS = 2 * 60_000;
const ALARM_MAX_GAP_MS = 2 * 3600_000;
/**
 * News older than this is not told: after the server was down for a night, nobody needs
 * a thousand messages about what ended hours ago, and they must not crowd out a fresh alarm.
 */
const NEWS_FRESH_MS = 30 * 60_000;
/** The rankings are counted for the whole world at once and kept this long. */
const RANKINGS_FRESH_MS = 5 * 60_000;
/** Lines of an event's table the players see. */
const EVENT_TOP_SHOWN = 20;
/** The coming plague is told to the players who were in the game this recently. */

/** Removes control characters, squeezes spaces and cuts by whole characters, never inside an emoji. */
function cleanName(name: string, id: number, lang: Lang): string {
  const visible = name.replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim();
  const cut = Array.from(visible).slice(0, MAX_NAME_LENGTH).join('').trim();
  // A player who gave no name is named by his number, in his own language; accounts made
  // without Telegram count from one (their ids start at ACCOUNT_ID_FROM).
  const number = id > ACCOUNT_ID_FROM ? id - ACCOUNT_ID_FROM : id;
  return cut || (lang === 'en' ? `Player ${number}` : `Игрок ${number}`);
}

function isBuildingId(value: string): value is BuildingId {
  return (BUILDING_IDS as readonly string[]).includes(value);
}

function isResearchId(value: string): value is ResearchId {
  return (RESEARCH_IDS as readonly string[]).includes(value);
}

function isTroopId(value: string): value is TroopId {
  return (TROOP_IDS as readonly string[]).includes(value);
}

function toMarchView(march: March): MarchView {
  const { playerId: _playerId, ...view } = march;
  return view;
}

export function createGame(deps: GameDeps): Game {
  const { store, worldSeed, now } = deps;
  /** The balance tables as they are, without the week. */
  const baseBalance = deps.balance;
  /**
   * The tables of the moment being dealt with: the week of the astrologers changes them (weeks.ts).
   * Every action and every march event sets it to its own moment first (`useRulesOf`): the game is
   * synchronous, so nothing else runs between that and the end of the step.
   */
  let balance = baseBalance;
  /** Week number -> its kind, for the weeks that have begun: those never change any more. */
  const startedWeeks = new Map<number, string>();

  function weekKindAt(at: number): string | null {
    const week = weekIndex(at);
    const known = startedWeeks.get(week);
    if (known !== undefined) return known;
    const row = store.getWeek(week);
    if (!row || row.startedAt === null) return null;
    startedWeeks.set(week, row.kind);
    return row.kind;
  }

  /** The rules of the week the moment falls in. A week that has not begun yet changes nothing. */
  function useRulesOf(at: number): void {
    const kind = weekKindAt(at);
    balance = kind === null ? baseBalance : applyWeek(baseBalance, kind);
  }

  /** player → when he last asked the server for anything. Kept in memory: after a restart everyone counts as away. */
  const lastSeen = new Map<number, number>();
  /** player → the alarms and beaten-off attacks he was told about since he was last in the game. */
  const alarms = new Map<number, { count: number; lastAt: number }>();

  /** The last count of the rankings: the whole world at once, kept for a few minutes. */
  let ranked: Rankings | null = null;

  /** player → the last day his activity was written down (analytics.ts). Saves a write per request. */
  const activeDay = new Map<number, number>();
  /** Play time not yet written down, by player and day (stats.ts); `seconds` holds milliseconds here. */
  const playtime = new Map<string, PlaytimeRow>();

  /** A request after a pause longer than SITTING_GAP_MS starts a new sitting; the time between close requests is play. */
  function notePlaytime(playerId: number, before: number | undefined, at: number): void {
    const day = dayOf(at);
    const key = `${playerId}:${day}`;
    let row = playtime.get(key);
    if (!row) playtime.set(key, (row = { playerId, day, sessions: 0, seconds: 0 }));
    const gap = before === undefined ? Infinity : at - before;
    if (gap > SITTING_GAP_MS) row.sessions++;
    else row.seconds += Math.max(0, gap);
  }

  /** The player is here right now. */
  function seen(playerId: number): void {
    const at = now();
    notePlaytime(playerId, lastSeen.get(playerId), at);
    lastSeen.set(playerId, at);
    alarms.delete(playerId);
    const day = dayOf(at);
    if (activeDay.get(playerId) !== day) {
      store.markActive(playerId, day);
      // The login time is not enough: a session lasts a week, longer than a castle waits for its owner.
      store.touchSeen(playerId, at);
      activeDay.set(playerId, day);
    }
    wakeUp(playerId);
  }

  const placementWorld = {
    seed: worldSeed,
    isOccupied: (x: number, y: number) => store.isOccupied(x, y),
    countCastles: (x0: number, y0: number, x1: number, y1: number) => store.countCastles(x0, y0, x1, y1),
  };

  /**
   * What the player sees of the map (Р-106): the land around his castle and his allies' castles,
   * and whatever his scouts and theirs have seen. Counted on every look: allies come and go.
   */
  /** The road of a scout round mountains and water (Р-106): the map and the march's ends decide it. */
  function roadOf(march: Pick<March, 'kind' | 'nodeLevel' | 'fromX' | 'fromY' | 'toX' | 'toY'>): Route {
    return scoutRoad(worldSeed, baseBalance, march);
  }

  function fogOf(playerId: number): Fog {
    const fog = emptyFog();
    const membership = store.alliances.membership(playerId);
    const members = membership ? store.alliances.members(membership.allianceId) : [];
    const homes = membership ? members : [store.getCity(playerId)].filter((record) => record !== null);
    const ids = membership ? members.map((m) => m.playerId) : [playerId];
    for (const row of store.fogRows(ids)) addChunkMask(fog, row.chunk, row.mask);
    // Scouts on their way have opened the road behind them already.
    const at = now();
    for (const id of ids) for (const march of store.marchesOf(id)) if (march.kind === 'scout') revealRidden(fog, baseBalance, march, at, roadOf(march));
    // A castle asleep off the map opens nothing.
    for (const home of homes) if (inBounds(home.x, home.y)) revealCircle(fog, home.x, home.y, baseBalance.fog.homeRadius);
    // The alliance sees its own land: around its banners and the forts it holds.
    if (membership) {
      for (const flag of store.alliances.flagsOf(membership.allianceId)) revealCircle(fog, flag.x, flag.y, balance.territory.flagRadius);
      for (const flag of fortFlags()) if (flag.allianceId === membership.allianceId) revealCircle(fog, flag.x, flag.y, flag.radius ?? balance.territory.flagRadius);
    }
    return fog;
  }

  /**
   * Can the player see tile (x, y)? Something that is no tile of the map hides nothing: the
   * action refuses it for what it is.
   */
  function canSee(playerId: number, x: number, y: number): boolean {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !inBounds(x, y)) return true;
    return sees(fogOf(playerId), x, y);
  }

  /**
   * Where a castle goes after a change of identity (Р-148): a tile of the same zone the teleport could take
   * (castleTileBlock) on nobody's land, since the player leaves his alliance; far from the old one when such
   * a tile is found, else any other.
   */
  function identitySpot(playerId: number, city: CityState, from: Point, rng: () => number): Point | null {
    const away = baseBalance.identity.moveTiles;
    const forts = fortFlags();
    const r = Math.max(balance.territory.flagRadius, ...forts.map((flag) => flag.radius ?? 0));
    const free = (x: number, y: number): boolean =>
      castleTileBlock(playerId, city, from, x, y) === null &&
      territoryOf(balance, [...store.alliances.flagsIn(x - r, y - r, x + r, y + r), ...forts], now()).ownerAt(x, y) === null;
    const zone = zoneAt(from.x, from.y);
    return (
      findSpotInZone(placementWorld, zone, rng, (x, y) => Math.max(Math.abs(x - from.x), Math.abs(y - from.y)) >= away && free(x, y)) ??
      findSpotInZone(placementWorld, zone, rng, free)
    );
  }

  /**
   * The owner of a sleeping castle is back: it returns to its old tile if that is free, beside it
   * if not, and to the outskirts when there is no room there either.
   */
  function wakeUp(playerId: number): void {
    const old = store.asleepAt(playerId);
    if (!old) return;
    const rng = createRng(hashCoords(worldSeed, playerId & 0x7fffffff, store.totalCastles(), 103));
    let spot: { x: number; y: number } | null = store.isOccupied(old.x, old.y) ? null : old;
    spot ??= findSpotNear(placementWorld, old.x, old.y, CHUNK_SIZE, rng);
    for (let attempt = 0; !spot && attempt < PLACEMENT_ATTEMPTS; attempt++) spot = findCastleSpot(placementWorld, rng);
    if (!spot) throw new GameError('map_full');
    store.wake(playerId, spot.x, spot.y);
  }

  /**
   * May this message go out? A looted castle and the outcome of one's own attack always may:
   * they cannot be made up for free. Alarms and beaten-off attacks can, so they are spaced out.
   */
  function allowed(playerId: number, event: NotifyEvent, at: number): boolean {
    const free =
      event.kind === 'incoming' ||
      (event.kind === 'defense' && event.outcome !== 'broken') ||
      // A feint at the castle one's guard stands in costs the attacker one soldier, as a feint at one's own does.
      (event.kind === 'guard_fought' && event.outcome === 'held');
    if (!free) return true;
    const state = alarms.get(playerId);
    if (state) {
      const gap = Math.min(ALARM_MAX_GAP_MS, ALARM_FIRST_GAP_MS * 2 ** (state.count - 1));
      if (at - state.lastAt < gap) return false;
    }
    alarms.set(playerId, { count: (state?.count ?? 0) + 1, lastAt: at });
    return true;
  }
  /**
   * Writes down how one player made another stronger, for the search of second accounts (Р-101).
   * Only written: nobody is punished by the server. The journal never stops the game.
   */
  function noteTransfer(row: TransferRow): void {
    try {
      store.anticheat.logTransfer(row);
    } catch (error) {
      console.error('anticheat journal', error);
    }
  }

  /** A battle at a castle: what the attacker carried away and what each side lost. */
  function noteBattle(defenderId: number, attackerId: number, loot: ResourceBag, defenderLost: TroopBag, attackerLost: TroopBag, army: TroopBag, at: number): void {
    const amount = RESOURCE_IDS.reduce((sum, id) => sum + (loot[id] ?? 0), 0);
    noteTransfer({ at, kind: 'battle', fromId: defenderId, toId: attackerId, amount, fromLost: armySize(defenderLost), toLost: armySize(attackerLost), army: armySize(army) });
  }

  /** Notifications of the change being made. They leave only after the change is saved. */
  let outbox: { playerId: number; event: NotifyEvent }[] = [];

  /** Queues a message for the player. `happenedAt` is when the thing really happened: old news is dropped. */
  function tell(playerId: number, event: NotifyEvent, happenedAt?: number): void {
    if (!deps.notify) return;
    if (happenedAt !== undefined && now() - happenedAt > NEWS_FRESH_MS) return;
    outbox.push({ playerId, event });
  }

  /**
   * A player's action: read, apply the rules and save as one step. Inside a transaction, so that
   * another writer of the database (the admin tool) can never slip in between the read and the save.
   */
  function act<T>(fn: () => T): T {
    processDue();
    useRulesOf(now());
    try {
      return store.transaction(fn);
    } catch (error) {
      outbox = [];
      throw error;
    } finally {
      flushOutbox();
    }
  }

  function flushOutbox(): void {
    const batch = outbox;
    outbox = [];
    const at = now();
    for (const { playerId, event } of batch) {
      const last = lastSeen.get(playerId);
      if (last !== undefined && at - last < ONLINE_MS) continue;
      if (!allowed(playerId, event, at)) continue;
      try {
        deps.notify?.(playerId, event);
      } catch {
        // A notification is a courtesy: the game goes on without it.
      }
    }
  }

  /** The resource node on a tile, or null if the tile holds something else. */
  function nodeAt(x: number, y: number): { resource: (typeof RESOURCE_NODE_TYPES)[number]; level: number } | null {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !inBounds(x, y)) return null;
    const tile = tileAt(worldSeed, x, y);
    if (tileObject(tile) !== OBJECT.resource) return null;
    const resource = RESOURCE_NODE_TYPES[tileSubtype(tile)];
    return resource ? { resource, level: tileLevel(tile) } : null;
  }

  /**
   * Saves a city. An order that was in the saved city and is gone from the new one has ended:
   * its owner is told. Every save of a city goes through here, so no ending is missed,
   * whoever brought the city up to date: its owner, an army coming home, or the clock.
   */
  function saveCity(playerId: number, changed: CityState, at: number): void {
    const day = utcDay(at);
    const event = activeEvent(baseBalance, at);
    const stale = (changed.daily?.day ?? -1) < day || (event !== null && (changed.event?.id ?? -Infinity) < event.id);
    const before = deps.notify || stale ? store.getCity(playerId) : null;
    // The first save of a day, and of an event, writes down where the counters stood before this change.
    const city = rollEvent(before?.city ?? null, rollDaily(before?.city ?? null, changed, baseBalance, day), baseBalance, at);
    if (event) {
      const points = eventPoints(city, baseBalance, event.id);
      if (points > 0) store.setEventPoints(event.id, playerId, points, at);
    }
    if (deps.notify) {
      for (const done of before ? finishedOrders(before.city, city) : []) {
        // A name that has left the balance tables since the order was placed is told by its id.
        if (done.kind === 'build') {
          tell(playerId, { kind: 'built', building: balance.buildings[done.building]?.name ?? done.building, level: done.level }, done.at);
          if (done.building === 'castle' && done.level === baseBalance.invites.needCastle) friendGrew(playerId, done.level, done.at);
        } else if (done.kind === 'research') {
          tell(playerId, { kind: 'researched', research: balance.research[done.research]?.name ?? done.research, level: done.level }, done.at);
        } else if (done.kind === 'training') {
          tell(playerId, { kind: 'trained', troop: balance.troops[done.troop]?.name ?? done.troop, count: done.count }, done.at);
        } else {
          tell(playerId, { kind: 'healed', count: done.count }, done.at);
        }
      }
    }
    store.saveCity(playerId, city, at);
  }

  /** The castle of a player who came by an invitation has grown tall enough: his inviter may take the reward. */
  function friendGrew(playerId: number, castle: number, at: number): void {
    const referrer = store.referrerOf(playerId);
    if (!referrer) return;
    const rewarded = store.invitedFriends(referrer.inviterId, at).filter((friend) => friend.rewardedAt !== null).length;
    if (rewardableFriends(baseBalance, 1, rewarded) === 0) return;
    tell(referrer.inviterId, { kind: 'friend_grew', friendName: store.getPlayer(playerId)?.name ?? '', castle }, at);
  }

  /** Who invited a new player: by the start parameter he opened the game with, or by a code the bot heard from him. */
  function inviterOf(playerId: number, startParam: unknown, at: number): number | null {
    const code = inviteCodeOf(startParam);
    const pending = store.takePendingInvite(playerId, at - PENDING_INVITE_MS);
    const inviter = (code === null ? null : store.inviterOfCode(code)) ?? pending;
    return inviter !== null && inviter !== playerId && store.getPlayer(inviter) ? inviter : null;
  }

  /** The friends who came by the player's invitation, and which of them may be rewarded now. */
  function friendsOf(playerId: number, at: number): { friends: InvitedFriend[]; rewarded: number; ready: number[] } {
    const friends = store.invitedFriends(playerId, at);
    const rewarded = friends.filter((friend) => friend.rewardedAt !== null).length;
    const grown = friends.filter((friend) => friend.rewardedAt === null && friend.castle >= baseBalance.invites.needCastle);
    return { friends, rewarded, ready: grown.slice(0, rewardableFriends(baseBalance, grown.length, rewarded)).map((friend) => friend.playerId) };
  }

  /** Level and kind of the monster camp on a tile, or null if the tile holds something else. */
  function monsterAt(x: number, y: number): { level: number; kind: number } | null {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !inBounds(x, y)) return null;
    const tile = tileAt(worldSeed, x, y);
    return tileObject(tile) === OBJECT.monster ? { level: tileLevel(tile), kind: tileSubtype(tile) } : null;
  }

  /** Level of the boss whose lair is on a tile, or null if the tile holds something else. */
  function bossAt(x: number, y: number): number | null {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !inBounds(x, y)) return null;
    const tile = tileAt(worldSeed, x, y);
    return tileObject(tile) === OBJECT.boss ? tileLevel(tile) : null;
  }

  /** The held forts as banners that paint the land of their alliances (Р-088). */
  function fortFlags(): Flag[] {
    const flags: Flag[] = [];
    for (const row of store.forts()) {
      const site = fortSiteAt(row.x, row.y);
      const flag = site ? fortFlag(balance, site, row) : null;
      if (flag) flags.push(flag);
    }
    return flags;
  }

  /** The production bonus of the forts the alliance holds, in percent: 0 without an alliance. */
  function fortPctOf(allianceId: number | null): number {
    if (allianceId === null) return 0;
    const types = store.forts().flatMap((row) => (row.allianceId === allianceId ? [fortSiteAt(row.x, row.y)?.type ?? 'fort'] : []));
    return holdPct(balance, types);
  }

  /**
   * The players' cities take the production bonus of the forts their alliance holds now, from `at`
   * on: what they produced until then is counted with the old one.
   */
  function refreshFortPct(playerIds: readonly number[], at: number): void {
    for (const playerId of playerIds) {
      const record = store.getCity(playerId);
      if (!record) continue;
      const pct = fortPctOf(store.alliances.membership(playerId)?.allianceId ?? null);
      if ((record.city.fortPct ?? 0) === pct) continue;
      saveCity(playerId, { ...advance(record.city, balance, at), fortPct: pct }, at);
    }
  }

  /** Every member of the alliance takes the bonus of its forts from `at` on. */
  function refreshAllianceForts(allianceId: number, at: number): void {
    refreshFortPct(store.alliances.members(allianceId).map((member) => member.playerId), at);
  }

  /** Is the camp standing at `at`? A destroyed camp comes back after the respawn time. */
  function campAlive(x: number, y: number, at: number): boolean {
    const killedAt = store.monsterKilledAt(x, y);
    return killedAt === null || at >= killedAt + balance.monsters.respawnSec * 1000;
  }

  /**
   * The hero of a march after its battle: he has learnt from it, and if nobody of his army
   * lived to walk home, he is back in the castle alone.
   */
  function heroAfterBattle(city: CityState, march: March, xp: number, marchLives: boolean): CityState {
    if (!march.hero) return city;
    const wiser = grantHeroXp(city, march.hero.id, xp);
    return marchLives ? wiser : heroComesHome(wiser, march.hero.id);
  }

  /** An army event: the battle on arrival, or the return home with survivors and loot. */
  function settleHunt(march: March): void {
    if (march.state === 'going') {
      const seed = battleSeedOf(march);
      // The city at the moment of the battle: a healing that has ended by then has freed its beds.
      const record = store.getCity(march.playerId);
      const home = record ? advance(record.city, balance, march.arriveAt) : null;
      const beds = home ? hospitalFree(home, balance) : 0;
      // The camp's kind is the map's; a march sent before kinds existed meets the kind its tile has now.
      const kind = monsterAt(march.toX, march.toY)?.kind ?? 0;
      const step = arriveAtMonster(balance, march, campAlive(march.toX, march.toY, march.arriveAt), seed, beds, kind, home ? armyBoost(home, balance) : NO_BOOST);
      // The camp is gone when its last fighter fell, even if nobody of the army lived to see it.
      const destroyed = step.report.outcome === 'won' || step.report.outcome === 'draw';
      // Its items go to the inventory at once: nobody has to carry them.
      const items = destroyed && home ? monsterDrop(balance, march.nodeLevel) : {};
      store.addReport(march.playerId, march.arriveAt, Object.keys(items).length > 0 ? { ...step.report, items } : step.report);
      if (destroyed) store.markMonsterKilled(march.toX, march.toY, march.arriveAt);
      if (home) {
        let city = admitWounded(home, step.report.wounded ?? {});
        if (destroyed) city = addItems({ ...city, monstersKilled: (city.monstersKilled ?? 0) + 1, monsterLevels: (city.monsterLevels ?? 0) + march.nodeLevel }, items);
        city = heroAfterBattle(city, march, step.report.hero?.xp ?? 0, step.march !== null);
        if (city !== home) saveCity(march.playerId, city, march.arriveAt);
      }
      if (step.march) store.updateMarch(step.march);
      else store.deleteMarch(march.id);
      return;
    }
    armyComesHome(march);
  }

  /** The army is home: the soldiers go back to the castle, the loot into the stores. */
  function armyComesHome(march: March): void {
    const at = march.returnAt ?? march.nextEventAt;
    const record = store.getCity(march.playerId);
    if (record) {
      const city = advance(record.city, balance, at);
      const resources = { ...city.resources };
      for (const id of RESOURCE_IDS) resources[id] += march.loot?.[id] ?? 0;
      const back: CityState = { ...city, resources, troops: addTroops(city.troops, march.troops ?? {}) };
      saveCity(march.playerId, march.hero ? heroComesHome(back, march.hero.id) : back, at);
      tell(march.playerId, { kind: 'army_home', soldiers: armySize(march.troops ?? {}), loot: march.loot ?? {} }, at);
    }
    store.deleteMarch(march.id);
  }

  function battleSeedOf(march: March): number {
    // The seed is the same on a retry of this event and is kept in the report, so the battle can be replayed.
    return deps.battleSeed
      ? deps.battleSeed(march)
      : hashCoords(hashCoords(worldSeed, march.toX, march.toY, 303), march.id, 0, 304);
  }

  /** An attack event: the battle at the castle on arrival, or the return home. */
  function settleAttack(march: March): void {
    if (march.state !== 'going') return armyComesHome(march);
    const at = march.arriveAt;
    // Both cities as they are at the moment of the battle.
    const target = store.cityAt(march.toX, march.toY);
    const defender = target && target.playerId !== march.playerId ? advance(target.city, balance, at) : null;
    const attacker = store.getPlayer(march.playerId);
    const record = store.getCity(march.playerId);
    const home = record ? advance(record.city, balance, at) : null;
    // The allies who stand in the castle fight for it.
    const { standing, homes: guestHomes } = target && defender
      ? defendingGuests(march.toX, march.toY, [march.playerId], target.playerId, at)
      : { standing: [], homes: new Map<number, CityState | null>() };

    const step = arriveAtCastle(balance, march, defender, battleSeedOf(march), {
      attackerName: attacker?.name ?? '',
      defenderName: target?.name ?? '',
      attackerBeds: home ? hospitalFree(home, balance) : 0,
      // The owner has come over to the defender's alliance while the army was on the road: nobody fights.
      allied: target !== null && alliance.turnsBack(march.playerId, target.playerId, march.departAt),
      // Another army of his looted the castle while this one was on the road.
      cooldown: home !== null && raidCooldownLeftMs(home, march.toX, march.toY, at) > 0,
      guests: guestInputs(standing, guestHomes, target?.playerId ?? 0),
      attackerBoost: home ? armyBoost(home, balance) : NO_BOOST,
    });
    store.addReport(march.playerId, at, step.attackerReport);
    defenceAfter(step, target, standing, guestHomes, attacker?.name ?? '', at);
    if (target && step.defenderReport) {
      noteBattle(target.playerId, march.playerId, step.attackerReport.loot, step.defenderReport.lost, step.attackerReport.lost, march.troops ?? {}, at);
    }
    tell(march.playerId, {
      kind: 'attack',
      defenderName: step.attackerReport.defenderName,
      outcome: step.attackerReport.outcome,
      loot: step.attackerReport.loot,
    }, at);
    if (home) {
      let city = admitWounded(home, step.attackerWounded);
      if (step.looted) city = noteRaid(city, balance, march.toX, march.toY, at);
      city = heroAfterBattle(city, march, step.attackerReport.hero?.xp ?? 0, step.march !== null);
      if (city !== home) saveCity(march.playerId, city, at);
    }
    if (step.march) store.updateMarch(step.march);
    else store.deleteMarch(march.id);
  }

  /**
   * Who stands in the castle on the tile besides its garrison and fights for it against the given
   * attackers: the reinforcements of allies, and the host's own army waiting at home for a rally
   * he called (it is in the castle, so it cannot hide from a battle). The allies' cities at `at`.
   */
  function defendingGuests(
    x: number,
    y: number,
    attackers: readonly number[],
    hostId: number,
    at: number,
  ): { standing: March[]; homes: Map<number, CityState | null> } {
    // An army of an attacker himself, left there from the days he was an ally, stands aside.
    const allies = guestsIn(x, y).filter((guest) => !attackers.includes(guest.playerId));
    const waiting = store.marchesOf(hostId).filter((m) => m.kind === 'rally' && m.rallyId === undefined && m.state === 'waiting');
    const homes = new Map<number, CityState | null>();
    for (const guest of allies) {
      const stored = store.getCity(guest.playerId);
      homes.set(guest.id, stored ? advance(stored.city, balance, at) : null);
    }
    return { standing: [...allies, ...waiting], homes };
  }

  /** The defenders besides the garrison as the battle takes them. The host's own beds are counted after the battle. */
  function guestInputs(standing: readonly March[], homes: ReadonlyMap<number, CityState | null>, hostId: number): GuestInput[] {
    return standing.map((guest) => {
      if (guest.playerId === hostId) return { id: guest.id, troops: guest.troops ?? {}, beds: 0, own: true };
      const city = homes.get(guest.id);
      return { id: guest.id, troops: guest.troops ?? {}, beds: city ? hospitalFree(city, balance) : 0 };
    });
  }

  /** The defending side after a battle at a castle: the host's city, the reinforcements that fought, their reports and messages. */
  function defenceAfter(
    step: SiegeStep,
    target: { playerId: number; name: string } | null,
    standing: readonly March[],
    guestHomes: ReadonlyMap<number, CityState | null>,
    attackerName: string,
    at: number,
  ): void {
    let hostCity = step.defender;
    let report = step.defenderReport;
    for (const fought of step.guests) {
      const guest = standing.find((g) => g.id === fought.id)!;
      if (target && guest.playerId === target.playerId) {
        // The host's army waiting for its rally: its losses are his, its wounded go to his hospital
        // as far as the beds the garrison left allow.
        if (hostCity) hostCity = admitWounded(hostCity, splitLosses(balance, fought.lost, hospitalFree(hostCity, balance), balance.pvp.defenderWoundedPct).wounded);
        if (report) report = { ...report, lost: addTroops(report.lost, fought.lost) };
        if (armySize(fought.left) > 0) {
          store.updateMarch({ ...guest, troops: fought.left });
        } else {
          if (hostCity && guest.hero) hostCity = heroComesHome(hostCity, guest.hero.id);
          releaseMembers(guest, at, 'fallen');
          store.deleteMarch(guest.id);
        }
        continue;
      }
      const city = guestHomes.get(guest.id);
      if (city && armySize(fought.wounded) > 0) saveCity(guest.playerId, admitWounded(city, fought.wounded), at);
      if (armySize(fought.left) > 0) store.updateMarch({ ...guest, troops: fought.left });
      else store.deleteMarch(guest.id);
      const outcome = step.defenderReport?.outcome ?? 'held';
      store.addReport(guest.playerId, at, {
        kind: 'reinforce',
        x: step.attackerReport.x,
        y: step.attackerReport.y,
        hostName: target?.name ?? '',
        attackerName,
        outcome,
        troops: fought.troops,
        lost: fought.lost,
        wounded: fought.wounded,
      });
      tell(guest.playerId, { kind: 'guard_fought', hostName: target?.name ?? '', outcome, lost: armySize(fought.lost), left: armySize(fought.left) }, at);
    }
    if (target && hostCity) saveCity(target.playerId, hostCity, at);
    if (target && report) {
      store.addReport(target.playerId, at, report);
      tell(target.playerId, {
        kind: 'defense',
        attackerName: report.attackerName,
        outcome: report.outcome,
        loot: report.loot,
      }, at);
    }
  }

  /**
   * A letter about a scout in the fog: once he is done, or called back (Р-106). Written after his
   * look is stored, so it counts what the player sees now. Only the newest few stay: scouts are
   * sent often, and their letters must not push the battles out of the mail.
   */
  function writeExploreLetter(march: March, outcome: 'done' | 'recalled', at: number): void {
    const letters = store.allReportsOf(march.playerId).filter((old) => old.report.kind === 'explore');
    for (const old of letters.slice(EXPLORE_LETTERS_KEPT - 1)) store.deleteReport(old.id);
    store.addReport(march.playerId, at, exploreReport(baseBalance, march, outcome, fogOf(march.playerId), roadOf(march)));
  }

  /** A scout event: the look at the castle on arrival, or the return home. */
  function settleScout(march: March): void {
    if (march.state !== 'going') {
      store.deleteMarch(march.id);
      return;
    }
    const owner = store.getCity(march.playerId);
    // Whatever he was sent for, the scout has seen his road and the land around the tile (Р-106);
    // the scout camp of his city lets him see farther round it (Р-137).
    const farther = owner ? scoutSightBonus(owner.city, baseBalance) : 0;
    store.exploreFog(march.playerId, chunkMasks(scoutSight(baseBalance, march, roadOf(march), farther)));
    // The scout counts for quests once he gets there: sending and recalling at once earns nothing.
    if (owner) saveCity(march.playerId, { ...owner.city, scoutsSent: (owner.city.scoutsSent ?? 0) + 1 }, march.arriveAt);
    // A scout who combed an area ends his road at home.
    if (isAreaExplorer(march)) {
      store.deleteMarch(march.id);
      writeExploreLetter(march, 'done', march.arriveAt);
      return;
    }
    if (isExplorer(march)) {
      store.updateMarch(arriveExploring(march));
      writeExploreLetter(march, 'done', march.arriveAt);
      return;
    }
    const at = march.arriveAt;
    const target = store.cityAt(march.toX, march.toY);
    const defender = target && target.playerId !== march.playerId ? advance(target.city, balance, at) : null;
    const step = arriveAsScout(balance, march, defender, {
      attackerName: store.getPlayer(march.playerId)?.name ?? '',
      defenderName: target?.name ?? '',
      allied: target !== null && alliance.turnsBack(march.playerId, target.playerId, march.departAt),
      guests: target && defender ? defendingGuests(march.toX, march.toY, [march.playerId], target.playerId, at).standing.map((guest) => guest.troops ?? {}) : [],
    });
    // One report per castle: a new look replaces the old one. Otherwise free scouts would push
    // the battle reports out of the list, the scout's own and, with a watchtower, the victim's.
    for (const old of store.allReportsOf(march.playerId)) {
      if (old.report.kind === 'scout' && old.report.x === march.toX && old.report.y === march.toY) store.deleteReport(old.id);
    }
    store.addReport(march.playerId, at, step.report);
    if (target && step.defenderReport) {
      for (const old of store.allReportsOf(target.playerId)) {
        const same = old.report.kind === 'scouted' && old.report.fromX === march.fromX && old.report.fromY === march.fromY;
        if (same) store.deleteReport(old.id);
      }
      store.addReport(target.playerId, at, step.defenderReport);
    }
    store.updateMarch(step.march);
  }

  /** How many more soldiers of allies the castle on the tile takes in, counting those already on their way there. */
  function roomFor(x: number, y: number, at: number): number {
    const taken = store.reinforcementsAt(x, y).reduce((sum, march) => sum + armySize(march.troops ?? {}), 0);
    // A fort holds as many as its walls take, whoever the guards are.
    const site = fortSiteAt(x, y);
    if (site) return Math.max(0, fortDef(balance, site.type).capacity - taken);
    const host = store.cityAt(x, y);
    if (!host) return 0;
    return Math.max(0, reinforceCapacity(balance, advance(host.city, balance, at)) - taken);
  }

  /** The reinforcements that stand in the castle on the tile right now, oldest first. */
  function guestsIn(x: number, y: number): March[] {
    return store.reinforcementsAt(x, y).filter((march) => march.state === 'stationed');
  }

  /** A reinforcement event: the gate of the ally's castle on arrival, or the return home. */
  function settleReinforce(march: March): void {
    if (march.state !== 'going') return armyComesHome(march);
    const at = march.arriveAt;
    const site = fortSiteAt(march.toX, march.toY);
    if (site) {
      // The gate of a fort opens for a member of the alliance that holds it, while it has room.
      const allianceId = store.alliances.membership(march.playerId)?.allianceId ?? null;
      const held = allianceId !== null && store.fortRecord(site.x, site.y)?.allianceId === allianceId;
      const taken = guestsIn(site.x, site.y).reduce((sum, guest) => sum + armySize(guest.troops ?? {}), 0);
      store.updateMarch(arriveAsReinforcement(march, held && taken + armySize(march.troops ?? {}) <= fortDef(balance, site.type).capacity));
      return;
    }
    const target = store.cityAt(march.toX, march.toY);
    const size = armySize(march.troops ?? {});
    // The gate opens for an ally, and only while the castle has room: the embassy may have filled up meanwhile.
    let letIn = false;
    if (target && target.playerId !== march.playerId && alliance.allied(march.playerId, target.playerId)) {
      const taken = guestsIn(march.toX, march.toY).reduce((sum, guest) => sum + armySize(guest.troops ?? {}), 0);
      letIn = taken + size <= reinforceCapacity(balance, advance(target.city, balance, at));
    }
    store.updateMarch(arriveAsReinforcement(march, letIn));
    if (target && letIn) tell(target.playerId, { kind: 'reinforced', allyName: store.getPlayer(march.playerId)?.name ?? '', soldiers: size }, at);
  }

  /** A reinforcement goes home at `at`, wherever it is: out of the castle it stands in, or back from the road. */
  function sendHome(march: March, at: number): void {
    const back = march.state === 'stationed' ? leaveCastle(march, at) : recall(balance, march, null, at)?.march;
    if (back) store.updateMarch(back);
  }

  /**
   * The player has left his alliance, by himself or not: nobody stands guard for somebody who is
   * no ally any more. His reinforcements come home from wherever they are, and those of the others leave his castle.
   */
  function partWays(playerId: number): void {
    const at = now();
    for (const march of store.marchesOf(playerId)) {
      if (march.kind === 'reinforce' && march.state !== 'returning') sendHome(march, at);
      // A rally that has not set out yet: the one he called is off, from those of others he goes home.
      if (march.kind === 'rally' && march.rallyId === undefined && march.state === 'waiting') disbandRally(march, at, 'left');
      if (march.kind === 'rally' && march.rallyId !== undefined) leaveRallyAt(march, at);
    }
    // The forts of the alliance he has left raise his production no more.
    refreshFortPct([playerId], at);
    const record = store.getCity(playerId);
    if (!record) return;
    const hostName = store.getPlayer(playerId)?.name ?? '';
    for (const guest of store.reinforcementsAt(record.x, record.y)) {
      sendHome(guest, at);
      tell(guest.playerId, { kind: 'guard_sent_home', hostName });
    }
  }

  // ---- Rallies

  /** An ally's army in a rally goes home at `at` from wherever it is, if it can: waiting in the caller's castle or on the road there. */
  function leaveRallyAt(member: March, at: number): void {
    if (member.state === 'stationed') {
      const back = leaveRally(member, at);
      if (back) store.updateMarch(back);
    } else if (member.state === 'going' && !ridesWithRally(member)) {
      const back = recall(balance, member, null, at);
      if (back) store.updateMarch(back.march);
    }
  }

  /**
   * The rally is off before it set out. The allies' armies go home and are told why; the caller's
   * army never left the castle, so it is back at once. The caller hears of it unless he did it himself.
   */
  function disbandRally(rally: March, at: number, reason: RallyOffReason): void {
    const leaderName = releaseMembers(rally, at, reason);
    const record = store.getCity(rally.playerId);
    if (record) {
      const city = advance(record.city, balance, at);
      const back: CityState = { ...city, troops: addTroops(city.troops, rally.troops ?? {}) };
      saveCity(rally.playerId, rally.hero ? heroComesHome(back, rally.hero.id) : back, at);
    }
    store.deleteMarch(rally.id);
    if (reason !== 'cancelled' && reason !== 'left') tell(rally.playerId, { kind: 'rally_off', leaderName, mine: true, reason }, at);
  }

  /** The allies' armies of a rally that is off go home and are told why. Returns the caller's name. */
  function releaseMembers(rally: March, at: number, reason: RallyOffReason): string {
    const leaderName = store.getPlayer(rally.playerId)?.name ?? '';
    for (const member of store.rallyMembers(rally.id)) {
      if (member.state === 'returning') continue;
      leaveRallyAt(member, at);
      tell(member.playerId, { kind: 'rally_off', leaderName, mine: false, reason }, at);
    }
    return leaderName;
  }

  /** An ally's army reaches the castle of the rally's caller: it waits there if the rally still gathers and the two are still allies. */
  function rallyMemberArrives(march: March): void {
    const rally = march.rallyId !== undefined ? store.getMarch(march.rallyId) : null;
    const open = rally !== null && rally.kind === 'rally' && rally.state === 'waiting';
    const takenIn = open && alliance.allied(march.playerId, rally.playerId);
    store.updateMarch(arriveAtRally(march, takenIn));
    // A rally that has gone without this army: its owner hears that he was late. One that is off has told him already.
    if (rally && !open) {
      tell(march.playerId, { kind: 'rally_off', leaderName: store.getPlayer(rally.playerId)?.name ?? '', mine: false, reason: 'late' }, march.arriveAt);
    }
  }

  /**
   * The time of the rally has come. The target is looked at once more: a castle that is gone,
   * shielded, allied or was looted by the caller not long ago calls the rally off. Otherwise the
   * armies that are waiting set out together; those still on the road, those whose owners are
   * no longer allies of the caller and those who looted the target not long ago go home.
   */
  function setRallyOut(rally: March): void {
    const at = rally.departAt;
    const bossLevel = bossAt(rally.toX, rally.toY);
    if (bossLevel !== null) return setOutForBoss(rally, bossLevel);
    const site = fortSiteAt(rally.toX, rally.toY);
    if (site) return setOutForFort(rally, site);
    const target = store.cityAt(rally.toX, rally.toY);
    const record = store.getCity(rally.playerId);
    const leaderCity = record ? advance(record.city, balance, at) : null;
    const defender = target && target.playerId !== rally.playerId ? advance(target.city, balance, at) : null;
    let reason: RallyOffReason | null = null;
    if (!target || !defender || !leaderCity) reason = 'gone';
    else if (alliance.allied(rally.playerId, target.playerId)) reason = 'allied';
    else if (isShielded(defender, balance, at)) reason = 'shielded';
    else if (raidCooldownLeftMs(leaderCity, rally.toX, rally.toY, at) > 0) reason = 'cooldown';
    if (reason || !target || !leaderCity) return disbandRally(rally, at, reason ?? 'gone');

    const leaderName = store.getPlayer(rally.playerId)?.name ?? '';
    const riders: March[] = [];
    for (const member of store.rallyMembers(rally.id)) {
      if (member.state === 'returning') continue;
      let why: RallyOffReason | null = null;
      if (member.state !== 'stationed') why = 'late';
      else if (!alliance.allied(member.playerId, rally.playerId) || alliance.allied(member.playerId, target.playerId)) why = 'left';
      else {
        const home = store.getCity(member.playerId);
        if (home && raidCooldownLeftMs(advance(home.city, balance, at), rally.toX, rally.toY, at) > 0) why = 'own_cooldown';
      }
      if (why) {
        leaveRallyAt(member, at);
        tell(member.playerId, { kind: 'rally_off', leaderName, mine: false, reason: why }, at);
      } else {
        riders.push(member);
      }
    }
    // The castle hears of the time the rally really comes, its own land's pace included.
    const fast = rideOut(rally, riders, leaderCity);
    tell(target.playerId, { kind: 'incoming', attackerName: leaderName, arriveAt: fast.arriveAt, at, rally: true }, at);
  }

  /**
   * The time of a rally on a boss has come. A boss killed meanwhile calls it off; otherwise the armies
   * that wait in the caller's castle set out, and those still on the road or no longer allies go home.
   */
  function setOutForBoss(rally: March, bossLevel: number): void {
    const at = rally.departAt;
    const record = store.getCity(rally.playerId);
    const leaderCity = record ? advance(record.city, balance, at) : null;
    if (!leaderCity) return disbandRally(rally, at, 'gone');
    if (!bossNow(balance, bossLevel, store.bossRecord(rally.toX, rally.toY), at).alive) return disbandRally(rally, at, 'boss_dead');
    const leaderName = store.getPlayer(rally.playerId)?.name ?? '';
    const riders: March[] = [];
    for (const member of store.rallyMembers(rally.id)) {
      if (member.state === 'returning') continue;
      const why: RallyOffReason | null =
        member.state !== 'stationed' ? 'late' : !alliance.allied(member.playerId, rally.playerId) ? 'left' : null;
      if (why) {
        leaveRallyAt(member, at);
        tell(member.playerId, { kind: 'rally_off', leaderName, mine: false, reason: why }, at);
      } else {
        riders.push(member);
      }
    }
    rideOut(rally, riders, leaderCity);
  }

  /** The waiting armies set out together, at the pace of the rally over its land: the allies arrive with it. */
  function rideOut(rally: March, riders: March[], leaderCity: CityState): March {
    const out = setOut(balance, rally, riders, leaderCity);
    const fast = overLand(out.rally);
    store.updateMarch(fast);
    for (const member of out.members) store.updateMarch({ ...member, arriveAt: fast.arriveAt });
    return fast;
  }

  /**
   * The time of a rally on a fort has come. A fort its alliance holds by now, or one under the peace
   * of a new holder, calls it off; otherwise it sets out like a rally on a boss.
   */
  function setOutForFort(rally: March, site: FortSite): void {
    const at = rally.departAt;
    const record = store.getCity(rally.playerId);
    const leaderCity = record ? advance(record.city, balance, at) : null;
    const allianceId = store.alliances.membership(rally.playerId)?.allianceId ?? null;
    if (!leaderCity || allianceId === null) return disbandRally(rally, at, 'gone');
    const fort = store.fortRecord(site.x, site.y);
    if (fort?.allianceId === allianceId) return disbandRally(rally, at, 'fort_ours');
    if (fortPeaceUntil(balance, fort, at) !== null) return disbandRally(rally, at, 'fort_peace');
    const leaderName = store.getPlayer(rally.playerId)?.name ?? '';
    const riders: March[] = [];
    for (const member of store.rallyMembers(rally.id)) {
      if (member.state === 'returning') continue;
      const why: RallyOffReason | null =
        member.state !== 'stationed' ? 'late' : !alliance.allied(member.playerId, rally.playerId) ? 'left' : null;
      if (why) {
        leaveRallyAt(member, at);
        tell(member.playerId, { kind: 'rally_off', leaderName, mine: false, reason: why }, at);
      } else {
        riders.push(member);
      }
    }
    rideOut(rally, riders, leaderCity);
  }

  /**
   * The rally reaches the boss: one battle of all its armies, led by the caller's hero, against what
   * is left of it. The boss keeps its wounds; a killed one gives its loot to the survivors, shared by
   * what each can carry, and its trophies to the caller's alliance. Then every army walks home.
   */
  function bossBattle(rally: March, bossLevel: number): void {
    const at = rally.arriveAt;
    const boss = bossOf(balance, bossLevel);
    const leaderName = store.getPlayer(rally.playerId)?.name ?? '';
    const marches = [rally, ...store.rallyMembers(rally.id).filter(ridesWithRally)];
    const homes = marches.map((march) => {
      const stored = store.getCity(march.playerId);
      return stored ? { x: stored.x, y: stored.y, city: advance(stored.city, balance, at) } : null;
    });
    const everybody = rallyTroops(rally, marches.slice(1));
    const before = bossNow(balance, bossLevel, store.bossRecord(rally.toX, rally.toY), at);
    const fight = before.alive ? fightBoss(balance, bossLevel, before.left, everybody, rally.hero, battleSeedOf(rally), homes[0] ? armyBoost(homes[0].city, balance).troops : undefined) : null;
    if (fight) {
      store.saveBoss(rally.toX, rally.toY, { left: fight.bossLeft, hitAt: at, killedAt: fight.killed ? at : null });
    }
    // The trophies go to the alliance the caller is in at the moment of the kill.
    const allianceId = fight?.trophies ? store.alliances.membership(rally.playerId)?.allianceId ?? null : null;
    if (fight && allianceId !== null) {
      alliance.addTrophies(allianceId, fight.trophies);
      alliance.earnPoints(allianceId, 'boss', bossPoints(balance, fight.trophies), store.getPlayer(rally.playerId)?.name ?? '');
    }

    const outcome: BossReport['outcome'] = !fight ? 'gone' : !fight.killed ? 'lost' : armySize(fight.left) > 0 ? 'won' : 'draw';
    const shares = shareRally(
      balance,
      marches.map((march, i) => ({ troops: march.troops ?? {}, beds: homes[i] ? hospitalFree(homes[i].city, balance) : 0 })),
      fight ? fight.left : everybody,
      fight?.loot ?? {},
    );
    const rallyInfo = { leaderName, members: marches.length, soldiers: armySize(everybody) };
    marches.forEach((march, i) => {
      const share = shares[i]!;
      const home = homes[i];
      const report: BossReport = {
        kind: 'boss',
        x: rally.toX,
        y: rally.toY,
        bossLevel,
        bossName: boss.name,
        outcome,
        battle: fight?.battle ?? null,
        bossBefore: before.left,
        bossAfter: fight ? fight.bossLeft : before.left,
        bossCount: before.count,
        loot: share.loot,
        trophies: allianceId !== null ? (fight?.trophies ?? 0) : 0,
        lost: share.lost,
        wounded: share.wounded,
        rally: rallyInfo,
        // Only the caller's march has a hero: he led them all.
        ...(march.hero && fight ? { hero: { ...march.hero, xp: fight.xp } } : {}),
        // Every member of the rally that killed it gets the boss's items, alive or not.
        ...(fight?.killed && home && boss.items ? { items: boss.items } : {}),
      };
      store.addReport(march.playerId, at, report);
      tell(march.playerId, { kind: 'boss', boss: boss.name, outcome, loot: share.loot, trophies: report.trophies }, at);
      const lives = armySize(share.left) > 0;
      if (home) {
        let city = addItems(admitWounded(home.city, share.wounded), report.items);
        city = heroAfterBattle(city, march, fight?.xp ?? 0, lives);
        if (city !== home.city) saveCity(march.playerId, city, at);
      }
      if (!lives) return store.deleteMarch(march.id);
      const loot = fight?.killed ? share.loot : null;
      store.updateMarch(overLand(walkHome(balance, march, home ?? { x: march.fromX, y: march.fromY }, home?.city ?? null, share.left, loot, at, homeRoad(march, home))));
    });
  }

  /**
   * The rally reaches the castle: one battle of all its armies, led by the caller's hero, against
   * the garrison and the allies who stand there. Then every army walks home with its share.
   */
  function rallyBattle(rally: March): void {
    const bossLevel = bossAt(rally.toX, rally.toY);
    if (bossLevel !== null) return bossBattle(rally, bossLevel);
    const site = fortSiteAt(rally.toX, rally.toY);
    if (site) return fortBattle(rally, site);
    const at = rally.arriveAt;
    const target = store.cityAt(rally.toX, rally.toY);
    const leaderName = store.getPlayer(rally.playerId)?.name ?? '';
    const homeOf = (march: March): { x: number; y: number; city: CityState } | null => {
      const stored = store.getCity(march.playerId);
      return stored ? { x: stored.x, y: stored.y, city: advance(stored.city, balance, at) } : null;
    };
    const riding = store.rallyMembers(rally.id).filter(ridesWithRally);
    const came = { members: riding.length + 1, soldiers: armySize(rallyTroops(rally, riding)) };
    // An ally whose owner has come over to the target's alliance on the way, or who has looted the
    // castle meanwhile with another army, turns back at the gate: he neither fights nor loots.
    const riders: March[] = [];
    for (const member of riding) {
      const home = homeOf(member);
      const allied = target !== null && alliance.turnsBack(member.playerId, target.playerId, rally.departAt);
      const cooled = home !== null && raidCooldownLeftMs(home.city, rally.toX, rally.toY, at) > 0;
      if (!allied && !cooled) {
        riders.push(member);
        continue;
      }
      const outcome = allied ? ('allied' as const) : ('cooldown' as const);
      store.addReport(member.playerId, at, {
        kind: 'attack',
        x: rally.toX,
        y: rally.toY,
        defenderName: target?.name ?? '',
        defenderLevel: target ? castleLevel(advance(target.city, balance, at)) : rally.nodeLevel,
        outcome,
        battle: null,
        loot: {},
        lost: {},
        wounded: {},
        rally: { leaderName, ...came },
      });
      tell(member.playerId, { kind: 'attack', defenderName: target?.name ?? '', outcome, loot: {} }, at);
      store.updateMarch(overLand(walkHome(balance, member, home ?? { x: member.fromX, y: member.fromY }, home?.city ?? null, member.troops ?? {}, null, at, homeRoad(member, home))));
    }
    const marches = [rally, ...riders];
    const owners = marches.map((march) => march.playerId);
    const defender = target && !owners.includes(target.playerId) ? advance(target.city, balance, at) : null;
    const homes = marches.map(homeOf);
    const everybody = rallyTroops(rally, riders);
    const { standing, homes: guestHomes } = target && defender
      ? defendingGuests(rally.toX, rally.toY, owners, target.playerId, at)
      : { standing: [], homes: new Map<number, CityState | null>() };

    const step = arriveAtCastle(balance, { ...rally, troops: everybody }, defender, battleSeedOf(rally), {
      attackerName: leaderName,
      defenderName: target?.name ?? '',
      // The wounded are counted for every army by its own hospital below.
      attackerBeds: 0,
      allied: target !== null && alliance.turnsBack(rally.playerId, target.playerId, rally.departAt),
      cooldown: homes[0] !== null && raidCooldownLeftMs(homes[0]!.city, rally.toX, rally.toY, at) > 0,
      guests: guestInputs(standing, guestHomes, target?.playerId ?? 0),
      // The rally fights as the research of its caller makes it, as it fights under his hero.
      attackerBoost: homes[0] ? armyBoost(homes[0].city, balance) : NO_BOOST,
    });
    const told = step.defenderReport ? { ...step, defenderReport: { ...step.defenderReport, rally: { members: marches.length } } } : step;
    defenceAfter(told, target, standing, guestHomes, leaderName, at);

    const shares = shareRally(
      balance,
      marches.map((march, i) => ({ troops: march.troops ?? {}, beds: homes[i] ? hospitalFree(homes[i].city, balance) : 0 })),
      step.march?.troops ?? {},
      step.march?.loot ?? {},
    );
    const rallyInfo = { leaderName, members: marches.length, soldiers: armySize(everybody) };
    marches.forEach((march, i) => {
      const share = shares[i]!;
      const home = homes[i];
      const report: AttackReport = { ...step.attackerReport, lost: share.lost, wounded: share.wounded, loot: share.loot, rally: rallyInfo };
      store.addReport(march.playerId, at, report);
      tell(march.playerId, { kind: 'attack', defenderName: report.defenderName, outcome: report.outcome, loot: share.loot }, at);
      if (target && step.defenderReport) noteBattle(target.playerId, march.playerId, share.loot, step.defenderReport.lost, share.lost, march.troops ?? {}, at);
      const lives = armySize(share.left) > 0;
      if (home) {
        let city = admitWounded(home.city, share.wounded);
        if (step.looted) city = noteRaid(city, balance, rally.toX, rally.toY, at);
        // Only the caller's march has a hero: he led them all.
        city = heroAfterBattle(city, march, step.attackerReport.hero?.xp ?? 0, lives);
        if (city !== home.city) saveCity(march.playerId, city, at);
      }
      if (!lives) return store.deleteMarch(march.id);
      const loot = step.march?.loot ? share.loot : null;
      store.updateMarch(overLand(walkHome(balance, march, home ?? { x: march.fromX, y: march.fromY }, home?.city ?? null, share.left, loot, at, homeRoad(march, home))));
    });
  }

  /**
   * The rally reaches the fort: one battle of all its armies, led by the caller's hero, against the
   * monsters of a fort nobody holds, or against the armies of the holder's members standing in it.
   * A rally that leaves nobody of the defenders and lives takes the fort for its alliance; the
   * production bonus moves with it. Then every army walks home: a fort has no loot.
   */
  function fortBattle(rally: March, site: FortSite): void {
    const at = rally.arriveAt;
    const leaderName = store.getPlayer(rally.playerId)?.name ?? '';
    const allianceId = store.alliances.membership(rally.playerId)?.allianceId ?? null;
    const attackerTag = allianceId !== null ? (store.alliances.byId(allianceId)?.tag ?? '') : '';
    const fort = store.fortRecord(site.x, site.y);
    const holderId = fort?.allianceId ?? null;
    const holderTag = holderId !== null ? (store.alliances.byId(holderId)?.tag ?? null) : null;
    // An ally who has come over to the holder's alliance on the way does not fight his new allies.
    const riding = store.rallyMembers(rally.id).filter(ridesWithRally);
    const riders = riding.filter((member) => holderId === null || store.alliances.membership(member.playerId)?.allianceId !== holderId);
    const marches = [rally, ...riders];
    const owners = marches.map((march) => march.playerId);
    const homes = marches.map((march) => {
      const stored = store.getCity(march.playerId);
      return stored ? { x: stored.x, y: stored.y, city: advance(stored.city, balance, at) } : null;
    });
    const everybody = rallyTroops(rally, riders);
    const rallyInfo = { leaderName, members: marches.length, soldiers: armySize(everybody) };
    const base = { kind: 'fort' as const, x: site.x, y: site.y, fortType: site.type, holderTag, attackerTag, rally: rallyInfo };
    for (const member of riding.filter((march) => !riders.includes(march))) {
      const stored = store.getCity(member.playerId);
      const home = stored ? { x: stored.x, y: stored.y } : { x: member.fromX, y: member.fromY };
      const troops = member.troops ?? {};
      store.addReport(member.playerId, at, { ...base, side: 'attack', outcome: 'gone', taken: false, battle: null, troops, lost: {}, wounded: {} });
      store.updateMarch(overLand(walkHome(balance, member, home, stored ? advance(stored.city, balance, at) : null, troops, null, at, homeRoad(member, home))));
    }

    // Nothing to fight: the fort is the rally's own alliance's by now, or under the peace of its new holder.
    const idle = allianceId === null || holderId === allianceId || fortPeaceUntil(balance, fort, at) !== null;
    const standing = holderId !== null && !idle ? guestsIn(site.x, site.y).filter((guest) => !owners.includes(guest.playerId)) : [];
    const defenders = holderId === null ? [fortGuards(balance, site.type, fort)] : standing.map((guest) => guest.troops ?? {});
    const fight = idle ? null : fightFort(balance, everybody, rally.hero, defenders, battleSeedOf(rally), homes[0] ? armyBoost(homes[0].city, balance).troops : undefined);
    const taken = fight?.taken ?? false;
    const nobodyLeft = fight !== null && fight.defendersLeft.every((part) => armySize(part) === 0);
    if (fight && taken) store.saveFort(site.x, site.y, { allianceId, takenAt: at, guards: null });
    // Taken from its monsters, the fort brings points to the treasury (Р-143); taken from another alliance, none:
    // two friendly alliances passing a fort back and forth must not print points.
    if (fight && taken && holderId === null && allianceId !== null) alliance.earnPoints(allianceId, 'fort', fortPoints(balance, site.type), leaderName);
    else if (fight && holderId === null) store.saveFort(site.x, site.y, { allianceId: null, takenAt: null, guards: fight.defendersLeft[0] ?? {} });

    // The members of the holder who stood guard.
    const defence: FortReport['outcome'] = taken ? 'lost' : nobodyLeft ? 'draw' : 'won';
    standing.forEach((guest, i) => {
      const troops = guest.troops ?? {};
      const left = fight?.defendersLeft[i] ?? troops;
      const lost: TroopBag = {};
      for (const id of TROOP_IDS) {
        const gone = (troops[id] ?? 0) - (left[id] ?? 0);
        if (gone > 0) lost[id] = gone;
      }
      const stored = store.getCity(guest.playerId);
      const city = stored ? advance(stored.city, balance, at) : null;
      const wounded = city ? splitLosses(balance, lost, hospitalFree(city, balance), balance.pvp.defenderWoundedPct).wounded : {};
      if (city && armySize(wounded) > 0) saveCity(guest.playerId, admitWounded(city, wounded), at);
      if (armySize(left) > 0) store.updateMarch({ ...guest, troops: left });
      else store.deleteMarch(guest.id);
      store.addReport(guest.playerId, at, { ...base, side: 'defence', outcome: defence, taken, battle: fight?.battle ?? null, troops, lost, wounded });
      tell(guest.playerId, { kind: 'fort', fort: FORT_NAMES[site.type], x: site.x, y: site.y, side: 'defence', outcome: defence, tag: attackerTag }, at);
    });

    const outcome: FortReport['outcome'] = !fight ? 'gone' : taken ? 'won' : nobodyLeft ? 'draw' : 'lost';
    const shares = shareRally(
      balance,
      marches.map((march, i) => ({ troops: march.troops ?? {}, beds: homes[i] ? hospitalFree(homes[i].city, balance) : 0 })),
      fight ? fight.left : everybody,
      {},
    );
    marches.forEach((march, i) => {
      const share = shares[i]!;
      const home = homes[i];
      const report: FortReport = {
        ...base,
        side: 'attack',
        outcome,
        taken,
        battle: fight?.battle ?? null,
        troops: march.troops ?? {},
        lost: share.lost,
        wounded: share.wounded,
        // Only the caller's march has a hero: he led them all.
        ...(march.hero && fight ? { hero: { ...march.hero, xp: fight.xp } } : {}),
      };
      store.addReport(march.playerId, at, report);
      tell(march.playerId, { kind: 'fort', fort: FORT_NAMES[site.type], x: site.x, y: site.y, side: 'attack', outcome, tag: holderTag ?? '' }, at);
      const lives = armySize(share.left) > 0;
      if (home) {
        let city = admitWounded(home.city, share.wounded);
        city = heroAfterBattle(city, march, fight?.xp ?? 0, lives);
        if (city !== home.city) saveCity(march.playerId, city, at);
      }
      if (!lives) return store.deleteMarch(march.id);
      store.updateMarch(overLand(walkHome(balance, march, home ?? { x: march.fromX, y: march.fromY }, home?.city ?? null, share.left, null, at, homeRoad(march, home))));
    });
    // The bonus moves with the fort: the new holder's members gain it, the old one's lose it.
    if (taken && allianceId !== null) refreshAllianceForts(allianceId, at);
    if (taken && holderId !== null) refreshAllianceForts(holderId, at);
  }

  /** A rally event. The marches of the allies who ride with it have none: the caller's march carries them. */
  function settleRally(march: March): void {
    if (march.state === 'returning') return armyComesHome(march);
    if (march.rallyId !== undefined) return rallyMemberArrives(march);
    if (march.state === 'waiting') return setRallyOut(march);
    rallyBattle(march);
  }

  /** The rally of the caller's march as the allies see it. */
  function rallyView(rally: March, viewerId: number, at: number): RallyView {
    const members = store.rallyMembers(rally.id).filter((member) => member.state !== 'returning');
    const bossLevel = bossAt(rally.toX, rally.toY);
    const site = fortSiteAt(rally.toX, rally.toY);
    const target = bossLevel === null && !site ? store.cityAt(rally.toX, rally.toY) : null;
    const caller = store.getCity(rally.playerId);
    const name = (playerId: number): string => store.getPlayer(playerId)?.name ?? '';
    return {
      id: rally.id,
      leaderName: name(rally.playerId),
      fromX: rally.fromX,
      fromY: rally.fromY,
      x: rally.toX,
      y: rally.toY,
      // A boss is named by the table, in Russian like every name from it: the client translates it.
      targetName: bossLevel !== null ? bossOf(balance, bossLevel).name : site ? FORT_NAMES[site.type] : (target?.name ?? ''),
      targetLevel: rally.nodeLevel,
      ...(bossLevel !== null ? { boss: true as const } : {}),
      ...(site ? { fort: site.type } : {}),
      state: rally.state === 'waiting' ? 'waiting' : 'marching',
      departAt: rally.departAt,
      arriveAt: rally.arriveAt,
      soldiers: armySize(rallyTroops(rally, members)),
      capacity: caller ? rallyCapacity(balance, advance(caller.city, balance, at)) : 0,
      members: [
        { name: name(rally.playerId), soldiers: armySize(rally.troops ?? {}), arrived: true, me: rally.playerId === viewerId },
        ...members.map((member) => ({
          name: name(member.playerId),
          soldiers: armySize(member.troops ?? {}),
          arrived: member.state !== 'going' || ridesWithRally(member),
          me: member.playerId === viewerId,
        })),
      ],
      mine: rally.playerId === viewerId,
      joined: members.some((member) => member.playerId === viewerId),
    };
  }

  /**
   * What kind of march others see. An ally's army walking to a rally, or home from one that never
   * set out, goes from one ally's castle to another: it looks like a reinforcement, so nobody learns
   * that a rally is gathering.
   */
  function publicKind(march: March): PublicMarch['kind'] {
    // A caravan to an ally looks like any caravan: what it carries and to whom is nobody's business (Р-150).
    if (march.kind === 'ship') return 'gather';
    if (march.kind !== 'rally' || march.rallyId === undefined) return march.kind as PublicMarch['kind'];
    const there = store.cityAt(march.toX, march.toY);
    return there && alliance.allied(march.playerId, there.playerId) ? 'reinforce' : 'rally';
  }

  /** The rallies the player may see: those called by him or by his allies that gather or march. */
  function visibleRallies(playerId: number): March[] {
    const membership = store.alliances.membership(playerId);
    return membership ? store.openRalliesOfAlliance(membership.allianceId) : [];
  }

  /**
   * A march about to set out over the land of its owner's alliance (Р-087): the part of the way over
   * that land goes faster. Counted once, with the land as it is at the departure, so a march never
   * changes on the way. Marches that do not set out yet (a rally waiting at home) are left as they are.
   * A march that walks home from a rally's battle is written as if it had come straight from home
   * (see walkHome): its way back is shortened the same way.
   */
  function overLand<T extends Omit<March, 'id'>>(march: T): T {
    const homeward = march.state === 'returning' && march.returnAt !== null;
    if (march.state !== 'going' && !homeward) return march;
    const allianceId = store.alliances.membership(march.playerId)?.allianceId ?? null;
    if (allianceId === null) return march;
    // Held forts paint the land too, and where they meet banners the older one has the tile.
    const forts = fortFlags();
    if (store.alliances.flagsOf(allianceId).length === 0 && !forts.some((flag) => flag.allianceId === allianceId)) return march;
    const r = balance.territory.flagRadius;
    const xs = [march.fromX, march.toX, ...(march.via ?? []).map((p) => p.x)];
    const ys = [march.fromY, march.toY, ...(march.via ?? []).map((p) => p.y)];
    const flags = [...store.alliances.flagsIn(Math.min(...xs) - r, Math.min(...ys) - r, Math.max(...xs) + r, Math.max(...ys) + r), ...forts];
    const land = territoryOf(balance, flags, homeward ? march.arriveAt : march.departAt);
    const share = roadLandShare(land, allianceId, { x: march.fromX, y: march.fromY }, { x: march.toX, y: march.toY }, march.via);
    if (share === 0) return march;
    const travel = landTravelMs(balance, march.arriveAt - march.departAt, share);
    if (homeward) return { ...march, departAt: march.arriveAt - travel, returnAt: march.arriveAt + travel, nextEventAt: march.arriveAt + travel };
    const arriveAt = march.departAt + travel;
    return { ...march, arriveAt, nextEventAt: march.nextEventAt === march.arriveAt ? arriveAt : march.nextEventAt };
  }

  /**
   * The road of a march through the gates (Р-128), or null when every way is shut to the player:
   * a gate another alliance holds lets nobody of his through. Laid when the march sets out.
   */
  function roadFor(playerId: number, from: Point, to: Point): Point[] | null {
    const shut = new Set(shutGatesFor(playerId).map((gate) => `${gate.x}:${gate.y}`));
    return gateWay(from.x, from.y, to.x, to.y, shut.size > 0 ? (x, y) => shut.has(`${x}:${y}`) : undefined);
  }

  /** The gates another alliance holds: the player's armies and caravans may not pass them. */
  function shutGatesFor(playerId: number): Point[] {
    const allianceId = store.alliances.membership(playerId)?.allianceId ?? null;
    return store.forts().flatMap((row) => {
      const site = row.allianceId !== null && row.allianceId !== allianceId ? fortSiteAt(row.x, row.y) : null;
      return site && isGateType(site.type) ? [{ x: site.x, y: site.y }] : [];
    });
  }

  /**
   * The road home of an army after a battle, from its castle to the target as walkHome writes it.
   * Home is never shut: an army that got there gets back, whoever holds the gates by now.
   */
  function homeRoad(march: March, home: Point | null | undefined): Point[] | undefined {
    if (!home) return undefined;
    // The caller of a rally comes back the way he went.
    if (march.via && march.fromX === home.x && march.fromY === home.y) return march.via;
    return gateWay(home.x, home.y, march.toX, march.toY) ?? undefined;
  }

  /** An army that gathered is home: the soldiers and the hero go back to the castle, the load into the stores, even above the cap. */
  function foragersComeHome(march: March): void {
    const at = march.returnAt ?? march.nextEventAt;
    const record = store.getCity(march.playerId);
    if (record) {
      const city = advance(record.city, balance, at);
      const resources = { ...city.resources, [march.resource]: city.resources[march.resource] + march.amount };
      const back: CityState = {
        ...city,
        resources,
        troops: addTroops(city.troops, march.troops ?? {}),
        resourcesGathered: (city.resourcesGathered ?? 0) + march.amount,
      };
      saveCity(march.playerId, march.hero ? heroComesHome(back, march.hero.id) : back, at);
      const loot = march.amount > 0 ? { [march.resource]: march.amount } : {};
      tell(march.playerId, { kind: 'army_home', soldiers: armySize(march.troops ?? {}), loot }, at);
    }
    store.deleteMarch(march.id);
  }

  /**
   * A caravan from the market (Р-150). At the ally's castle it unloads, if he is an ally still and his castle
   * is there; else it turns back with the load. At home it puts back what it brings, even above the cap.
   */
  function settleShipment(march: March): void {
    const cargo = march.loot ?? {};
    const senderName = store.getPlayer(march.playerId)?.name ?? '';
    if (march.state !== 'going') {
      const at = march.returnAt ?? march.nextEventAt;
      const record = store.getCity(march.playerId);
      if (record && march.loot) {
        const city = advance(record.city, balance, at);
        saveCity(march.playerId, { ...city, resources: addBag(city.resources, march.loot) }, at);
      }
      store.deleteMarch(march.id);
      if (record && store.countMarches(march.playerId, 'gather') === 0) tell(march.playerId, { kind: 'caravans_home' }, at);
      return;
    }
    const at = march.arriveAt;
    const target = store.cityAt(march.toX, march.toY);
    const delivered = target !== null && target.playerId !== march.playerId && alliance.allied(march.playerId, target.playerId);
    const report = (side: ShipReport['side'], x: number, y: number, name: string): ShipReport => ({ kind: 'ship', side, x, y, name, cargo });
    if (target && delivered) {
      const city = advance(target.city, balance, at);
      saveCity(target.playerId, { ...city, resources: addBag(city.resources, cargo) }, at);
      store.updateMarch(arriveWithShipment(march, true));
      store.addReport(march.playerId, at, report('sent', march.toX, march.toY, target.name));
      store.addReport(target.playerId, at, report('received', march.fromX, march.fromY, senderName));
      tell(target.playerId, { kind: 'shipment', allyName: senderName, cargo }, at);
      return;
    }
    store.updateMarch(arriveWithShipment(march, false));
    store.addReport(march.playerId, at, report('returned', march.toX, march.toY, target?.name ?? ''));
  }

  /** One march event: the stage that just ended decides what happens. */
  function settle(march: March): void {
    if (march.kind === 'hunt') return settleHunt(march);
    if (march.kind === 'attack') return settleAttack(march);
    if (march.kind === 'scout') return settleScout(march);
    if (march.kind === 'reinforce') return settleReinforce(march);
    if (march.kind === 'rally') return settleRally(march);
    if (march.kind === 'ship') return settleShipment(march);
    if (march.state === 'going') {
      const node = currentNode(balance, march.nodeLevel, store.getNode(march.toX, march.toY), march.arriveAt);
      const step = arrive(balance, march, node);
      if (step.march.state === 'gathering') {
        store.saveNode(march.toX, march.toY, step.node);
        // The caravan counts for quests once it really loads: sending and recalling at once earns nothing.
        // An army that gathers is not a caravan: the quests that ask for caravans do not count it.
        // An army that gathers counts as foragers instead.
        const record = store.getCity(march.playerId);
        if (record) {
          const counted = march.kind === 'gather'
            ? { ...record.city, caravansSent: (record.city.caravansSent ?? 0) + 1 }
            : { ...record.city, foragesSent: (record.city.foragesSent ?? 0) + 1 };
          saveCity(march.playerId, counted, march.arriveAt);
        }
      }
      store.updateMarch(step.march);
      return;
    }
    if (march.state === 'gathering') {
      const stored = store.getNode(march.toX, march.toY);
      const step = finishGathering(march, stored ?? { remaining: 0, busyBy: march.id, depletedAt: null });
      store.saveNode(march.toX, march.toY, step.node);
      store.updateMarch(step.march);
      return;
    }
    if (march.kind === 'forage') return foragersComeHome(march);
    // The caravan is home: the load goes into the city, even above the storage cap.
    const at = march.returnAt ?? march.nextEventAt;
    const record = store.getCity(march.playerId);
    if (record && march.amount > 0) {
      const city = advance(record.city, balance, at);
      const resources = { ...city.resources, [march.resource]: city.resources[march.resource] + march.amount };
      saveCity(march.playerId, { ...city, resources, resourcesGathered: (city.resourcesGathered ?? 0) + march.amount }, at);
    }
    store.deleteMarch(march.id);
    // One message for the whole train of wagons, when the last one is in.
    if (record && store.countMarches(march.playerId, 'gather') === 0) tell(march.playerId, { kind: 'caravans_home' }, at);
  }

  /**
   * Events are settled strictly in time order, one at a time: a caravan that leaves a node
   * at 12:00 must free it before another caravan arrives there at 12:01.
   * Each event is its own transaction. One that fails is rolled back, reported and put off,
   * and the queue moves on: a single broken march must not stop the game for everyone.
   */
  function weekSeedOf(week: number): number {
    return deps.weekSeed ? deps.weekSeed(week) : hashCoords(worldSeed, week, 0, 305);
  }

  /**
   * Draws the weeks that are due and proclaims them: the current one if it was never drawn (the
   * server was down, or the weeks are new to this world), and the next one from a day before it begins.
   */
  function prepareWeeks(at: number): void {
    const current = weekIndex(at);
    const due = [current];
    if (at >= weekAnnounceAt(baseBalance, current + 1)) due.push(current + 1);
    for (const week of due) {
      try {
        store.transaction(() => {
          let row = store.getWeek(week);
          if (!row) {
            const late = at >= weekStart(week);
            const kind = drawWeek(baseBalance, week, store.weekHistory(), weekSeedOf(week), late);
            store.setWeek(week, kind, at, false, late);
            row = store.getWeek(week)!;
          }
          // The plague is not proclaimed (Р-078): the astrologers name another week in its place.
          if (row.announcedAt === null) store.markWeekAnnounced(week, at);
        });
      } catch (error) {
        outbox = [];
        deps.onWeekError?.(week, error);
      }
      flushOutbox();
    }
  }

  /**
   * The week begins. The plague strikes everybody at that moment: the soldiers in every castle,
   * hospital and march lose their share, and each player gets a report of his losses.
   */
  function beginWeek(week: number, kind: string): void {
    const at = weekStart(week);
    const loss = plagueLossPct(baseBalance, kind);
    store.transaction(() => {
      if (loss > 0) plague(at, loss);
      store.markWeekStarted(week, now());
    });
  }

  /** The event whose places are still to be given out, if it has ended by the moment. */
  function endedEvent(at: number): EventTime | null {
    const event = lastEvent(baseBalance, at);
    const ended = at >= event.endsAt ? event : eventOf(baseBalance, event.id - 1);
    const last = store.lastEndedEvent();
    return last === null || last < ended.id ? ended : null;
  }

  /**
   * The event has ended: the best get their rewards, hours of their own production, with a report
   * and a word from the bot. Points earned after the end are not counted: the table stood still.
   */
  function endEvent(event: EventTime): void {
    const at = event.endsAt;
    store.transaction(() => {
      for (const row of store.eventTop(event.id, rewardedPlaces(baseBalance))) {
        eachCity(row.playerId, 'event_place', () => {
          const stored = store.getCity(row.playerId);
          if (!stored) return;
          const city = advance(stored.city, baseBalance, Math.max(at, stored.city.resourcesAt));
          const items = placeReward(city, baseBalance, row.place);
          saveCity(row.playerId, addItems(city, items), at);
          store.addReport(row.playerId, at, { kind: 'event', event: event.kind, place: row.place, points: row.points, reward: {}, items });
          tell(row.playerId, { kind: 'event_place', event: event.def.name, place: row.place }, at);
        });
      }
      store.markEventEnded(event.id, event.kind, now());
    });
  }

  /**
   * The part of one player in a pass over many. If it fails, only its own writes and messages are
   * undone and the owner is told; the pass goes on without it.
   */
  function eachCity(playerId: number, what: 'plague' | 'event_place', fn: () => void): void {
    const told = outbox.length;
    try {
      store.savepoint(fn);
    } catch (error) {
      outbox.length = told;
      deps.onCityError?.(playerId, what, error);
    }
  }

  function plague(at: number, lossPct: number): void {
    const lostBy = new Map<number, TroopBag>();
    for (const march of store.armyMarches()) {
      eachCity(march.playerId, 'plague', () => {
        const { left, lost } = thinOut(march.troops ?? {}, lossPct);
        if (armySize(lost) === 0) return;
        store.updateMarch({ ...march, troops: left });
        lostBy.set(march.playerId, addTroops(lostBy.get(march.playerId), lost));
      });
    }
    for (const playerId of store.cityPlayerIds()) {
      eachCity(playerId, 'plague', () => {
        const stored = store.getCity(playerId);
        if (!stored) return;
        const before = advance(stored.city, baseBalance, Math.max(at, stored.city.resourcesAt));
        const { city, lost } = plagueCity(before, lossPct);
        if (city !== before) saveCity(playerId, city, at);
        const total = addTroops(lostBy.get(playerId), lost);
        if (armySize(total) === 0) return;
        store.addReport(playerId, at, { kind: 'plague', lost: total });
        tell(playerId, { kind: 'plague_struck', lost: armySize(total) }, at);
      });
    }
  }

  const covers = new Map<number, string>();

  /**
   * The week the astrologers proclaim for `week`. The plague comes unannounced: in its place they
   * name another week, drawn by lot as if the plague could not come, the same on every request.
   */
  function proclaimed(week: number, kind: string): string {
    if (plagueLossPct(baseBalance, kind) === 0) return kind;
    let cover = covers.get(week);
    if (cover === undefined) {
      cover = drawWeek(baseBalance, week, store.weekHistory(), hashCoords(weekSeedOf(week), week, 0, 306), true);
      covers.set(week, cover);
    }
    return cover;
  }

  /** The week now and the next one once it is proclaimed, as the player sees them. */
  function weekView(at: number): WeekView {
    const current = weekIndex(at);
    const next = at >= weekAnnounceAt(baseBalance, current + 1) ? store.getWeek(current + 1) : null;
    return {
      kind: weekKindAt(at) ?? CALM_WEEK,
      endsAt: weekStart(current + 1),
      next: next ? { kind: proclaimed(next.week, next.kind), startsAt: weekStart(current + 1) } : null,
    };
  }

  /** Until when a failed beginning of a week or end of an event is not tried again. */
  let calendarRetryAt = 0;

  function processDue(): void {
    const at = now();
    // Whatever a request of a player left to be told goes out first.
    flushOutbox();
    prepareWeeks(at);
    // March events and the beginnings of weeks, strictly in the order of time: a battle fought before
    // the plague is fought with every soldier, one fought after it with the survivors.
    for (;;) {
      const pending = store.nextUnstartedWeek();
      const weekBoundary = pending && weekStart(pending.week) <= at ? weekStart(pending.week) : Infinity;
      const ended = endedEvent(at);
      // An event ends before the week that begins at the same moment: the plague does not touch its table.
      const eventBoundary = ended ? ended.endsAt : Infinity;
      const boundary = Math.min(weekBoundary, eventBoundary);
      const march = store.nextDueMarch(Math.min(at, boundary - 1));
      if (march) {
        const due = march;
        useRulesOf(due.nextEventAt);
        try {
          store.transaction(() => settle(due));
        } catch (error) {
          // Nothing of the failed event happened, so nobody is told about it.
          outbox = [];
          store.postponeMarch(due.id, at + EVENT_RETRY_MS);
          deps.onEventError?.(due, error);
        }
        flushOutbox();
        continue;
      }
      // A week or an event that failed waits a minute before the next try: retrying it every
      // second would redo the whole pass over the world each time.
      if (at < calendarRetryAt) break;
      if (ended && eventBoundary <= weekBoundary) {
        try {
          endEvent(ended);
        } catch (error) {
          // Nothing later may happen before it, as with the beginning of a week.
          outbox = [];
          calendarRetryAt = at + EVENT_RETRY_MS;
          deps.onPlacesError?.(ended.id, error);
          break;
        }
        flushOutbox();
        continue;
      }
      if (pending && weekBoundary <= at) {
        try {
          beginWeek(pending.week, pending.kind);
        } catch (error) {
          // Nothing later may happen before it: the events after the week's beginning wait for the next try.
          outbox = [];
          calendarRetryAt = at + EVENT_RETRY_MS;
          deps.onWeekError?.(pending.week, error);
          break;
        }
        flushOutbox();
        continue;
      }
      break;
    }
    useRulesOf(at);
    // Cities whose order has ended are brought up to date, so their owners hear of it
    // even if nobody asks for the city for days.
    for (let due = store.nextCityNotice(at); due !== null; due = store.nextCityNotice(at)) {
      const playerId = due;
      try {
        store.transaction(() => {
          // Read inside the transaction: nobody can change the city between this look and the save.
          const stored = store.getCity(playerId);
          if (!stored) throw new Error(`city of player ${playerId} does not exist`);
          const city = advance(stored.city, balance, at);
          saveCity(playerId, city, at);
          // An order the rules would not finish must not keep the queue busy for ever.
          if ((nextOrderEnd(city) ?? Infinity) <= at) store.postponeCityNotice(playerId, at + EVENT_RETRY_MS);
        });
      } catch (error) {
        outbox = [];
        store.postponeCityNotice(playerId, at + EVENT_RETRY_MS);
        deps.onNoticeError?.(playerId, error);
      }
      flushOutbox();
    }
  }

  /** The march as its owner sees it. A march to a castle also carries the name of the castle's owner. */
  function marchView(march: March): MarchView {
    const view = toMarchView(march);
    if (march.kind === 'rally') {
      // An ally's army walks to the caller's castle first: the target is the rally's.
      const rally = march.rallyId !== undefined ? store.getMarch(march.rallyId) : null;
      const x = rally ? rally.toX : march.toX;
      const y = rally ? rally.toY : march.toY;
      const bossLevel = bossAt(x, y);
      const site = fortSiteAt(x, y);
      return {
        ...view,
        // A boss is named by the table, a fort by the map, in Russian: the client translates them.
        targetName: bossLevel !== null ? bossOf(balance, bossLevel).name : site ? FORT_NAMES[site.type] : (store.cityAt(x, y)?.name ?? ''),
        ...(bossLevel !== null ? { targetBoss: true as const } : {}),
        ...(site ? { targetFort: true as const } : {}),
        ...(rally ? { rallyLeader: store.getPlayer(rally.playerId)?.name ?? '', rallyX: x, rallyY: y } : {}),
      };
    }
    if (march.kind === 'hunt') {
      // The camp's kind is the map's: its name comes in Russian, as the table has it.
      const camp = monsterAt(march.toX, march.toY);
      return camp ? { ...view, targetName: monsterOf(balance, camp.level, camp.kind).name } : view;
    }
    if (march.kind !== 'attack' && march.kind !== 'scout' && march.kind !== 'reinforce' && march.kind !== 'ship') return view;
    // A scout sent into the fog names nobody: whose castle stands there, he learns on arrival (Р-106).
    if (isExplorer(march)) return view;
    const site = march.kind === 'reinforce' ? fortSiteAt(march.toX, march.toY) : null;
    if (site) return { ...view, targetName: FORT_NAMES[site.type], targetFort: true };
    return { ...view, targetName: store.cityAt(march.toX, march.toY)?.name ?? '' };
  }

  /** The hero the player named for a march, checked. No name means the army goes without one. */
  function leader(city: CityState, heroId: unknown): { ok: true; hero: BattleHero | null } | { ok: false; reason: HeroBlock } {
    if (heroId === undefined || heroId === null) return { ok: true, hero: null };
    return checkHero(city, balance, heroId);
  }

  /**
   * Why the castle may not put up a shield against attacks now, bought or from the inventory. A shield is
   * not a way out of a battle already on its way, nor cover for one's own war: an attack, a rally or a
   * scout on its way, or soldiers standing guard for an ally (sending them drops the shield too).
   */
  function shieldBlock(playerId: number, view: CityView): 'under_attack' | 'army_out' | null {
    if (view.incoming.some((attack) => attack.kind === 'attack')) return 'under_attack';
    const atWar = store
      .marchesOf(playerId)
      .some((m) => (m.kind === 'attack' || m.kind === 'rally' || m.kind === 'scout' || m.kind === 'reinforce') && m.state !== 'returning');
    return atWar ? 'army_out' : null;
  }

  /**
   * Why the castle may not move now (Р-146): an army, a caravan or a scout of its own is out (it would
   * not find its way home), or an attack, a rally or a scout is on its way to it (a move is no way out
   * of a battle). Guards of allies standing in it are no reason: they are sent home.
   */
  function castleMoveBlock(playerId: number, view: CityView): CastleMoveBlock | null {
    if (store.marchesOf(playerId).length > 0) return 'army_out';
    if (view.incoming.length > 0) return 'under_attack';
    return null;
  }

  /**
   * Why the castle of the player may not move to (x, y), or null when it may: the rule of teleport.ts on
   * this map. A tile of the zone the castle stands in already is open to it, whatever its level asks there.
   */
  function castleTileBlock(playerId: number, city: CityState, from: Point, x: number, y: number): TeleportTileBlock | null {
    const allianceId = store.alliances.membership(playerId)?.allianceId ?? null;
    const inMap = Number.isInteger(x) && Number.isInteger(y) && inBounds(x, y);
    const ownZone = inMap && zoneAt(x, y) === zoneAt(from.x, from.y);
    const block = (landOwner: number | null, reachable: boolean): TeleportTileBlock | null =>
      teleportTileBlock({
        x,
        y,
        from,
        tile: inMap ? tileAt(worldSeed, x, y) : 0,
        occupied: inMap && store.isOccupied(x, y),
        landOwner,
        allianceId,
        castleLevel: ownZone ? Number.MAX_SAFE_INTEGER : castleLevel(city),
        reachable,
      });
    // The cheap checks first: the land and the road are looked at only for a tile that passes them.
    const first = block(null, true);
    if (first) return first;
    const forts = fortFlags();
    const r = Math.max(balance.territory.flagRadius, ...forts.map((flag) => flag.radius ?? 0));
    const land = territoryOf(balance, [...store.alliances.flagsIn(x - r, y - r, x + r, y + r), ...forts], now());
    return block(land.ownerAt(x, y), roadFor(playerId, from, { x, y }) !== null);
  }

  /** A random tile of the castle's own zone it may move to (Р-146), or null when none was found. */
  function randomCastleSpot(playerId: number, city: CityState, from: Point, at: number): Point | null {
    const rng = createRng(hashCoords(worldSeed, playerId & 0x7fffffff, Math.floor(at / 1000) & 0x7fffffff, 145));
    return findSpotInZone(placementWorld, zoneAt(from.x, from.y), rng, (x, y) => castleTileBlock(playerId, city, from, x, y) === null);
  }

  /**
   * Moves the castle to a free tile (Р-146): the guards of allies standing in it go home first and are
   * told so. Its own marches are none (castleMoveBlock), so nothing else needs the old tile.
   */
  function moveCastle(playerId: number, from: Point, to: Point, at: number): void {
    const hostName = store.getPlayer(playerId)?.name ?? '';
    for (const guest of store.reinforcementsAt(from.x, from.y)) {
      sendHome(guest, at);
      tell(guest.playerId, { kind: 'guard_sent_home', hostName });
    }
    disbandRalliesOn(from, at);
    store.moveCastle(playerId, to.x, to.y);
  }

  /**
   * The castle leaves its tile: a rally still gathering against it is off, as if the castle were not
   * there when it set out. Otherwise it would set out against whoever settles on the tile next.
   */
  function disbandRalliesOn(tile: Point, at: number): void {
    for (const rally of store.waitingRalliesAt(tile.x, tile.y)) disbandRally(rally, at, 'gone');
  }

  function loadView(playerId: number): CityView {
    const player = store.getPlayer(playerId);
    const record = player ? store.getCity(playerId) : null;
    if (!player || !record) throw new GameError('unknown_player');
    const at = now();
    // The day's counters as they stood before anything of today: what the next save writes down too.
    const city = rollEvent(record.city, rollDaily(record.city, advance(record.city, balance, at), baseBalance, utcDay(at)), baseBalance, at);
    // A build that finished while the player was away is written down, so the map shows the new level.
    if (buildOrders(city).length < buildOrders(record.city).length) {
      store.transaction(() => {
        const fresh = store.getCity(playerId);
        if (fresh) saveCity(playerId, advance(fresh.city, balance, at), at);
      });
    }
    // The watchtower tells how big the army marching on the castle is and notices scouts;
    // without it the player only learns that an army comes.
    const sees = noticesScouts(city);
    const incoming: IncomingAttack[] = store
      .incomingAttacks(record.x, record.y)
      .filter((march) => march.kind !== 'scout' || sees)
      // An army whose owner has since become an ally will turn back at the gate: no alarm.
      .filter((march) => !alliance.turnsBack(march.playerId, playerId, march.departAt))
      .map((march) => ({
        kind: march.kind === 'scout' ? ('scout' as const) : ('attack' as const),
        attackerName: store.getPlayer(march.playerId)?.name ?? '',
        fromX: march.fromX,
        fromY: march.fromY,
        ...(march.via ? { via: march.via } : {}),
        departAt: march.departAt,
        arriveAt: march.arriveAt,
        soldiers: !sees || march.kind === 'scout'
          ? null
          : armySize(march.kind === 'rally' ? rallyTroops(march, store.rallyMembers(march.id).filter(ridesWithRally)) : march.troops ?? {}),
        ...(march.kind === 'rally' ? { rally: true } : {}),
      }));
    const mine = alliance.mine(playerId);
    // Rallies of allies the player could still join: the alliance tab shows a mark.
    const toJoin = mine
      ? visibleRallies(playerId).filter(
          (rally) => rally.state === 'waiting' && rally.playerId !== playerId && !store.rallyMembers(rally.id).some((m) => m.playerId === playerId && m.state !== 'returning'),
        ).length
      : 0;
    return {
      now: at,
      city,
      marches: store.marchesOf(playerId).map(marchView),
      lastReportId: store.lastReportId(playerId),
      incoming,
      shutGates: shutGatesFor(playerId),
      position: { x: record.x, y: record.y },
      player: { id: player.id, name: player.name, ...avatarField(store.avatars.of(playerId)) },
      alliance: mine && toJoin > 0 ? { ...mine, rallies: toJoin } : mine,
      dm: dm.news(playerId),
      guests: store.reinforcementsAt(record.x, record.y).map((march) => ({
        id: march.id,
        ownerName: store.getPlayer(march.playerId)?.name ?? '',
        troops: march.troops ?? {},
        arrived: march.state === 'stationed',
        arriveAt: march.arriveAt,
      })),
      guestRoom: reinforceCapacity(balance, city),
      crystals: store.crystals(playerId),
      week: weekView(at),
      announcement: announcementFor(playerId, at),
      gifts: store.gifts.waiting(playerId, at),
    };
  }

  /** The owner's announcement on at `at`, in the player's language (Russian when it has no English). */
  function announcementFor(playerId: number, at: number): { id: number; text: string } | null {
    const on = store.currentAnnouncement(at);
    if (!on) return null;
    return { id: on.id, text: store.playerLang(playerId) === 'en' && on.en ? on.en : on.ru };
  }

  /**
   * Takes the crystals for a purchase. Call inside `act`, before the purchase is saved:
   * false when the player has not got them, and then nothing must be saved.
   */
  function spendCrystals(playerId: number, price: number, reason: string, at: number): boolean {
    if (price <= 0) return true;
    return store.changeCrystals({ playerId, delta: -price, reason, at, toFund: fundShare(balance, price) }).ok;
  }

  /** The seeds of a player's assortments in the secret shop. */
  function shopSeedOf(playerId: number): ShopSeed {
    return (window, refreshes) => (deps.shopSeed ? deps.shopSeed(playerId, window, refreshes) : hashCoords(worldSeed, playerId & 0x7fffffff, window, 311 + refreshes));
  }

  /** The price the player agreed to: a whole number of crystals, or nothing at all. */
  function agreedPrice(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  const alliance = createAllianceActions({
    store,
    balance,
    now,
    act,
    seen,
    settle: processDue,
    saveCity,
    tell,
    noteTransfer,
    partWays,
    joined: (playerId) => refreshFortPct([playerId], now()),
    fortFlags,
    canSee,
    requirePlayer(playerId) {
      const player = store.getPlayer(playerId);
      if (!player) throw new GameError('unknown_player');
      return player;
    },
    tileAt: (x, y) => tileAt(worldSeed, x, y),
  });

  const dm = createDmActions({
    store,
    balance,
    now,
    act,
    seen,
    tell,
    canSee,
    requirePlayer(playerId) {
      const player = store.getPlayer(playerId);
      if (!player) throw new GameError('unknown_player');
      return player;
    },
  });

  const avatar = createAvatarActions({
    store,
    now,
    act,
    seen,
    canSee,
    requirePlayer(playerId) {
      if (!store.getPlayer(playerId)) throw new GameError('unknown_player');
    },
    ...(deps.telegramPhoto ? { telegramPhoto: deps.telegramPhoto } : {}),
  });

  // Accounts let players in through game.ensurePlayer, which is made just below.
  let self: Game | null = null;
  const accounts = createAccounts({
    store,
    now,
    enter: (id, name, langCode, startParam) => self!.ensurePlayer(id, name, langCode, startParam),
    mailer: deps.mailer ?? null,
    devCodes: deps.devCodes ?? false,
    secret: deps.codeSecret ?? randomBytes(32).toString('hex'),
    gameLink: (startParam) => deps.gameLink?.(startParam) ?? null,
    ...(deps.log ? { log: deps.log } : {}),
  });

  self = {
    alliance,
    dm,
    avatar,
    accounts,
    processDue,
    here: seen,

    flushPlaytime() {
      if (playtime.size === 0) return;
      const rows = [...playtime.values()].map((r) => ({ ...r, seconds: Math.round(r.seconds / 1000) }));
      playtime.clear();
      store.stats.addPlaytime(rows);
    },

    shopOpened(playerId) {
      store.markMilestone(playerId, SHOP_OPENED, now());
    },

    lang(playerId) {
      const stored = store.playerLang(playerId);
      return isLang(stored) ? stored : 'ru';
    },

    setLang(playerId, lang) {
      if (!isLang(lang)) return { ok: false, reason: 'bad_lang' };
      if (!store.getPlayer(playerId)) throw new GameError('unknown_player');
      store.setPlayerLang(playerId, lang);
      return { ok: true, lang };
    },

    ensurePlayer(id, rawName, langCode, startParam) {
      const at = now();
      const existing = store.getPlayer(id);
      const stored = existing ? store.playerLang(id) : null;
      const name = cleanName(rawName, id, isLang(stored) ? stored : langCode !== undefined ? langFromCode(langCode) : 'ru');
      if (existing) {
        store.touchPlayer(id, name, at);
        store.markActive(id, dayOf(at));
        wakeUp(id);
        return { id, name };
      }
      // The placement seed depends on the player and on how full the map is, never on the clock.
      const rng = createRng(hashCoords(worldSeed, id & 0x7fffffff, store.totalCastles(), 101));
      // A map too full for a castle throws inside the transaction, so the bot's pending invitation is kept.
      store.transaction(() => {
        const inviter = inviterOf(id, startParam, at);
        // A friend's castle goes beside the inviter's, so they can play together; the outskirts when there is no room.
        const home = inviter === null ? null : store.getCity(inviter);
        let spot = home ? findSpotNear(placementWorld, home.x, home.y, baseBalance.invites.nearTiles, rng) : null;
        for (let attempt = 0; !spot && attempt < PLACEMENT_ATTEMPTS; attempt++) spot = findCastleSpot(placementWorld, rng);
        if (!spot) throw new GameError('map_full');
        const city = createCity(balance, at);
        store.createPlayerWithCity(id, name, inviter === null ? city : inviteGift(city, baseBalance).city, spot.x, spot.y, at);
        if (inviter !== null) store.addReferral(id, inviter, at);
        const heard = store.takePendingSource(id, at - PENDING_INVITE_MS);
        const source = sourceOf(startParam) ?? heard;
        if (source !== null) store.setPlayerSource(id, source);
      });
      if (langCode !== undefined) store.setPlayerLang(id, langFromCode(langCode));
      return { id, name };
    },

    sleepAbandoned(limit = 500) {
      const at = now();
      let slept = 0;
      const rows = baseBalance.asleep;
      rows.forEach((row, i) => {
        const toLevel = i + 1 < rows.length ? rows[i + 1]!.castle - 1 : Number.MAX_SAFE_INTEGER;
        const seenBefore = at - row.days * DAY_MS;
        // The store leaves out castles with an army out or in an alliance; guests are looked at here.
        for (const playerId of store.sleepCandidates(row.castle, toLevel, seenBefore, limit - slept)) {
          if ((lastSeen.get(playerId) ?? 0) >= seenBefore) continue;
          const record = store.getCity(playerId);
          if (!record || store.reinforcementsAt(record.x, record.y).length > 0) continue;
          store.putToSleep(playerId, at);
          slept++;
        }
      });
      return slept;
    },

    getCity(playerId) {
      seen(playerId);
      processDue();
      return loadView(playerId);
    },

    upgrade(playerId, building, plot) {
      seen(playerId);
      if (!isBuildingId(building)) return { ok: false, reason: 'unknown_building' };
      return act(() => {
        const view = loadView(playerId);
        const result = startUpgrade(view.city, balance, building, view.now, plot);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    demolish(playerId, plot) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = demolishPlot(view.city, balance, plot, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    buyAllianceItem(playerId, item, count) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        if (!store.alliances.membership(playerId)) return { ok: false, reason: 'not_in_alliance' };
        const result = buyShopLot(view.city, balance, item, count, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city }, items: result.items };
      });
    },

    trade(playerId, give, get, amount) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = trade(view.city, balance, give, get, amount, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city }, got: result.got };
      });
    },

    sendShipment(playerId, x, y, cargo) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        if (!canSee(playerId, x, y)) return { ok: false, reason: 'fogged' };
        if (!parseCargo(cargo)) return { ok: false, reason: 'bad_cargo' };
        const target = Number.isInteger(x) && Number.isInteger(y) && inBounds(x, y) ? store.cityAt(x, y) : null;
        if (!target) return { ok: false, reason: 'not_a_castle' };
        if (target.playerId === playerId) return { ok: false, reason: 'own_castle' };
        if (!alliance.allied(playerId, target.playerId)) return { ok: false, reason: 'not_ally' };
        const loaded = loadShipment(view.city, balance, cargo, view.now);
        if (!loaded.ok) return { ok: false, reason: loaded.reason };
        if (store.countMarches(playerId, 'gather') >= caravanSlots(balance, castleLevel(view.city))) {
          return { ok: false, reason: 'no_free_caravan' };
        }
        // Through the gates only, and not through those another alliance holds (Р-128).
        const via = roadFor(playerId, view.position, { x, y });
        if (!via) return { ok: false, reason: 'gates_shut' };
        const plan = overLand(planShipment(balance, {
          playerId,
          from: view.position,
          to: { x, y },
          targetLevel: castleLevel(advance(target.city, balance, view.now)),
          net: loaded.net,
          sent: loaded.sent,
          city: loaded.city,
          now: view.now,
          via,
        }));
        const march = store.transaction(() => {
          saveCity(playerId, loaded.city, view.now);
          return store.insertMarch(plan);
        });
        // A gift of resources: the search for second accounts weighs it (Р-101).
        noteTransfer({ at: view.now, kind: 'ship', fromId: playerId, toId: target.playerId, amount: bagValue(balance, loaded.net) });
        return { ok: true, view: { ...view, city: loaded.city, marches: [...view.marches, marchView(march)] } };
      });
    },

    openSecretShop(playerId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = openShop(view.city, balance, view.now, shopSeedOf(playerId));
        if (!result.ok) return { ok: false, reason: result.reason };
        if (result.city.secretShop !== view.city.secretShop) saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    buySecretLot(playerId, shelf, index, offer, maxPrice) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = buyLot(view.city, balance, shelf, index, offer, maxPrice, view.now, shopSeedOf(playerId));
        if (!result.ok) return { ok: false, reason: result.reason };
        if (!spendCrystals(playerId, result.crystals, 'secret_shop', view.now)) return { ok: false, reason: 'not_enough_crystals' };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: loadView(playerId) };
      });
    },

    buySecretFixed(playerId, offer, maxPrice) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = buyFixed(view.city, balance, offer, maxPrice, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        if (!spendCrystals(playerId, result.crystals, 'secret_shop', view.now)) return { ok: false, reason: 'not_enough_crystals' };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: loadView(playerId) };
      });
    },

    changeIdentity(playerId, item) {
      seen(playerId);
      processDue();
      const before = loadView(playerId);
      const blocked = identityBlock(before.city, balance, item, before.now);
      if (blocked) return { ok: false, reason: blocked };
      // A march out would lead from the new castle back to the old name, or come home to an empty tile.
      // The same rule as the teleport's: a scout the watchtower does not notice is no reason the player could see.
      const moveBlock = castleMoveBlock(playerId, before);
      if (moveBlock) return { ok: false, reason: moveBlock };
      const membership = store.alliances.membership(playerId);
      if (membership?.rank === LEADER_RANK && store.alliances.countMembers(membership.allianceId) > 1) {
        return { ok: false, reason: 'leader_must_transfer' };
      }
      // The new place is found before anything changes: a full map refuses with the alliance untouched.
      const { x, y } = before.position;
      const rng = createRng(
        deps.identitySeed
          ? deps.identitySeed(playerId, before.now)
          : hashCoords(worldSeed, playerId & 0x7fffffff, store.totalCastles(), Math.floor(before.now / 1000) & 0x7fffffff),
      );
      const placed = identitySpot(playerId, before.city, before.position, rng);
      if (!placed) return { ok: false, reason: 'map_full' };
      // Leaving sends the guards home both ways; a leader alone takes his alliance with him.
      if (membership && !alliance.leave(playerId).ok) return { ok: false, reason: 'leader_must_transfer' };
      return act(() => {
        const view = loadView(playerId);
        const taken = takeIdentity(view.city, balance, item, view.now);
        if (!taken.ok) return { ok: false, reason: taken.reason };
        // Somebody may have settled on the tile meanwhile.
        const spot = store.isOccupied(placed.x, placed.y) ? identitySpot(playerId, view.city, view.position, rng) : placed;
        if (!spot) return { ok: false, reason: 'map_full' };
        const stored = store.playerLang(playerId);
        const name = withLang(isLang(stored) ? stored : 'ru', () => identityName(rng));
        for (const guest of store.reinforcementsAt(x, y)) sendHome(guest, view.now);
        disbandRalliesOn({ x, y }, view.now);
        store.changeIdentity({ playerId, name, x: spot.x, y: spot.y, at: view.now });
        saveCity(playerId, taken.city, view.now);
        // The rankings name players: the next look counts them again, without the old name.
        ranked = null;
        return { ok: true, view: loadView(playerId) };
      });
    },

    refreshSecretShop(playerId, shelf, maxPrice) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = refreshShop(view.city, balance, shelf, maxPrice, view.now, shopSeedOf(playerId));
        if (!result.ok) return { ok: false, reason: result.reason };
        if (!spendCrystals(playerId, result.price, 'secret_shop', view.now)) return { ok: false, reason: 'not_enough_crystals' };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: loadView(playerId) };
      });
    },

    research(playerId, research) {
      seen(playerId);
      if (!isResearchId(research)) return { ok: false, reason: 'unknown_research' };
      return act(() => {
        const view = loadView(playerId);
        const result = startResearch(view.city, balance, research, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    recallMarch(playerId, marchId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const march = store.marchesOf(playerId).find((m) => m.id === marchId);
        if (!march) return { ok: false, reason: 'no_such_march' };
        if (march.kind === 'rally') {
          // Before it sets out the caller calls the rally off and an ally takes his army back; after that nobody turns back.
          if (march.state === 'returning') return { ok: false, reason: 'already_returning' };
          if (march.rallyId === undefined && march.state === 'waiting') disbandRally(march, view.now, 'cancelled');
          else if (march.rallyId !== undefined && !ridesWithRally(march)) leaveRallyAt(march, view.now);
          else return { ok: false, reason: 'rally_marching' };
          return { ok: true, view: loadView(playerId) };
        }
        // A reinforcement is called out of the castle it stands in; any other march turns around on the road or on the node.
        const leaving = leaveCastle(march, view.now);
        const step = leaving ? { march: leaving, node: null } : recall(balance, march, store.getNode(march.toX, march.toY), view.now);
        if (!step) return { ok: false, reason: 'already_returning' };
        store.transaction(() => {
          // A scout called back keeps what he saw on the road so far (Р-106).
          if (march.kind === 'scout' && march.state === 'going') {
            const ridden = emptyFog();
            revealRidden(ridden, baseBalance, march, view.now, roadOf(march));
            store.exploreFog(playerId, chunkMasks(ridden));
          }
          if (step.node) store.saveNode(march.toX, march.toY, step.node);
          store.updateMarch(step.march);
          if (isExplorer(march) && march.state === 'going') writeExploreLetter(march, 'recalled', view.now);
        });
        const marches = view.marches.map((m) => (m.id === marchId ? { ...m, ...toMarchView(step.march) } : m));
        return { ok: true, view: { ...view, marches } };
      });
    },

    train(playerId, troop, count) {
      seen(playerId);
      if (!isTroopId(troop)) return { ok: false, reason: 'unknown_troop' };
      return act(() => {
        const view = loadView(playerId);
        const result = startTraining(view.city, balance, troop, count, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    heal(playerId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = startHealing(view.city, balance, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    hireHero(playerId, heroId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = hireHero(view.city, balance, heroId);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    forgeGear(playerId, heroId, slot) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = forgeGear(view.city, balance, heroId, slot);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    speedup(playerId, target, maxPrice) {
      seen(playerId);
      if (!isSpeedupTarget(target)) return { ok: false, reason: 'unknown_order' };
      const agreed = agreedPrice(maxPrice);
      if (agreed === null) return { ok: false, reason: 'bad_price' };
      return act(() => {
        const view = loadView(playerId);
        const result = speedUp(view.city, balance, target, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        // The player saw another order, or an older price: he is asked again, never charged more.
        if (result.price > agreed) return { ok: false, reason: 'price_changed' };
        if (!spendCrystals(playerId, result.price, 'speedup', view.now)) return { ok: false, reason: 'not_enough_crystals' };
        // Allies are no longer asked to help with an order that is over.
        if (target === 'build' || target === 'research') store.alliances.removeHelpOfOrder(playerId, target, result.startedAt);
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: loadView(playerId), price: result.price };
      });
    },

    useSpeedups(playerId, target, uses) {
      seen(playerId);
      if (!isItemTarget(target)) return { ok: false, reason: 'unknown_order' };
      return act(() => {
        const view = loadView(playerId);
        const result = useSpeedups(view.city, balance, target, uses, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        // Allies are no longer asked to help with an order that is over.
        if (result.finished && (target === 'build' || target === 'research')) store.alliances.removeHelpOfOrder(playerId, target, result.startedAt);
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: loadView(playerId) };
      });
    },

    openPacks(playerId, item, count) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const def = itemDef(balance, item);
        if (def && isCrystalPack(def)) {
          // Crystals live beside the city: the items leave it and the crystals come in, in one step.
          const opened = openCrystals(view.city, balance, item, count);
          if (!opened.ok) return { ok: false, reason: opened.reason };
          const credited = store.changeCrystals({ playerId, delta: opened.crystals, reason: 'item', note: String(item), at: view.now });
          if (!credited.ok) throw new GameError('unknown_player');
          saveCity(playerId, opened.city, view.now);
          return { ok: true, view: loadView(playerId) };
        }
        const result = openPacks(view.city, balance, item, count);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    useBoost(playerId, item) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const def = itemDef(balance, item);
        if (def && 'shield' in def && def.shield === 'attack') {
          const blocked = shieldBlock(playerId, view);
          if (blocked) return { ok: false, reason: blocked };
        }
        const result = useBoost(view.city, balance, item, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: loadView(playerId) };
      });
    },

    teleport(playerId, item, x, y) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const used = useTeleport(view.city, balance, item);
        if (!used.ok) return { ok: false, reason: used.reason };
        const blocked = castleMoveBlock(playerId, view);
        if (blocked) return { ok: false, reason: blocked };
        const from = view.position;
        let to: Point | null;
        if (used.kind === 'random') {
          to = randomCastleSpot(playerId, view.city, from, view.now);
          if (!to) return { ok: false, reason: 'no_room' };
        } else {
          if (typeof x !== 'number' || typeof y !== 'number') return { ok: false, reason: 'bad_tile' };
          // Under the fog nothing is told of the tile (Р-106).
          if (!canSee(playerId, x, y)) return { ok: false, reason: 'fogged' };
          const block = castleTileBlock(playerId, view.city, from, x, y);
          if (block) return { ok: false, reason: block };
          to = { x, y };
        }
        saveCity(playerId, used.city, view.now);
        moveCastle(playerId, from, to, view.now);
        return { ok: true, view: loadView(playerId), x: to.x, y: to.y };
      });
    },

    buyItem(playerId, offer, maxPrice) {
      seen(playerId);
      const agreed = agreedPrice(maxPrice);
      if (agreed === null) return { ok: false, reason: 'bad_price' };
      return act(() => {
        const view = loadView(playerId);
        const result = buyItem(view.city, balance, typeof offer === 'number' ? offer : NaN);
        if (!result.ok) return { ok: false, reason: result.reason };
        if (result.price > agreed) return { ok: false, reason: 'price_changed' };
        if (!spendCrystals(playerId, result.price, 'item_shop', view.now)) return { ok: false, reason: 'not_enough_crystals' };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: loadView(playerId), price: result.price };
      });
    },

    buyShield(playerId, offer, maxPrice) {
      seen(playerId);
      const agreed = agreedPrice(maxPrice);
      if (agreed === null) return { ok: false, reason: 'bad_price' };
      return act(() => {
        const view = loadView(playerId);
        const blocked = shieldBlock(playerId, view);
        if (blocked) return { ok: false, reason: blocked };
        const result = buyShield(view.city, balance, typeof offer === 'number' ? offer : NaN, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        if (result.price > agreed) return { ok: false, reason: 'price_changed' };
        if (!spendCrystals(playerId, result.price, 'shield', view.now)) return { ok: false, reason: 'not_enough_crystals' };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: loadView(playerId), price: result.price };
      });
    },

    buyVip(playerId, offer, maxPrice) {
      seen(playerId);
      const agreed = agreedPrice(maxPrice);
      if (agreed === null) return { ok: false, reason: 'bad_price' };
      return act(() => {
        const view = loadView(playerId);
        const result = buyVipPoints(view.city, balance, typeof offer === 'number' ? offer : NaN);
        if (!result.ok) return { ok: false, reason: result.reason };
        if (result.price > agreed) return { ok: false, reason: 'price_changed' };
        if (!spendCrystals(playerId, result.price, 'vip', view.now)) return { ok: false, reason: 'not_enough_crystals' };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: loadView(playerId), price: result.price };
      });
    },

    sendHunt(playerId, x, y, troops, heroId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        if (!canSee(playerId, x, y)) return { ok: false, reason: 'fogged' };
        const camp = monsterAt(x, y);
        if (!camp) return { ok: false, reason: bossAt(x, y) === null ? 'not_a_monster' : 'boss_rally_only' };
        const level = camp.level;
        const army = troops === undefined ? pickArmy(view.city, balance, view.alliance?.centerLevel ?? 0) : parseArmy(troops);
        if (!army) return { ok: false, reason: 'bad_army' };
        if (armySize(army) === 0) return { ok: false, reason: 'no_troops' };
        if (armySize(army) > marchSizeOf(view.city, balance, view.alliance?.centerLevel ?? 0)) return { ok: false, reason: 'march_size' };
        const left = takeTroops(view.city.troops, army);
        if (!left) return { ok: false, reason: 'no_troops' };
        if (store.countMarches(playerId, 'army') >= armyMarchSlots(balance, view.city)) {
          return { ok: false, reason: 'no_free_march' };
        }
        if (!campAlive(x, y, view.now)) return { ok: false, reason: 'monster_dead' };
        const led = leader(view.city, heroId);
        if (!led.ok) return { ok: false, reason: led.reason };
        // Through the gates only, and not through those another alliance holds (Р-128).
        const via = roadFor(playerId, view.position, { x, y });
        if (!via) return { ok: false, reason: 'gates_shut' };
        // The points are spent when the army leaves and are not given back, whatever happens next.
        const rested = spendStamina(view.city, balance, balance.stamina.huntCost, view.now);
        if (!rested) return { ok: false, reason: 'no_stamina' };

        const plan = overLand(planHunt(balance, {
          playerId,
          from: view.position,
          to: { x, y },
          monsterLevel: level,
          troops: army,
          hero: led.hero,
          city: view.city,
          now: view.now,
          via,
        }));
        const gone: CityState = { ...rested, troops: left };
        const city = led.hero ? sendHero(gone, led.hero.id) : gone;
        // The soldiers leave the castle and join the march as one step: they are never in both places.
        const march = store.transaction(() => {
          saveCity(playerId, city, view.now);
          return store.insertMarch(plan);
        });
        return { ok: true, view: { ...view, city, marches: [...view.marches, toMarchView(march)] } };
      });
    },

    sendAttack(playerId, x, y, troops, heroId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        if (!canSee(playerId, x, y)) return { ok: false, reason: 'fogged' };
        const target = Number.isInteger(x) && Number.isInteger(y) && inBounds(x, y) ? store.cityAt(x, y) : null;
        if (!target) return { ok: false, reason: 'not_a_castle' };
        if (target.playerId === playerId) return { ok: false, reason: 'own_castle' };
        if (alliance.allied(playerId, target.playerId)) return { ok: false, reason: 'ally' };
        const defender = advance(target.city, balance, view.now);
        if (isShielded(defender, balance, view.now)) return { ok: false, reason: 'shielded' };
        if (raidCooldownLeftMs(view.city, x, y, view.now) > 0) return { ok: false, reason: 'cooldown' };
        const army = troops === undefined ? pickArmy(view.city, balance, view.alliance?.centerLevel ?? 0) : parseArmy(troops);
        if (!army) return { ok: false, reason: 'bad_army' };
        if (armySize(army) === 0) return { ok: false, reason: 'no_troops' };
        if (armySize(army) > marchSizeOf(view.city, balance, view.alliance?.centerLevel ?? 0)) return { ok: false, reason: 'march_size' };
        const left = takeTroops(view.city.troops, army);
        if (!left) return { ok: false, reason: 'no_troops' };
        if (store.countMarches(playerId, 'army') >= armyMarchSlots(balance, view.city)) {
          return { ok: false, reason: 'no_free_march' };
        }
        const led = leader(view.city, heroId);
        if (!led.ok) return { ok: false, reason: led.reason };

        // Through the gates only, and not through those another alliance holds (Р-128).
        const via = roadFor(playerId, view.position, { x, y });
        if (!via) return { ok: false, reason: 'gates_shut' };
        const plan = overLand(planAttack(balance, {
          playerId,
          from: view.position,
          to: { x, y },
          targetLevel: castleLevel(defender),
          troops: army,
          hero: led.hero,
          city: view.city,
          now: view.now,
          via,
        }));
        // Who attacks is no longer a newcomer under protection.
        const gone: CityState = dropShield({ ...view.city, troops: left });
        const city = led.hero ? sendHero(gone, led.hero.id) : gone;
        const march = store.transaction(() => {
          saveCity(playerId, city, view.now);
          return store.insertMarch(plan);
        });
        tell(target.playerId, { kind: 'incoming', attackerName: view.player.name, arriveAt: march.arriveAt, at: view.now });
        return {
          ok: true,
          view: { ...view, city, marches: [...view.marches, { ...toMarchView(march), targetName: target.name }] },
        };
      });
    },

    sendScout(playerId, x, y) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        if (!canSee(playerId, x, y)) return { ok: false, reason: 'fogged' };
        const target = Number.isInteger(x) && Number.isInteger(y) && inBounds(x, y) ? store.cityAt(x, y) : null;
        if (!target) return { ok: false, reason: 'not_a_castle' };
        if (target.playerId === playerId) return { ok: false, reason: 'own_castle' };
        if (alliance.allied(playerId, target.playerId)) return { ok: false, reason: 'ally' };
        const defender = advance(target.city, balance, view.now);
        if (isHiddenFromScouts(defender, balance, view.now)) return { ok: false, reason: 'shielded' };
        if (store.countMarches(playerId, 'scout') >= scoutSlots(view.city, balance)) return { ok: false, reason: 'no_free_scout' };
        // A scout keeps to open ground: a castle mountains and water close off cannot be looked at.
        const route = scoutRoute(worldSeed, view.position.x, view.position.y, x, y);
        if (!route.reached) return { ok: false, reason: 'unreachable' };
        const plan = overLand(planScout(balance, {
          playerId,
          from: view.position,
          to: { x, y },
          targetLevel: castleLevel(defender),
          city: view.city,
          now: view.now,
          route,
        }));
        const march = store.insertMarch(plan);
        return {
          ok: true,
          view: { ...view, marches: [...view.marches, { ...toMarchView(march), targetName: target.name }] },
        };
      });
    },

    sendExplore(playerId, x, y, area = false) {
      seen(playerId);
      if (!Number.isInteger(x) || !Number.isInteger(y) || !inBounds(x, y)) return { ok: false, reason: 'bad_tile' };
      return act(() => {
        const view = loadView(playerId);
        // Scouts sent into the fog and at castles ride from the same camp.
        if (store.countMarches(playerId, 'scout') >= scoutSlots(view.city, balance)) return { ok: false, reason: 'no_free_scout' };
        // He rides round mountains and water; where no way leads, as near as he can get (Р-106).
        if (area) {
          // He combs the square lane by lane and rides home: the time is that of the whole road.
          const route = areaRoute(worldSeed, view.position.x, view.position.y, x, y, baseBalance.fog.areaSide, baseBalance.fog.areaLaneGap);
          const march = store.insertMarch(planExploreArea(balance, { playerId, from: view.position, to: { x, y }, city: view.city, now: view.now, route }));
          return { ok: true, view: { ...view, marches: [...view.marches, toMarchView(march)] } };
        }
        const route = scoutRoute(worldSeed, view.position.x, view.position.y, x, y);
        const plan = overLand(planExplore(balance, { playerId, from: view.position, to: { x, y }, city: view.city, now: view.now, route }));
        const march = store.insertMarch(plan);
        return { ok: true, view: { ...view, marches: [...view.marches, toMarchView(march)] } };
      });
    },

    fog(playerId) {
      seen(playerId);
      if (!store.getPlayer(playerId)) throw new GameError('unknown_player');
      return { cell: FOG_CELL, side: FOG_SIDE, cells: encodeFog(fogOf(playerId)) };
    },

    sendReinforce(playerId, x, y, troops) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        if (!canSee(playerId, x, y)) return { ok: false, reason: 'fogged' };
        // A fort of the player's alliance takes its members' armies as a castle takes allies'.
        const site = fortSiteAt(x, y);
        const target = !site && Number.isInteger(x) && Number.isInteger(y) && inBounds(x, y) ? store.cityAt(x, y) : null;
        if (!target && !site) return { ok: false, reason: 'not_a_castle' };
        if (target && target.playerId === playerId) return { ok: false, reason: 'own_castle' };
        if (target && !alliance.allied(playerId, target.playerId)) return { ok: false, reason: 'not_ally' };
        const allianceId = store.alliances.membership(playerId)?.allianceId ?? null;
        if (site && (allianceId === null || store.fortRecord(site.x, site.y)?.allianceId !== allianceId)) return { ok: false, reason: 'not_ally' };
        const army = troops === undefined ? pickArmy(view.city, balance, view.alliance?.centerLevel ?? 0) : parseArmy(troops);
        if (!army) return { ok: false, reason: 'bad_army' };
        if (armySize(army) === 0) return { ok: false, reason: 'no_troops' };
        if (armySize(army) > marchSizeOf(view.city, balance, view.alliance?.centerLevel ?? 0)) return { ok: false, reason: 'march_size' };
        const left = takeTroops(view.city.troops, army);
        if (!left) return { ok: false, reason: 'no_troops' };
        if (store.countMarches(playerId, 'army') >= armyMarchSlots(balance, view.city)) {
          return { ok: false, reason: 'no_free_march' };
        }
        // Room is counted with the armies already on their way there: nobody walks to a full castle.
        const coming = store.reinforcementsAt(x, y);
        // One army of a player per castle: the room in his hospital is counted once per battle.
        if (coming.some((march) => march.playerId === playerId)) return { ok: false, reason: 'already_there' };
        if (armySize(army) > roomFor(x, y, view.now)) return { ok: false, reason: 'no_room' };

        // Through the gates only, and not through those another alliance holds (Р-128).
        const via = roadFor(playerId, view.position, { x, y });
        if (!via) return { ok: false, reason: 'gates_shut' };
        const plan = overLand(planReinforce(balance, {
          playerId,
          from: view.position,
          to: { x, y },
          targetLevel: target ? castleLevel(advance(target.city, balance, view.now)) : FORT_TYPES.indexOf(site!.type) + 1,
          troops: army,
          city: view.city,
          now: view.now,
          via,
        }));
        // Soldiers who fight for somebody are at war: their owner is no longer a newcomer under protection.
        const city: CityState = dropShield({ ...view.city, troops: left });
        const march = store.transaction(() => {
          saveCity(playerId, city, view.now);
          return store.insertMarch(plan);
        });
        if (target) noteTransfer({ at: view.now, kind: 'reinforce', fromId: playerId, toId: target.playerId, amount: armySize(army) });
        return { ok: true, view: { ...view, city, marches: [...view.marches, marchView(march)] } };
      });
    },

    bannedUntil(playerId) {
      const until = store.sanctions(playerId).bannedUntil;
      return until !== null && until > now() ? until : null;
    },

    deleteAccount(playerId) {
      processDue();
      const marches = store.marchesOf(playerId);
      // A rally on its way to battle carries allies' armies with it: it cannot be unmade halfway.
      const riding = marches.some(
        (m) => m.kind === 'rally' && m.state === 'going' && (m.rallyId === undefined || ridesWithRally(m)),
      );
      if (riding) return { ok: false, reason: 'rally_marching' };
      const membership = store.alliances.membership(playerId);
      if (membership?.rank === LEADER_RANK && store.alliances.countMembers(membership.allianceId) > 1) {
        return { ok: false, reason: 'leader_must_transfer' };
      }
      // Leaving the alliance sends the guards home both ways and calls off rallies that have not set out.
      if (membership) alliance.leave(playerId);
      return act(() => {
        const at = now();
        for (const march of store.marchesOf(playerId)) {
          if (march.kind === 'rally' && march.rallyId === undefined && march.state === 'waiting') {
            disbandRally(march, at, 'cancelled');
            continue;
          }
          // A caravan or a gathering army on a node lets the node go.
          const step = isGatherMarch(march) ? recall(balance, march, store.getNode(march.toX, march.toY), at) : null;
          if (step?.node) store.saveNode(march.toX, march.toY, step.node);
          store.deleteMarch(march.id);
        }
        const record = store.getCity(playerId);
        if (record) {
          for (const guest of store.reinforcementsAt(record.x, record.y)) sendHome(guest, at);
        }
        lastSeen.delete(playerId);
        activeDay.delete(playerId);
        alarms.delete(playerId);
        store.deletePlayer(playerId);
        return { ok: true } as const;
      });
    },

    dismissGuest(playerId, marchId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const guest = store.reinforcementsAt(view.position.x, view.position.y).find((march) => march.id === marchId);
        if (!guest) return { ok: false, reason: 'no_such_guest' };
        sendHome(guest, view.now);
        tell(guest.playerId, { kind: 'guard_sent_home', hostName: view.player.name });
        return { ok: true, view: { ...view, guests: view.guests.filter((g) => g.id !== marchId) } };
      });
    },

    callRally(playerId, x, y, troops, heroId, wait) {
      seen(playerId);
      if (!isRallyWait(balance, wait)) return { ok: false, reason: 'bad_wait' };
      return act(() => {
        const view = loadView(playerId);
        if (!canSee(playerId, x, y)) return { ok: false, reason: 'fogged' };
        // A rally goes against a castle of another player or against a boss in its lair.
        const bossLevel = bossAt(x, y);
        // ... or against a fort, from the approaches of the alliance's land (Р-088).
        const site = bossLevel === null ? fortSiteAt(x, y) : null;
        const target = bossLevel === null && !site && Number.isInteger(x) && Number.isInteger(y) && inBounds(x, y) ? store.cityAt(x, y) : null;
        if (bossLevel === null && !site && !target) return { ok: false, reason: 'not_a_castle' };
        if (target && target.playerId === playerId) return { ok: false, reason: 'own_castle' };
        if (!view.alliance) return { ok: false, reason: 'not_in_alliance' };
        const fort = site ? store.fortRecord(site.x, site.y) : null;
        if (site) {
          const allianceId = store.alliances.membership(playerId)?.allianceId ?? null;
          if (allianceId === null) return { ok: false, reason: 'not_in_alliance' };
          if (fort?.allianceId === allianceId) return { ok: false, reason: 'fort_ours' };
          if (fortPeaceUntil(balance, fort, view.now) !== null) return { ok: false, reason: 'fort_peace' };
          const land = [...store.alliances.flagsOf(allianceId), ...fortFlags()];
          if (landDistance(balance, land, allianceId, site.x, site.y, view.now) > balance.forts.reachTiles) return { ok: false, reason: 'fort_far' };
        }
        if (target && alliance.allied(playerId, target.playerId)) return { ok: false, reason: 'ally' };
        const capacity = rallyCapacity(balance, view.city);
        if (capacity <= 0) return { ok: false, reason: 'no_embassy' };
        const defender = target ? advance(target.city, balance, view.now) : null;
        if (defender && isShielded(defender, balance, view.now)) return { ok: false, reason: 'shielded' };
        if (target && raidCooldownLeftMs(view.city, x, y, view.now) > 0) return { ok: false, reason: 'cooldown' };
        if (bossLevel !== null && !bossNow(balance, bossLevel, store.bossRecord(x, y), view.now).alive) return { ok: false, reason: 'boss_dead' };
        const army = troops === undefined ? pickArmy(view.city, balance, view.alliance?.centerLevel ?? 0) : parseArmy(troops);
        if (!army) return { ok: false, reason: 'bad_army' };
        if (armySize(army) === 0) return { ok: false, reason: 'no_troops' };
        if (armySize(army) > Math.min(marchSizeOf(view.city, balance, view.alliance?.centerLevel ?? 0), capacity)) return { ok: false, reason: 'march_size' };
        const left = takeTroops(view.city.troops, army);
        if (!left) return { ok: false, reason: 'no_troops' };
        if (store.countMarches(playerId, 'army') >= armyMarchSlots(balance, view.city)) {
          return { ok: false, reason: 'no_free_march' };
        }
        const led = leader(view.city, heroId);
        if (!led.ok) return { ok: false, reason: led.reason };

        // Through the gates only, and not through those another alliance holds (Р-128).
        const via = roadFor(playerId, view.position, { x, y });
        if (!via) return { ok: false, reason: 'gates_shut' };
        const plan = planRally(balance, {
          playerId,
          from: view.position,
          to: { x, y },
          targetLevel: defender ? castleLevel(defender) : site ? FORT_TYPES.indexOf(site.type) + 1 : bossLevel!,
          troops: army,
          hero: led.hero,
          city: view.city,
          now: view.now,
          waitMs: wait * 60_000,
          via,
        });
        // Who calls a war is no longer a newcomer under protection. A boss, or a fort nobody holds, is no war on players.
        const war = defender !== null || fort?.allianceId != null;
        const gone: CityState = war ? dropShield({ ...view.city, troops: left }) : { ...view.city, troops: left };
        const city = led.hero ? sendHero(gone, led.hero.id) : gone;
        const march = store.transaction(() => {
          saveCity(playerId, city, view.now);
          return store.insertMarch(plan);
        });
        return { ok: true, view: { ...view, city, marches: [...view.marches, marchView(march)] } };
      });
    },

    joinRally(playerId, rallyId, troops) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const rally = Number.isInteger(rallyId) ? store.getMarch(rallyId) : null;
        // A rally of another alliance is not told from one that does not exist.
        const open = rally !== null && rally.kind === 'rally' && rally.rallyId === undefined && rally.state === 'waiting';
        if (!open) return { ok: false, reason: 'no_rally' };
        if (rally.playerId === playerId) return { ok: false, reason: 'own_rally' };
        if (!alliance.allied(playerId, rally.playerId)) return { ok: false, reason: 'no_rally' };
        const members = store.rallyMembers(rally.id).filter((member) => member.state !== 'returning');
        if (members.some((member) => member.playerId === playerId)) return { ok: false, reason: 'already_joined' };
        const target = store.cityAt(rally.toX, rally.toY);
        if (target && alliance.allied(playerId, target.playerId)) return { ok: false, reason: 'ally' };
        if (raidCooldownLeftMs(view.city, rally.toX, rally.toY, view.now) > 0) return { ok: false, reason: 'cooldown' };
        const army = troops === undefined ? pickArmy(view.city, balance, view.alliance?.centerLevel ?? 0) : parseArmy(troops);
        if (!army) return { ok: false, reason: 'bad_army' };
        if (armySize(army) === 0) return { ok: false, reason: 'no_troops' };
        if (armySize(army) > marchSizeOf(view.city, balance, view.alliance?.centerLevel ?? 0)) return { ok: false, reason: 'march_size' };
        const left = takeTroops(view.city.troops, army);
        if (!left) return { ok: false, reason: 'no_troops' };
        if (store.countMarches(playerId, 'army') >= armyMarchSlots(balance, view.city)) {
          return { ok: false, reason: 'no_free_march' };
        }
        // Room is counted with the armies still on their way: nobody walks to a full rally.
        const caller = store.getCity(rally.playerId);
        const capacity = caller ? rallyCapacity(balance, advance(caller.city, balance, view.now)) : 0;
        if (armySize(rallyTroops(rally, members)) + armySize(army) > capacity) return { ok: false, reason: 'rally_full' };
        const via = roadFor(playerId, view.position, { x: rally.fromX, y: rally.fromY });
        if (!via) return { ok: false, reason: 'gates_shut' };
        const plan = overLand(planJoin(balance, { playerId, from: view.position, rally, troops: army, city: view.city, now: view.now, via }));
        // An army arriving at the very moment the rally sets out would find it gone.
        if (plan.arriveAt >= rally.departAt) return { ok: false, reason: 'too_late' };

        // Joining a war on a player drops the shield; joining a hunt for a boss, or a rally on a fort nobody holds, does not.
        const gone: CityState = { ...view.city, troops: left };
        const site = fortSiteAt(rally.toX, rally.toY);
        const war = site ? store.fortRecord(site.x, site.y)?.allianceId != null : bossAt(rally.toX, rally.toY) === null;
        const city: CityState = war ? dropShield(gone) : gone;
        const march = store.transaction(() => {
          saveCity(playerId, city, view.now);
          return store.insertMarch(plan);
        });
        return { ok: true, view: { ...view, city, marches: [...view.marches, marchView(march)] } };
      });
    },

    rallies(playerId) {
      seen(playerId);
      processDue();
      if (!store.getPlayer(playerId)) throw new GameError('unknown_player');
      const at = now();
      return { now: at, rallies: visibleRallies(playerId).map((rally) => rallyView(rally, playerId, at)) };
    },

    mapMarches(viewerId, x0, y0, x1, y1) {
      seen(viewerId);
      if (![x0, y0, x1, y1].every(Number.isInteger)) return [];
      processDue();
      const marches: PublicMarch[] = [];
      // A march is seen where one of its ends is: the rest of its road may lie in the fog (Р-106).
      const fog = fogOf(viewerId);
      const near = store.marchesNear(viewerId, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1), PUBLIC_MARCHES_LIMIT);
      for (const march of near) {
        // The viewer has his own marches already; a scout is seen by nobody on the road.
        if (march.playerId === viewerId) continue;
        if (march.kind === 'scout' || march.state !== 'going' && march.state !== 'returning') continue;
        // The allies' armies ride with the rally: the caller's march stands for all of them.
        if (ridesWithRally(march)) continue;
        // The end in the fog is not sent: only the part of the road in sight, with its times (Р-106).
        const seen = clipToSight(fog, {
          kind: publicKind(march),
          state: march.state,
          fromX: march.fromX,
          fromY: march.fromY,
          toX: march.toX,
          toY: march.toY,
          ...(march.via ? { via: march.via } : {}),
          departAt: march.departAt,
          arriveAt: march.arriveAt,
          returnAt: march.returnAt,
        });
        if (seen) marches.push(seen);
      }
      return marches;
    },

    rankings(playerId) {
      seen(playerId);
      if (!store.getPlayer(playerId)) throw new GameError('unknown_player');
      const at = now();
      if (!ranked || at - ranked.at >= RANKINGS_FRESH_MS || at < ranked.at) {
        processDue();
        ranked = buildRankings(baseBalance, store.rankingCities(), store.armyMarches(), store.rankingAlliances(), at);
      }
      const rank = ranked.playerRank.get(playerId);
      const allianceRank = ranked.allianceOf.get(playerId);
      const alliance = allianceRank !== undefined ? ranked.alliances[allianceRank - 1] : undefined;
      return {
        at: ranked.at,
        players: ranked.players.slice(0, RANKED_PLAYERS).map(({ playerId: id, ...row }) => ({ ...row, ...avatarField(store.avatars.of(id)) })),
        alliances: ranked.alliances.slice(0, RANKED_ALLIANCES),
        me: rank !== undefined ? { rank, power: ranked.players[rank - 1]!.power } : null,
        myAlliance: alliance ? { rank: alliance.rank, power: alliance.power } : null,
      };
    },

    reports(playerId) {
      seen(playerId);
      processDue();
      if (!store.getPlayer(playerId)) throw new GameError('unknown_player');
      return store.reportsOf(playerId, REPORTS_SHOWN);
    },

    sendGather(playerId, x, y) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        if (!canSee(playerId, x, y)) return { ok: false, reason: 'fogged' };
        const target = nodeAt(x, y);
        if (!target) return { ok: false, reason: 'not_a_node' };
        if (castleLevel(view.city) < balance.resources[target.resource].unlockCastleLevel) {
          return { ok: false, reason: 'resource_locked' };
        }
        if (store.countMarches(playerId, 'gather') >= caravanSlots(balance, castleLevel(view.city))) {
          return { ok: false, reason: 'no_free_caravan' };
        }
        // A second caravan of the same player would find the node taken by the first one.
        if (view.marches.some((m) => m.toX === x && m.toY === y && m.state !== 'returning')) {
          return { ok: false, reason: 'already_sent' };
        }
        const availability = nodeAvailability(currentNode(balance, target.level, store.getNode(x, y), view.now));
        if (availability === 'busy') return { ok: false, reason: 'node_busy' };
        if (availability === 'depleted') return { ok: false, reason: 'node_depleted' };

        // Through the gates only, and not through those another alliance holds (Р-128).
        const via = roadFor(playerId, view.position, { x, y });
        if (!via) return { ok: false, reason: 'gates_shut' };
        const plan = overLand(planGather(balance, {
          playerId,
          from: view.position,
          to: { x, y },
          resource: target.resource,
          nodeLevel: target.level,
          city: view.city,
          now: view.now,
          via,
        }));
        const march = store.insertMarch(plan);
        return { ok: true, view: { ...view, marches: [...view.marches, toMarchView(march)] } };
      });
    },

    sendForage(playerId, x, y, troops, heroId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        if (!canSee(playerId, x, y)) return { ok: false, reason: 'fogged' };
        const target = nodeAt(x, y);
        if (!target) return { ok: false, reason: 'not_a_node' };
        if (castleLevel(view.city) < balance.resources[target.resource].unlockCastleLevel) {
          return { ok: false, reason: 'resource_locked' };
        }
        const center = view.alliance?.centerLevel ?? 0;
        const army = troops === undefined ? pickArmy(view.city, balance, center) : parseArmy(troops);
        if (!army) return { ok: false, reason: 'bad_army' };
        if (armySize(army) === 0) return { ok: false, reason: 'no_troops' };
        if (armySize(army) > marchSizeOf(view.city, balance, center)) return { ok: false, reason: 'march_size' };
        const left = takeTroops(view.city.troops, army);
        if (!left) return { ok: false, reason: 'no_troops' };
        if (store.countMarches(playerId, 'army') >= armyMarchSlots(balance, view.city)) {
          return { ok: false, reason: 'no_free_march' };
        }
        // A caravan or another army of the same player would find the node taken by the first one.
        if (view.marches.some((m) => m.toX === x && m.toY === y && m.state !== 'returning')) {
          return { ok: false, reason: 'already_sent' };
        }
        const availability = nodeAvailability(currentNode(balance, target.level, store.getNode(x, y), view.now));
        if (availability === 'busy') return { ok: false, reason: 'node_busy' };
        if (availability === 'depleted') return { ok: false, reason: 'node_depleted' };
        const led = leader(view.city, heroId);
        if (!led.ok) return { ok: false, reason: led.reason };

        // Through the gates only, and not through those another alliance holds (Р-128).
        const via = roadFor(playerId, view.position, { x, y });
        if (!via) return { ok: false, reason: 'gates_shut' };
        // Gathering costs no action points: they are for battles.
        const plan = overLand(planForage(balance, {
          playerId,
          from: view.position,
          to: { x, y },
          resource: target.resource,
          nodeLevel: target.level,
          troops: army,
          hero: led.hero,
          city: view.city,
          now: view.now,
          via,
        }));
        const gone: CityState = { ...view.city, troops: left };
        const city = led.hero ? sendHero(gone, led.hero.id) : gone;
        // The soldiers leave the castle and join the march as one step: they are never in both places.
        const march = store.transaction(() => {
          saveCity(playerId, city, view.now);
          return store.insertMarch(plan);
        });
        return { ok: true, view: { ...view, city, marches: [...view.marches, toMarchView(march)] } };
      });
    },

    claimQuest(playerId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = claimQuest(view.city, balance);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city } };
      });
    },

    gifts(playerId) {
      seen(playerId);
      const en = store.playerLang(playerId) === 'en';
      return store.gifts.lettersOf(playerId, GIFT_LETTERS_SHOWN).map(({ gift, claimedAt }) => {
        const words = en && gift.en.title ? gift.en : gift.ru;
        return { id: gift.id, at: gift.createdAt, title: words.title, text: words.text, gift: gift.bag, expiresAt: gift.expiresAt, claimedAt };
      });
    },

    claimGift(playerId, id) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const letter = typeof id === 'number' && Number.isSafeInteger(id) ? store.gifts.letter(playerId, id) : null;
        if (!letter) return { ok: false, reason: 'no_gift' };
        if (letter.claimedAt !== null) return { ok: false, reason: 'claimed' };
        if (letter.gift.expiresAt !== null && letter.gift.expiresAt <= view.now) return { ok: false, reason: 'expired' };
        // What the sender checked when it was sent; an item id that has left the tables since is dropped, the rest stays.
        const bag = letter.gift.bag;
        const items = Object.fromEntries(Object.entries(bag.items ?? {}).filter(([item]) => Object.hasOwn(baseBalance.items, item)));
        const gift = cleanGift(baseBalance, { ...bag, items }) ?? {};
        if (!store.gifts.markClaimed(playerId, letter.gift.id, view.now)) return { ok: false, reason: 'claimed' };
        if (gift.crystals) {
          const credited = store.changeCrystals({ playerId, delta: gift.crystals, reason: 'gift', ref: `${letter.gift.id}:${playerId}`, note: `письмо ${letter.gift.id}`, at: view.now });
          if (!credited.ok) throw new GameError('unknown_player');
        }
        saveCity(playerId, takeGift(view.city, gift), view.now);
        return { ok: true, view: loadView(playerId) };
      });
    },

    openChest(playerId, index) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = openChest(view.city, baseBalance, index, utcDay(view.now));
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city }, reward: result.reward };
      });
    },

    claimFeat(playerId, id) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = claimFeat(view.city, baseBalance, id);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city }, reward: result.reward };
      });
    },

    eventTable(playerId) {
      seen(playerId);
      processDue();
      if (!store.getPlayer(playerId)) throw new GameError('unknown_player');
      const event = lastEvent(baseBalance, now());
      const row = ({ playerId: _id, ...rest }: { playerId: number; place: number; name: string; tag: string | null; points: number }) => rest;
      const me = store.eventPlace(event.id, playerId);
      return { id: event.id, top: store.eventTop(event.id, EVENT_TOP_SHOWN).map(row), me: me ? row(me) : null };
    },

    takeEventGoal(playerId, index) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = takeGoal(view.city, baseBalance, index, view.now);
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        // A goal taken by a member brings points to his alliance's treasury (Р-143).
        const membership = store.alliances.membership(playerId);
        if (membership) alliance.earnPoints(membership.allianceId, 'event', goalPoints(baseBalance, index as number), store.getPlayer(playerId)?.name ?? '');
        return { ok: true, view: { ...view, city: result.city }, items: result.items };
      });
    },

    heardStart(telegramId, startParam) {
      // Only somebody new can be invited or tagged: a player already in the game came by his own way.
      if (store.accounts.playerOfTelegram(telegramId) !== null || store.getPlayer(telegramId)) return;
      const source = sourceOf(startParam);
      if (source !== null) store.setPendingSource(telegramId, source, now());
      const code = inviteCodeOf(startParam);
      const inviter = code === null ? null : store.inviterOfCode(code);
      if (inviter !== null && inviter !== telegramId) store.setPendingInvite(telegramId, inviter, now());
    },

    invites(playerId) {
      seen(playerId);
      if (!store.getPlayer(playerId)) throw new GameError('unknown_player');
      const code = store.inviteCode(playerId, () => randomBytes(6).toString('base64url'));
      const { friends, rewarded, ready } = friendsOf(playerId, now());
      return {
        link: deps.gameLink?.(inviteParam(code)) ?? null,
        friends: friends.map((friend) => ({ name: friend.name, castle: friend.castle, rewarded: friend.rewardedAt !== null })),
        ready: ready.length,
        rewarded,
        invitedBy: store.referrerOf(playerId)?.name ?? null,
      };
    },

    markShared(playerId, how) {
      seen(playerId);
      if (how !== 'story' && how !== 'message') return false;
      if (!store.getPlayer(playerId)) throw new GameError('unknown_player');
      store.markMilestone(playerId, how === 'story' ? SHARE_STORY : SHARE_MESSAGE, now());
      return true;
    },

    claimInvites(playerId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const { ready } = friendsOf(playerId, view.now);
        if (ready.length === 0) return { ok: false, reason: 'nothing_ready' };
        const result = friendsReward(view.city, baseBalance, ready.length);
        store.markFriendsRewarded(playerId, ready, view.now);
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city }, reward: result.reward, friends: ready.length };
      });
    },

    claimLogin(playerId) {
      seen(playerId);
      return act(() => {
        const view = loadView(playerId);
        const result = claimLogin(view.city, baseBalance, utcDay(view.now));
        if (!result.ok) return { ok: false, reason: result.reason };
        saveCity(playerId, result.city, view.now);
        return { ok: true, view: { ...view, city: result.city }, reward: result.reward };
      });
    },

    mapState(cx, cy, viewerId) {
      seen(viewerId);
      if (!Number.isInteger(cx) || !Number.isInteger(cy) || cx < 0 || cy < 0 || cx >= CHUNKS_PER_SIDE || cy >= CHUNKS_PER_SIDE) {
        return { castles: [], flags: [], nodes: [], deadMonsters: [] };
      }
      processDue();
      const at = now();
      const x0 = cx * CHUNK_SIZE;
      const y0 = cy * CHUNK_SIZE;
      const x1 = x0 + CHUNK_SIZE - 1;
      const y1 = y0 + CHUNK_SIZE - 1;
      // Nothing under the fog of war leaves the server (Р-106): only the land itself, which the page draws from the seed.
      const fog = fogOf(viewerId);
      const visible = (p: { x: number; y: number }): boolean => sees(fog, p.x, p.y);
      const viewerAlliance = store.alliances.membership(viewerId)?.allianceId ?? null;
      const castles: CastleOnMap[] = store.castlesIn(x0, y0, x1, y1, at).filter(visible).map((castle) => ({
        name: castle.name,
        ...avatarField(castle.avatar),
        x: castle.x,
        y: castle.y,
        level: castle.level,
        // Allies fly one colour; a player without an alliance keeps his own.
        banner:
          castle.allianceId !== null
            ? hashCoords(worldSeed, castle.allianceId, 1, 202) % BANNER_COUNT
            : hashCoords(worldSeed, castle.playerId & 0x7fffffff, 0, 202) % BANNER_COUNT,
        mine: castle.playerId === viewerId,
        tag: castle.allianceTag,
        ally: castle.playerId !== viewerId && viewerAlliance !== null && castle.allianceId === viewerAlliance,
        ...(castle.playerId !== viewerId && viewerAlliance !== null && castle.allianceId === viewerAlliance
          ? { guardRoom: roomFor(castle.x, castle.y, at) }
          : {}),
        shielded:
          castle.shieldUntil !== null &&
          at < castle.shieldUntil &&
          !(castle.shieldNewbie && castle.level >= balance.pvp.newbieShieldMaxCastle),
      }));
      const nodes: NodeOnMap[] = [];
      for (const stored of store.nodesIn(x0, y0, x1, y1)) {
        if (!visible(stored)) continue;
        const target = nodeAt(stored.x, stored.y);
        if (!target) continue;
        const node = currentNode(balance, target.level, stored, at);
        const availability = nodeAvailability(node);
        // A node that is back to full looks like one nobody ever touched.
        if (availability === 'free' && node.remaining >= nodeCapacity(balance, target.level)) continue;
        nodes.push({
          x: stored.x,
          y: stored.y,
          remaining: node.remaining,
          busy: availability === 'busy',
          depleted: availability === 'depleted',
        });
      }
      // A camp is gone from the moment it was destroyed until the respawn time has passed.
      const deadSince = at - balance.monsters.respawnSec * 1000 + 1;
      // A boss that is dead or still wounded: killed within its respawn time, or fought within its healing time.
      const bossSince = at - Math.max(balance.bosses.respawnSec, balance.bosses.healSec) * 1000 + 1;
      const bosses: BossOnMap[] = [];
      for (const stored of store.bossesIn(x0, y0, x1, y1, bossSince)) {
        if (!visible(stored)) continue;
        const level = bossAt(stored.x, stored.y);
        if (level === null) continue;
        const state = bossNow(balance, level, stored, at);
        if (state.alive && state.left >= state.count) continue;
        bosses.push({ x: stored.x, y: stored.y, left: state.left, count: state.count, backAt: state.backAt });
      }
      // Every banner whose square reaches into the chunk: the map paints the land from them.
      const r = balance.territory.flagRadius;
      const flags: FlagOnMap[] = store.alliances.flagsIn(x0 - r, y0 - r, x1 + r, y1 + r).filter(visible).map((flag) => ({
        id: flag.id,
        allianceId: flag.allianceId,
        x: flag.x,
        y: flag.y,
        tag: flag.tag,
        banner: hashCoords(worldSeed, flag.allianceId, 1, 202) % BANNER_COUNT,
        readyAt: flag.readyAt,
        ours: viewerAlliance === flag.allianceId,
      }));
      // Held forts paint the land like banners; the forts of the chunk itself say who holds them.
      const held = new Map(store.forts().map((row) => [`${row.x}:${row.y}`, row]));
      const forts: FortOnMap[] = [];
      for (const site of FORT_SITES) {
        const row = held.get(`${site.x}:${site.y}`) ?? null;
        const radius = fortDef(balance, site.type).radius;
        const flag = row ? fortFlag(balance, site, row) : null;
        const reaches = site.x + radius >= x0 && site.x - radius <= x1 && site.y + radius >= y0 && site.y - radius <= y1;
        const banner = row?.allianceId != null ? hashCoords(worldSeed, row.allianceId, 1, 202) % BANNER_COUNT : null;
        // A fort in the fog says nothing: neither who holds it nor how many guard it.
        if (!visible(site)) continue;
        if (flag && reaches) {
          flags.push({ ...flag, tag: row!.tag ?? '', banner: banner!, ours: viewerAlliance === flag.allianceId, radius, fort: true });
        }
        if (site.x < x0 || site.x > x1 || site.y < y0 || site.y > y1) continue;
        const ours = row?.allianceId != null && row.allianceId === viewerAlliance;
        forts.push({
          x: site.x,
          y: site.y,
          type: site.type,
          tag: row?.allianceId != null ? row.tag : null,
          banner,
          ours,
          peaceUntil: fortPeaceUntil(balance, row, at),
          guards: armySize(fortGuards(balance, site.type, row)),
          // Who stands in a fort is known to its holder only.
          ...(ours ? { room: roomFor(site.x, site.y, at) } : {}),
        });
      }
      return { castles, flags, nodes, deadMonsters: store.killedMonstersIn(x0, y0, x1, y1, deadSince).filter(visible), bosses, forts };
    },
  };
  return self;
}
