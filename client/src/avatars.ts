import { STOCK_AVATARS, uploadKey } from '../../shared/src/avatars.ts';
import type { StockAvatar } from '../../shared/src/avatars.ts';

/**
 * Avatars of players (Р-144) on the page. A stock avatar is an emblem drawn like the icons of the
 * game (24 grid, white line, no fill) on a dark tile of its own tint; an uploaded one is the
 * picture at `/avatars/<key>`; a player who never chose shows the first letter of his name.
 * Every place that shows a player (the top of the screen, chats, the alliance, the map, the
 * rankings) draws him with `paintAvatar`.
 */

/** The emblems: the same pen as the icons (Р-063), a little more detail, since the tile is larger. */
export const AVATAR_ART: Record<StockAvatar, string> = {
  helm: '<path d="M5.5 20.5V11a6.5 6.5 0 0 1 13 0v9.5z"/><path d="M7.5 13h9"/><path d="M12 13v7.5"/><path d="M9 16.5v1.5M15 16.5v1.5"/><path d="M12 4.5V2.5"/>',
  crown: '<path d="M5 19.5h14"/><path d="M5.5 16.5 4 7.5l4.5 3.5L12 5l3.5 6L20 7.5l-1.5 9z"/><circle cx="12" cy="13.5" r="1.2"/>',
  shield: '<path d="M12 3 5 5.5v6c0 4.5 3 8 7 9.5 4-1.5 7-5 7-9.5v-6z"/><path d="m8 13.5 4-3.5 4 3.5"/><path d="m8 17 4-3.5 4 3.5"/>',
  swords: '<path d="M4.5 3.5 15 14M19.5 3.5 9 14"/><path d="m13 16 3.5-3.5M11 16l-3.5-3.5"/><path d="m15.8 16.3 3.7 3.7M8.2 16.3 4.5 20"/>',
  tower: '<path d="M7 21V9.5h10V21z"/><path d="M6 9.5v-5h2.5v2h2v-2h3v2h2v-2H18v5"/><path d="M10.5 21v-3a1.5 1.5 0 0 1 3 0v3"/><path d="M12 12v2.5"/>',
  bow: '<path d="M8 3c6.5 3 6.5 15 0 18"/><path d="M8 3v18"/><path d="M4 12h16"/><path d="m17.5 9.5 2.5 2.5-2.5 2.5"/><path d="m4 12-1.5-1.5M4 12l-1.5 1.5"/>',
  wizard: '<path d="M3.5 19.5h17"/><path d="M6.5 19.5 11.5 3.5l3 6.5-1.5 1.5 4.5 8"/><path d="M8.3 15.5h8"/><circle cx="12" cy="11.5" r="1"/>',
  horse: '<path d="M6.5 20.5h12"/><path d="M8.5 20.5c0-4 3.5-5.5 3.5-8.5l-4 1.5-1.5-2L11 6l1-3 1.8 2.3C17.5 6.5 18.5 11 17.5 20.5"/><circle cx="12.6" cy="8.6" r=".7"/>',
  axe: '<path d="M12 3.5v17.5"/><path d="M12 6C9 4.3 5.8 5.3 4.5 8.5 5.8 11.5 9 12.3 12 10.8"/><path d="M12 6c3-1.7 6.2-.7 7.5 2.5-1.3 3-4.5 3.8-7.5 2.3"/>',
  hammer: '<path d="M12 9.5V21"/><rect x="5.5" y="4.5" width="13" height="5" rx="1"/><path d="M10 13h4M10.5 21h3"/>',
  moon: '<path d="M15 3.5a8.5 8.5 0 1 0 5.5 14A7 7 0 0 1 15 3.5z"/><path d="M6.5 4.5v3.5M4.8 6.3h3.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  tree: '<path d="M8 15.5a4 4 0 0 1-.6-7.9 5 5 0 0 1 9.2 0 4 4 0 0 1-.6 7.9z"/><path d="M12 21v-8"/><path d="m12 15.5-2-2M12 14.5l2-2"/><path d="M9 21h6"/>',
  torch: '<path d="M10.5 11.5h3l-1 9.5h-1z"/><path d="M9 9h6l-1.5 2.5h-3z"/><path d="M12 2.5c2.2 2 2.8 3.8 1.7 6.5h-3.4C9.2 6.3 9.8 4.5 12 2.5z"/>',
  key: '<circle cx="8" cy="8" r="4.5"/><circle cx="8" cy="8" r="1.3"/><path d="m11.2 11.2 9 9M16.5 16.5l2.2-2.2M19 19l2.2-2.2"/>',
  goblet: '<path d="M6.5 3.5h11V7a5.5 5.5 0 0 1-11 0z"/><path d="M12 12.5v5"/><path d="M7.5 21h9l-1.5-3.5h-6z"/><path d="M6.5 6.5h11"/>',
};

