import { panBy, zoomAt } from './camera.ts';
import type { Camera } from './camera.ts';

export interface InputHandlers {
  /** The camera moved: redraw. */
  onChange(): void;
  /** A short tap without dragging, in screen pixels. */
  onTap(sx: number, sy: number): void;
}

const TAP_MAX_MOVE_PX = 8;
const TAP_MAX_MS = 400;

/** How a gesture moves the view; the world map moves its camera, the city its own. */
export interface InputMoves {
  pan(dxPx: number, dyPx: number): void;
  zoom(sx: number, sy: number, factor: number): void;
}

/** One finger drags, two fingers pinch, the wheel zooms. Returns a function that detaches the listeners. */
export function attachInput(el: HTMLElement, cam: Camera | null, handlers: InputHandlers, moves?: InputMoves): () => void {
  const move: InputMoves = moves ?? {
    pan: (dx, dy) => panBy(cam!, dx, dy),
    zoom: (sx, sy, factor) => zoomAt(cam!, sx, sy, factor),
  };
  const pointers = new Map<number, { x: number; y: number }>();
  let downAt = { x: 0, y: 0, time: 0 };
  let travelled = 0;
  let multiTouch = false;

  const local = (e: PointerEvent | WheelEvent): { x: number; y: number } => {
    const rect = el.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onDown = (e: PointerEvent): void => {
    el.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      downAt = { x: p.x, y: p.y, time: performance.now() };
      travelled = 0;
      multiTouch = false;
    } else {
      multiTouch = true;
    }
  };

  const onMove = (e: PointerEvent): void => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const p = local(e);

    if (pointers.size === 1) {
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      travelled += Math.abs(dx) + Math.abs(dy);
      move.pan(dx, dy);
    } else if (pointers.size === 2) {
      let other = prev;
      for (const [id, pos] of pointers) if (id !== e.pointerId) other = pos;
      const distBefore = Math.hypot(prev.x - other.x, prev.y - other.y);
      const distAfter = Math.hypot(p.x - other.x, p.y - other.y);
      const midBefore = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
      const midAfter = { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 };
      if (distBefore > 0) move.zoom(midAfter.x, midAfter.y, distAfter / distBefore);
      move.pan(midAfter.x - midBefore.x, midAfter.y - midBefore.y);
    }
    pointers.set(e.pointerId, p);
    handlers.onChange();
  };

  const onUp = (e: PointerEvent): void => {
    if (!pointers.delete(e.pointerId)) return;
    const isTap =
      e.type === 'pointerup' &&
      !multiTouch &&
      pointers.size === 0 &&
      travelled <= TAP_MAX_MOVE_PX &&
      performance.now() - downAt.time <= TAP_MAX_MS;
    if (isTap) handlers.onTap(downAt.x, downAt.y);
  };

  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const p = local(e);
    move.zoom(p.x, p.y, Math.exp(-e.deltaY * 0.0015));
    handlers.onChange();
  };

  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
  el.addEventListener('wheel', onWheel, { passive: false });

  return () => {
    el.removeEventListener('pointerdown', onDown);
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerup', onUp);
    el.removeEventListener('pointercancel', onUp);
    el.removeEventListener('wheel', onWheel);
  };
}
