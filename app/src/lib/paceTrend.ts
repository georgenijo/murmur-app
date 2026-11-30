import { dayKey, type DailyBuckets } from './stats';

/**
 * Opt-in "Pace trend" for Insights (`showPaceTrend`, off by default).
 *
 * Weekly speaking pace over the last twelve Sunday-to-Saturday calendar weeks,
 * computed only from the local per-day buckets Insights already keeps (words
 * and recorded seconds). Display only: nothing here touches recording,
 * transcription, delivery, history, or the statistics write path.
 *
 * Pace is pooled, not averaged: a week's pace is its total words divided by its
 * total recorded minutes, so one short dictation cannot swing a busy week.
 * A week or window needs at least `MIN_PACE_SECONDS` of recorded audio and at
 * least one word before it gets a pace; otherwise it is a gap.
 */
export const PACE_TREND_WEEKS = 12;
/** The recent window (this week and the three before) and the window it is compared with. */
export const PACE_WINDOW_WEEKS = 4;
export const MIN_PACE_SECONDS = 60;

export interface PaceTotals {
  words: number;
  seconds: number;
  recordings: number;
  /** Pooled words per minute, rounded; null below the audio minimum. */
  wpm: number | null;
}

export interface PaceWeek extends PaceTotals {
  /** Sunday that starts the calendar week, 'YYYY-MM-DD'. */
  startKey: string;
}

export interface PaceTrend {
  /** Oldest first; the last entry is the current (possibly partial) week. */
  weeks: PaceWeek[];
  /** The newest `PACE_WINDOW_WEEKS` weeks, this week included. */
  recent: PaceTotals;
  /** The `PACE_WINDOW_WEEKS` weeks before `recent`. */
  previous: PaceTotals;
  /** recent.wpm − previous.wpm, or null when either window has no pace. */
  change: number | null;
  /** Fastest week with a pace; ties keep the earliest week. */
  fastestWeek: PaceWeek | null;
  /** Slowest week with a pace; ties keep the earliest week. */
  slowestWeek: PaceWeek | null;
}

export interface PaceScale {
  min: number;
  max: number;
}

/** Word and recording counts: positive safe integers only, so a corrupt huge value cannot overflow a sum. */
function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** Recorded seconds: positive and finite, capped at one day so a corrupt value cannot overflow a sum. */
function seconds(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(value, 86_400) : 0;
}

function paceOf(words: number, recorded: number): number | null {
  if (recorded < MIN_PACE_SECONDS || words <= 0) return null;
  const wpm = Math.round(words / (recorded / 60));
  return Number.isSafeInteger(wpm) ? wpm : null;
}

function totals(words: number, recorded: number, recordings: number): PaceTotals {
  return { words, seconds: recorded, recordings, wpm: paceOf(words, recorded) };
}

function pool(weeks: readonly PaceWeek[]): PaceTotals {
  let words = 0;
  let recorded = 0;
  let recordings = 0;
  for (const week of weeks) {
    words += week.words;
    recorded += week.seconds;
    recordings += week.recordings;
  }
  return totals(words, recorded, recordings);
}

export function getPaceTrend(buckets: DailyBuckets, now: Date = new Date()): PaceTrend {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const firstSunday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - today.getDay() - (PACE_TREND_WEEKS - 1) * 7,
  );
  const weeks: PaceWeek[] = [];
  for (let week = 0; week < PACE_TREND_WEEKS; week += 1) {
    let words = 0;
    let recorded = 0;
    let recordings = 0;
    for (let day = 0; day < 7; day += 1) {
      // Construct each day from its calendar parts so DST changes never skip or repeat a day.
      const date = new Date(firstSunday.getFullYear(), firstSunday.getMonth(), firstSunday.getDate() + week * 7 + day);
      // Days after today (possible after a clock correction) never count toward the current week.
      if (date > today) break;
      const key = dayKey(date);
      const bucket = Object.prototype.hasOwnProperty.call(buckets, key) ? buckets[key] : undefined;
      if (!bucket) continue;
      words += count(bucket.words);
      recorded += seconds(bucket.recordingSeconds);
      recordings += count(bucket.recordings);
    }
    const start = new Date(firstSunday.getFullYear(), firstSunday.getMonth(), firstSunday.getDate() + week * 7);
    weeks.push({ startKey: dayKey(start), ...totals(words, recorded, recordings) });
  }
  const recent = pool(weeks.slice(-PACE_WINDOW_WEEKS));
  const previous = pool(weeks.slice(-2 * PACE_WINDOW_WEEKS, -PACE_WINDOW_WEEKS));
  const change = recent.wpm !== null && previous.wpm !== null ? recent.wpm - previous.wpm : null;
  let fastestWeek: PaceWeek | null = null;
  let slowestWeek: PaceWeek | null = null;
  for (const week of weeks) {
    if (week.wpm === null) continue;
    if (fastestWeek === null || week.wpm > fastestWeek.wpm!) fastestWeek = week;
    if (slowestWeek === null || week.wpm < slowestWeek.wpm!) slowestWeek = week;
  }
  return { weeks, recent, previous, change, fastestWeek, slowestWeek };
}

/** True when there is anything to show: a week with a pace, or a pooled window with one. */
export function hasPaceTrend(trend: PaceTrend): boolean {
  return trend.fastestWeek !== null || trend.recent.wpm !== null || trend.previous.wpm !== null;
}

/** True when at least one week has a pace, so the weekly line has something to plot. */
export function hasWeeklyPace(trend: PaceTrend): boolean {
  return trend.fastestWeek !== null;
}

/**
 * Vertical range for the pace line: from the multiple of 20 strictly below the
 * slowest week (never below zero) to the multiple of 20 strictly above the
 * fastest, so neither extreme sits on the plot edge.
 */
export function paceScale(trend: PaceTrend): PaceScale {
  const values = trend.weeks.map((week) => week.wpm).filter((wpm): wpm is number => wpm !== null);
  if (values.length === 0) return { min: 0, max: 20 };
  const min = Math.max(0, (Math.ceil(Math.min(...values) / 20) - 1) * 20);
  const max = (Math.floor(Math.max(...values) / 20) + 1) * 20;
  return { min, max };
}

/** Plot position in percent from the top for a pace on a scale. */
export function paceY(wpm: number, scale: PaceScale): number {
  return 100 - ((wpm - scale.min) / Math.max(1, scale.max - scale.min)) * 100;
}

/** Plain-language comparison of the recent window with the one before it. */
export function describePaceChange(change: number | null): string | null {
  if (change === null) return null;
  const before = `the ${PACE_WINDOW_WEEKS} weeks before`;
  if (change === 0) return `Same pace as ${before}`;
  const size = Math.abs(change).toLocaleString();
  return `${size} wpm ${change > 0 ? 'faster' : 'slower'} than ${before}`;
}
