import { MAP_SIZE } from '../../shared/src/map/constants.ts';
import { clampCamera, minZoom } from './camera.ts';
import type { Camera } from './camera.ts';

/**
 * Ten-second scripted flight over the map: a fast pan at close zoom,
 * a zoom-out to the whole map, a zoom-in over the middle lands.
 * The result tells whether the map is smooth on this particular phone.
 */

export interface StressResult {
  frames: number;
  avgFps: number;
  /** 95 % of frames were faster than this, milliseconds. */
  p95Ms: number;
  worstMs: number;
  verdict: 'good' | 'ok' | 'bad';
}

export const STRESS_DURATION_MS = 10_000;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const ease = (t: number): number => t * t * (3 - 2 * t);

/** Camera position for the given moment of the flight. */
export function stressCameraAt(cam: Camera, elapsedMs: number): void {
  const t = Math.min(1, elapsedMs / STRESS_DURATION_MS);
  const far = minZoom(cam);
  if (t < 0.4) {
    // Fast diagonal pan across the outskirts at close zoom.
    const k = t / 0.4;
    cam.zoom = 32;
    cam.x = lerp(60, 260, k);
    cam.y = lerp(60, 260, k);
  } else if (t < 0.7) {
    // Zoom out until the whole map is visible.
    const k = ease((t - 0.4) / 0.3);
    cam.zoom = Math.exp(lerp(Math.log(32), Math.log(far), k));
    cam.x = lerp(260, MAP_SIZE / 2, k);
    cam.y = lerp(260, MAP_SIZE / 2, k);
  } else {
    // Zoom back in and drift over the middle lands.
    const k = ease((t - 0.7) / 0.3);
    cam.zoom = Math.exp(lerp(Math.log(far), Math.log(10), k));
    cam.x = lerp(MAP_SIZE / 2, 720, k);
    cam.y = lerp(MAP_SIZE / 2, 300, k);
  }
  clampCamera(cam);
}

export function summarize(frameIntervalsMs: number[]): StressResult {
  const frames = frameIntervalsMs.length;
  if (frames === 0) return { frames: 0, avgFps: 0, p95Ms: 0, worstMs: 0, verdict: 'bad' };
  const total = frameIntervalsMs.reduce((sum, v) => sum + v, 0);
  const sorted = [...frameIntervalsMs].sort((a, b) => a - b);
  const p95Ms = sorted[Math.min(frames - 1, Math.floor(frames * 0.95))]!;
  const worstMs = sorted[frames - 1]!;
  const avgFps = (frames * 1000) / total;
  const verdict = avgFps >= 50 && p95Ms <= 34 ? 'good' : avgFps >= 30 ? 'ok' : 'bad';
  return { frames, avgFps, p95Ms, worstMs, verdict };
}
