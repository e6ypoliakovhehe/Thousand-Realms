import type { Balance } from './balance/types.ts';
import { buildingLevel } from './city.ts';
import type { CityState, OrderHelp } from './city.ts';

/**
 * Alliances: who may do what, what a name may look like, and how allies help each other's
 * builders and scholars. Pure rules; who is in which alliance is kept by the server.
 */

/**
 * Ranks R1–R5 (Р-143), as in Rise of Kingdoms. R5 is the leader, one per alliance; R4 are the
 * officers. R4 and R5 run the alliance; R1–R3 differ by name only for now.
 */
export const ALLIANCE_RANKS = [1, 2, 3, 4, 5] as const;
export type AllianceRank = (typeof ALLIANCE_RANKS)[number];
export const LEADER_RANK = 5;
/** The rank a newcomer gets. */
export const NEWCOMER_RANK = 1;
/** From this rank a member runs the alliance. */
const OFFICER_RANK = 4;

export function isAllianceRank(value: unknown): value is AllianceRank {
  return typeof value === 'number' && (ALLIANCE_RANKS as readonly number[]).includes(value);
}

/** Accepting newcomers, turning them down, writing the notice, opening and closing the doors, banners. */
export function canManage(rank: AllianceRank): boolean {
  return rank >= OFFICER_RANK;
}

/** One may remove only those below oneself, and only from R4: an officer one of R1–R3, the leader anyone but himself. */
export function canKick(actor: AllianceRank, target: AllianceRank): boolean {
  return canManage(actor) && actor > target;
}

/**
 * May `actor` move a member of rank `from` to rank `to`? Only below oneself, both ways: R4 moves
 * R1–R3 among R1–R3, the leader anybody among R1–R4. R5 is passed on only by `transfer`.
 */
export function canSetRank(actor: AllianceRank, from: AllianceRank, to: AllianceRank): boolean {
  return canManage(actor) && from < actor && to < actor && to !== from;
}

// ---- Names

const NAME_MIN = 3;
const NAME_MAX = 20;
const TAG_MIN = 2;
const TAG_MAX = 4;
export const NOTICE_MAX = 300;
export const CHAT_MAX = 300;

/** Characters that are letters or symbols by the book and blanks to the eye: a name made of them would be empty. */
const BLANKS = /[\u115F\u1160\u3164\uFFA0\u2800\u17B4\u17B5]/u;
const BLANKS_ALL = new RegExp(BLANKS.source, 'gu');

/**
 * The name as it is kept: letters of any alphabet, digits, single spaces and hyphens,
 * 3–20 characters. Null if it is anything else.
 */
export function cleanAllianceName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const length = Array.from(name).length;
  if (length < NAME_MIN || length > NAME_MAX) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} -]*[\p{L}\p{N}]$/u.test(name) || BLANKS.test(name)) return null;
  return name;
}

/** The tag as it is kept: 2–4 letters or digits, upper case. Null if it is anything else. */
export function cleanAllianceTag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const tag = value.normalize('NFKC').trim().toUpperCase();
  const length = Array.from(tag).length;
  if (length < TAG_MIN || length > TAG_MAX) return null;
  return /^[\p{L}\p{N}]+$/u.test(tag) && !BLANKS.test(tag) ? tag : null;
}

/** Latin letters and digits that look like Cyrillic ones, in lower case: "BK" must not stand next to "ВК". */
const LOOK_ALIKE: Record<string, string> = {
  a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у', '0': 'о', '3': 'з', ё: 'е',
};

/**
 * What makes two names (or two tags) the same name: case, spaces, hyphens and look-alike letters
 * do not count. Nobody founds "ВОЛКИ", "Вол-ки" or a Latin "BOЛKИ" next to "Волки".
 */
export function allianceNameKey(name: string): string {
  let key = '';
  for (const ch of name.normalize('NFKC').toLowerCase()) {
    if (ch === ' ' || ch === '-') continue;
    key += LOOK_ALIKE[ch] ?? ch;
  }
  return key;
}

/**
 * A free text of the players (a notice, a chat message): invisible characters out, control
 * characters and line breaks to spaces, spaces squeezed, cut to the limit. Empty if nothing is left to see.
 */
export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    // A joiner stays only inside an emoji made of several pictures.
    .replace(/(?<![\p{Extended_Pictographic}\uFE0F\u{1F3FB}-\u{1F3FF}])\u200D|\u200D(?!\p{Extended_Pictographic})/gu, '')
    // Direction overrides, zero-width spaces and the like vanish; other control characters become spaces.
    .replace(/[^\P{Cf}\u200D]/gu, '')
    .replace(BLANKS_ALL, ' ')
    .replace(/[\p{Cc}\p{Cs}\p{Co}\p{Cn}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, max).join('').trim();
}

/** May the owner of this city found an alliance? */
export function canFound(city: CityState, balance: Balance): boolean {
  return buildingLevel(city, 'embassy') >= balance.alliance.createEmbassyLevel;
}

