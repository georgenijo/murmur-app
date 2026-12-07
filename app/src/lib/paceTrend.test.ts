import { describe, expect, it } from 'vitest';
import { afterEach } from 'vitest';
import { describePaceChange, getPaceTrend, hasPaceTrend, hasWeeklyPace, MIN_PACE_SECONDS, paceScale, paceY, PACE_TREND_WEEKS } from './paceTrend';
import type { DailyBuckets } from './stats';

// Wednesday 2026-11-25, local time. Its week starts Sunday 2026-11-22; twelve
// weeks back starts Sunday 2026-09-06.
const NOW = new Date(2026, 10, 25, 15, 30);

const day = (words: number, recordingSeconds: number, recordings = 1) => ({ words, recordings, recordingSeconds });

describe('getPaceTrend', () => {
  it('returns twelve empty Sunday-start weeks and no pace for empty statistics', () => {
    const trend = getPaceTrend({}, NOW);
    expect(trend.weeks).toHaveLength(PACE_TREND_WEEKS);
    expect(trend.weeks[0].startKey).toBe('2026-09-06');
    expect(trend.weeks[11].startKey).toBe('2026-11-22');
    expect(trend.weeks.every((week) => week.wpm === null && week.words === 0)).toBe(true);
    expect(trend.recent.wpm).toBeNull();
    expect(trend.previous.wpm).toBeNull();
    expect(trend.change).toBeNull();
    expect(trend.fastestWeek).toBeNull();
    expect(trend.slowestWeek).toBeNull();
    expect(hasPaceTrend(trend)).toBe(false);
  });

  it('pools a week as total words over total recorded minutes, not a mean of days', () => {
    const trend = getPaceTrend({
      // Same week: 1,200 words in 8 minutes plus 20 words in 1 minute → 1,220 / 9 = 135.6.
      '2026-11-22': day(1200, 480, 6),
      '2026-11-24': day(20, 60, 1),
    }, NOW);
    const week = trend.weeks[11];
    expect(week).toMatchObject({ startKey: '2026-11-22', words: 1220, seconds: 540, recordings: 7, wpm: 136 });
    expect(hasPaceTrend(trend)).toBe(true);
  });

  it('includes Saturday in its week and puts the following Sunday in the next one', () => {
    const trend = getPaceTrend({
      '2026-11-21': day(300, 120),
      '2026-11-22': day(200, 120),
    }, NOW);
    expect(trend.weeks[10]).toMatchObject({ startKey: '2026-11-15', words: 300, wpm: 150 });
    expect(trend.weeks[11]).toMatchObject({ startKey: '2026-11-22', words: 200, wpm: 100 });
  });

  it('ignores days outside the twelve weeks and future days', () => {
    const trend = getPaceTrend({
      '2026-09-05': day(9999, 600), // Saturday before the first visible week
      '2026-09-06': day(150, 60),
      '2026-12-06': day(9999, 600), // a later week
    }, NOW);
    expect(trend.weeks.reduce((sum, week) => sum + week.words, 0)).toBe(150);
    expect(trend.weeks[0].wpm).toBe(150);
  });

  it('skips days after today inside the current week', () => {
    // NOW is Wednesday; a Saturday bucket (e.g. after a clock correction) must not count yet.
    const trend = getPaceTrend({
      '2026-11-25': day(120, 60),
      '2026-11-28': day(480, 60),
    }, NOW);
    expect(trend.weeks[11]).toMatchObject({ words: 120, seconds: 60, recordings: 1, wpm: 120 });
    expect(trend.recent.wpm).toBe(120);
  });

  it('leaves a gap below the audio minimum or without words', () => {
    const trend = getPaceTrend({
      '2026-11-23': day(200, MIN_PACE_SECONDS - 1),
      '2026-11-16': day(0, 600, 4),
    }, NOW);
    expect(hasWeeklyPace(trend)).toBe(false);
    expect(trend.weeks[11]).toMatchObject({ words: 200, wpm: null });
    expect(trend.weeks[10]).toMatchObject({ recordings: 4, wpm: null });
    // No single week qualifies, but the recent window pools 200 words over 659 s.
    expect(trend.recent).toMatchObject({ seconds: 659, wpm: 18 });
    expect(hasPaceTrend(trend)).toBe(true);
  });

  it('compares the newest four weeks with the four before, each pooled', () => {
    const buckets: DailyBuckets = {
      // Previous window: weeks starting Oct 4 – Oct 25.
      '2026-10-05': day(600, 300), // 120
      '2026-10-27': day(600, 300), // 120
      // Recent window: weeks starting Nov 1 – Nov 22.
      '2026-11-02': day(780, 300), // 156
      '2026-11-25': day(140, 60),  // 140
      // Older than both windows: never part of the comparison.
      '2026-09-08': day(10, 600),
      '2026-09-28': day(10, 600),
    };
    const trend = getPaceTrend(buckets, NOW);
    expect(trend.previous).toMatchObject({ words: 1200, seconds: 600, recordings: 2, wpm: 120 });
    expect(trend.recent).toMatchObject({ words: 920, seconds: 360, recordings: 2, wpm: 153 });
    expect(trend.change).toBe(33);
    expect(trend.fastestWeek).toMatchObject({ startKey: '2026-11-01', wpm: 156 });
    // The pre-window week counts toward the extremes: 10 words over 10 minutes is 1 wpm.
    expect(trend.slowestWeek).toMatchObject({ startKey: '2026-09-06', wpm: 1 });
  });

  it('has no change when either window lacks a pace', () => {
    const trend = getPaceTrend({ '2026-11-25': day(300, 120) }, NOW);
    expect(trend.recent.wpm).toBe(150);
    expect(trend.previous.wpm).toBeNull();
    expect(trend.change).toBeNull();
  });

  it('keeps the earliest week on a tie for fastest and slowest', () => {
    const trend = getPaceTrend({
      '2026-10-05': day(300, 120),
      '2026-11-10': day(300, 120),
    }, NOW);
    expect(trend.fastestWeek?.startKey).toBe('2026-10-04');
    expect(trend.slowestWeek?.startKey).toBe('2026-10-04');
  });

  it('treats corrupt or negative bucket values as zero', () => {
    const trend = getPaceTrend({
      '2026-11-23': { words: -50, recordings: Number.NaN, recordingSeconds: Number.POSITIVE_INFINITY },
      '2026-11-24': day(120, 60),
    } as DailyBuckets, NOW);
    expect(trend.weeks[11]).toMatchObject({ words: 120, seconds: 60, recordings: 1, wpm: 120 });
  });

  it('rejects huge finite counts so a corrupt blob cannot produce an infinite pace or axis', () => {
    const trend = getPaceTrend({
      '2026-11-23': day(1e308, 60),
      '2026-11-24': day(1e308, 60),
      '2026-11-25': { words: 120, recordings: 1, recordingSeconds: 1e308 },
    } as DailyBuckets, NOW);
    const week = trend.weeks[11];
    expect(week.words).toBe(120);
    expect(week.seconds).toBe(86_520);
    expect(Number.isFinite(week.seconds)).toBe(true);
    expect(week.wpm === null || Number.isSafeInteger(week.wpm)).toBe(true);
    const scale = paceScale(trend);
    expect(Number.isFinite(scale.min) && Number.isFinite(scale.max)).toBe(true);
  });

  it('does not read inherited keys from the bucket object', () => {
    const buckets = Object.create({ '2026-11-23': day(5000, 60) }) as DailyBuckets;
    expect(getPaceTrend(buckets, NOW).weeks[11].words).toBe(0);
  });

  describe('across a daylight-saving change', () => {
    const originalTz = process.env.TZ;
    afterEach(() => {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    });

    it('counts every calendar day of the week exactly once', () => {
      // US DST ends Sunday Nov 1 2026, a 25-hour day. Stepping by fixed 24 hours
      // would visit Nov 1 twice and skip Saturday Nov 7; distinct values catch that.
      process.env.TZ = 'America/New_York';
      const buckets: DailyBuckets = { '2026-11-01': day(1, 60) };
      for (let date = 2; date <= 6; date += 1) buckets[`2026-11-0${date}`] = day(10, 60);
      buckets['2026-11-07'] = day(100, 60);
      const trend = getPaceTrend(buckets, new Date(2026, 10, 25, 15, 30));
      expect(new Date(2026, 9, 31, 12).getTimezoneOffset()).not.toBe(new Date(2026, 10, 1, 12).getTimezoneOffset());
      expect(trend.weeks[8]).toMatchObject({ startKey: '2026-11-01', words: 151, seconds: 420, recordings: 7 });
    });
  });
});

