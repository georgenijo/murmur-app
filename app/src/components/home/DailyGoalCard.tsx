import { useMemo } from 'react';
import {
  DAILY_GOAL_WINDOW_DAYS,
  DAILY_WORD_GOAL_OFF,
  DAILY_WORD_GOAL_PRESETS,
  getDailyGoalProgress,
  sanitizeDailyWordGoal,
} from '../../lib/dailyGoal';
import type { DictationStats } from '../../lib/stats';
import type { SelectOption } from '../ui/Select';

interface DailyGoalCardProps {
  stats: DictationStats;
  goal: number;
  now?: Date;
}

export function goalWords(value: number): string {
  return `${value.toLocaleString()} ${value === 1 ? 'word' : 'words'}`;
}

export function goalOptions(goal: number): SelectOption[] {
  const values: number[] = [...DAILY_WORD_GOAL_PRESETS];
  // A goal outside the presets (hand-edited settings) stays selectable.
  if (goal !== DAILY_WORD_GOAL_OFF && !values.includes(goal)) values.push(goal);
  values.sort((a, b) => a - b);
  return [
    { value: String(DAILY_WORD_GOAL_OFF), label: 'Off' },
    ...values.map((value) => ({ value: String(value), label: goalWords(value) })),
  ];
}

const RING_RADIUS = 7;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/**
 * Today's progress toward the opt-in daily goal: one quiet line with a small
 * ring, like the Activity rings it borrows from. Nothing renders while the
 * goal is off; it is set from the Insights view menu or Settings › General.
 */
export function DailyGoalCard({ stats, goal: goalSetting, now }: DailyGoalCardProps) {
  const goal = sanitizeDailyWordGoal(goalSetting);
  const progress = useMemo(() => getDailyGoalProgress(stats, goal, now), [stats, goal, now]);
  if (progress === null) return null;
  // A week with no met days says nothing worth reading, so it stays quiet.
  const history = `Met on ${progress.metDaysInWindow} of the last ${DAILY_GOAL_WINDOW_DAYS} days${progress.goalStreak > 1 ? ` · ${progress.goalStreak}-day goal streak` : ''}`;

  return (
    <p className="insights-goal" data-goal-state={progress.met ? 'met' : 'active'}>
      <span
        className="insights-goal-ring"
        role="progressbar"
        aria-label="Daily goal"
        aria-valuemin={0}
        aria-valuemax={progress.goal}
        aria-valuenow={Math.min(progress.todayWords, progress.goal)}
        aria-valuetext={`${progress.todayWords.toLocaleString()} of ${goalWords(progress.goal)} today`}
      >
        <svg viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r={RING_RADIUS} />
          <circle cx="9" cy="9" r={RING_RADIUS} strokeDasharray={RING_LENGTH} strokeDashoffset={RING_LENGTH * (1 - progress.percent / 100)} />
        </svg>
      </span>
      <span className="insights-goal-today">
        {progress.met
          ? <>Goal met · {goalWords(progress.todayWords)} today</>
          : <>{progress.todayWords.toLocaleString()} of {goalWords(progress.goal)} today</>}
      </span>
      {progress.metDaysInWindow > 0 && <span className="insights-goal-history">{history}</span>}
    </p>
  );
}
