import { bossPoints, fortPoints } from '../../shared/src/allianceShop.ts';
import { TROOP_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ResourceBag, TroopBag } from '../../shared/src/balance/types.ts';
import { NO_BOOST, armyBoost } from '../../shared/src/bonus.ts';
import { bossNow, bossOf, fightBoss } from '../../shared/src/boss.ts';
import type { BossReport } from '../../shared/src/boss.ts';
import { advance, castleLevel } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { FORT_NAMES, FORT_TYPES, fightFort, fortGuards, fortPeaceUntil, fortSiteAt } from '../../shared/src/forts.ts';
import type { FortReport, FortSite } from '../../shared/src/forts.ts';
import { heroComesHome, sendHero } from '../../shared/src/heroes.ts';
import type { BattleHero, HeroBlock } from '../../shared/src/heroes.ts';
import { admitWounded, hospitalFree, splitLosses } from '../../shared/src/hospital.ts';
import { addItems } from '../../shared/src/items.ts';
import { inBounds } from '../../shared/src/map/zones.ts';
import { recall } from '../../shared/src/march.ts';
import type { March, Point } from '../../shared/src/march.ts';
import type { MarchView, RalliesResponse, RallyView } from '../../shared/src/protocol.ts';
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
import type { RallyShare } from '../../shared/src/rally.ts';
import { arriveAtCastle, dropShield, isShielded, noteRaid, raidCooldownLeftMs } from '../../shared/src/siege.ts';
import type { AttackReport, GuestInput, SiegeStep } from '../../shared/src/siege.ts';
import { landDistance } from '../../shared/src/territory.ts';
import type { Flag } from '../../shared/src/territory.ts';
import { addTroops, armySize } from '../../shared/src/troops.ts';
import type { AllianceActions } from './alliances.ts';
import type { ArmyBlock, CallRallyOutcome, CityView, JoinRallyOutcome } from './game.ts';
import type { NotifyEvent, RallyOffReason } from './notify/messages.ts';
import type { Store } from './store/store.ts';

/**
 * Rallies on the server: an alliance's armies gather in the caller's castle and set out together
 * against a castle, a boss or a fort. Calling and joining, the hour of departure, the battle of all
 * the armies at once, the shares of the survivors and the loot, the way home. A part of the game:
 * the actions run inside the game's own step (`act`), and the events of a rally are settled by
 * `settleRally` from the game's `processDue`, in order with every other event of the world.
 */

