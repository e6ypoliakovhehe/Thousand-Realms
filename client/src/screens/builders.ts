import type { Balance } from '../../../shared/src/balance/types.ts';
import { builderHutBonus, buildSpeedBonus } from '../../../shared/src/bonus.ts';
import { BUILD_SLOTS, FOREVER, extraQueueUntil } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { formatDuration, formatShare } from '../../../shared/src/format.ts';
import { t } from '../../../shared/src/i18n.ts';
import { itemCount } from '../../../shared/src/items.ts';
import { vipLevel } from '../../../shared/src/vip.ts';
import { el, setText } from '../dom.ts';
import { icon } from '../icons.ts';

/**
 * The builder's hut's sheet (Р-138): the build queues, who works in each and how long it stays open,
 * and the ways to more queues. The hut opens no queue itself: the second one is VIP's, the extra
 * ones are items' (Р-119, Р-121); the hut only speeds up the builders a little.
 */

export interface BuildersPanel {
  element: HTMLElement;
  /** Queues and timers for the city at this moment. */
  update(view: CityState, now: number): void;
}

export function createBuildersPanel(options: { balance: Balance; onOpenShop: () => void; onOpenItems: () => void }): BuildersPanel {
  const { balance } = options;
  const element = el('div', 'builders');
  const speed = el('p', 'up-effect up-now');

  const queues = BUILD_SLOTS.map(() => {
    const row = el('div', 'shop-row');
    const square = el('span', 'shop-row-icon');
    square.append(icon('i-build'));
    const text = el('span', 'shop-row-text');
    const name = el('span', 'shop-row-name');
    const detail = el('span', 'shop-row-detail hud-num');
    text.append(name, detail);
    row.append(square, text);
    return { row, name, detail };
  });

  /** The first VIP level that keeps a second build queue open for good. */
  const vipQueueLevel = balance.vip.levels.findIndex((row) => (row.extraBuildQueues ?? 0) > 0) + 1;

  function way(iconId: 'i-crown' | 'i-bag', label: string, run: () => void): { row: HTMLElement; name: HTMLElement; detail: HTMLElement } {
    const row = el('div', 'shop-row items-boost');
    const square = el('span', 'shop-row-icon');
    square.append(icon(iconId));
    const text = el('span', 'shop-row-text');
    const name = el('span', 'shop-row-name');
    const detail = el('span', 'shop-row-detail');
    text.append(name, detail);
    const go = el('button', 'shop-buy', label);
    go.type = 'button';
    go.addEventListener('click', run);
    row.append(square, text, go);
    return { row, name, detail };
  }
  const vip = way('i-crown', t('VIP'), options.onOpenShop);
  const items = way('i-bag', t('Предметы'), options.onOpenItems);

  element.append(
    speed,
    el('h3', 'up-part', t('Очереди стройки')),
    ...queues.map((q) => q.row),
    el('h3', 'up-part', t('Как открыть ещё очередь')),
    ...(vipQueueLevel > 0 ? [vip.row] : []),
    items.row,
  );

  function update(view: CityState, now: number): void {
    setText(speed, t`Стройка быстрее на ${formatShare(buildSpeedBonus(view, balance))}, из них хижина — ${formatShare(builderHutBonus(view, balance))}`);
    queues.forEach((q, i) => {
      const order = view[BUILD_SLOTS[i]!];
      const until = i === 0 ? FOREVER : extraQueueUntil(view, balance, 'build', i - 1, now);
      setText(q.name, t`Очередь ${i + 1}`);
      q.row.classList.toggle('builders-closed', !order && until === null);
      if (order) {
        const what = balance.buildings[order.building].name;
        setText(q.detail, t`${what} → ур. ${order.toLevel} · осталось ${formatDuration(Math.max(0, order.finishAt - now))}`);
      } else if (until === null) {
        setText(q.detail, t('Закрыта'));
      } else if (until === FOREVER) {
        setText(q.detail, i === 0 ? t('Свободна') : t('Свободна · VIP, навсегда'));
      } else {
        setText(q.detail, t`Свободна · открыта ещё ${formatDuration(until - now)}`);
      }
    });
    const level = vipLevel(view, balance);
    setText(vip.name, t`VIP ${vipQueueLevel}`);
    setText(vip.detail, level >= vipQueueLevel ? t('Вторая очередь уже открыта навсегда') : t('Вторая очередь навсегда'));
    const owned = itemCount(view, 'queue_build_24h') + itemCount(view, 'queue_build_7d');
    setText(items.name, t('Доп. очередь стройки'));
    setText(items.detail, t`Ещё одна очередь на сутки или неделю, всего до ${BUILD_SLOTS.length}. В сумке: ${owned}`);
  }

  return { element, update };
}
