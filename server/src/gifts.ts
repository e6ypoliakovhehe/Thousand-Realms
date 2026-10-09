import { RESOURCE_IDS, TROOP_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ResourceId, TroopId } from '../../shared/src/balance/types.ts';
import { cleanText } from '../../shared/src/alliance.ts';
import { GIFT_LIMITS, cleanGift } from '../../shared/src/gifts.ts';
import type { GiftBag } from '../../shared/src/gifts.ts';
import type { Store } from './store/store.ts';
import type { GiftSummary, GiftText } from './store/giftStore.ts';

/**
 * Sending gifts in the mail (Р-144): the owner's compensation or prize from the admin tool or the
 * panel, or any rule of the game that wants to hand something out through the mail. Everything is
 * checked here; the store only writes.
 */

export class GiftError extends Error {}

export const GIFT_TITLE_MAX = 80;
export const GIFT_TEXT_MAX = 1000;
/** The longest a letter waits to be taken; without a limit it waits forever. */
export const GIFT_HOURS_MAX = 24 * 365;
/** A list of players holds no more numbers. */
export const GIFT_LIST_MAX = 5000;

/** "all", or player numbers separated by commas or spaces. */
export function parseRecipients(raw: unknown): number[] | 'all' {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === 'all' || text === 'все') return 'all';
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  if (parts.length === 0) throw new GiftError('Кому: all (всем) или номера игроков через запятую');
  if (parts.length > GIFT_LIST_MAX) throw new GiftError(`Не больше ${GIFT_LIST_MAX} номеров за раз`);
  const ids = parts.map((part) => (/^\d{1,15}$/.test(part) ? Number(part) : NaN));
  const bad = parts.find((_, i) => !Number.isSafeInteger(ids[i]) || ids[i]! <= 0);
  if (bad !== undefined) throw new GiftError(`«${bad}» — не номер игрока`);
  return [...new Set(ids)];
}

/** "food=1000 crystals=50 inf1=10 speed_any_1h=2": what the letter carries. */
export function parseGiftBag(balance: Balance, tokens: string[]): GiftBag {
  const raw: { resources: Record<string, number>; items: Record<string, number>; troops: Record<string, number>; crystals?: number } = {
    resources: {},
    items: {},
    troops: {},
  };
  if (tokens.length === 0) throw new GiftError('Что подарить? Пример: food=1000 crystals=50 inf1=10 speed_any_1h=2');
  for (const token of tokens) {
    const match = /^([a-zA-Z0-9_]+)=(\d{1,12})$/.exec(token);
    if (!match) throw new GiftError(`Не понимаю «${token}». Пример: food=1000 или speed_any_1h=2`);
    const [, key, count] = match as unknown as [string, string, string];
    const add = (bag: Record<string, number>): void => {
      bag[key] = (bag[key] ?? 0) + Number(count);
    };
    if (key === 'crystals') raw.crystals = (raw.crystals ?? 0) + Number(count);
    else if ((RESOURCE_IDS as readonly string[]).includes(key)) add(raw.resources);
    else if ((TROOP_IDS as readonly string[]).includes(key)) add(raw.troops);
    else if (Object.hasOwn(balance.items, key)) add(raw.items);
    else throw new GiftError(`Нет ни ресурса, ни воина, ни предмета с именем «${key}»`);
  }
  const gift = cleanGift(balance, raw);
  if (!gift) throw new GiftError(`Каждое число — больше нуля и в разумных пределах (кристаллов не больше ${GIFT_LIMITS.crystals})`);
  return gift;
}

/** The text of a letter: line breaks stay, everything else as in the chat. */
function cleanBody(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const lines = value.split(/\r?\n/).map((line) => cleanText(line, max) ?? '');
  return Array.from(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()).slice(0, max).join('').trim();
}

export interface GiftRequest {
  to: number[] | 'all';
  ru: GiftText;
  /** May be empty: then English players read the Russian text. */
  en: GiftText;
  bag: GiftBag;
  /** How long it can be taken; null = forever. */
  hours: number | null;
  /** Who sends it: 'owner' by default, or the name of the rule. */
  source?: string;
}

/**
 * Sends the letters. `players` are those who got one; `missing` are the numbers of the list
 * with no such player. Throws GiftError when something in the request is wrong.
 */
export function sendGift(store: Store, balance: Balance, request: GiftRequest, now: number): { id: number; players: number[]; missing: number[] } {
  const ru = { title: cleanText(request.ru.title, GIFT_TITLE_MAX) ?? '', text: cleanBody(request.ru.text, GIFT_TEXT_MAX) };
  const en = { title: cleanText(request.en.title, GIFT_TITLE_MAX) ?? '', text: cleanBody(request.en.text, GIFT_TEXT_MAX) };
  if (!ru.title) throw new GiftError('Нужен заголовок письма');
  if (!en.title && en.text) throw new GiftError('У английского текста нужен и заголовок');
  const bag = cleanGift(balance, request.bag);
  if (!bag) throw new GiftError('В письме нечего забрать');
  const hours = request.hours;
  if (hours !== null && (!Number.isFinite(hours) || hours <= 0 || hours > GIFT_HOURS_MAX)) {
    throw new GiftError(`Сколько часов письмо можно забрать: от 1 до ${GIFT_HOURS_MAX}, или без срока`);
  }
  const expiresAt = hours === null ? null : now + Math.round(hours * 3_600_000);
  return store.transaction(() => {
    const sent = store.gifts.send({ to: request.to, at: now, expiresAt, source: request.source ?? 'owner', ru, en, bag });
    const reached = new Set(sent.players);
    const missing = request.to === 'all' ? [] : request.to.filter((id) => !reached.has(id));
    if (sent.players.length === 0) throw new GiftError(request.to === 'all' ? 'Игроков пока нет' : 'Ни одного из этих игроков нет');
    return { id: sent.id, players: sent.players, missing };
  });
}

