import type { Balance } from '../../../shared/src/balance/types.ts';
import type { Api } from '../api.ts';
import { el } from '../dom.ts';
import { createItems } from '../items.ts';
import type { GameStore } from '../store.ts';

/**
 * The inventory tab (Р-114): the panel of items.ts on a screen of its own, where the army tab used to
 * be. The city's «Ускорить» opens it too.
 */

export interface ItemsScreenOptions {
  root: HTMLElement;
  balance: Balance;
  api: Api;
  store: GameStore;
  /** Speeding up for crystals: the shop. */
  onOpenShop: () => void;
  /** The teleport to a tile: the map opens for the player to pick it (Р-146). */
  onPickTile: () => void;
}

export interface ItemsScreen {
  show(): void;
  hide(): void;
}

export function createItemsScreen(options: ItemsScreenOptions): ItemsScreen {
  const { root, balance, api, store } = options;
  const items = createItems({ balance, api, store, onOpen: () => {}, onOpenShop: options.onOpenShop, onPickTile: options.onPickTile });
  let timer: ReturnType<typeof setInterval> | null = null;

  root.textContent = '';
  root.classList.add('screen-column');
  const scroll = el('main', 'city-scroll');
  items.sheet.classList.add('items-page');
  scroll.append(items.sheet);
  root.append(scroll);
  store.subscribe(() => items.tick());

  return {
    show() {
      root.hidden = false;
      items.open();
      if (!timer) timer = setInterval(() => items.tick(), 500);
    },
    hide() {
      root.hidden = true;
      items.close();
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
