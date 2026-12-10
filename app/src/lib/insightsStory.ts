import { ASSUMED_TYPING_WPM } from './activityStats';
import { dayKey, type DailyBuckets } from './stats';

/**
 * One plain-language summary of the last 7 days for the top of Insights.
 *
 * The window is the same rolling 7 days as the "Last 7 days" chart, so the
 * sentence never disagrees with the bars under it. Everything is derived from
 * the local per-day counters: no transcript text, no network.
 */
export interface InsightsStory {
  /** The one thing worth knowing about the week. */
  lead: string;
  /** At most one quieter follow-up: a change on the week before, or the busiest day. */
  support?: string;
}

const WINDOW_DAYS = 7;
/** Changes smaller than this read as noise, so the sentence doesn't mention them. */
const MIN_TREND_PERCENT = 10;

interface WindowTotals {
  words: number;
  seconds: number;
  activeDays: number;
}

function addDays(date: Date, offset: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
}

function windowTotals(buckets: DailyBuckets, end: Date): WindowTotals {
  const totals = { words: 0, seconds: 0, activeDays: 0 };
  for (let offset = 0; offset < WINDOW_DAYS; offset += 1) {
    const bucket = buckets[dayKey(addDays(end, -offset))];
    if (!bucket || bucket.recordings <= 0) continue;
    totals.words += bucket.words;
    totals.seconds += bucket.recordingSeconds;
    totals.activeDays += 1;
  }
  return totals;
}

function plural(count: number, one: string, many: string, locale?: string): string {
  return `${count.toLocaleString(locale)} ${count === 1 ? one : many}`;
}

/** "about 12 minutes" under an hour and a half, then hours to the nearest half. */
function savedPhrase(minutes: number, locale?: string): string {
  if (minutes < 90) return `about ${plural(Math.round(minutes), 'minute', 'minutes', locale)}`;
  const hours = Math.round(minutes / 30) / 2;
  return `about ${hours.toLocaleString(locale, { maximumFractionDigits: 1 })} hours`;
}

/** The day with the most words in the window, or null when there is no clear one. */
function busiestDay(buckets: DailyBuckets, end: Date): { date: Date; offset: number } | null {
  let best: { date: Date; offset: number; words: number } | null = null;
  let tied = false;
  for (let offset = 0; offset < WINDOW_DAYS; offset += 1) {
    const date = addDays(end, -offset);
    const words = buckets[dayKey(date)]?.words ?? 0;
    if (words <= 0) continue;
    if (!best || words > best.words) { best = { date, offset, words }; tied = false; }
    else if (words === best.words) tied = true;
  }
  return best && !tied ? best : null;
}

function lastActiveDay(buckets: DailyBuckets): Date | null {
  const keys = Object.keys(buckets).filter((key) => buckets[key].recordings > 0).sort();
  const last = keys[keys.length - 1];
  if (!last) return null;
  const [year, month, day] = last.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function getInsightsStory(
  buckets: DailyBuckets,
  now: Date = new Date(),
  locale?: string,
): InsightsStory | null {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const week = windowTotals(buckets, today);

  if (week.activeDays === 0) {
    const last = lastActiveDay(buckets);
    // A new install says nothing here: the empty charts below already invite a first dictation.
    if (!last) return null;
    return {
      lead: 'Nothing dictated in the last 7 days.',
      support: `Your last dictation was on ${last.toLocaleDateString(locale, { month: 'long', day: 'numeric' })}.`,
    };
  }

  const savedMinutes = week.words / ASSUMED_TYPING_WPM - week.seconds / 60;
  const words = plural(week.words, 'word', 'words', locale);
  const lead = savedMinutes >= 1
    ? `You dictated ${words} in the last 7 days, saving ${savedPhrase(savedMinutes, locale)} of typing.`
    : `You dictated ${words} in the last 7 days.`;

  const previous = windowTotals(buckets, addDays(today, -WINDOW_DAYS));
  if (previous.words > 0) {
    const change = Math.round(((week.words - previous.words) / previous.words) * 100);
    if (Math.abs(change) >= MIN_TREND_PERCENT) {
      return { lead, support: `${Math.abs(change).toLocaleString(locale)}% ${change > 0 ? 'more' : 'fewer'} words than the week before.` };
    }
  }

  // One busy day out of one isn't a pattern.
  const busiest = week.activeDays > 1 ? busiestDay(buckets, today) : null;
  if (busiest) {
    const day = busiest.offset === 0 ? 'today'
      : busiest.offset === 1 ? 'yesterday'
        : `on ${busiest.date.toLocaleDateString(locale, { weekday: 'long' })}`;
    return { lead, support: `Busiest ${day}.` };
  }
  return { lead };
}