describe('paceScale and paceY', () => {
  it('pads the observed range to the surrounding multiples of 20', () => {
    const trend = getPaceTrend({ '2026-10-05': day(253, 120), '2026-11-24': day(160, 60) }, NOW);
    // 127 wpm and 160 wpm → 120 below and 180 above (strictly, so 160 does not sit on the edge).
    expect(paceScale(trend)).toEqual({ min: 120, max: 180 });
    expect(paceY(120, { min: 120, max: 180 })).toBe(100);
    expect(paceY(180, { min: 120, max: 180 })).toBe(0);
    expect(paceY(150, { min: 120, max: 180 })).toBe(50);
  });

  it('never goes below zero and has a usable range without data', () => {
    const slow = getPaceTrend({ '2026-11-24': day(10, 60) }, NOW);
    expect(paceScale(slow)).toEqual({ min: 0, max: 20 });
    expect(paceScale(getPaceTrend({}, NOW))).toEqual({ min: 0, max: 20 });
  });
});

describe('describePaceChange', () => {
  it('says faster, slower or the same', () => {
    expect(describePaceChange(null)).toBeNull();
    expect(describePaceChange(0)).toBe('Same pace as the 4 weeks before');
    expect(describePaceChange(6)).toBe('6 wpm faster than the 4 weeks before');
    expect(describePaceChange(-1)).toBe('1 wpm slower than the 4 weeks before');
  });
});
