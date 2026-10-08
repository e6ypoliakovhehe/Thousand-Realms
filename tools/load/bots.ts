import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGame } from '../../server/src/game.ts';
import type { Game } from '../../server/src/game.ts';
import { openStore } from '../../server/src/store/store.ts';
import type { Store, StoreCounts } from '../../server/src/store/store.ts';
import { isAllianceRank } from '../../shared/src/alliance.ts';
import { BUILDING_IDS, HERO_IDS, RESEARCH_IDS, RESOURCE_IDS, TROOP_IDS, isProductionBuilding } from '../../shared/src/balance/types.ts';
import type { Balance } from '../../shared/src/balance/types.ts';
import { advance, castleLevel } from '../../shared/src/city.ts';
import { scoutSlots } from '../../shared/src/bonus.ts';
import { heroCard, suggestHero } from '../../shared/src/heroes.ts';
import { forecastHunt, monsterOf } from '../../shared/src/hunt.ts';
import { CHUNK_SIZE, MAP_SIZE } from '../../shared/src/map/constants.ts';
import { plotCount, plotsOf } from '../../shared/src/plots.ts';
import { tileAt } from '../../shared/src/map/generator.ts';
import { OBJECT, tileLevel, tileObject } from '../../shared/src/map/tiles.ts';
import { hospitalCapacity, hospitalOccupied } from '../../shared/src/hospital.ts';
import { NEVER, caravanSlots, isArmyMarch, tileDistance } from '../../shared/src/march.ts';
import { rallyCapacity, rallyTroops, ridesWithRally } from '../../shared/src/rally.ts';
import { createRng } from '../../shared/src/rng.ts';
import { staminaAt } from '../../shared/src/stamina.ts';
import { affordableBatch, armyMarchSlots, armySize, pickArmy } from '../../shared/src/troops.ts';

/**
 * Bot players for the load run. Many players live through hours of the game on a clock the run
 * moves by hand: they build, research, train, send caravans, hunt, scout and attack each other
 * through the same `Game` the server uses, on a real database file. The run measures how long
 * the calls take and checks at the end that nothing in the world is broken.
 */

export interface LoadOptions {
  players: number;
  /** Hours of game time to live through. */
  hours: number;
  /** The clock moves by this many seconds per tick; due events are settled on every tick. */
  stepSec: number;
  /** A bot comes into the game about this often. Some are three times as eager, some three times as lazy. */
  sessionEverySec: number;
  seed: number;
  /** ':memory:' or empty for a temporary file, which is closer to the real server. */
  dbPath: string;
  /** Called a few times during the run. */
  onProgress?: (line: string) => void;
}

export interface Timing {
  count: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
}

export interface LoadResult {
  options: LoadOptions;
  /** Real time the run took, milliseconds. */
  wallMs: number;
  /** Per kind of call, slowest average first. */
  calls: Record<string, Timing>;
  /** Refusals by the rules (not enough resources and the like): normal, counted for the picture. */
  refusals: number;
  /** Events and cities the game could not settle, and calls that threw: the first fifty and the count. Must be none. */
  failures: string[];
  failureCount: number;
  /** Broken things found in the world at the end: the first fifty and the count. Must be none. */
  violations: string[];
  violationCount: number;
  castleLevels: Record<number, number>;
  reports: Record<string, number>;
  notifications: Record<string, number>;
  counts: StoreCounts;
  dbBytes: number;
}

export const DEFAULT_LOAD: LoadOptions = { players: 300, hours: 12, stepSec: 30, sessionEverySec: 900, seed: 1, dbPath: '' };

interface Bot {
  id: number;
  rng: () => number;
  nextAt: number;
  /** How often this one plays, seconds. */
  everySec: number;
  nodes: { x: number; y: number }[];
  camps: { x: number; y: number; level: number }[];
}

const SCAN_RADIUS = 14;

function surroundings(worldSeed: number, home: { x: number; y: number }): Pick<Bot, 'nodes' | 'camps'> {
  const nodes: { x: number; y: number; d: number }[] = [];
  const camps: { x: number; y: number; level: number; d: number }[] = [];
  for (let y = Math.max(0, home.y - SCAN_RADIUS); y <= Math.min(MAP_SIZE - 1, home.y + SCAN_RADIUS); y++) {
    for (let x = Math.max(0, home.x - SCAN_RADIUS); x <= Math.min(MAP_SIZE - 1, home.x + SCAN_RADIUS); x++) {
      const tile = tileAt(worldSeed, x, y);
      const d = tileDistance(home.x, home.y, x, y);
      if (tileObject(tile) === OBJECT.resource) nodes.push({ x, y, d });
      else if (tileObject(tile) === OBJECT.monster) camps.push({ x, y, level: tileLevel(tile), d });
    }
  }
  nodes.sort((a, b) => a.d - b.d);
  camps.sort((a, b) => a.d - b.d);
  return { nodes: nodes.slice(0, 12), camps: camps.slice(0, 12) };
}

