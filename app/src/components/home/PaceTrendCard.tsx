import { useId, useMemo, type CSSProperties } from 'react';
import { dateForKey } from '../../lib/personalBests';
import { describePaceChange, getPaceTrend, hasPaceTrend, paceScale, paceY, type PaceWeek } from '../../lib/paceTrend';
import type { DictationStats } from '../../lib/stats';
import AnimatedSwitch from '../ui/animated-switch/animated-switch';

interface PaceTrendCardProps {
  stats: DictationStats;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  /** Test seam; defaults to the current time. */
  now?: Date;
}

const WEEK_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

function weekLabel(key: string): string {
  return dateForKey(key)?.toLocaleDateString(undefined, WEEK_FORMAT) ?? key;
}

function pace(wpm: number | null): string {
  return wpm === null ? '–' : `${wpm.toLocaleString()} wpm`;
}

function weekTitle(week: PaceWeek): string {
  return `Week of ${weekLabel(week.startKey)}: ${week.wpm === null ? 'not enough dictation' : `${week.wpm.toLocaleString()} wpm`}`;
}

export function PaceTrendCard({ stats, enabled, onEnabledChange, now }: PaceTrendCardProps) {
  const titleId = useId();
  const trend = useMemo(() => (enabled ? getPaceTrend(stats.dailyBuckets, now) : null), [stats, enabled, now]);
  const state = !enabled ? 'off' : trend && hasPaceTrend(trend) ? 'on' : 'empty';
  const scale = trend ? paceScale(trend) : null;
  const points = trend && scale
    ? trend.weeks.map((week, index) => ({
      week,
      x: ((index + 0.5) / trend.weeks.length) * 100,
      y: week.wpm === null ? null : paceY(week.wpm, scale),
    }))
    : [];
  // A week without a pace ends a segment; a lone point still shows as a dot.
  const segments: (typeof points)[] = [];
  let segment: typeof points = [];
  for (const point of points) {
    if (point.y === null) {
      if (segment.length > 1) segments.push(segment);
      segment = [];
    } else segment.push(point);
  }
  if (segment.length > 1) segments.push(segment);
  const change = trend ? describePaceChange(trend.change) : null;

  return (
    <section className="insights-pace" aria-labelledby={titleId} data-pace-state={state}>
      <div className="insights-pace-header">
        <h2 id={titleId}>Pace trend</h2>
        <AnimatedSwitch size="sm" aria-label="Show pace trend" checked={enabled} onCheckedChange={onEnabledChange} />
      </div>
      {state === 'off' && (
        <p className="insights-pace-hint">Turn on to see your speaking pace week by week over the last 12 weeks, from local statistics. Dictation itself is unchanged.</p>
      )}
      {state === 'empty' && (
        <p className="insights-pace-hint">Your pace trend appears after a minute of dictation in a week.</p>
      )}
      {state === 'on' && trend && scale && (
        <>
          <p className="insights-pace-summary">
            Last 4 weeks <strong>{pace(trend.recent.wpm)}</strong>
            {change && <small data-pace-change={trend.change! > 0 ? 'faster' : trend.change! < 0 ? 'slower' : 'same'}>· {change}</small>}
          </p>
          <div
            className="insights-pace-chart"
            role="img"
            aria-label={`Weekly speaking pace over the last 12 weeks; pace axis ${scale.min} to ${scale.max} words per minute; weeks with less than a minute of dictation are gaps.`}
          >
            <div className="insights-pace-axis-values" aria-hidden="true">
              <span>{scale.max}</span>
              <span>{scale.min}</span>
            </div>
            <div className="insights-pace-plot" data-axis-min={scale.min} data-axis-max={scale.max}>
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                {segments.map((line, index) => (
                  <polyline key={index} vectorEffect="non-scaling-stroke" points={line.map(({ x, y }) => `${x},${y}`).join(' ')} />
                ))}
              </svg>
              <div className="insights-pace-points" aria-hidden="true">
                {points.map(({ week, y }) => (
                  <span key={week.startKey} data-week={week.startKey} data-fastest={trend.fastestWeek?.startKey === week.startKey || undefined} title={weekTitle(week)}>
                    {y !== null && <i style={{ '--pace-point': `${y}%` } as CSSProperties} />}
                  </span>
                ))}
              </div>
            </div>
            <div className="insights-pace-axis" aria-hidden="true">
              <span>{weekLabel(trend.weeks[0].startKey)}</span>
              <span>This week</span>
            </div>
          </div>
          <table className="ui-visually-hidden">
            <caption>Speaking pace by week</caption>
            <thead><tr><th scope="col">Week of</th><th scope="col">Words per minute</th><th scope="col">Dictations</th></tr></thead>
            <tbody>
              {trend.weeks.map((week) => (
                <tr key={week.startKey}>
                  <th scope="row">{weekLabel(week.startKey)}</th>
                  <td>{week.wpm === null ? 'Not enough dictation' : week.wpm}</td>
                  <td>{week.recordings}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="insights-pace-facts" aria-label="Pace comparison">
            <div data-pace-fact="previous"><dt>4 weeks before</dt><dd>{pace(trend.previous.wpm)}</dd></div>
            {trend.fastestWeek && (
              <div data-pace-fact="fastest"><dt>Fastest week</dt><dd>{pace(trend.fastestWeek.wpm)}<small>{weekLabel(trend.fastestWeek.startKey)}</small></dd></div>
            )}
            {trend.slowestWeek && (
              <div data-pace-fact="slowest"><dt>Slowest week</dt><dd>{pace(trend.slowestWeek.wpm)}<small>{weekLabel(trend.slowestWeek.startKey)}</small></dd></div>
            )}
          </dl>
        </>
      )}
    </section>
  );
}
