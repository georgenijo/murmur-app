import { useEffect, useRef } from 'react';

/**
 * One physical voice meter for every live level in the app: the notch wing,
 * the floating pill and the Home record button all move the same way.
 *
 * Each bar is a damped spring chasing a target set by the voice's loudness.
 * Loudness rises fast and falls slowly (like a VU needle), the centre bars
 * reach furthest, and a slow sway travels across the bars only while sound is
 * present, so silence is still and speech looks like speech instead of noise.
 * The model is deterministic: the same levels draw the same bars.
 */

/** Native `audio-level` samples are RMS around 0.0–0.06; this maps speech to 0–1. */
export const LEVEL_GAIN = 16;
/** Spring stiffness (1/s²) and damping ratio: quick, with one small overshoot. */
const STIFFNESS = 420;
const DAMPING_RATIO = 0.62;
/** Loudness follower time constants (s): attack, then a slower release. */
const ATTACK_S = 0.03;
const RELEASE_S = 0.16;
/** Sway: radians per second at full voice, and phase offset between bars. */
const SWAY_RATE = 9;
const SWAY_SPREAD = 0.9;
/** A frame longer than this (a hidden tab, a stall) integrates as this. */
const MAX_DT = 1 / 30;
const SETTLE_EPSILON = 0.002;

export interface VoiceMeter {
  /** Bar scales, 0–1, after the last `step`. */
  readonly heights: Float32Array;
  /**
   * Advance by `dt` seconds toward `level` (raw native RMS). `active` false
   * lets every bar spring back to rest. Returns false once settled at rest.
   */
  step(level: number, dt: number, active: boolean): boolean;
  /** Jump straight to rest (no spring). */
  reset(): void;
}

export function createVoiceMeter(count: number, rest: number, reducedMotion = false): VoiceMeter {
  const heights = new Float32Array(count).fill(rest);
  const velocities = new Float32Array(count);
  const center = (count - 1) / 2;
  // Centre bars reach the top; the outer ones a little under half as far.
  const shape = Array.from({ length: count }, (_, i) => 0.42 + 0.58 * (1 - Math.abs(i - center) / (center || 1)));
  const damping = 2 * Math.sqrt(STIFFNESS) * DAMPING_RATIO;
  let loudness = 0;
  let phase = 0;

  return {
    heights,
    reset() {
      heights.fill(rest);
      velocities.fill(0);
      loudness = 0;
      phase = 0;
    },
    step(level, rawDt, active) {
      const dt = Math.min(MAX_DT, Math.max(0, rawDt));
      const input = active ? Math.min(1, Math.max(0, level) * LEVEL_GAIN) : 0;
      const tau = input > loudness ? ATTACK_S : RELEASE_S;
      loudness += (input - loudness) * (1 - Math.exp(-dt / tau));
      if (!reducedMotion) phase += dt * SWAY_RATE * loudness;
      let moving = false;
      for (let i = 0; i < count; i += 1) {
        const sway = reducedMotion ? 1 : 0.78 + 0.22 * Math.sin(phase + i * SWAY_SPREAD);
        const target = rest + (1 - rest) * loudness * shape[i] * sway;
        if (reducedMotion) {
          // No bounce: the bar follows the voice directly.
          velocities[i] = 0;
          heights[i] = target;
        } else {
          velocities[i] += (STIFFNESS * (target - heights[i]) - damping * velocities[i]) * dt;
          heights[i] = Math.min(1.08, Math.max(0, heights[i] + velocities[i] * dt));
        }
        if (Math.abs(heights[i] - rest) > SETTLE_EPSILON || Math.abs(velocities[i]) > SETTLE_EPSILON) moving = true;
      }
      if (!moving) heights.fill(rest);
      return moving || active;
    },
  };
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/**
 * Drives `bars` (elements whose `scaleY` is written directly, so a frame costs
 * no React render, layout or paint invalidation) from `levelRef`. The frame
 * loop runs while `active` and until the bars have sprung back to rest, then
 * stops.
 */
export function useVoiceBars(
  barsRef: React.MutableRefObject<(HTMLElement | null)[]>,
  levelRef: React.MutableRefObject<number>,
  active: boolean,
  { count, rest }: { count: number; rest: number },
): void {
  const meterRef = useRef<VoiceMeter | null>(null);
  if (meterRef.current === null || meterRef.current.heights.length !== count) {
    meterRef.current = createVoiceMeter(count, rest, prefersReducedMotion());
  }

  useEffect(() => {
    const meter = meterRef.current!;
    const paint = () => {
      barsRef.current.forEach((el, i) => {
        if (!el) return;
        el.style.transition = 'none';
        el.style.transform = `scaleY(${(meter.heights[i] ?? rest).toFixed(3)})`;
      });
    };
    if (typeof requestAnimationFrame !== 'function') {
      if (!active) { meter.reset(); paint(); }
      return;
    }
    let rafId = 0;
    let last: number | null = null;
    const frame = (now: number) => {
      const dt = last === null ? 1 / 60 : (now - last) / 1000;
      last = now;
      const moving = meter.step(levelRef.current, dt, active);
      paint();
      rafId = moving ? requestAnimationFrame(frame) : 0;
    };
    rafId = requestAnimationFrame(frame);
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }, [active, barsRef, levelRef, rest]);
}
