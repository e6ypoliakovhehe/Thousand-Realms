/**
 * The icons of the game: one SVG sprite, every icon a <symbol> on a 24×24 grid, drawn with a
 * 1.8 line and no fill, readable at 16 px (see docs/decisions.md, Р-063). An icon is used through
 * <use href="#i-…">; it takes the colour of the text, and only resources and crystals have one.
 * A new icon is drawn in the same way and added here.
 */

export const ICONS = {
  'i-food':
    '<path d="M12 21V8"/><path d="M12 7.5c-1.7-1.1-1.7-3.3 0-4.8 1.7 1.5 1.7 3.7 0 4.8z"/><path d="M12 12c-2.6 0-4.1-1.5-4.6-3.6 2.6 0 4.1 1.5 4.6 3.6zM12 12c2.6 0 4.1-1.5 4.6-3.6-2.6 0-4.1 1.5-4.6 3.6z"/><path d="M12 16.6c-2.6 0-4.1-1.5-4.6-3.6 2.6 0 4.1 1.5 4.6 3.6zM12 16.6c2.6 0 4.1-1.5 4.6-3.6-2.6 0-4.1 1.5-4.6 3.6z"/>',
  'i-wood': '<path d="M17 7H7.5a3 5 0 0 0 0 10H17"/><ellipse cx="17" cy="12" rx="3" ry="5"/><circle cx="17" cy="12" r="1.2"/><path d="M9 10h4M7 14h3"/>',
  'i-stone': '<path d="M3.5 18.5 6 10l5-4 6 1.5 3.5 5.5-1.5 5.5z"/><path d="M11 6l1.2 6 7.8 1M12.2 12 6 10M12.2 12l-1.7 6.5"/>',
  'i-gold':
    '<ellipse cx="12" cy="6.5" rx="6.5" ry="2.5"/><path d="M5.5 6.5v4.5c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5V6.5"/><path d="M5.5 11v4.5c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5V11"/>',
  'i-gem': '<path d="M7 4h10l4 5-9 11L3 9z"/><path d="M3 9h18M9.5 4 8 9l4 11 4-11-1.5-5"/>',
  'i-plus': '<path d="M12 5v14M5 12h14"/>',
  'i-power': '<path d="M13 3 5 14h6l-1 7 8-11h-6z"/>',
  'i-timer': '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M10 2.5h4"/>',
  'i-boost': '<path d="m6 7 5 5-5 5M13 7l5 5-5 5"/>',
  'i-bell': '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  'i-settings': '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  'i-chat': '<path d="M4 5h16v11H9.5L4 20z"/>',
  'i-city': '<path d="M4 21V8h3v2h2.5V8h5v2H17V8h3v13z"/><path d="M10 21v-4a2 2 0 0 1 4 0v4"/>',
  'i-map': '<path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z"/><path d="M9 4v13.5M15 6.5V20"/>',
  'i-quest': '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  'i-bag': '<path d="M4 10h16v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M4 10V8a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2"/><path d="M10.5 10v3h3v-3"/>',
  'i-mail': '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
  'i-alliance': '<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6z"/><path d="M12 8v8M8.5 11.5h7"/>',
  'i-build': '<path d="M10 7.5 14.5 3 21 9.5 16.5 14z"/><path d="M13.2 10.8 4 20"/>',
  'i-research': '<path d="M9.5 3h5M10 3v6l-5.2 9.2A1.8 1.8 0 0 0 6.4 21h11.2a1.8 1.8 0 0 0 1.6-2.8L14 9V3"/><path d="M7 15h10"/>',
  'i-troops': '<path d="M4 4l10 10M20 4 10 14M6.5 15.5l2 2M17.5 15.5l-2 2M4 20l3-3M20 20l-3-3"/>',
  'i-march': '<path d="M5 21V4"/><path d="M5 4h12l-2.5 4L17 12H5"/>',
  'i-search': '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
  'i-bookmark': '<path d="M6 3h12v18l-6-4-6 4z"/>',
  'i-pin': '<path d="M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  'i-shop': '<path d="M5 8h14l-1 12H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
  // Drawn for this client in the same style.
  /** A teleport of the castle (Р-146): an arrow going down into a ring on the ground. */
  'i-teleport': '<ellipse cx="12" cy="18" rx="8" ry="3"/><path d="M12 3v10M8.5 9.5 12 13l3.5-3.5"/>',
  /** The player's own castle on the map. */
  'i-home': '<path d="M3.5 11.5 12 4l8.5 7.5"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>',
  /** The throne in the middle of the world. */
  /** A friend to bring: a person and a plus. */
  'i-invite': '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5"/><path d="M19 8v6M16 11h6"/>',
  /** Close. */
  'i-close': '<path d="M6 6l12 12M18 6 6 18"/>',
  'i-crown': '<path d="M4 18h16"/><path d="M4.5 15 3.5 7l5 4L12 5l3.5 6 5-4-1 8z"/>',
  /** The whole map at once. */
  'i-expand': '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  /** A scout. */
  'i-eye': '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  /** A change of identity (Р-148): a mask with two eye holes. */
  'i-mask': '<path d="M3.5 6.5c2.8-1.3 5.6-2 8.5-2s5.7.7 8.5 2c.3 6.2-2.4 12-8.5 13-6.1-1-8.8-6.8-8.5-13z"/><path d="M7.2 10.5c1-1 2.6-1 3.6 0M13.2 10.5c1-1 2.6-1 3.6 0"/><path d="M9.5 15.5c1.6.9 3.4.9 5 0"/>',
  /** A shield bought in the shop: the castle cannot be attacked. */
  'i-shield': '<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6z"/><path d="m8.8 12 2.2 2.2 4.2-4.2"/>',
  /** The week the astrologers proclaimed: a moon and a star. */
  'i-astro': '<path d="M19.5 14.5A8 8 0 1 1 9.5 4.5a6.5 6.5 0 0 0 10 10z"/><path d="M17 3v4M15 5h4"/>',
  /** A reward to take: the day's chests and the reward for coming. */
  'i-trophy': '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4"/><path d="M12 13v4M8 20h8M10 17h4"/>',
  'i-gift': '<rect x="4" y="9" width="16" height="11" rx="1.5"/><path d="M3 9h18M12 9v11"/><path d="M12 9c-1.5-3.5-5.5-4-5.5-1.5S10 9 12 9zM12 9c1.5-3.5 5.5-4 5.5-1.5S14 9 12 9z"/>',
  /** Healing in the hospital. */
  'i-heal': '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/>',
  /** Telegram Stars, the money crystals are bought for. */
  'i-star': '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  /** Telegram, a way into the account: a paper plane. */
  'i-telegram': '<path d="M21 4 3 11.5l6.5 2.2L12 20.5l3.2-4.7L21 4z"/><path d="M9.5 13.7 21 4"/>',
  /** This device: the guest login lives on it. */
  'i-phone': '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  /** Install the game as an app. */
  'i-install': '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M5 17v3h14v-3"/>',
  /** Leave: log out on this device. */
  /** What a building is and what each level gives. */
  'i-info': '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.5v.5"/>',
  /** Raise a building to the next level. */
  'i-upgrade': '<path d="M12 20V5M6 11l6-6 6 6"/><path d="M6 20h12"/>',
  /** Pull a building down: a pickaxe. */
  'i-demolish': '<path d="M4 9.5C7 5.5 13 4 19 6"/><path d="M11.5 6.2 18 20"/>',
  /** Trade at the market: one thing goes, another comes. */
  'i-trade': '<path d="M4 8.5h15M15.5 5l3.5 3.5-3.5 3.5"/><path d="M20 15.5H5M8.5 12 5 15.5 8.5 19"/>',
  /** Resources sent to an ally from the market (Р-150): a cart with its load. */
  'i-cart': '<path d="M3 8h13v7H3z"/><path d="M16 11.5h5"/><circle cx="7" cy="18" r="2"/><circle cx="13" cy="18" r="2"/>',
  /** The secret shop: a key. */
  /** A research the academy's tree has not opened yet (Р-145). */
  'i-lock': '<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3M12 14.5v2.5"/>',
  'i-key': '<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5M13.5 9.5 15.5 11.5"/>',
  'i-exit': '<path d="M14 4H6v16h8"/><path d="M11 12h9M17 8.5l3.5 3.5-3.5 3.5"/>',
  // A report to the owner (Р-109): a beetle, and a picture attached to it.
  'i-bug': '<ellipse cx="12" cy="14.5" rx="5" ry="5.5"/><path d="M9.5 9.5a2.5 2.5 0 0 1 5 0M12 11v9M7 13H4M20 13h-3M7.3 17.3 5 19M16.7 17.3 19 19M8 10.5 5.5 8M16 10.5 18.5 8"/>',
  'i-image': '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m4 17.5 5-4.5 4 3.5 2.5-2 4.5 3.5"/>',
} as const;

export type IconId = keyof typeof ICONS;

const SVG = 'http://www.w3.org/2000/svg';

/** Puts the sprite into the page once. Every <use href="#i-…"> on the page draws from it. */
export function installIcons(doc: Document = document): void {
  if (doc.getElementById('icon-sprite')) return;
  const sprite = doc.createElementNS(SVG, 'svg');
  sprite.id = 'icon-sprite';
  sprite.setAttribute('aria-hidden', 'true');
  sprite.style.display = 'none';
  sprite.innerHTML = Object.entries(ICONS)
    .map(([id, body]) => `<symbol id="${id}" viewBox="0 0 24 24">${body}</symbol>`)
    .join('');
  doc.body.prepend(sprite);
}

/** An icon from the sprite: 1em square, the colour of the text unless the class gives another. */
export function icon(id: IconId, className = ''): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', className ? `icon ${className}` : 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

/** Points an icon made by `icon` at another symbol. */
export function setIcon(svg: SVGSVGElement, id: IconId): void {
  const use = svg.firstElementChild;
  if (use && use.getAttribute('href') !== `#${id}`) use.setAttribute('href', `#${id}`);
}
