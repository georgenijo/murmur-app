import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { dateForKey } from '../../lib/personalBests';
import { describePaceChange, getPaceTrend, hasPaceTrend, hasWeeklyPace, paceScale, paceY, type PaceScale, type PaceTrend, type PaceWeek } from '../../lib/paceTrend';
import { dayKey, type DictationStats } from '../../lib/stats';
import AnimatedSwitch from '../ui/animated-switch/animated-switch';

interface PaceTrendCardProps {
  stats: DictationStats;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  /** Test seam; defaults to the current time. */
  now?: Date;
}

const WEEK_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
const DAY_CHECK_MS = 60_000;

function weekLabel(key: string): string {
  return dateForKey(key)?.toLocaleDateString(undefined, WEEK_FORMAT) ?? key;
}

function pace(wpm: number | null): string {
  return wpm === null ? '–' : `${wpm.toLocaleString()} wpm`;
}

function weekValue(week: PaceWeek): string {
  return week.wpm === null ? 'not enough dictation' : `${week.wpm.toLocaleString()} wpm`;
}

function dictations(value: number): string {
  return `${value.toLocaleString()} ${value === 1 ? 'dictation' : 'dictations'}`;
}

/** Self-contained accessible name for one week's target. */
function weekTitle(week: PaceWeek): string {
  return `Week of ${weekLabel(week.startKey)}: ${weekValue(week)}${week.recordings > 0 ? `, ${dictations(week.recordings)}` : ''}`;
}

/** Hover, focus and click tracked separately (as in DayChart) so one never clears another. */
function useActiveWeek(chartRef: RefObject<HTMLElement | null>) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const active = hovered ?? focused ?? selected;
  useEffect(() => {
    if (active === null) return undefined;
    const dismiss = () => {
      setHovered(null);
      setFocused(null);
      setSelected(null);
    };
    // Escape dismisses the readout wherever focus is, including a hover-only readout.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
    };
    // A click outside the week targets dismisses too: WebKit may not focus a
    // clicked button, so a click selection cannot rely on blur to clear.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      const week = target instanceof Element ? target.closest('button[data-week]') : null;
      if (week && chartRef.current?.contains(week)) return;
      dismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [active, chartRef]);
  const events = (key: string) => ({
    onMouseEnter: () => setHovered(key),
    onMouseLeave: () => setHovered((current) => (current === key ? null : current)),
    onFocus: () => setFocused(key),
    onBlur: () => {
      setFocused((current) => (current === key ? null : current));
      setSelected((current) => (current === key ? null : current));
    },
    onClick: () => setSelected(key),
  });
  return { active, events };
}

/**
 * The local calendar day, refreshed when the window regains focus or becomes
 * visible and once a minute while the card is on, so "This week" follows a
 * Saturday-to-Sunday rollover without a new dictation.
 */
function useLocalDay(active: boolean): string {
  const [day, setDay] = useState(() => dayKey());
  useEffect(() => {
    if (!active) return undefined;
    const refresh = () => setDay(dayKey());
    refresh();
    const timer = window.setInterval(refresh, DAY_CHECK_MS);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active]);
  return day;
}

/**
 * The weekly line, its week targets and readout. Its own component so the
 * hover, focus and click state (and the document listeners) reset whenever
 * the plot unmounts, for example when the card is switched off.
 */
function PaceWeeksChart({ trend, scale }: { trend: PaceTrend; scale: PaceScale }) {
  const chartRef = useRef<HTMLDivElement>(null);
  const { active: activeWeek, events: weekEvents } = useActiveWeek(chartRef);
  const points = trend.weeks.map((week, index) => ({
    week,
    x: ((index + 0.5) / trend.weeks.length) * 100,
    y: week.wpm === null ? null : paceY(week.wpm, scale),
  }));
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
  const active = trend.weeks.find((week) => week.startKey === activeWeek) ?? null;

  return (
    <>
      <div
        ref={chartRef}
        className="insights-pace-chart"
        role="group"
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
          <div className="insights-pace-points">
            {points.map(({ week, y }) => (
              <button
                key={week.startKey}
                type="button"
                data-week={week.startKey}
                data-active={activeWeek === week.startKey || undefined}
                data-fastest={trend.fastestWeek?.startKey === week.startKey || undefined}
                aria-label={weekTitle(week)}
                {...weekEvents(week.startKey)}
              >
                {y !== null && <i style={{ '--pace-point': `${y}%` } as CSSProperties} />}
              </button>
            ))}
          </div>
        </div>
        <div className="insights-pace-axis" aria-hidden="true">
          <span>{weekLabel(trend.weeks[0].startKey)}</span>
          <span>This week</span>
        </div>
      </div>
      {/* Visual readout only: each target's accessible name already carries the same values. */}
      <p className="insights-pace-readout" aria-hidden="true" data-pace-readout={active ? 'week' : 'hint'}>
        {active ? (
          <><strong>{weekValue(active)}</strong> · Week of {weekLabel(active.startKey)}{active.recordings > 0 ? ` · ${dictations(active.recordings)}` : ''}</>
        ) : 'Hover or focus a week for its pace.'}
      </p>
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
    </>
  );
}

export function PaceTrendCard({ stats, enabled, onEnabledChange, now }: PaceTrendCardProps) {
  const titleId = useId();
  const localDay = useLocalDay(enabled && now === undefined);
  const trend = useMemo(
    () => (enabled ? getPaceTrend(stats.dailyBuckets, now ?? new Date()) : null),
    // localDay invalidates the trend when the calendar day changes.
    [stats, enabled, now, localDay],
  );
  const state = !enabled ? 'off' : trend && hasPaceTrend(trend) ? 'on' : 'empty';
  const weekly = trend !== null && hasWeeklyPace(trend);
  const scale = trend && weekly ? paceScale(trend) : null;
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
      {state === 'on' && trend && (
        <>
          <p className="insights-pace-summary">
            Last 4 weeks <strong>{pace(trend.recent.wpm)}</strong>
            {change && <small data-pace-change={trend.change! > 0 ? 'faster' : trend.change! < 0 ? 'slower' : 'same'}>· {change}</small>}
          </p>
          {scale ? (
            <PaceWeeksChart trend={trend} scale={scale} />
          ) : (
            <p className="insights-pace-hint" data-pace-no-weeks>No single week has a minute of dictation yet, so there is no weekly line.</p>
          )}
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
