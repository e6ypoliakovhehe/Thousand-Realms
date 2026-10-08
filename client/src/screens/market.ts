import { RESOURCE_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ResourceId } from '../../../shared/src/balance/types.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { DAY_MS } from '../../../shared/src/daily.ts';
import { formatAmount, formatDuration, formatShare } from '../../../shared/src/format.ts';
import { t } from '../../../shared/src/i18n.ts';
import { leftToday, marketTerms, quote } from '../../../shared/src/market.ts';
import { el, setText } from '../dom.ts';
import { icon } from '../icons.ts';
import type { IconId } from '../icons.ts';

/**
 * The market's sheet (Р-136): what to give, what to get, how much; what comes back, the fee and
 * what is left of the day's limit. The numbers are the rules' own (shared/src/market.ts); the trade
 * itself is the server's, and its answer is what the player gets.
 */

export interface MarketPanel {
  element: HTMLElement;
  /** Numbers and buttons for the city at this moment. */
  update(view: CityState, now: number, busy: boolean): void;
}

const RESOURCE_ICONS: Record<ResourceId, IconId> = { food: 'i-food', wood: 'i-wood', stone: 'i-stone', gold: 'i-gold' };

/** Shares of what can be given that the quick buttons put into the field. */
const SHARES = [
  { label: '¼', share: 0.25 },
  { label: '½', share: 0.5 },
] as const;

export function createMarketPanel(options: { balance: Balance; onTrade: (give: ResourceId, get: ResourceId, amount: number) => Promise<number | null> }): MarketPanel {
  const { balance } = options;
  let give: ResourceId = 'food';
  let get: ResourceId = 'stone';
  let amount = 0;
  /** Most the player can give now: his stock and the rest of the day's limit. */
  let most = 0;

  const element = el('div', 'market');
  const terms = el('p', 'up-role');
  const left = el('p', 'up-effect up-now');

  function picker(side: 'give' | 'get'): { box: HTMLElement; buttons: Map<ResourceId, { button: HTMLButtonElement; have: HTMLElement }> } {
    const box = el('div', 'market-pick');
    const buttons = new Map<ResourceId, { button: HTMLButtonElement; have: HTMLElement }>();
    for (const res of RESOURCE_IDS) {
      const button = el('button', `market-res res-${res}`);
      button.type = 'button';
      button.setAttribute('aria-label', balance.resources[res].name);
      const have = el('span', 'hud-num');
      button.append(icon(RESOURCE_ICONS[res]), have);
      button.addEventListener('click', () => {
        done = '';
        if (side === 'give') {
          if (res === get) get = give;
          give = res;
        } else {
          if (res === give) give = get;
          get = res;
        }
        render();
      });
      buttons.set(res, { button, have });
      box.append(button);
    }
    return { box, buttons };
  }

  const givePick = picker('give');
  const getPick = picker('get');

  const field = el('div', 'market-amount');
  const input = el('input', 'market-input hud-num');
  input.type = 'number';
  input.inputMode = 'numeric';
  input.min = '0';
  input.step = '1';
  input.placeholder = '0';
  input.setAttribute('aria-label', t('Сколько отдать'));
  input.addEventListener('input', () => {
    const value = Math.floor(Number(input.value));
    amount = Number.isFinite(value) && value > 0 ? value : 0;
    // More than can be given is written back as the most there is: the field never promises what the market will not take.
    const over = amount > most;
    done = '';
    render(over);
  });
  field.append(input);
  const quick: { button: HTMLButtonElement; share: number }[] = [];
  for (const { label, share } of [...SHARES, { label: t('Всё'), share: 1 }]) {
    const button = el('button', 'market-quick', label);
    button.type = 'button';
    button.addEventListener('click', () => {
      amount = Math.floor(most * share);
      render();
    });
    quick.push({ button, share });
    field.append(button);
  }

  const result = el('div', 'up-action');
  const gets = el('div', 'up-cost market-gets');
  const getsIcon = el('span', 'market-gets-icon');
  const getsAmount = el('b', 'hud-num');
  gets.append(getsIcon, getsAmount);
  const go = el('button', 'up-go', t('Обменять'));
  go.type = 'button';
  go.addEventListener('click', () => {
    if (amount <= 0) return;
    const to = get;
    void options.onTrade(give, to, amount).then((got) => {
      if (got === null) return;
      amount = 0;
      done = t`Получено: ${balance.resources[to].name.toLowerCase()} ${formatAmount(got)}`;
      render();
    });
  });
  result.append(gets, go);
  const note = el('p', 'up-effect');
  const rate = el('p', 'up-effect hud-num');

  element.append(terms, el('h3', 'up-part', t('Отдать')), givePick.box, field, el('h3', 'up-part', t('Получить')), getPick.box, rate, result, left, note);

  /** What the last trade brought, until the player starts another. */
  let done = '';
  let lastView: CityState | null = null;
  let lastNow = 0;
  let lastBusy = false;

  /** Draws the state; `fillField` puts the amount back into the field (not while the player types in it). */
  function render(fillField = true): void {
    const view = lastView;
    if (!view) return;
    const market = marketTerms(view, balance);
    const fee = market?.feePct ?? 0;
    const rest = leftToday(view, balance, lastNow);
    most = Math.max(0, Math.min(Math.floor(view.resources[give]), rest));
    amount = Math.min(amount, Math.max(most, 0));
    if (fillField) input.value = amount > 0 ? String(amount) : '';
    setText(terms, t`Рынок меняет один ресурс на другой и берёт за обмен ${formatShare(fee / 100)}. Золото и камень дороже провианта и дерева.`);
    setText(rate, t`Курс: 100 → ${formatAmount(quote(balance, fee, give, get, 100))}`);
    setText(left, t`Сегодня можно отдать ещё ${formatAmount(rest)} из ${formatAmount(market?.dailyLimit ?? 0)}`);
    for (const [res, refs] of givePick.buttons) {
      refs.button.classList.toggle('active', res === give);
      setText(refs.have, formatAmount(Math.floor(view.resources[res])));
    }
    for (const [res, refs] of getPick.buttons) {
      refs.button.classList.toggle('active', res === get);
      setText(refs.have, formatAmount(Math.floor(view.resources[res])));
    }
    for (const q of quick) q.button.disabled = lastBusy || most <= 0;
    const got = amount > 0 ? quote(balance, fee, give, get, amount) : 0;
    if (getsIcon.dataset.res !== get) {
      getsIcon.dataset.res = get;
      getsIcon.className = `market-gets-icon res-${get}`;
      getsIcon.textContent = '';
      getsIcon.append(icon(RESOURCE_ICONS[get]));
    }
    setText(getsAmount, `+${formatAmount(got)}`);
    go.disabled = lastBusy || amount <= 0 || got < 1;
    let warning = '';
    if (rest <= 0) {
      const nextDay = (Math.floor(lastNow / DAY_MS) + 1) * DAY_MS;
      warning = t`Лимит на сегодня исчерпан. Новый — через ${formatDuration(nextDay - lastNow)}`;
    } else if (amount > 0 && got < 1) {
      warning = t('Слишком мало для обмена');
    }
    setText(note, [done, warning].filter(Boolean).join('. '));
  }

  return {
    element,
    update(view, now, busy) {
      lastView = view;
      lastNow = now;
      lastBusy = busy;
      render(document.activeElement !== input);
    },
  };
}