function summarize(samples: number[]): Timing {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((s, v) => s + v, 0);
  return {
    count: sorted.length,
    avgMs: sorted.length > 0 ? sum / sorted.length : 0,
    p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0,
    maxMs: sorted[sorted.length - 1] ?? 0,
  };
}

const KEPT = 50;

/** Looks for broken things in every city, on every road and node, and in the event queues. */
export function inspect(store: Store, game: Game, balance: Balance, now: number, ids: number[]): { found: string[]; count: number } {
  const found: string[] = [];
  let count = 0;
  const bad = (text: string): void => {
    count++;
    if (found.length < KEPT) found.push(text);
  };
  const knownTroops = new Set<string>(TROOP_IDS);
  const knownBuildings = new Set<string>(BUILDING_IDS);
  const knownResearch = new Set<string>(RESEARCH_IDS);
  /** A bag of soldiers: known kinds, whole numbers, nothing negative. */
  const checkBag = (owner: string, bag: Record<string, number | undefined> | null | undefined, positive: boolean): void => {
    for (const [troop, amount] of Object.entries(bag ?? {})) {
      if (!knownTroops.has(troop)) bad(`${owner}: unknown soldier "${troop}"`);
      else if (!Number.isInteger(amount) || (amount as number) < (positive ? 1 : 0)) bad(`${owner}: ${troop} is ${amount}`);
    }
  };
  const gathering = new Map<number, { x: number; y: number }>();
  if (store.nextDueMarch(now)) bad('a march event is overdue after the events were settled');
  if (store.nextCityNotice(now)) bad('a city notice is overdue after the events were settled');
  for (const id of ids) {
    const view = game.getCity(id);
    const city = view.city;
    for (const res of RESOURCE_IDS) {
      const amount = city.resources[res];
      if (!Number.isFinite(amount) || amount < 0) bad(`player ${id}: ${res} is ${amount}`);
    }
    checkBag(`player ${id}, at home`, city.troops, false);
    checkBag(`player ${id}, wounded`, city.wounded, false);
    checkBag(`player ${id}, being healed`, city.healing?.troops, true);
    if (hospitalOccupied(city) > hospitalCapacity(city, balance)) {
      bad(`player ${id}: ${hospitalOccupied(city)} in a hospital for ${hospitalCapacity(city, balance)}`);
    }
    for (const [building, order] of Object.entries(city.training ?? {})) {
      if (!order) continue;
      if (!knownTroops.has(order.troop) || !Number.isInteger(order.count) || order.count < 1) {
        bad(`player ${id}: ${building} trains ${order.count} of "${order.troop}"`);
      }
    }
    for (const [building, level] of Object.entries(city.buildings)) {
      if (!knownBuildings.has(building)) bad(`player ${id}: unknown building "${building}"`);
      else if (!Number.isInteger(level) || level < 0 || level > balance.maxLevel) bad(`player ${id}: ${building} is at level ${level}`);
      else if (isProductionBuilding(building)) bad(`player ${id}: ${building} stands outside the yard`);
    }
    // The yard: only production buildings, each no higher than the castle, no more of them than plots are open.
    const yard = plotsOf(city);
    yard.forEach((plot, i) => {
      if (!plot) return;
      if (!isProductionBuilding(plot.building)) bad(`player ${id}: plot ${i} holds "${plot.building}"`);
      else if (!Number.isInteger(plot.level) || plot.level < 1 || plot.level > castleLevel(city)) bad(`player ${id}: ${plot.building} on plot ${i} is at level ${plot.level}`);
    });
    if (yard.length > plotCount(balance, castleLevel(city))) bad(`player ${id}: ${yard.length} plots in a yard of ${plotCount(balance, castleLevel(city))}`);
    if (city.buildQueue?.plot !== undefined && city.buildQueue.plot >= plotCount(balance, castleLevel(city))) {
      bad(`player ${id}: the builders work on plot ${city.buildQueue.plot}, which is not open`);
    }
    for (const [research, level] of Object.entries(city.research ?? {})) {
      const levels = knownResearch.has(research) ? balance.research[research as (typeof RESEARCH_IDS)[number]].levels.length : -1;
      if (!Number.isInteger(level) || level < 0 || level > levels) bad(`player ${id}: research "${research}" is at level ${level}`);
    }
    const level = castleLevel(city);
    const caravans = view.marches.filter((m) => m.kind === 'gather').length;
    const armies = view.marches.filter(isArmyMarch).length;
    const scouts = view.marches.filter((m) => m.kind === 'scout').length;
    if (caravans > caravanSlots(balance, level)) bad(`player ${id}: ${caravans} caravans on the road`);
    if (armies > armyMarchSlots(balance, city)) bad(`player ${id}: ${armies} armies on the road`);
    if (scouts > scoutSlots(city, balance)) bad(`player ${id}: ${scouts} scouts on the road`);
    for (const march of view.marches) {
      if (march.nextEventAt < now) bad(`player ${id}: march ${march.id} is stuck`);
      checkBag(`player ${id}, march ${march.id}`, march.troops, true);
      if (isArmyMarch(march) && armySize(march.troops ?? {}) < 1) bad(`player ${id}: army ${march.id} has nobody in it`);
      if (!Number.isFinite(march.amount) || march.amount < 0) bad(`player ${id}: march ${march.id} carries ${march.amount}`);
      if (march.state === 'gathering') gathering.set(march.id, { x: march.toX, y: march.toY });
      const joined = march.kind === 'rally' && march.rallyId !== undefined;
      if (march.state === 'stationed' && march.kind !== 'reinforce' && !joined) bad(`player ${id}: march ${march.id} (${march.kind}) stands in a castle`);
      if (march.state === 'waiting' && (march.kind !== 'rally' || joined)) bad(`player ${id}: march ${march.id} (${march.kind}) waits at home`);
      // Only a guard standing in a castle, an ally waiting for a rally and an ally riding with it wait for no clock.
      const still = march.state === 'stationed' || (joined && march.state === 'going' && march.nextEventAt === NEVER);
      if (!still && march.nextEventAt >= NEVER) bad(`player ${id}: march ${march.id} (${march.kind}, ${march.state}) has no event to come`);
      if ((march.kind === 'reinforce' || joined) && march.hero) bad(`player ${id}: march ${march.id} (${march.kind}) of an ally is led by a hero`);
    }
    // Guests: allies only, one army each, no more soldiers than the embassy holds; nobody stands guard for a stranger.
    const standing = view.guests.filter((guest) => guest.arrived);
    const crowd = standing.reduce((sum, guest) => sum + armySize(guest.troops), 0);
    if (crowd > view.guestRoom) bad(`player ${id}: ${crowd} soldiers of allies in a castle that holds ${view.guestRoom}`);
    const owners = new Set<number>();
    for (const guest of store.reinforcementsAt(view.position.x, view.position.y)) {
      if (owners.has(guest.playerId)) bad(`player ${id}: two armies of player ${guest.playerId} at his castle`);
      owners.add(guest.playerId);
      const theirs = store.alliances.membership(guest.playerId)?.allianceId;
      const mine = store.alliances.membership(id)?.allianceId;
      if (theirs === undefined || theirs !== mine) {
        bad(`player ${id}: the army of player ${guest.playerId} ${guest.state === 'stationed' ? 'stands in' : 'walks to'} his castle, and they are not allies`);
      }
      if (guest.state === 'stationed' && guest.nextEventAt !== NEVER) bad(`player ${id}: guest march ${guest.id} has an event at ${guest.nextEventAt}`);
    }
    // An ally's army in a rally belongs to a rally that is still there, waits or rides where the rally is, and no rally is overfull.
    for (const march of store.marchesOf(id)) {
      if (march.kind !== 'rally' || march.state === 'returning') continue;
      if (march.rallyId === undefined) {
        const members = store.rallyMembers(march.id).filter((m) => m.state !== 'returning');
        const caller = store.getCity(id);
        if (march.state === 'waiting' && caller && armySize(rallyTroops(march, members)) > rallyCapacity(balance, advance(caller.city, balance, now))) {
          bad(`player ${id}: rally ${march.id} gathers more than the embassy holds`);
        }
        for (const member of members) {
          if (march.state === 'waiting' && store.alliances.membership(member.playerId)?.allianceId !== store.alliances.membership(id)?.allianceId) {
            bad(`player ${id}: player ${member.playerId} is in rally ${march.id}, and they are not allies`);
          }
          if (march.state === 'going' && !ridesWithRally(member)) bad(`player ${id}: rally ${march.id} has set out, march ${member.id} did not ride with it`);
          if (march.state === 'waiting' && ridesWithRally(member)) bad(`player ${id}: march ${member.id} rides with rally ${march.id}, which still waits`);
        }
        continue;
      }
      const rally = store.getMarch(march.rallyId);
      if (!rally || rally.kind !== 'rally' || rally.rallyId !== undefined || rally.state === 'returning') {
        bad(`player ${id}: march ${march.id} is in rally ${march.rallyId}, which is not there`);
      } else if (ridesWithRally(march)) {
        if (rally.state !== 'going' || rally.arriveAt !== march.arriveAt) bad(`player ${id}: march ${march.id} rides apart from rally ${rally.id}`);
      } else if (rally.state !== 'waiting' || march.toX !== rally.fromX || march.toY !== rally.fromY) {
        bad(`player ${id}: march ${march.id} walks to rally ${rally.id}, which does not wait for it there`);
      }
    }
    for (const march of view.marches) {
      if (march.kind !== 'reinforce' || march.state !== 'stationed') continue;
      const host = store.cityAt(march.toX, march.toY);
      if (!host) bad(`player ${id}: reinforcement ${march.id} stands on a tile without a castle`);
    }
    // A hero is away exactly while a march of his player carries him, and never in two marches.
    for (const hero of HERO_IDS) {
      const leading = view.marches.filter((m) => m.hero?.id === hero).length;
      const away = city.heroes?.[hero]?.away === true;
      if (leading > 1) bad(`player ${id}: hero ${hero} leads ${leading} marches`);
      if (away !== (leading === 1)) bad(`player ${id}: hero ${hero} is ${away ? 'away' : 'home'}, but ${leading} marches carry him`);
      const xp = city.heroes?.[hero]?.xp;
      if (xp !== undefined && (!Number.isInteger(xp) || xp < 0)) bad(`player ${id}: hero ${hero} has ${xp} experience`);
    }
    for (const hero of Object.keys(city.heroes ?? {})) {
      if (!(HERO_IDS as readonly string[]).includes(hero)) bad(`player ${id}: unknown hero "${hero}"`);
    }
    const stamina = staminaAt(city, balance, now);
    if (!Number.isFinite(stamina) || stamina < 0 || stamina > balance.stamina.max) bad(`player ${id}: stamina is ${stamina}`);
  }
  // A node is taken exactly by the caravan that stands on it, and every standing caravan holds its node.
  const held = new Set<number>();
  for (const node of store.nodesIn(0, 0, MAP_SIZE - 1, MAP_SIZE - 1)) {
    if (!Number.isFinite(node.remaining) || node.remaining < 0) bad(`node ${node.x}:${node.y}: ${node.remaining} left`);
    if (node.busyBy === null) continue;
    const caravan = gathering.get(node.busyBy);
    if (!caravan || caravan.x !== node.x || caravan.y !== node.y) bad(`node ${node.x}:${node.y} is held by march ${node.busyBy}, which is not there`);
    held.add(node.busyBy);
  }
  for (const [marchId, at] of gathering) {
    if (!held.has(marchId)) bad(`caravan ${marchId} loads at ${at.x}:${at.y}, but the node does not know it`);
  }

  // Alliances: one leader each, no more members than allowed, nobody waits where he already is,
  // and every request for help stands for a running order of a member, with the same numbers.
  const db = store.alliances;
  /** Running orders somebody may still help with: "player:kind:startedAt". */
  const asked = new Set<string>();
  const all = db.list('', 1_000_000);
  if (all.length !== db.total()) bad(`${db.total()} alliances are stored, the list shows ${all.length}`);
  let members = 0;
  for (const alliance of all) {
    const roster = db.members(alliance.id);
    members += roster.length;
    const leaders = roster.filter((m) => m.rank === 5).length;
    if (leaders !== 1) bad(`alliance ${alliance.id}: ${leaders} leaders`);
    if (roster.length < 1 || roster.length > balance.alliance.maxMembers) bad(`alliance ${alliance.id}: ${roster.length} members`);
    if (roster.length !== alliance.members) bad(`alliance ${alliance.id}: the list says ${alliance.members} members, there are ${roster.length}`);
    for (const request of db.requestsOf(alliance.id)) {
      if (db.membership(request.playerId)) bad(`alliance ${alliance.id}: player ${request.playerId} asks to join, being in an alliance`);
    }
    for (const member of roster) {
      if (!isAllianceRank(member.rank)) bad(`alliance ${alliance.id}: player ${member.playerId} has the rank "${member.rank}"`);
    }
    // The rows as they are stored: a look that tidied them up first would hide what is broken.
    for (const help of db.storedHelps(alliance.id)) {
      const owner = `help ${help.id} of player ${help.playerId}`;
      // A request whose order has ended waits to be swept away: nothing stands behind it, and nothing should.
      if (help.finishAt <= now) continue;
      asked.add(`${help.playerId}:${help.kind}:${help.startedAt}`);
      if (db.membership(help.playerId)?.allianceId !== alliance.id) bad(`${owner}: he is not in alliance ${alliance.id}`);
      const city = store.getCity(help.playerId)?.city;
      const order = help.kind === 'build' ? city?.buildQueue : city?.researchQueue;
      if (!order || order.startedAt !== help.startedAt) bad(`${owner}: the order is not there`);
      else if (order.finishAt !== help.finishAt) bad(`${owner}: the order ends at ${order.finishAt}, the request says ${help.finishAt}`);
      else if (order.help?.count !== help.count || order.help?.max !== help.max) {
        bad(`${owner}: the order says ${order.help?.count} of ${order.help?.max}, the request ${help.count} of ${help.max}`);
      } else if (order.help.closed) bad(`${owner}: the order is closed for help, the request still stands`);
      if (help.count < 0 || help.count >= help.max) bad(`${owner}: helped ${help.count} times of ${help.max}`);
    }
  }
  if (members !== store.counts().allianceMembers) bad(`${store.counts().allianceMembers} members are stored, the alliances hold ${members}`);
  for (const id of ids) {
    const membership = db.membership(id);
    if (membership && !db.byId(membership.allianceId)) bad(`player ${id}: his alliance ${membership.allianceId} does not exist`);
    const city = store.getCity(id)?.city;
    for (const [kind, order] of [['build', city?.buildQueue], ['research', city?.researchQueue]] as const) {
      if (!order?.help) continue;
      if (order.help.count > order.help.max) bad(`player ${id}: an order was helped ${order.help.count} times of ${order.help.max}`);
      // An order still open for help has its request standing in the owner's alliance.
      const open = !order.help.closed && order.help.count < order.help.max && order.finishAt > now;
      if (open && !membership) bad(`player ${id}: an order asks an alliance for help, but he is in none`);
      else if (open && !asked.has(`${id}:${kind}:${order.startedAt}`)) bad(`player ${id}: an order is open for help, but no request stands for it`);
    }
  }
  return { found, count };
}

