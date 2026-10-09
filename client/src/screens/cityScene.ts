import type { BuildingId } from '../../../shared/src/balance/types.ts';
import { ZOOM_IN, cityToScreen, clampCity, fitCamera, fitZoom, focusTarget, panCity, screenToCity, zoomCity } from '../cityCamera.ts';
import type { CityCamera } from '../cityCamera.ts';
import { CITY_WIDTH, FILLER_SPOTS, FIXED_BUILDINGS, boundsOf, cityCenter, drawOrder, fillerCount, fillerHeight, pickSpot, project, scenePicture, spotId, spotOf, spotPolygon, standingOf } from '../cityLayout.ts';
import type { Spot, SpotKey, Standing } from '../cityLayout.ts';
import { el, setText } from '../dom.ts';
import { icon, setIcon } from '../icons.ts';
import type { IconId } from '../icons.ts';
import { attachInput } from '../input.ts';
import { cartsAt, lifeCounts, smokeAt, walkersAt } from '../render/cityLife.ts';
import { lookFor, tierOf } from '../render/cityLook.ts';
import { chimneysOf, drawBuilding, drawEmptyPlot, drawFiller, drawGround, drawLife, drawLockedPlot, drawLockedSite, drawOpenGate, drawRing, drawSite, drawSurroundings, wallPieces } from '../render/citySprites.ts';
import type { Biome } from '../render/citySprites.ts';

/**
 * The castle seen from inside, from edge to edge of the screen, in isometry as in League of
 * Kingdoms (Р-129): one finger moves the picture, two fingers or the wheel zoom it. The ground
 * and the buildings are drawn on a canvas in the order `drawOrder` gives, so nothing in front is
 * hidden by what stands behind it; over each place lies a plain button the size of its
 * silhouette, so a screen reader and a test find a place the same way, and a tap is matched to
 * the silhouette under it.
 *
 * A tapped place gets its menu: its name over it and round buttons under it (what they do is
 * decided by the city screen). What stands where is decided by the city screen too and handed
 * over as a list of places; this file only shows it.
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
  /** The level of what stands here, 0 when nothing does: the look of the building grows with it (Р-130). */
  level: number;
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

/** A round button of the menu under the tapped place. */
export interface SceneAction {
  id: string;
  icon: IconId;
  label: string;
  /** `main`: the step the place waits for (build, upgrade); `free`: something to take; `danger`: cannot be undone. */
  tone?: 'main' | 'free' | 'danger';
  disabled?: boolean;
  run: () => void;
}

export interface SceneMenu {
  title: string;
  /** A second line under the name: a timer, what the place waits for. */
  note: string;
  actions: SceneAction[];
}

export interface CityScene {
  element: HTMLElement;
  /** Shows the places as they are now; the castle level sets the tier of the whole city, the biome the land around. `selected` is the id of the tapped place, '' for none. */
  update(spots: readonly SceneSpot[], wallLevel: number, castleLevel: number, biome: Biome, selected: string): void;
  /** The menu of the tapped place, or null to close it. */
  setMenu(menu: SceneMenu | null): void;
  /** Moves the picture so the place is well in view. */
  focus(key: SpotKey): void;
  /** The screen became visible: measure it, draw, and keep the city alive. */
  shown(): void;
  /** The screen was hidden: the city stops moving. */
  hidden(): void;
}

interface SpotRefs {
  key: SpotKey;
  button: HTMLButtonElement;
  badge: HTMLElement;
  bar: HTMLElement;
}

/** How long the picture glides to a tapped place. */
const GLIDE_MS = 260;
/** How often the living city redraws while the screen is visible. */
const LIFE_MS = 80;
/** How much of the inner city's width the screen shows at first: closer than the whole, as in Rise of Kingdoms (Р-131). */
const FIRST_LOOK = 0.86;
const SELECT_COLOR = 'rgba(243, 245, 242, 0.95)';
const QUEST_COLOR = '#7BD389';