// ---- Help with orders

export type HelpKind = 'build' | 'research';

export function isHelpKind(value: unknown): value is HelpKind {
  return value === 'build' || value === 'research';
}

function orderOf(city: CityState, kind: HelpKind): { startedAt: number; finishAt: number; help?: OrderHelp } | null {
  return (kind === 'build' ? city.buildQueue : city.researchQueue) ?? null;
}

/** How many allies may help with one order of this city. */
export function helpLimit(city: CityState, balance: Balance): number {
  return balance.alliance.helpBase + buildingLevel(city, 'embassy') * balance.alliance.helpPerEmbassyLevel;
}

export type AskHelpBlock = 'no_order' | 'already_asked' | 'no_help';

/** Marks the running order as one the alliance may help with. Call on a city advanced to now. */
export function askHelp(city: CityState, balance: Balance, kind: HelpKind): { ok: true; city: CityState; startedAt: number; finishAt: number; max: number } | { ok: false; reason: AskHelpBlock } {
  const order = orderOf(city, kind);
  if (!order) return { ok: false, reason: 'no_order' };
  if (order.help) return { ok: false, reason: 'already_asked' };
  const max = helpLimit(city, balance);
  if (max < 1) return { ok: false, reason: 'no_help' };
  const helped = { ...order, help: { count: 0, max } };
  return {
    ok: true,
    city: kind === 'build' ? { ...city, buildQueue: helped as CityState['buildQueue'] } : { ...city, researchQueue: helped as CityState['researchQueue'] },
    startedAt: order.startedAt,
    finishAt: order.finishAt,
    max,
  };
}

/** How much one help takes off an order: a share of its whole time, but no less than the minimum. */
export function helpCutMs(balance: Balance, order: { startedAt: number; finishAt: number }): number {
  const whole = Math.max(0, order.finishAt - order.startedAt);
  return Math.max(balance.alliance.helpCutMinSec * 1000, Math.round((whole * balance.alliance.helpCutPct) / 100));
}

/**
 * One ally helps: the order asked about ends sooner, but never before `now`.
 * Null when the order the help was asked for is gone, or has had all the help it may have.
 * Call on a city advanced to now.
 */
export function applyHelp(city: CityState, balance: Balance, kind: HelpKind, startedAt: number, now: number): { city: CityState; finishAt: number; count: number; max: number } | null {
  const order = orderOf(city, kind);
  if (!order || order.startedAt !== startedAt || !order.help || order.help.closed) return null;
  if (order.help.count >= order.help.max) return null;
  const finishAt = Math.max(now, order.finishAt - helpCutMs(balance, order));
  const count = order.help.count + 1;
  const helped = { ...order, finishAt, help: { ...order.help, count } };
  return {
    city: kind === 'build' ? { ...city, buildQueue: helped as CityState['buildQueue'] } : { ...city, researchQueue: helped as CityState['researchQueue'] },
    finishAt,
    count,
    max: order.help.max,
  };
}

/**
 * The owner is out of the alliance he asked: nobody helps with his running orders any more, and
 * the orders remember that they were asked about. Leaving and coming back never opens a second count.
 */
export function closeHelp(city: CityState): CityState {
  const close = <T extends { help?: OrderHelp }>(order: T | null | undefined): T | null | undefined =>
    order?.help && !order.help.closed ? { ...order, help: { ...order.help, closed: true } } : order;
  const buildQueue = close(city.buildQueue);
  const researchQueue = close(city.researchQueue);
  if (buildQueue === city.buildQueue && researchQueue === city.researchQueue) return city;
  return { ...city, buildQueue: buildQueue ?? null, researchQueue: researchQueue ?? null };
}

// ---- The alliance centre

export type CenterBlock = 'no_rights' | 'center_max' | 'not_enough_trophies';

/** The top level of the centre: as many as the table has prices. */
export function centerMaxLevel(balance: Balance): number {
  return balance.alliance.centerTrophies.length;
}

/** Trophies the next level of a centre at `level` costs; null when it is at the top. */
export function centerPrice(balance: Balance, level: number): number | null {
  return level >= centerMaxLevel(balance) ? null : (balance.alliance.centerTrophies[Math.max(0, level)] ?? null);
}

/**
 * Raises the centre by one level, paid with trophies from the alliance's treasury. The leader and the
 * officers decide what the treasury goes to.
 */
export function upgradeCenter(
  balance: Balance,
  rank: AllianceRank,
  level: number,
  trophies: number,
): { ok: true; level: number; trophies: number; price: number } | { ok: false; reason: CenterBlock } {
  if (!canManage(rank)) return { ok: false, reason: 'no_rights' };
  const price = centerPrice(balance, level);
  if (price === null) return { ok: false, reason: 'center_max' };
  if (trophies < price) return { ok: false, reason: 'not_enough_trophies' };
  return { ok: true, level: level + 1, trophies: trophies - price, price };
}
