import { describe, expect, it } from 'vitest';
import { createVoiceMeter } from './voiceMeter';

const FRAME = 1 / 60;
function run(meter: ReturnType<typeof createVoiceMeter>, level: number, frames: number, active = true) {
  let moving = true;
  for (let i = 0; i < frames; i += 1) moving = meter.step(level, FRAME, active);
  return moving;
}

describe('voice meter', () => {
  it('gives a single continuous wave the full centre amplitude', () => {
    const wave = createVoiceMeter(1, 0.28, true);
    run(wave, 0.08, 60);
    expect(wave.heights[0]).toBeCloseTo(1, 3);
    run(wave, 0, 120, false);
    expect(wave.heights[0]).toBeCloseTo(0.28, 3);
  });

  it('stays still in silence and rests at its tick', () => {
    const meter = createVoiceMeter(7, 0.14);
    run(meter, 0, 120);
    expect(Array.from(meter.heights).every((h) => Math.abs(h - 0.14) < 1e-6)).toBe(true);
  });

  it('lifts the centre bar furthest, symmetrically, and stays in bounds', () => {
    const meter = createVoiceMeter(7, 0.14, true);
    run(meter, 0.05, 60);
    const h = Array.from(meter.heights);
    expect(h[3]).toBeGreaterThan(h[0]);
    expect(h[0]).toBeCloseTo(h[6], 5);
    expect(h.every((v) => v >= 0.14 && v <= 1)).toBe(true);
  });

  it('is deterministic: the same levels draw the same bars', () => {
    const a = createVoiceMeter(12, 0.14);
    const b = createVoiceMeter(12, 0.14);
    for (const level of [0.01, 0.04, 0.06, 0.02, 0]) { run(a, level, 9); run(b, level, 9); }
    expect(Array.from(a.heights)).toEqual(Array.from(b.heights));
  });

  it('rises fast and falls slowly', () => {
    const meter = createVoiceMeter(5, 0.18, true);
    run(meter, 0.06, 6);
    const rise = meter.heights[2];
    run(meter, 0.06, 60);
    const peak = meter.heights[2];
    run(meter, 0, 6);
    // After 100 ms the bar is most of the way up, but still most of the way up after 100 ms of silence.
    expect(rise).toBeGreaterThan(0.18 + (peak - 0.18) * 0.8);
    expect(meter.heights[2]).toBeGreaterThan(0.18 + (peak - 0.18) * 0.4);
  });

  it('springs past its target once, then settles and reports rest when inactive', () => {
    const meter = createVoiceMeter(5, 0.18);
    let max = 0;
    for (let i = 0; i < 120; i += 1) { meter.step(0.06, FRAME, true); max = Math.max(max, meter.heights[2]); }
    expect(max).toBeLessThanOrEqual(1.08);
    expect(run(meter, 0, 240, false)).toBe(false);
    expect(Array.from(meter.heights).every((h) => h === Math.fround(0.18))).toBe(true);
  });

  it('with Reduce Motion follows the voice without sway or overshoot', () => {
    const meter = createVoiceMeter(5, 0.18, true);
    const seen: number[] = [];
    for (let i = 0; i < 120; i += 1) { meter.step(0.06, FRAME, true); seen.push(meter.heights[2]); }
    expect(seen.every((h, i) => i === 0 || h >= seen[i - 1] - 1e-6)).toBe(true);
    expect(Math.abs(meter.heights[0] - meter.heights[4])).toBeLessThan(1e-6);
  });

  it('treats a long stall as one short frame', () => {
    const meter = createVoiceMeter(5, 0.18);
    meter.step(0.06, 5, true);
    expect(Array.from(meter.heights).every((h) => Number.isFinite(h) && h <= 1.08)).toBe(true);
  });
});
