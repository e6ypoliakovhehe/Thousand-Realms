import type { BuildingId } from '../../../shared/src/balance/types.ts';
import { FIXED_BUILDINGS, FIXED_SPOTS, SCENE_WIDTH, WALL, sceneHeight, spotId, spotOf } from '../cityLayout.ts';
import type { SpotKey } from '../cityLayout.ts';
import { el, setText } from '../dom.ts';
import { drawBuilding, drawEmptyPlot, drawGround, drawLockedPlot, drawLockedSite, drawOpenGate, drawSite } from '../render/citySprites.ts';

/**
 * The castle seen from inside: one picture with every place on it. The ground and the
 * buildings are drawn on a canvas; over each place lies a plain button, so a tap, a screen
 * reader and a test all find a place the same way. What stands where is decided by the
 * city screen and handed over as a list of places; this file only shows it.
 */

/** What is drawn on a place. */
export type SpotArt =
  | { kind: 'building'; id: BuildingId }
  /** Reserved for a building the player can build already; `id` is the building the builders raise, or the one the place is for. */
  | { kind: 'site'; id: BuildingId }
  /** Reserved for a building the castle has not opened yet. */
  | { kind: 'lockedSite'; id: BuildingId }
  | { kind: 'emptyPlot' }
  | { kind: 'lockedPlot' };

export interface SceneSpot {
  key: SpotKey;
  art: SpotArt;
  /** The small label in the corner: a level, "+" on a place to build on, the castle level that opens it. */
  badge: string;
  badgeKind: 'level' | 'build' | 'locked';
  /** The next level can be started right now. */
  ready: boolean;
  /** Share of the running order that is done (0…1) when the builders work here, else null. */
  progress: number | null;
  /** The current quest asks for this place. */
  quest: boolean;
  /** The place in words. */
  title: string;
}

export interface CityScene {
  element: HTMLElement;
  /** Shows the places as they are now. `selected` is the id of the place whose card is open. */
  update(spots: readonly SceneSpot[], wallLevel: number, selected: string): void;
}

interface SpotRefs {
  button: HTMLButtonElement;
  badge: HTMLElement;
  bar: HTMLElement;
}

export function createCityScene(options: { plots: number; onSelect: (key: SpotKey) => void }): CityScene {
  const height = sceneHeight(options.plots);
  const element = el('section', 'scene');
  element.style.aspectRatio = `${SCENE_WIDTH} / ${height}`;
  const canvas = el('canvas', 'scene-canvas');
  element.append(canvas);

  const keys: SpotKey[] = [
    ...FIXED_BUILDINGS.map((building) => ({ kind: 'building' as const, building })),
    ...Array.from({ length: options.plots }, (_, plot) => ({ kind: 'plot' as const, plot })),
  ];
  const refs = new Map<string, SpotRefs>();
  for (const key of keys) {
    const spot = spotOf(key);
    const button = el('button', 'spot');
    button.type = 'button';
    button.style.left = `${spot.x - spot.size / 2}%`;
    button.style.top = `${((spot.y - spot.size / 2) / height) * 100}%`;
    button.style.width = `${spot.size}%`;
    button.style.height = `${(spot.size / height) * 100}%`;
    if (key.kind === 'building') button.dataset.building = key.building;
    else button.dataset.plot = String(key.plot);
    const badge = el('span', 'spot-badge');
    const track = el('span', 'spot-track');
    const bar = el('span', 'spot-bar');
    track.append(bar);
    button.append(badge, track);
    button.addEventListener('click', () => options.onSelect(key));
    element.append(button);
    refs.set(spotId(key), { button, badge, bar });
  }

  /** What the canvas shows now; a different string means it must be drawn again. */
  let drawn = '';
  let last: { spots: readonly SceneSpot[]; wallLevel: number } | null = null;

  function draw(spots: readonly SceneSpot[], wallLevel: number): void {
    const width = element.clientWidth;
    // A hidden screen has no size: the picture is drawn when it is shown.
    if (width <= 0) return;
    const ratio = Math.min(3, globalThis.devicePixelRatio || 1);
    const pixels = Math.round(width * ratio);
    const signature = `${pixels}|${wallLevel > 0}|${spots.map((spot) => `${spotId(spot.key)}=${spot.art.kind}${'id' in spot.art ? spot.art.id : ''}`).join(',')}`;
    if (signature === drawn) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawn = signature;
    const unit = pixels / SCENE_WIDTH;
    canvas.width = pixels;
    canvas.height = Math.round(height * unit);
    const gate = FIXED_SPOTS.wall;
    // The road leaves the gate and ends where the yard begins.
    const yardTop = Math.min(...spots.filter((spot) => spot.key.kind === 'plot').map((spot) => spotOf(spot.key).y - spotOf(spot.key).size / 2), height);
    drawGround(ctx, { width: SCENE_WIDTH, height, unit, wall: WALL, gateX: gate.x, gateWidth: gate.size, roadBottom: yardTop - 1, wallLevel });
    for (const spot of spots) {
      const place = spotOf(spot.key);
      const x = (place.x - place.size / 2) * unit;
      const y = (place.y - place.size / 2) * unit;
      const s = place.size * unit;
      const isGate = spot.key.kind === 'building' && spot.key.building === 'wall';
      if (spot.art.kind === 'building') drawBuilding(ctx, spot.art.id, x, y, s);
      else if (isGate) drawOpenGate(ctx, x, y, s);
      else if (spot.art.kind === 'site') drawSite(ctx, spot.art.id, x, y, s);
      else if (spot.art.kind === 'lockedSite') drawLockedSite(ctx, spot.art.id, x, y, s);
      else if (spot.art.kind === 'emptyPlot') drawEmptyPlot(ctx, x, y, s);
      else drawLockedPlot(ctx, x, y, s);
    }
  }

  // The picture follows the width of the screen: a turned phone, a resized window.
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      if (last) draw(last.spots, last.wallLevel);
    }).observe(element);
  }

  return {
    element,
    update(spots, wallLevel, selected) {
      last = { spots, wallLevel };
      draw(spots, wallLevel);
      for (const spot of spots) {
        const ref = refs.get(spotId(spot.key));
        if (!ref) continue;
        const id = spotId(spot.key);
        setText(ref.badge, spot.badge);
        ref.badge.className = `spot-badge spot-badge-${spot.badgeKind}`;
        ref.button.classList.toggle('spot-selected', id === selected);
        ref.button.classList.toggle('spot-ready', spot.ready);
        ref.button.classList.toggle('spot-busy', spot.progress !== null);
        ref.button.classList.toggle('spot-quest', spot.quest);
        if (ref.button.title !== spot.title) {
          ref.button.title = spot.title;
          ref.button.setAttribute('aria-label', spot.title);
        }
        const width = spot.progress === null ? '0%' : `${(Math.min(1, Math.max(0, spot.progress)) * 100).toFixed(1)}%`;
        if (ref.bar.style.width !== width) ref.bar.style.width = width;
      }
    },
  };
}
