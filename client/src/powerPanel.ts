import type { Balance, TroopBag, VipLevelDef } from '../../shared/src/balance/types.ts';
import type { CityState } from '../../shared/src/city.ts';
import { formatAmount, formatHud, plural } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import { cityPower } from '../../shared/src/power.ts';
import { vipLevel, vipPoints } from '../../shared/src/vip.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';

/**
 * The top of the player's sheet: power, part by part, and VIP status with its levels.
 * Everything here is counted from the city the server sent, by the same rules the server uses.
 */

export interface PowerPanel {
  element: HTMLElement;
  render(city: CityState, away: readonly (TroopBag | undefined)[]): void;
}

const POINTS = ['очко', 'очка', 'очков'] as const;

/** "1 500 очков", exactly. */
function pointsText(n: number): string {
  return `${formatAmount(n)} ${plural(n, POINTS)}`;
}

/** What a VIP level gives, in one line. */
export function vipPerks(row: VipLevelDef): string {
  const parts: string[] = [];
  if (row.productionPct > 0) parts.push(t`добыча +${row.productionPct} %`);
  if (row.buildSpeedPct > 0) parts.push(t`стройка +${row.buildSpeedPct} %`);
  if (row.marchSpeedPct > 0) parts.push(t`марш +${row.marchSpeedPct} %`);
  if (row.caravanCapacityPct > 0) parts.push(t`груз обозов +${row.caravanCapacityPct} %`);
  if (row.freeSpeedupMin > 0) parts.push(t`стройка и наука за ${row.freeSpeedupMin} мин до конца — бесплатно`);
  if (row.extraBuildQueues > 0) parts.push(t`очередей стройки: ${row.extraBuildQueues + 1}`);
  if (row.extraResearchQueues > 0) parts.push(t`очередей науки: ${row.extraResearchQueues + 1}`);
  if (row.extraMarches > 0) parts.push(t`походов: +${row.extraMarches}`);
  return parts.join(', ');
}

/** `onBuy` opens the shop, where VIP points are sold for crystals. */
export function createPowerPanel(balance: Balance, onBuy: () => void): PowerPanel {
  const element = el('div', 'power');

  const powerTitle = el('h3', 'shop-title', t('Могущество'));
  const total = el('div', 'power-total hud-num');
  const totalValue = el('span');
  total.append(icon('i-power'), totalValue);
  const parts = el('dl', 'power-parts');
  const partValues = new Map<string, HTMLElement>();
  for (const [key, label] of [
    ['buildings', t('Постройки')],
    ['research', t('Наука')],
    ['troops', t('Войско')],
    ['heroes', t('Герои')],
    ['vip', 'VIP'],
  ] as const) {
    const value = el('dd', 'hud-num');
    parts.append(el('dt', '', label), value);
    partValues.set(key, value);
  }

  const vipTitle = el('h3', 'shop-title', t('VIP-статус'));
  const vipHead = el('div', 'power-vip');
  const vipBadge = el('b', 'vip-badge');
  const vipProgress = el('span', 'power-vip-text');
  vipHead.append(vipBadge, vipProgress);
  const bar = el('div', 'tasks-bar');
  const barFill = el('div', 'tasks-bar-fill');
  bar.append(barFill);
  const vipNow = el('p', 'hud-sheet-text');
  const howTo = el('p', 'hud-sheet-text power-note', t('Очки VIP покупаются за кристаллы и не сгорают.'));
  const buyButton = el('button', 'hud-sheet-button', t('Купить очки VIP'));
  buyButton.type = 'button';
  buyButton.addEventListener('click', onBuy);
  const levelsButton = el('button', 'hud-sheet-button', t('Все уровни VIP'));
  levelsButton.type = 'button';
  const levels = el('ol', 'rank-list power-levels');
  levels.hidden = true;
  levelsButton.addEventListener('click', () => {
    levels.hidden = !levels.hidden;
  });
  const levelRows = balance.vip.levels.map((row, i) => {
    const item = el('li', 'rank-row');
    const text = el('span', 'rank-text');
    text.append(el('span', 'rank-name', pointsText(row.points)), el('span', 'rank-detail', vipPerks(row)));
    item.append(el('b', 'vip-badge', `VIP ${i + 1}`), text);
    levels.append(item);
    return item;
  });

  const buttons = el('div', 'hud-sheet-row');
  buttons.append(buyButton, levelsButton);
  element.append(powerTitle, total, parts, vipTitle, vipHead, bar, vipNow, howTo, buttons, levels);

  return {
    element,
    render(city, away) {
      const power = cityPower(balance, city, away);
      setText(totalValue, formatAmount(power.total));
      for (const [key, node] of partValues) setText(node, formatHud(power[key as keyof typeof power]));

      const level = vipLevel(city, balance);
      const points = vipPoints(city);
      const next = balance.vip.levels[level];
      const from = level > 0 ? balance.vip.levels[level - 1]!.points : 0;
      setText(vipBadge, `VIP ${level}`);
      vipBadge.classList.toggle('vip-none', level === 0);
      setText(
        vipProgress,
        next ? t`${formatAmount(points)} из ${pointsText(next.points)} до VIP ${level + 1}` : t`${pointsText(points)} · высший уровень`,
      );
      barFill.style.width = `${next ? Math.min(100, ((points - from) / (next.points - from)) * 100) : 100}%`;
      setText(vipNow, level > 0 ? t`Сейчас: ${vipPerks(balance.vip.levels[level - 1]!)}.` : t`VIP-статуса пока нет. VIP 1 — с ${pointsText(balance.vip.levels[0]!.points)}.`);
      levelRows.forEach((row, i) => row.classList.toggle('rank-own', i + 1 === level));
    },
  };
}