export function runLoad(balance: Balance, input: Partial<LoadOptions> = {}): LoadResult {
  const options: LoadOptions = { ...DEFAULT_LOAD, ...input };
  const dir = options.dbPath ? null : mkdtempSync(join(tmpdir(), 'thegame-load-'));
  const dbPath = options.dbPath || join(dir!, 'load.db');
  const store = openStore(dbPath);
  const worldSeed = 20261004;
  const started = performance.now();
  const clock = { now: 1_800_000_000_000 };
  const failures: string[] = [];
  let failureCount = 0;
  const fail = (text: string): void => {
    failureCount++;
    if (failures.length < KEPT) failures.push(text);
  };
  const notifications: Record<string, number> = {};
  const game = createGame({
    store,
    balance,
    worldSeed,
    now: () => clock.now,
    onEventError: (march, error) => fail(`march ${march.id} (${march.kind}, ${march.state}): ${String(error)}`),
    onNoticeError: (playerId, error) => fail(`city of player ${playerId}: ${String(error)}`),
    notify: (_playerId, event) => {
      notifications[event.kind] = (notifications[event.kind] ?? 0) + 1;
    },
  });

  const samples: Record<string, number[]> = {};
  let refusals = 0;
  /** Runs one call of the game, measures it, and returns its result (or null if it threw). */
  function call<T>(name: string, fn: () => T): T | null {
    const t0 = performance.now();
    try {
      const result = fn();
      (samples[name] ??= []).push(performance.now() - t0);
      if (result && typeof result === 'object' && 'ok' in result && result.ok === false) refusals++;
      return result;
    } catch (error) {
      (samples[name] ??= []).push(performance.now() - t0);
      fail(`${name} threw: ${String(error)}`);
      return null;
    }
  }

  const rng = createRng(options.seed);
  const bots: Bot[] = [];
  for (let i = 0; i < options.players; i++) {
    const id = 1000 + i;
    call('login', () => game.ensurePlayer(id, `Бот ${i + 1}`));
    const home = game.getCity(id).position;
    const eagerness = [1 / 3, 1, 1, 1, 3][Math.floor(rng() * 5)]!;
    const everySec = options.sessionEverySec * eagerness;
    bots.push({ id, rng: createRng(options.seed * 7919 + id), nextAt: clock.now + rng() * everySec * 1000, everySec, ...surroundings(worldSeed, home) });
  }

  const PHRASES = ['Всем привет', 'Кто поможет со стройкой?', 'Иду на лагерь рядом', 'На меня идут!', 'Спасибо за помощь'];

  /** The player's life in an alliance: find or found one, help, talk, and now and then leave or be shown the door. */
  function allianceLife(bot: Bot): { x: number; y: number }[] {
    const { id } = bot;
    const a = game.alliance;
    const seen = call('alliance', () => a.view(id));
    if (!seen) return [];
    const mine = seen.alliance;
    if (!mine) {
      if (bot.rng() < 0.5) {
        const list = call('alliance list', () => a.list(id, '')) ?? [];
        const roomy = list.filter((item) => item.members < item.maxMembers && !seen.applied.includes(item.id));
        const pick = roomy[Math.floor(bot.rng() * roomy.length)];
        if (pick && bot.rng() < 0.7) {
          call('alliance join', () => a.join(id, pick.id));
          return [];
        }
      }
      // Too many founders would leave every alliance with one member: only some players found their own.
      if (seen.canFound && bot.rng() < 0.15) {
        call('alliance create', () => a.create(id, `Союз ${id}`, id.toString(36), bot.rng() < 0.7));
      } else if (seen.applied.length > 0 && bot.rng() < 0.1) {
        call('alliance withdraw', () => a.withdraw(id, seen.applied[0]));
      }
      return [];
    }
    call('alliance chat', () => a.messages(id, 0));
    const open = mine.helps.filter((help) => !help.mine && !help.helped);
    // Some press the buttons one by one, some press "help all"; a few press where they have already helped.
    if (open.length > 0 && bot.rng() < 0.3) call('alliance help', () => a.help(id, open[Math.floor(bot.rng() * open.length)]!.id));
    else if (open.length > 0) call('alliance help all', () => a.helpAll(id));
    const pressed = mine.helps[Math.floor(bot.rng() * mine.helps.length)];
    if (pressed && bot.rng() < 0.05) call('alliance help', () => a.help(id, pressed.id));
    if (bot.rng() < 0.15) call('alliance say', () => a.say(id, PHRASES[Math.floor(bot.rng() * PHRASES.length)]));
    const others = mine.roster.filter((member) => !member.me);
    const other = others[Math.floor(bot.rng() * others.length)];
    if (mine.rank >= 4) {
      for (const request of mine.requests.slice(0, 3)) {
        if (bot.rng() < 0.8) call('alliance accept', () => a.accept(id, request.x, request.y));
        else call('alliance decline', () => a.decline(id, request.x, request.y));
      }
      if (bot.rng() < 0.03) call('alliance settings', () => a.settings(id, bot.rng() < 0.7, `Сбор в ${Math.floor(bot.rng() * 24)}:00`));
      if (other && bot.rng() < 0.02) call('alliance kick', () => a.kick(id, other.x, other.y));
    }
    if (mine.rank === 5 && other) {
      if (bot.rng() < 0.05) call('alliance rank', () => a.setRank(id, other.x, other.y, 1 + Math.floor(bot.rng() * 4)));
      if (bot.rng() < 0.03) call('alliance points', () => a.givePoints(id, other.x, other.y, 1 + Math.floor(bot.rng() * 20)));
      if (bot.rng() < 0.01) call('alliance transfer', () => a.transfer(id, other.x, other.y));
    }
    if (bot.rng() < 0.01) {
      call('alliance leave', () => a.leave(id));
      return [];
    }
    return others.map((member) => ({ x: member.x, y: member.y }));
  }

  /** A running order of the player asks the alliance for help, if nobody was asked yet. */
  function askForHelp(bot: Bot, view: { city: { buildQueue?: { help?: unknown } | null; researchQueue?: { help?: unknown } | null }; alliance: unknown }): void {
    if (!view.alliance) return;
    // Now and then a player asks again about an order he has asked about: after a change of alliance, say.
    const { id } = bot;
    const again = (order: { help?: unknown }): boolean => !order.help || bot.rng() < 0.1;
    if (view.city.buildQueue && again(view.city.buildQueue)) call('alliance ask help', () => game.alliance.askHelp(id, 'build'));
    if (view.city.researchQueue && again(view.city.researchQueue)) call('alliance ask help', () => game.alliance.askHelp(id, 'research'));
  }

  /** One visit of a player: look around and do whatever the city allows. */
  function session(bot: Bot): void {
    const { id } = bot;
    let view = call('city', () => game.getCity(id));
    if (!view) return;
    const home = view.position;
    if (bot.rng() < 0.5) call('reports', () => game.reports(id));
    call('map state', () => game.mapState(Math.floor(home.x / CHUNK_SIZE), Math.floor(home.y / CHUNK_SIZE), id));
    call('map marches', () =>
      game.mapMarches(id, Math.max(0, home.x - 20), Math.max(0, home.y - 20), Math.min(MAP_SIZE - 1, home.x + 20), Math.min(MAP_SIZE - 1, home.y + 20)),
    );

    const allies = allianceLife(bot);
    // An ally's rally that still gathers: some join it with their strongest soldiers.
    if (view.alliance) {
      const open = (call('rallies', () => game.rallies(id))?.rallies ?? []).find((rally) => rally.state === 'waiting' && !rally.mine && !rally.joined);
      if (open && bot.rng() < 0.5) {
        const joined = call('join rally', () => game.joinRally(id, open.id));
        if (joined?.ok) view = joined.view;
      }
    }

    for (let i = 0; i < 5; i++) {
      const claimed = call('claim quest', () => game.claimQuest(id));
      if (!claimed?.ok) break;
      view = claimed.view;
    }

    if (!view.city.buildQueue) {
      // The castle first; then whatever can be built, starting from a different building every time.
      const shift = Math.floor(bot.rng() * BUILDING_IDS.length);
      const order = ['castle', ...BUILDING_IDS.map((_, i) => BUILDING_IDS[(i + shift) % BUILDING_IDS.length]!)];
      const plots = plotCount(balance, castleLevel(view.city));
      for (const building of order) {
        // A production building goes to a plot picked at random: empty, his own, or taken by another.
        const plot = isProductionBuilding(building) ? Math.floor(bot.rng() * plots) : undefined;
        const built = call('upgrade', () => game.upgrade(id, building, plot));
        if (built?.ok) {
          view = built.view;
          break;
        }
      }
      // Now and then a bot changes his mind about the yard and pulls a building down.
      if (bot.rng() < 0.03) {
        const pulled = call('demolish', () => game.demolish(id, Math.floor(bot.rng() * plots)));
        if (pulled?.ok) view = pulled.view;
      }
    }
    if ((view.city.buildings.academy ?? 0) > 0 && !view.city.researchQueue) {
      const shift = Math.floor(bot.rng() * RESEARCH_IDS.length);
      for (let i = 0; i < RESEARCH_IDS.length; i++) {
        const done = call('research', () => game.research(id, RESEARCH_IDS[(i + shift) % RESEARCH_IDS.length]!));
        if (done?.ok) {
          view = done.view;
          break;
        }
      }
    }
    askForHelp(bot, view);
    for (const troop of ['inf1', 'arc1', 'cav1'] as const) {
      const building = balance.troops[troop].building;
      if ((view.city.buildings[building] ?? 0) < 1 || view.city.training?.[building]) continue;
      const batch = affordableBatch(view.city, balance, troop);
      // Half of the stores goes to the army, the rest is kept for buildings.
      const count = Math.floor(batch / 2);
      if (count < 1) continue;
      const trained = call('train', () => game.train(id, troop, count));
      if (trained?.ok) view = trained.view;
    }
    if (armySize(view.city.wounded) > 0 && !view.city.healing) {
      const healed = call('heal', () => game.heal(id));
      if (healed?.ok) view = healed.view;
    }

    const level = castleLevel(view.city);
    let free = caravanSlots(balance, level) - view.marches.filter((m) => m.kind === 'gather').length;
    for (const node of bot.nodes) {
      if (free <= 0) break;
      const sent = call('send caravan', () => game.sendGather(id, node.x, node.y));
      if (sent?.ok) {
        view = sent.view;
        free--;
      }
    }

    // Guards: the host now and then sends one home, the owner now and then calls his own back.
    for (const guest of view.guests) {
      if (bot.rng() < 0.03) call('dismiss guest', () => game.dismissGuest(id, guest.id));
    }
    const guard = view.marches.find((m) => m.kind === 'reinforce' && m.state === 'stationed');
    if (guard && bot.rng() < 0.15) {
      const called = call('recall', () => game.recallMarch(id, guard.id));
      if (called?.ok) view = called.view;
    }

    const army = pickArmy(view.city, balance);
    const armies = view.marches.filter(isArmyMarch).length;
    const ally = allies[Math.floor(bot.rng() * allies.length)];
    if (ally && armySize(army) >= 5 && armies < armyMarchSlots(balance, view.city) && bot.rng() < 0.12) {
      // Half of the army goes to stand in an ally's castle.
      const half: Record<string, number> = {};
      for (const [troop, count] of Object.entries(army)) if (Math.floor((count ?? 0) / 2) > 0) half[troop] = Math.floor((count ?? 0) / 2);
      const sent = call('send reinforcement', () => game.sendReinforce(id, ally.x, ally.y, half));
      if (sent?.ok) view = sent.view;
    } else if (armySize(army) >= 5 && armies < armyMarchSlots(balance, view.city)) {
      // A player looks for a victim around his castle, two chunks every way: castles stand far apart on the outskirts.
      let victim: { x: number; y: number } | undefined;
      if (bot.rng() < 0.3) {
        const cx = Math.floor(home.x / CHUNK_SIZE);
        const cy = Math.floor(home.y / CHUNK_SIZE);
        for (let dy = -2; dy <= 2 && !victim; dy++) {
          for (let dx = -2; dx <= 2 && !victim; dx++) {
            const around = call('map state', () => game.mapState(cx + dx, cy + dy, id));
            victim = around?.castles.find((c) => !c.mine && !c.shielded && !c.ally);
          }
        }
      }
      if (victim && bot.rng() < 0.5) {
        const scouted = call('send scout', () => game.sendScout(id, victim.x, victim.y));
        if (scouted?.ok) view = scouted.view;
      }
      // The hero whose troops are the most numerous leads, as the game itself would suggest.
      const hero = suggestHero(view.city, balance, army);
      const led = hero ? { id: hero, level: heroCard(view.city, balance, hero).level } : null;
      // A player with an embassy in an alliance now and then calls a rally instead of attacking alone.
      const waits = balance.alliance.rallyWaitMinutes;
      const rallying = victim && view.alliance && rallyCapacity(balance, view.city) > 0 && bot.rng() < 0.4;
      const attacked = !victim
        ? null
        : rallying
          ? call('call rally', () => game.callRally(id, victim.x, victim.y, undefined, hero, waits[Math.floor(bot.rng() * waits.length)]))
          : call('send attack', () => game.sendAttack(id, victim.x, victim.y, undefined, hero));
      if (attacked?.ok) {
        view = attacked.view;
      } else if (staminaAt(view.city, balance, clock.now) >= balance.stamina.huntCost) {
        // The strongest camp nearby that the forecast calls a sure win.
        const levels = [...new Set(bot.camps.map((camp) => camp.level))].sort((a, b) => b - a);
        const best = levels.find((campLevel) => forecastHunt(balance, army, monsterOf(balance, campLevel), led).verdict === 'win');
        const winnable = best === undefined ? undefined : bot.camps.find((camp) => camp.level === best);
        if (winnable) {
          const hunted = call('send hunt', () => game.sendHunt(id, winnable.x, winnable.y, undefined, hero));
          if (hunted?.ok) view = hunted.view;
        }
      }
    }
    // Now and then a player changes his mind and calls a march back.
    const going = view.marches.find((m) => m.state === 'going');
    if (going && bot.rng() < 0.03) call('recall', () => game.recallMarch(id, going.id));
  }

  const endAt = clock.now + options.hours * 3_600_000;
  const stepMs = options.stepSec * 1000;
  let nextProgressAt = clock.now + 3_600_000;
  while (clock.now < endAt) {
    clock.now += stepMs;
    call('tick (settle events)', () => game.processDue());
    for (const bot of bots) {
      if (clock.now < bot.nextAt) continue;
      session(bot);
      bot.nextAt = clock.now + (0.5 + bot.rng()) * bot.everySec * 1000;
    }
    if (clock.now >= nextProgressAt) {
      nextProgressAt += 3_600_000;
      options.onProgress?.(`час ${Math.round((clock.now - (endAt - options.hours * 3_600_000)) / 3_600_000)} из ${options.hours}`);
    }
  }
  game.processDue();

  const ids = bots.map((bot) => bot.id);
  const inspection = inspect(store, game, balance, clock.now, ids);
  const castleLevels: Record<number, number> = {};
  const reports: Record<string, number> = {};
  for (const id of ids) {
    const level = castleLevel(store.getCity(id)!.city);
    castleLevels[level] = (castleLevels[level] ?? 0) + 1;
    for (const { report } of store.allReportsOf(id)) reports[report.kind] = (reports[report.kind] ?? 0) + 1;
  }
  const calls: Record<string, Timing> = {};
  for (const name of Object.keys(samples).sort((a, b) => summarize(samples[b]!).avgMs - summarize(samples[a]!).avgMs)) {
    calls[name] = summarize(samples[name]!);
  }
  const counts = store.counts();
  store.close();
  let dbBytes = 0;
  if (dbPath !== ':memory:') {
    for (const suffix of ['', '-wal']) {
      try {
        dbBytes += statSync(dbPath + suffix).size;
      } catch {
        // No such file: nothing to count.
      }
    }
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
  return {
    options,
    wallMs: performance.now() - started,
    calls,
    refusals,
    failures,
    failureCount,
    violations: inspection.found,
    violationCount: inspection.count,
    castleLevels,
    reports,
    notifications,
    counts,
    dbBytes,
  };
}