export interface RallyContext {
  store: Store;
  balance: Balance;
  now: () => number;
  /** The alliances: who is allied with whom, who turns back from a target, the treasury. */
  alliance: AllianceActions;
  /** Runs a player's action as one step of the game (see `act` in game.ts). */
  act: <T>(fn: () => T) => T;
  /** The player is here right now. */
  seen: (playerId: number) => void;
  /** Settles the events of the world that are due. */
  settle: () => void;
  /** Saves a city the way the game does: its owner is told about orders that have ended. */
  saveCity: (playerId: number, city: CityState, at: number) => void;
  /** Queues a message of the bot; it leaves after the step is saved. `happenedAt` is the time of the event. */
  tell: (playerId: number, event: NotifyEvent, happenedAt?: number) => void;
  /** Throws if the player does not exist. */
  requirePlayer: (playerId: number) => void;
  /** Can the player see the tile through the fog of war (Р-106)? */
  canSee: (playerId: number, x: number, y: number) => boolean;
  /** The player's city with all that an action needs, settled to now. */
  loadView: (playerId: number) => CityView;
  /** The march as its owner sees it. */
  marchView: (march: March) => MarchView;
  /** The hero the player named for a march, checked. No name means the army goes without one. */
  leader: (city: CityState, heroId: unknown) => { ok: true; hero: BattleHero | null } | { ok: false; reason: HeroBlock };
  /** The army a player sends out, checked: it exists, fits the march and `cap`, is at home, has a free march. */
  takeArmy: (playerId: number, view: CityView, troops: unknown, cap?: number) => { ok: true; army: TroopBag; left: TroopBag } | { ok: false; reason: ArmyBlock };
  /** The road of a march through the gates (Р-128), or null when every way is shut to the player. */
  roadFor: (playerId: number, from: Point, to: Point) => Point[] | null;
  /** The march made faster over the land of its owner's alliance (Р-087). */
  overLand: <T extends Omit<March, 'id'>>(march: T) => T;
  /** The road home of an army after a battle; home is never shut. */
  homeRoad: (march: March, home: Point | null | undefined) => Point[] | undefined;
  /** The held forts as banners that paint the land of their alliances (Р-088). */
  fortFlags: () => Flag[];
  /** The seed of a march's battle: the same on a retry, kept in the report. */
  battleSeedOf: (march: March) => number;
  /** Level of the boss whose lair is on a tile, or null if the tile holds something else. */
  bossAt: (x: number, y: number) => number | null;
  /** The reinforcements that stand in the castle on the tile right now, oldest first. */
  guestsIn: (x: number, y: number) => March[];
  /** The defenders of a castle besides its garrison: the host's guests and his own rallies waiting at home. */
  defendingGuests: (x: number, y: number, attackers: readonly number[], hostId: number, at: number) => { standing: March[]; homes: Map<number, CityState | null> };
  /** The defenders besides the garrison as the battle takes them. */
  guestInputs: (standing: readonly March[], homes: ReadonlyMap<number, CityState | null>, hostId: number) => GuestInput[];
  /** The defending side after a battle at a castle: the host's city, the reinforcements that fought, their reports and messages. */
  defenceAfter: (step: SiegeStep, target: { playerId: number; name: string } | null, standing: readonly March[], guestHomes: ReadonlyMap<number, CityState | null>, attackerName: string, at: number) => void;
  /** A battle at a castle, for the anticheat journal (Р-101): what the attacker carried away and what each side lost. */
  noteBattle: (defenderId: number, attackerId: number, loot: ResourceBag, defenderLost: TroopBag, attackerLost: TroopBag, army: TroopBag, at: number) => void;
  /** The hero of a march after its battle: he has learnt from it, and he is home alone if nobody of his army lived. */
  heroAfterBattle: (city: CityState, march: March, xp: number, marchLives: boolean) => CityState;
  /** Every member of the alliance takes the bonus of its forts from `at` on. */
  refreshAllianceForts: (allianceId: number, at: number) => void;
  /** An army is back home: its troops and loot go into the city, the owner is told. */
  armyComesHome: (march: March) => void;
}

export interface RallyActions {
  /** Calls a rally against a castle, a boss or a fort; `wait` is the gathering time in minutes. */
  callRally(playerId: number, x: number, y: number, troops: unknown, hero: unknown, wait: unknown): CallRallyOutcome;
  /** Sends an army to the castle of an ally who has called a rally. */
  joinRally(playerId: number, rallyId: number, troops?: unknown): JoinRallyOutcome;
  /** The rallies the player may see, as the alliance screen shows them. */
  rallies(playerId: number): RalliesResponse;
  /** The rally is off before it set out: the allies go home, the caller's army is back at once. */
  disbandRally(rally: March, at: number, reason: RallyOffReason): void;
  /** An ally's army leaves a rally at `at` from wherever it is, if it can. */
  leaveRallyAt(member: March, at: number): void;
  /** The allies' armies of a rally that is off go home and are told why. Returns the caller's name. */
  releaseMembers(rally: March, at: number, reason: RallyOffReason): string;
  /** A rally event: an ally arrives, the rally sets out, fights or comes home. */
  settleRally(march: March): void;
  /** The rallies the player may see: those called by him or by his allies that gather or march. */
  visibleRallies(playerId: number): March[];
}

/** The castle an army of a rally came from, its city advanced to the moment at hand. */
type Home = { x: number; y: number; city: CityState };

