import { useId, useMemo } from 'react';
import { dateForKey, getPersonalBests, hasPersonalBests } from '../../lib/personalBests';
import type { DictationStats } from '../../lib/stats';
import AnimatedSwitch from '../ui/animated-switch/animated-switch';

interface PersonalBestsCardProps {
  stats: DictationStats;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
}

// Dates in the current year drop the year so a value and its date fit beside the label.
function dayFormat(dates: Date[], now = new Date()): Intl.DateTimeFormatOptions {
  const sameYear = dates.every(date => date.getFullYear() === now.getFullYear());
  return sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' };
}

function plural(value: number, one: string, many: string): string {
  return `${value.toLocaleString()} ${value === 1 ? one : many}`;
}

export function formatBestDay(key: string): string {
  const date = dateForKey(key);
  return date?.toLocaleDateString(undefined, dayFormat([date])) ?? key;
}

export function formatBestRange(startKey: string, endKey: string): string {
  if (startKey === endKey) return formatBestDay(startKey);
  const start = dateForKey(startKey);
  const end = dateForKey(endKey);
  // "Dec 4 – 10": the shared month, and the year unless it is this one, are written once.
  if (start && end) {
    const format = new Intl.DateTimeFormat(undefined, dayFormat([start, end])) as Intl.DateTimeFormat & { formatRange(a: Date, b: Date): string };
    return format.formatRange(start, end);
  }
  return `${formatBestDay(startKey)} – ${formatBestDay(endKey)}`;
}

export function PersonalBestsCard({ stats, enabled, onEnabledChange }: PersonalBestsCardProps) {
  const titleId = useId();
  const bests = useMemo(() => getPersonalBests(stats), [stats]);
  const state = !enabled ? 'off' : hasPersonalBests(bests) ? 'on' : 'empty';

  return (
    <section className="insights-bests insights-optional" aria-labelledby={titleId} data-bests-state={state}>
      <div className="insights-bests-header">
        <h2 id={titleId}>Personal bests</h2>
        <AnimatedSwitch size="sm" aria-label="Show personal bests" checked={enabled} onCheckedChange={onEnabledChange} />
      </div>
      {state === 'empty' && (
        <p className="insights-bests-hint">Your bests appear here after your first dictation.</p>
      )}
      {state === 'on' && (
        <dl className="insights-bests-grid" aria-label="Personal bests">
          {bests.mostWordsDay && (
            <div data-best="words-day">
              <dt>Best day</dt>
              <dd><strong>{plural(bests.mostWordsDay.value, 'word', 'words')}</strong><small>{formatBestDay(bests.mostWordsDay.key)}</small></dd>
            </div>
          )}
          {bests.bestWeek && (
            <div data-best="week">
              <dt>Best week</dt>
              <dd><strong>{plural(bests.bestWeek.words, 'word', 'words')}</strong><small>{formatBestDay(bests.bestWeek.startKey)}</small></dd>
            </div>
          )}
          {bests.mostDictationsDay && (
            <div data-best="dictations-day">
              <dt>Busiest day</dt>
              <dd><strong>{plural(bests.mostDictationsDay.value, 'dictation', 'dictations')}</strong><small>{formatBestDay(bests.mostDictationsDay.key)}</small></dd>
            </div>
          )}
          {bests.longestStreak && (
            <div data-best="streak">
              <dt>Longest streak</dt>
              <dd><strong>{plural(bests.longestStreak.days, 'day', 'days')}</strong><small>{formatBestRange(bests.longestStreak.startKey, bests.longestStreak.endKey)}</small></dd>
            </div>
          )}
        </dl>
      )}
    </section>
  );
}
