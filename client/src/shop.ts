import type { Balance, TrainingBuilding } from '../../shared/src/balance/types.ts';
import { TRAINING_BUILDINGS } from '../../shared/src/balance/types.ts';
import { advance } from '../../shared/src/city.ts';
import type { CityState } from '../../shared/src/city.ts';
import { orderSpeedupPrice } from '../../shared/src/crystals.ts';
import type { SpeedupTarget } from '../../shared/src/crystals.ts';
import { formatAmount, formatDuration, formatHud, plural } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import { shieldLeftMs } from '../../shared/src/siege.ts';
import { vipLevel, vipOfferPrice, vipPoints, vipPointsToNext } from '../../shared/src/vip.ts';
import type { Api } from './api.ts';
import { ApiError } from './api.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';
import { itemIcon, itemName } from './itemText.ts';
import type { IconId } from './icons.ts';
import type { GameStore } from './store.ts';

/**
 * The crystal plate at the top and the shop it opens: finishing orders at once, shields, VIP points and
 * teleports, which go to the inventory (Р-145).
 * Every price is the server's to take; the page shows the price of the moment and asks twice.
 */

export interface Shop {
  /** The plate with the player's crystals; a tap opens the shop. */
  plate: HTMLButtonElement;
  sheet: HTMLElement;
  /** Numbers and timers: call as often as the HUD ticks. */
  tick(): void;
  close(): void;
}

export interface ShopOptions {
  balance: Balance;
  api: Api;
  store: GameStore;
  /** The shop is about to open: other sheets close. */
  onOpen: () => void;
}

/** A second tap confirms a purchase only this soon after the first. */
const CONFIRM_MS = 4000;
/** After a payment the crystals come with Telegram's word to the bot: the page asks again a few times. */
const AFTER_PAYMENT_MS = [1500, 4000, 10_000];
const CRYSTAL = ['кристалл', 'кристалла', 'кристаллов'] as const;
const VIP_POINTS = ['очко VIP', 'очка VIP', 'очков VIP'] as const;

type InvoiceStatus = 'paid' | 'cancelled' | 'failed' | 'pending';
interface TelegramPay {
  openInvoice?: (url: string, callback: (status: InvoiceStatus) => void) => void;
}
const telegramPay = (): TelegramPay | undefined => (globalThis as { Telegram?: { WebApp?: TelegramPay } }).Telegram?.WebApp;

/** Why the server would not sell, by its code. */
const REFUSALS: Record<string, string> = {
  not_enough_crystals: 'Не хватает кристаллов.',
  no_order: 'Этот заказ уже закончился.',
  under_attack: 'На замок идёт войско: щит сейчас поставить нельзя.',
  army_out: 'Ваше войско в походе или стоит у союзника: щит можно, когда оно повернёт домой.',
  shield_longer: 'Уже стоит щит не короче этого.',
  top_level: 'У вас уже высший уровень VIP.',
  price_changed: 'Цена изменилась. Посмотрите новую и нажмите ещё раз.',
  too_many: 'Открыто много неоплаченных счетов. Попробуйте через час.',
  payments_off: 'Покупка кристаллов сейчас выключена.',
  telegram: 'Telegram не ответил. Попробуйте ещё раз.',
  no_telegram: 'Сначала привяжите Telegram к аккаунту: кристаллы продаются за Stars.',
};

interface Offer {
  key: string;
  icon: IconId;
  name: string;
  /** Time left, for an order; the length, for a shield. */
  detail: string;
  price: number;
  /** Why it cannot be bought now, if it cannot. */
  blocked: string | null;
  /** What the price is in: crystals, or Telegram Stars (Telegram asks the player itself, so no second tap). */
  currency: 'gem' | 'star';
  buy: () => Promise<unknown>;
}

interface Row {
  root: HTMLElement;
  name: HTMLElement;
  detail: HTMLElement;
  button: HTMLButtonElement;
  price: HTMLElement;
  offer: Offer;
}