/** Muted tints of the tiles, from dark steel to dark wine: the emblem stays white on all of them. */
const TINTS: readonly (readonly [string, string])[] = [
  ['#46546a', '#232a34'],
  ['#6a3c48', '#2c1d23'],
  ['#3c5c48', '#1c2a22'],
  ['#3a5676', '#1b2636'],
  ['#584672', '#251e30'],
  ['#6e4e3a', '#2c2018'],
  ['#3a6264', '#1a2a2b'],
  ['#5c5a38', '#26261a'],
];

const tintOf = (id: StockAvatar): readonly [string, string] => TINTS[STOCK_AVATARS.indexOf(id) % TINTS.length]!;

const SVG_NS = 'http://www.w3.org/2000/svg';

function emblem(id: StockAvatar): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('ava-art');
  // The art is the game's own, never anything a player sent.
  svg.innerHTML = AVATAR_ART[id];
  return svg;
}

const firstLetter = (name: string): string => (Array.from(name.trim())[0] ?? '?').toUpperCase();

/**
 * Draws the avatar into `box` (any element with the class `ava`): the stock emblem, the uploaded
 * picture or the letter. Called every tick by the top of the screen: nothing is redrawn while
 * nothing changed.
 */
export function paintAvatar(box: HTMLElement, avatar: string | undefined, name: string): void {
  const key = uploadKey(avatar);
  const stock = !key && avatar && (STOCK_AVATARS as readonly string[]).includes(avatar) ? (avatar as StockAvatar) : null;
  const signature = key ? `u:${key}` : stock ? `s:${stock}` : `l:${firstLetter(name)}`;
  if (box.dataset.ava === signature) return;
  box.dataset.ava = signature;
  box.classList.add('ava');
  box.classList.toggle('ava-pic', key !== null);
  box.style.removeProperty('--ava-a');
  box.style.removeProperty('--ava-b');
  box.querySelector(':scope > .ava-in')?.remove();
  const inner = document.createElement('span');
  inner.className = 'ava-in';
  if (key) {
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    img.src = `/avatars/${key}`;
    // A picture the owner took down: the letter instead of a broken image.
    img.addEventListener('error', () => {
      box.dataset.ava = '';
      paintAvatar(box, undefined, name);
    });
    inner.append(img);
  } else if (stock) {
    const [a, b] = tintOf(stock);
    box.style.setProperty('--ava-a', a);
    box.style.setProperty('--ava-b', b);
    inner.append(emblem(stock));
  } else {
    inner.textContent = firstLetter(name);
  }
  box.prepend(inner);
}

/** A new avatar element, `className` giving its size (`ava-s`, `ava-m`, `ava-l`). */
export function avatarEl(avatar: string | undefined, name: string, className = 'ava-s'): HTMLElement {
  const box = document.createElement('span');
  box.className = `ava ${className}`;
  paintAvatar(box, avatar, name);
  return box;
}

/** The avatar is a picture the player uploaded: others may report it. */
export const isUploaded = (avatar: string | undefined): boolean => uploadKey(avatar) !== null;