/** "food=1000 crystals=50 speed_any_1h=2": a gift in the words the owner typed it. */
export function giftWords(gift: GiftBag): string {
  return [
    ...RESOURCE_IDS.filter((id: ResourceId) => gift.resources?.[id]).map((id) => `${id}=${gift.resources![id]}`),
    ...TROOP_IDS.filter((id: TroopId) => gift.troops?.[id]).map((id) => `${id}=${gift.troops![id]}`),
    ...Object.entries(gift.items ?? {}).map(([id, count]) => `${id}=${count}`),
    ...(gift.crystals ? [`crystals=${gift.crystals}`] : []),
  ].join(' ');
}

/** One sending in a line for the admin tool. */
export function giftLine(summary: GiftSummary, now: number): string {
  const { gift } = summary;
  const when = new Date(gift.createdAt).toISOString().slice(0, 16).replace('T', ' ');
  const state =
    gift.expiresAt === null
      ? 'без срока'
      : gift.expiresAt > now
        ? `до ${new Date(gift.expiresAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`
        : 'закрыт';
  const who = gift.audience === 'all' ? 'всем' : 'списку';
  return `№${gift.id} · ${when} UTC · ${who} · забрали ${summary.claimed} из ${summary.letters} · ${state} · ${gift.source}\n   «${gift.ru.title}» · ${giftWords(gift.bag)}`;
}

/** A sending as the owner's panel shows it. */
export interface OwnerGiftView {
  id: number;
  at: number;
  expiresAt: number | null;
  audience: 'all' | 'list';
  source: string;
  title: string;
  /** What it carries, in the words of the form: "food=1000 crystals=50". */
  gift: string;
  letters: number;
  claimed: number;
}

/** The owner's panel at /admin sends gifts too (Р-144). Requests carry the panel's key. */
export interface OwnerGifts {
  list(): OwnerGiftView[];
  /** What the form may name: resources, crystals, soldiers, items. */
  ids(): string[];
  /** The panel's form as it came. Throws GiftError with words for the owner. */
  send(body: Record<string, unknown>): { id: number; players: number; missing: number[] };
  close(id: unknown): boolean;
}

/** Sendings the panel lists. */
const PANEL_GIFTS = 20;
/** Crystals the panel may give out in a day, all letters together: a leaked key cannot flood the game with them. */
export const PANEL_CRYSTALS_PER_DAY = 20_000;
/** Sendings looked at for the day's count: the panel is used by one person, this many a day is already a flood. */
const PANEL_DAY_LOOKBACK = 200;
const DAY_MS = 24 * 3_600_000;

export interface OwnerGiftsDeps {
  /** Told, in words for the owner, about every sending from the panel: the bot writes it to him. */
  told?: (text: string) => void;
}

/** Crystals the panel has given out in the last day, the sending with `id` included. */
function panelCrystalsToday(store: Store, now: number): number {
  return store.gifts
    .list(PANEL_DAY_LOOKBACK)
    .filter(({ gift }) => gift.source === 'panel' && gift.createdAt > now - DAY_MS)
    .reduce((sum, { gift, letters }) => sum + (gift.bag.crystals ?? 0) * letters, 0);
}

export function ownerGifts(store: Store, balance: Balance, now: () => number, deps: OwnerGiftsDeps = {}): OwnerGifts {
  const words = (value: unknown): string => (typeof value === 'string' ? value : '');
  return {
    list() {
      return store.gifts.list(PANEL_GIFTS).map(({ gift, letters, claimed }) => ({
        id: gift.id,
        at: gift.createdAt,
        expiresAt: gift.expiresAt,
        audience: gift.audience,
        source: gift.source,
        title: gift.ru.title,
        gift: giftWords(gift.bag),
        letters,
        claimed,
      }));
    },
    ids() {
      return [...RESOURCE_IDS, 'crystals', ...TROOP_IDS, ...Object.keys(balance.items)];
    },
    send(body) {
      const to = parseRecipients(body.to);
      const bag = parseGiftBag(balance, words(body.gift).split(/\s+/).filter(Boolean));
      const hoursText = words(body.hours).trim();
      const hours = hoursText === '' ? null : Number(hoursText);
      const at = now();
      // The day's crystals are counted with the letters written, in the same transaction: too many, and nothing is sent.
      const sent = store.transaction(() => {
        const made = sendGift(
          store,
          balance,
          { to, bag, hours, source: 'panel', ru: { title: words(body.title), text: words(body.text) }, en: { title: words(body.titleEn), text: words(body.textEn) } },
          at,
        );
        const today = panelCrystalsToday(store, at);
        if (today > PANEL_CRYSTALS_PER_DAY) {
          throw new GiftError(
            `Из панели за сутки можно раздать не больше ${PANEL_CRYSTALS_PER_DAY} кристаллов, с этим письмом вышло бы ${today}. Больше — через npm run admin -- gift на сервере`,
          );
        }
        return made;
      });
      const who = to === 'all' ? `всем (${sent.players.length})` : `${sent.players.length} игрокам`;
      deps.told?.(
        `Из панели владельца ушёл подарок №${sent.id}: ${giftWords(bag)} — ${who}, «${words(body.title).trim().slice(0, GIFT_TITLE_MAX)}». Если это не вы — закройте его (gift off ${sent.id}) и смените ADMIN_WRITE_KEY в .env.`,
      );
      return { id: sent.id, players: sent.players.length, missing: sent.missing };
    },
    close(id) {
      return typeof id === 'number' && Number.isSafeInteger(id) && store.gifts.close(id, now());
    },
  };
}