export function createRallyActions(ctx: RallyContext): RallyActions {
  const {
    store,
    balance,
    now,
    alliance,
    act,
    seen,
    saveCity,
    tell,
    canSee,
    loadView,
    marchView,
    leader,
    takeArmy,
    roadFor,
    overLand,
    homeRoad,
    fortFlags,
    battleSeedOf,
    bossAt,
    guestsIn,
    defendingGuests,
    guestInputs,
    defenceAfter,
    noteBattle,
    heroAfterBattle,
    refreshAllianceForts,
    armyComesHome,
  } = ctx;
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
   * Who rides with the rally when its time comes: the members that stand in the caller's castle and
   * are still his allies, less those `turnsBack` names. The rest go home and hear why.
   */
  function ridersOf(rally: March, at: number, turnsBack: (member: March) => RallyOffReason | null = () => null): March[] {
    const leaderName = store.getPlayer(rally.playerId)?.name ?? '';
    const riders: March[] = [];
    for (const member of store.rallyMembers(rally.id)) {
      if (member.state === 'returning') continue;
      const why: RallyOffReason | null =
        member.state !== 'stationed' ? 'late' : !alliance.allied(member.playerId, rally.playerId) ? 'left' : turnsBack(member);
      if (why) {
        leaveRallyAt(member, at);
        tell(member.playerId, { kind: 'rally_off', leaderName, mine: false, reason: why }, at);
      } else {
        riders.push(member);
      }
    }
    return riders;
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

    // An ally of the target by now, or one who looted it himself not long ago, stays home too.
    const riders = ridersOf(rally, at, (member) => {
      if (alliance.allied(member.playerId, target.playerId)) return 'left';
      const home = store.getCity(member.playerId);
      return home && raidCooldownLeftMs(advance(home.city, balance, at), rally.toX, rally.toY, at) > 0 ? 'own_cooldown' : null;
    });
    // The castle hears of the time the rally really comes, its own land's pace included.
    const fast = rideOut(rally, riders, leaderCity);
    tell(target.playerId, { kind: 'incoming', attackerName: store.getPlayer(rally.playerId)?.name ?? '', arriveAt: fast.arriveAt, at, rally: true }, at);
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
    rideOut(rally, ridersOf(rally, at), leaderCity);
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
    rideOut(rally, ridersOf(rally, at), leaderCity);
  }

  /** Where an army of a rally comes from, its city advanced to `at`; null when its owner is gone. */
  function homeOf(march: March, at: number): Home | null {
    const stored = store.getCity(march.playerId);
    return stored ? { x: stored.x, y: stored.y, city: advance(stored.city, balance, at) } : null;
  }

  /**
   * After the battle of a rally. The survivors and the loot are shared by what each army brought and
   * can carry (`shareRally`); `each` writes the army's report and says what else its city takes and
   * what it carries home. Then the city admits the wounded and pays the hero, and the army walks
   * home, or is gone with its last soldier.
   */
  function disperseRally(
    marches: March[],
    homes: (Home | null)[],
    survivors: TroopBag,
    loot: ResourceBag,
    xp: number,
    at: number,
    each: (march: March, share: RallyShare, home: Home | null) => { settle?: (city: CityState) => CityState; loot: ResourceBag | null },
  ): void {
    const shares = shareRally(
      balance,
      marches.map((march, i) => ({ troops: march.troops ?? {}, beds: homes[i] ? hospitalFree(homes[i]!.city, balance) : 0 })),
      survivors,
      loot,
    );
    marches.forEach((march, i) => {
      const share = shares[i]!;
      const home = homes[i] ?? null;
      const { settle, loot: carried } = each(march, share, home);
      const lives = armySize(share.left) > 0;
      if (home) {
        let city = admitWounded(home.city, share.wounded);
        if (settle) city = settle(city);
        // Only the caller's march has a hero: he led them all.
        city = heroAfterBattle(city, march, xp, lives);
        if (city !== home.city) saveCity(march.playerId, city, at);
      }
      if (!lives) return store.deleteMarch(march.id);
      store.updateMarch(overLand(walkHome(balance, march, home ?? { x: march.fromX, y: march.fromY }, home?.city ?? null, share.left, carried, at, homeRoad(march, home))));
    });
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
    const homes = marches.map((march) => homeOf(march, at));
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
      alliance.earnPoints(allianceId, 'boss', bossPoints(balance, fight.trophies), rally.playerId);
    }

    const outcome: BossReport['outcome'] = !fight ? 'gone' : !fight.killed ? 'lost' : armySize(fight.left) > 0 ? 'won' : 'draw';
    const rallyInfo = { leaderName, members: marches.length, soldiers: armySize(everybody) };
    disperseRally(marches, homes, fight ? fight.left : everybody, fight?.loot ?? {}, fight?.xp ?? 0, at, (march, share, home) => {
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
      return { settle: (city) => addItems(city, report.items), loot: fight?.killed ? share.loot : null };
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
    const riding = store.rallyMembers(rally.id).filter(ridesWithRally);
    const came = { members: riding.length + 1, soldiers: armySize(rallyTroops(rally, riding)) };
    // An ally whose owner has come over to the target's alliance on the way, or who has looted the
    // castle meanwhile with another army, turns back at the gate: he neither fights nor loots.
    const riders: March[] = [];
    for (const member of riding) {
      const home = homeOf(member, at);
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
    const homes = marches.map((march) => homeOf(march, at));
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

    const rallyInfo = { leaderName, members: marches.length, soldiers: armySize(everybody) };
    disperseRally(marches, homes, step.march?.troops ?? {}, step.march?.loot ?? {}, step.attackerReport.hero?.xp ?? 0, at, (march, share) => {
      const report: AttackReport = { ...step.attackerReport, lost: share.lost, wounded: share.wounded, loot: share.loot, rally: rallyInfo };
      store.addReport(march.playerId, at, report);
      tell(march.playerId, { kind: 'attack', defenderName: report.defenderName, outcome: report.outcome, loot: share.loot }, at);
      if (target && step.defenderReport) noteBattle(target.playerId, march.playerId, share.loot, step.defenderReport.lost, share.lost, march.troops ?? {}, at);
      return {
        settle: step.looted ? (city) => noteRaid(city, balance, rally.toX, rally.toY, at) : undefined,
        loot: step.march?.loot ? share.loot : null,
      };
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
    const homes = marches.map((march) => homeOf(march, at));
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
    // The holder's armies fight as the research of the first to stand guard makes them (Р-166).
    const commander = standing[0] ? homeOf(standing[0], at) : null;
    const fight = idle
      ? null
      : fightFort(
          balance,
          everybody,
          rally.hero,
          defenders,
          battleSeedOf(rally),
          homes[0] ? armyBoost(homes[0].city, balance).troops : undefined,
          commander ? armyBoost(commander.city, balance).troops : undefined,
        );
    const taken = fight?.taken ?? false;
    const nobodyLeft = fight !== null && fight.defendersLeft.every((part) => armySize(part) === 0);
    if (fight && taken) store.saveFort(site.x, site.y, { allianceId, takenAt: at, guards: null });
    // Taken from its monsters, the fort brings points to the treasury (Р-143); taken from another alliance, none:
    // two friendly alliances passing a fort back and forth must not print points.
    if (fight && taken && holderId === null && allianceId !== null) alliance.earnPoints(allianceId, 'fort', fortPoints(balance, site.type), rally.playerId);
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
    disperseRally(marches, homes, fight ? fight.left : everybody, {}, fight?.xp ?? 0, at, (march, share) => {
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
      return { loot: null };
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

  /** The rallies the player may see: those called by him or by his allies that gather or march. */
  function visibleRallies(playerId: number): March[] {
    const membership = store.alliances.membership(playerId);
    return membership ? store.openRalliesOfAlliance(membership.allianceId) : [];
  }

  return {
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
        // The caller's own army fits the embassy too: the rally takes no more than it holds.
        const taken = takeArmy(playerId, view, troops, capacity);
        if (!taken.ok) return taken;
        const { army, left } = taken;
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
        const taken = takeArmy(playerId, view, troops);
        if (!taken.ok) return taken;
        const { army, left } = taken;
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
      ctx.settle();
      ctx.requirePlayer(playerId);
      const at = now();
      return { now: at, rallies: visibleRallies(playerId).map((rally) => rallyView(rally, playerId, at)) };
    },

    disbandRally,
    leaveRallyAt,
    releaseMembers,
    settleRally,
    visibleRallies,
  };
}