export function createCityScene(options: { plots: number; onSelect: (key: SpotKey | null) => void }): CityScene {
  const picture = scenePicture(options.plots);
  const element = el('section', 'scene');
  // Gestures belong to the stage; the menu lies beside it, so its buttons take ordinary clicks.
  const stage = el('div', 'scene-stage');
  const canvas = el('canvas', 'scene-canvas');
  // The HUD covers the top of the screen; this invisible block tells how much.
  const inset = el('div', 'scene-inset');
  stage.append(canvas, inset);
  const menuBox = el('div', 'scene-menu');
  menuBox.hidden = true;
  const menuHead = el('div', 'scene-menu-head');
  const menuTitle = el('b', 'scene-menu-title');
  const menuNote = el('span', 'scene-menu-note');
  menuHead.append(menuTitle, menuNote);
  const menuRing = el('div', 'scene-menu-ring');
  menuBox.append(menuHead, menuRing);
  element.append(stage, menuBox);

  const keys: SpotKey[] = [
    ...FIXED_BUILDINGS.map((building) => ({ kind: 'building' as const, building })),
    ...Array.from({ length: options.plots }, (_, plot) => ({ kind: 'plot' as const, plot })),
  ];
  const places = keys.map((key) => ({ key, spot: spotOf(key) }));
  const refs = new Map<string, SpotRefs>();
  for (const key of keys) {
    const button = el('button', 'spot');
    button.type = 'button';
    if (key.kind === 'building') button.dataset.building = key.building;
    else button.dataset.plot = String(key.plot);
    const badge = el('span', 'spot-badge');
    const track = el('span', 'spot-track');
    const bar = el('span', 'spot-bar');
    track.append(bar);
    button.append(badge, track);
    // A tap is matched to the place by the stage; a click comes here from the keyboard only.
    button.addEventListener('click', () => options.onSelect(key));
    stage.append(button);
    refs.set(spotId(key), { key, button, badge, bar });
  }

  const cam: CityCamera = { x: picture.width / 2, y: picture.height / 2, zoom: 1, viewW: 0, viewH: 0, insetTop: 0, insetBottom: 0 };
  /** The camera has not been fitted to a screen yet. */
  let fresh = true;
  let last: { spots: readonly SceneSpot[]; wallLevel: number; castleLevel: number; biome: Biome } | null = null;
  let life: ReturnType<typeof setInterval> | null = null;
  let selectedId = '';
  let frame = 0;
  let glide: { from: { x: number; y: number }; to: { x: number; y: number }; start: number } | null = null;

  function measure(): boolean {
    const width = stage.clientWidth;
    const viewH = stage.clientHeight;
    // A hidden screen has no size: the picture is drawn when it is shown.
    if (width <= 0 || viewH <= 0) return false;
    const changed = width !== cam.viewW || viewH !== cam.viewH;
    cam.viewW = width;
    cam.viewH = viewH;
    cam.insetTop = Math.min(viewH / 2, inset.offsetHeight);
    cam.insetBottom = 8;
    if (fresh) {
      fresh = false;
      // The first look: close on the keep, the city filling the screen; the player pans to the yard.
      fitCamera(cam, picture);
      cam.zoom = Math.min(fitZoom(cam, picture) * ZOOM_IN, cam.viewW / (CITY_WIDTH * FIRST_LOOK));
      const center = cityCenter(picture);
      cam.x = center.x;
      cam.y = center.y - (cam.insetTop - cam.insetBottom) / 2 / cam.zoom;
      clampCity(cam, picture);
    } else if (changed) {
      clampCity(cam, picture);
    }
    return true;
  }

  function draw(): void {
    frame = 0;
    if (!measure() || !last) return;
    if (glide) {
      const k = Math.min(1, (performance.now() - glide.start) / GLIDE_MS);
      const ease = 1 - (1 - k) * (1 - k);
      cam.x = glide.from.x + (glide.to.x - glide.from.x) * ease;
      cam.y = glide.from.y + (glide.to.y - glide.from.y) * ease;
      if (k < 1) requestDraw();
      else glide = null;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const ratio = Math.min(3, globalThis.devicePixelRatio || 1);
    const pw = Math.round(cam.viewW * ratio);
    const ph = Math.round(cam.viewH * ratio);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const origin = cityToScreen(cam, 0, 0);
    const u = cam.zoom;
    // The canvas is drawn in units of the picture.
    ctx.setTransform(ratio * u, 0, 0, ratio * u, origin.x * ratio, origin.y * ratio);
    const { spots, wallLevel, castleLevel, biome } = last;
    const tier = tierOf(castleLevel);
    const corner = screenToCity(cam, 0, 0);
    const far = screenToCity(cam, cam.viewW, cam.viewH);
    drawSurroundings(ctx, { left: corner.x, top: corner.y, right: far.x, bottom: far.y, plots: options.plots }, picture, biome);
    drawGround(ctx, picture, tier);
    // Everything that stands takes its turn: the wall piece by piece among the buildings, the filler houses too.
    const items: { standing: Standing; draw(): void }[] = wallPieces(wallLevel, picture, tier).map((piece) => ({ standing: piece.standing, draw: () => piece.draw(ctx) }));
    const fillers = FILLER_SPOTS.slice(0, fillerCount(castleLevel));
    const fillerLook = lookFor(castleLevel, castleLevel);
    for (const f of fillers) {
      items.push({ standing: { x0: f.x, y0: f.y, x1: f.x + f.w, y1: f.y + f.d, height: fillerHeight(f) }, draw: () => drawFiller(ctx, f, picture, fillerLook) });
    }
    const houses: { id: BuildingId; spot: Spot; look: ReturnType<typeof lookFor> }[] = [];
    for (const spot of spots) {
      const place = spotOf(spot.key);
      const isGate = spot.key.kind === 'building' && spot.key.building === 'wall';
      const look = lookFor(castleLevel, spot.level);
      if (spot.art.kind === 'building' && spot.key.kind === 'building' && !['castle', 'wall', 'watchtower', 'range', 'siegeWorkshop'].includes(spot.key.building)) houses.push({ id: spot.key.building, spot: place, look });
      items.push({
        standing: standingOf(place),
        draw: () => {
          if (spot.art.kind === 'building') drawBuilding(ctx, spot.art.id, place, picture, look);
          else if (isGate) drawOpenGate(ctx, place, picture);
          else if (spot.art.kind === 'site') drawSite(ctx, spot.art.id, place, picture, look);
          else if (spot.art.kind === 'lockedSite') drawLockedSite(ctx, spot.art.id, place, picture, look);
          else if (spot.art.kind === 'emptyPlot') drawEmptyPlot(ctx, place, picture);
          else drawLockedPlot(ctx, place, picture);
        },
      });
    }
    for (const i of drawOrder(items.map((item) => item.standing))) items[i]!.draw();
    // The city lives: walkers on the lanes, carts on the road, smoke over the chimneys.
    const now = performance.now();
    const counts = lifeCounts(castleLevel);
    drawLife(ctx, picture, walkersAt(now, counts.walkers), cartsAt(now, counts.carts), smokeAt(now, chimneysOf(fillers, houses)));
    for (const spot of spots) {
      if (spot.quest) drawRing(ctx, spotOf(spot.key), picture, QUEST_COLOR, true);
      if (spotId(spot.key) === selectedId) drawRing(ctx, spotOf(spot.key), picture, SELECT_COLOR, false);
    }
    place();
  }

  /** Puts every button over its place and the menu under the tapped one. */
  function place(): void {
    for (const ref of refs.values()) {
      // The button covers the silhouette of the place: its footprint and its height.
      const box = boundsOf(spotPolygon(spotOf(ref.key), picture));
      const at = cityToScreen(cam, box.left, box.top);
      const style = ref.button.style;
      style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
      style.width = `${((box.right - box.left) * cam.zoom).toFixed(1)}px`;
      style.height = `${((box.bottom - box.top) * cam.zoom).toFixed(1)}px`;
    }
    const ref = refs.get(selectedId);
    if (!ref || menuBox.hidden) return;
    const spot = spotOf(ref.key);
    const mid = spot.x + spot.size / 2;
    const roof = project(mid, mid - spot.x + spot.y, spot.height, picture);
    const foot = project(spot.x + spot.size, spot.y + spot.size, 0, picture);
    const top = cityToScreen(cam, roof.x, roof.y);
    const bottom = cityToScreen(cam, foot.x, foot.y);
    // The menu stays on the screen even when its place is at the edge.
    const half = menuBox.offsetWidth / 2;
    const x = Math.min(cam.viewW - half - 6, Math.max(half + 6, top.x));
    menuBox.style.transform = `translate(${(x - half).toFixed(1)}px, ${(top.y - menuHead.offsetHeight - 6).toFixed(1)}px)`;
    menuRing.style.marginTop = `${(bottom.y - top.y + 12).toFixed(1)}px`;
  }

  function requestDraw(): void {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  attachInput(
    stage,
    null,
    {
      onChange: () => {
        glide = null;
        requestDraw();
      },
      onTap: (sx, sy) => {
        const p = screenToCity(cam, sx, sy);
        // The place whose surface is under the finger: a roof in front, not the tall silhouette behind it.
        options.onSelect(pickSpot(p, places, picture)?.key ?? null);
      },
    },
    {
      pan: (dx, dy) => panCity(cam, picture, dx, dy),
      zoom: (sx, sy, factor) => zoomCity(cam, picture, sx, sy, factor),
    },
  );

  // A turned phone, a resized window: the picture follows the screen.
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(requestDraw).observe(stage);

  let menuSignature = '';
  let menuActions: SceneAction[] = [];

  return {
    element,
    update(spots, wallLevel, castleLevel, biome, selected) {
      last = { spots, wallLevel, castleLevel, biome };
      selectedId = selected;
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
      requestDraw();
    },
    setMenu(menu) {
      menuBox.hidden = menu === null;
      if (!menu) {
        menuSignature = '';
        return;
      }
      menuActions = menu.actions;
      setText(menuTitle, menu.title);
      setText(menuNote, menu.note);
      menuNote.hidden = menu.note === '';
      const signature = menu.actions.map((action) => `${action.id}|${action.icon}|${action.label}|${action.tone ?? ''}`).join(',');
      if (signature !== menuSignature) {
        menuSignature = signature;
        menuRing.textContent = '';
        menu.actions.forEach((action, i) => {
          const button = el('button', 'scene-action');
          button.type = 'button';
          button.dataset.action = action.id;
          const face = el('span', 'scene-action-face');
          face.append(icon(action.icon));
          button.append(face, el('span', 'scene-action-label', action.label));
          button.addEventListener('click', () => menuActions[i]?.run());
          menuRing.append(button);
        });
      }
      menu.actions.forEach((action, i) => {
        const button = menuRing.children[i] as HTMLButtonElement | undefined;
        if (!button) return;
        button.disabled = action.disabled === true;
        button.className = `scene-action${action.tone ? ` scene-action-${action.tone}` : ''}`;
        const svg = button.querySelector('svg');
        if (svg) setIcon(svg, action.icon);
      });
      place();
    },
    focus(key) {
      if (!measure()) return;
      const spot = spotOf(key);
      const at = project(spot.x + spot.size / 2, spot.y + spot.size / 2, spot.height / 2, picture);
      const to = focusTarget(cam, picture, at.x, at.y);
      if (Math.abs(to.x - cam.x) < 0.01 && Math.abs(to.y - cam.y) < 0.01) return;
      glide = { from: { x: cam.x, y: cam.y }, to, start: performance.now() };
      requestDraw();
    },
    shown() {
      requestDraw();
      if (!life) {
        life = setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return;
          requestDraw();
        }, LIFE_MS);
      }
    },
    hidden() {
      if (life) clearInterval(life);
      life = null;
    },
  };
}