export function createShop(options: ShopOptions): Shop {
  const { balance, api, store } = options;

  const plate = el('button', 'hud-plate hud-gems');
  plate.type = 'button';
  plate.setAttribute('aria-label', t('Кристаллы'));
  const count = el('b', 'hud-num');
  const plus = el('span', 'hud-gems-plus');
  plus.append(icon('i-plus'));
  plate.append(icon('i-gem', 'hud-gems-icon'), count, plus);

  const sheet = el('div', 'hud-plate hud-sheet shop');
  sheet.hidden = true;
  const head = el('div', 'shop-head');
  const balanceLine = el('b', 'shop-balance hud-num');
  head.append(icon('i-gem', 'hud-gems-icon'), balanceLine);
  const buyNote = el('p', 'hud-sheet-text shop-note');
  const speedTitle = el('h3', 'shop-title');
  const speedList = el('div', 'shop-list');
  const speedEmpty = el('p', 'hud-sheet-text shop-empty');
  const packList = el('div', 'shop-list');
  const shieldTitle = el('h3', 'shop-title');
  const shieldState = el('p', 'hud-sheet-text shop-shield-state');
  const shieldNote = el('p', 'hud-sheet-text shop-note');
  const shieldList = el('div', 'shop-list');
  const vipTitle = el('h3', 'shop-title');
  const vipState = el('p', 'hud-sheet-text');
  const vipList = el('div', 'shop-list');
  const itemTitle = el('h3', 'shop-title');
  const itemNote = el('p', 'hud-sheet-text shop-note');
  const itemList = el('div', 'shop-list');
  const message = el('p', 'hud-sheet-text shop-message');
  message.hidden = true;
  sheet.append(head, message, buyNote, packList, vipTitle, vipState, vipList, speedTitle, speedList, speedEmpty, shieldTitle, shieldState, shieldNote, shieldList, itemTitle, itemNote, itemList);

  let pending: { key: string; until: number } | null = null;
  let busy = false;
  /** Whether the server sells crystals: asked once, when the shop first opens. */
  let selling: boolean | null = null;
  let asking = false;
  /** The account has Telegram linked: outside Telegram the bill then opens in the Telegram app (Р-092). */
  let linkedTelegram = false;
  const rows = new Map<string, Row>();

  plate.addEventListener('click', () => {
    if (sheet.hidden) options.onOpen();
    sheet.hidden = !sheet.hidden;
    pending = null;
    message.hidden = true;
    if (!sheet.hidden && selling === null && !asking) {
      asking = true;
      api
        .shopStatus()
        .then((status) => {
          selling = status.payments;
          linkedTelegram = status.telegram;
        })
        .catch(() => undefined)
        .finally(() => {
          asking = false;
          tick();
        });
    }
    tick();
  });

  function say(text: string): void {
    setText(message, text);
    message.hidden = false;
  }

  function orderOffers(city: CityState, now: number, crystals: number): Offer[] {
    const offers: Offer[] = [];
    const add = (target: SpeedupTarget, iconId: IconId, name: string, finishAt: number): void => {
      const left = finishAt - now;
      if (left <= 0) return;
      const price = orderSpeedupPrice(city, balance, target, left);
      offers.push({
        key: `speed:${target}`,
        icon: iconId,
        name,
        detail: formatDuration(left),
        price,
        blocked: crystals < price ? t('Не хватает') : null,
        currency: 'gem',
        buy: () => store.run(() => api.speedup(target, price)),
      });
    };
    if (city.buildQueue) {
      add('build', 'i-build', t`${balance.buildings[city.buildQueue.building].name}, ур. ${city.buildQueue.toLevel}`, city.buildQueue.finishAt);
    }
    if (city.researchQueue) {
      add('research', 'i-research', t`${balance.research[city.researchQueue.research].name}, ур. ${city.researchQueue.toLevel}`, city.researchQueue.finishAt);
    }
    for (const building of TRAINING_BUILDINGS as readonly TrainingBuilding[]) {
      const order = city.training?.[building];
      if (order) add(building, 'i-troops', t`${balance.troops[order.troop].name} × ${order.count}`, order.finishAt);
    }
    if (city.healing) add('heal', 'i-heal', t('Лечение раненых'), city.healing.finishAt);
    return offers;
  }

  function shieldOffers(city: CityState, now: number, crystals: number): Offer[] {
    const left = shieldLeftMs(city, balance, now);
    const attacked = store.view().incoming.some((attack) => attack.kind === 'attack');
    return balance.crystals.shields.map((shield, index) => {
      const span = shield.hours * 3_600_000;
      const blocked = attacked ? t('Идёт войско') : left >= span ? t('Уже стоит') : crystals < shield.price ? t('Не хватает') : null;
      return {
        key: `shield:${index}`,
        icon: 'i-shield' as const,
        name: t`Щит на ${formatDuration(span)}`,
        detail: '',
        price: shield.price,
        blocked,
        currency: 'gem' as const,
        buy: () => store.run(() => api.buyShield(index, shield.price)),
      };
    });
  }

  function vipOffers(city: CityState, crystals: number): Offer[] {
    const top = vipPointsToNext(city, balance) === null;
    return balance.vip.offers.map((points, index) => {
      const price = vipOfferPrice(balance, points);
      return {
        key: `vip:${index}`,
        icon: 'i-crown' as const,
        name: `${formatAmount(points)} ${plural(points, VIP_POINTS)}`,
        detail: '',
        price,
        blocked: top ? t('Высший уровень') : crystals < price ? t('Не хватает') : null,
        currency: 'gem' as const,
        buy: () => store.run(() => api.buyVip(index, price)),
      };
    });
  }

  /** Items for the inventory (Р-145): teleports. How many the player has is shown beside the name. */
  function itemOffers(city: CityState, crystals: number): Offer[] {
    return balance.crystals.items.map((lot, index) => {
      const def = balance.items[lot.item]!;
      const have = city.items?.[lot.item] ?? 0;
      return {
        key: `item:${index}`,
        icon: itemIcon(def),
        name: itemName(balance, def),
        detail: have > 0 ? t`В инвентаре: ${formatAmount(have)}` : '',
        price: lot.price,
        blocked: crystals < lot.price ? t('Не хватает') : null,
        currency: 'gem' as const,
        buy: () => store.run(() => api.buyItem(index, lot.price)).then(() => t('Куплено. Предмет лежит в инвентаре.')),
      };
    });
  }

  function packOffers(canPay: boolean): Offer[] {
    return balance.crystals.packs.map((pack, index) => ({
      key: `pack:${index}`,
      icon: 'i-gem' as const,
      name: `${formatAmount(pack.crystals)} ${plural(pack.crystals, CRYSTAL)}`,
      detail: '',
      price: pack.stars,
      blocked: canPay ? null : t('В Telegram'),
      currency: 'star' as const,
      buy: () => pay(index, pack.stars),
    }));
  }

  /** Opens Telegram's own payment sheet; the crystals come when Telegram tells the server. */
  async function pay(index: number, stars: number): Promise<string> {
    const link = await api.invoice(index, stars);
    if (!telegramPay()?.openInvoice) {
      // In the browser the bill opens in the Telegram app; the crystals come when Telegram tells the server.
      window.open(link, '_blank', 'noopener');
      for (const ms of [...AFTER_PAYMENT_MS, 30_000, 60_000]) setTimeout(() => void store.refresh(), ms);
      return t('Счёт открыт в Telegram. Кристаллы придут после оплаты.');
    }
    const status = await new Promise<InvoiceStatus>((done) => {
      const open = telegramPay()?.openInvoice;
      if (!open) return done('failed');
      open(link, done);
    });
    if (status === 'paid') {
      for (const ms of AFTER_PAYMENT_MS) setTimeout(() => void store.refresh(), ms);
      return t('Оплата прошла. Кристаллы появятся через несколько секунд.');
    }
    if (status === 'cancelled') return '';
    return t('Оплата не прошла. Stars не списаны.');
  }

  function renderList(list: HTMLElement, offers: Offer[], now: number): void {
    const keys = new Set(offers.map((o) => o.key));
    for (const [key, row] of rows) {
      if (row.root.parentElement === list && !keys.has(key)) {
        row.root.remove();
        rows.delete(key);
      }
    }
    for (const offer of offers) {
      let row = rows.get(offer.key);
      if (!row) {
        const root = el('div', 'shop-row');
        const square = el('span', 'shop-row-icon');
        square.append(icon(offer.icon));
        const text = el('span', 'shop-row-text');
        const name = el('b', 'shop-row-name');
        const detail = el('span', 'shop-row-detail hud-num');
        text.append(name, detail);
        const button = el('button', 'shop-buy');
        button.type = 'button';
        const price = el('span', 'hud-num');
        button.append(offer.currency === 'star' ? icon('i-star', 'shop-star-icon') : icon('i-gem', 'hud-gems-icon'), price);
        root.append(square, text, button);
        list.append(root);
        const made: Row = { root, name, detail, button, price, offer };
        button.addEventListener('click', () => press(made));
        rows.set(offer.key, made);
        row = made;
      }
      row.offer = offer;
      setText(row.name, offer.name);
      setText(row.detail, offer.detail);
      row.detail.hidden = offer.detail === '';
      const asking = pending?.key === offer.key && pending.until > now;
      row.button.disabled = busy || offer.blocked !== null;
      row.button.classList.toggle('shop-confirm', asking && offer.blocked === null);
      // VIP finishes a short build or research for nothing: no price, no second tap.
      const free = offer.currency === 'gem' && offer.price === 0;
      (row.button.firstElementChild as SVGElement).style.display = free && offer.blocked === null ? 'none' : '';
      setText(row.price, offer.blocked ?? (free ? t('Бесплатно') : asking ? t`Да, ${formatAmount(offer.price)}` : formatAmount(offer.price)));
    }
  }

  function press(row: Row): void {
    if (busy || row.offer.blocked) return;
    const now = api.now();
    if (row.offer.currency === 'gem' && row.offer.price > 0 && (pending?.key !== row.offer.key || pending.until <= now)) {
      pending = { key: row.offer.key, until: now + CONFIRM_MS };
      message.hidden = true;
      tick();
      return;
    }
    pending = null;
    busy = true;
    tick();
    row.offer
      .buy()
      .then((done) => {
        if (typeof done === 'string') {
          if (done) say(done);
          else message.hidden = true;
        } else say(t('Готово.'));
      })
      .catch((error: unknown) => {
        const code = error instanceof ApiError ? error.code : '';
        say(t(REFUSALS[code] ?? 'Не получилось. Попробуйте ещё раз.'));
        void store.refresh();
      })
      .finally(() => {
        busy = false;
        tick();
      });
  }

  function tick(): void {
    const response = store.view();
    const crystals = response.crystals ?? 0;
    setText(count, formatHud(crystals));
    if (sheet.hidden) return;
    const now = api.now();
    const city = advance(response.city, balance, now);
    setText(balanceLine, formatAmount(crystals));
    const inTelegram = api.inTelegram();
    const canPay = typeof telegramPay()?.openInvoice === 'function' || (!inTelegram && linkedTelegram);
    setText(
      buyNote,
      selling === null
        ? ''
        : !selling
          ? t('Купить кристаллы можно будет скоро.')
          : canPay
            ? t('Купить кристаллы за Telegram Stars:')
            : inTelegram
              ? t('Купить кристаллы можно в игре внутри Telegram.')
              : t('Кристаллы продаются за Telegram Stars. Привяжите Telegram к аккаунту (кнопка с вашим именем), и покупка откроется.'),
    );
    buyNote.hidden = selling === null;
    renderList(packList, selling ? packOffers(canPay) : [], now);
    setText(speedTitle, t('Закончить сейчас'));
    setText(shieldTitle, t('Щит'));
    const left = shieldLeftMs(city, balance, now);
    setText(shieldState, left > 0 ? t`Замок под щитом ещё ${formatDuration(left)}.` : t('Щита нет: на замок могут напасть.'));
    setText(shieldNote, t('Новый щит заменяет нынешний, и щит новичка тоже, и действует с этой минуты. Войско, отправленное в нападение, сбор или к союзнику, снимает его.'));
    const speed = orderOffers(city, now, crystals);
    renderList(speedList, speed, now);
    speedEmpty.hidden = speed.length > 0;
    setText(speedEmpty, t('Сейчас ничего не строится, не изучается и не обучается.'));
    renderList(shieldList, shieldOffers(city, now, crystals), now);
    setText(vipTitle, t('VIP-статус'));
    const level = vipLevel(city, balance);
    const toNext = vipPointsToNext(city, balance);
    setText(
      vipState,
      (level > 0 ? t`У вас VIP ${level}, очков: ${formatAmount(vipPoints(city))}.` : t('VIP-статуса пока нет.')) +
        ' ' +
        (toNext === null ? t('Это высший уровень.') : t`До VIP ${level + 1}: ${formatAmount(toNext)}.`),
    );
    renderList(vipList, vipOffers(city, crystals), now);
    setText(itemTitle, t('Перемещение замка'));
    setText(itemNote, t('Телепорт ложится в инвентарь. Замок переезжает, когда все войска дома и на него никто не идёт.'));
    renderList(itemList, itemOffers(city, crystals), now);
  }

  return {
    plate,
    sheet,
    tick,
    close() {
      sheet.hidden = true;
      pending = null;
    },
  };
}
