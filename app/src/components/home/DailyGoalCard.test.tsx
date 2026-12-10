import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DailyGoalCard, goalOptions } from './DailyGoalCard';
import { InsightsView } from './InsightsView';
import { dayKey, loadStats, type DictationStats } from '../../lib/stats';

const NOW = new Date(2026, 10, 27, 15, 0, 0);
let container: HTMLDivElement;
let root: Root;

function stats(todayWords: number, yesterdayWords = 0): DictationStats {
  const yesterday = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 1);
  return {
    ...loadStats(),
    dailyBuckets: {
      [dayKey(NOW)]: { words: todayWords, recordings: 1, recordingSeconds: 60 },
      [dayKey(yesterday)]: { words: yesterdayWords, recordings: 1, recordingSeconds: 60 },
    },
  };
}

async function render(node: React.ReactNode) {
  await act(async () => root.render(node));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('DailyGoalCard', () => {
  it('renders nothing while the goal is off', async () => {
    await render(<DailyGoalCard stats={stats(300)} goal={0} now={NOW} />);
    expect(container.querySelector('.insights-goal')).toBeNull();
    expect(container.textContent).toBe('');
  });

  it('exposes accessible progress toward an active goal', async () => {
    await render(<DailyGoalCard stats={stats(312, 600)} goal={500} now={NOW} />);
    const ring = container.querySelector('[role="progressbar"]')!;
    expect(ring.getAttribute('aria-label')).toBe('Daily goal');
    expect(ring.getAttribute('aria-valuenow')).toBe('312');
    expect(ring.getAttribute('aria-valuemax')).toBe('500');
    expect(ring.getAttribute('aria-valuetext')).toBe('312 of 500 words today');
    const arc = ring.querySelectorAll('circle')[1];
    const length = Number(arc.getAttribute('stroke-dasharray'));
    expect(Number(arc.getAttribute('stroke-dashoffset')) / length).toBeCloseTo(0.38, 2);
    expect(container.querySelector('.insights-goal-today')?.textContent).toBe('312 of 500 words today');
    expect(container.querySelector('.insights-goal-history')?.textContent).toBe('Met on 1 of the last 7 days');
  });

  it('marks a met goal, clamps aria-valuenow, and names the streak', async () => {
    await render(<DailyGoalCard stats={stats(760, 600)} goal={500} now={NOW} />);
    expect(container.querySelector('.insights-goal')?.getAttribute('data-goal-state')).toBe('met');
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('500');
    expect(container.querySelector('.insights-goal-today')?.textContent).toBe('Goal met · 760 words today');
    expect(container.querySelector('.insights-goal-history')?.textContent).toBe('Met on 2 of the last 7 days · 2-day goal streak');
  });

  it('leaves out the weekly history while no day has met the goal', async () => {
    await render(<DailyGoalCard stats={stats(41)} goal={250} now={NOW} />);
    expect(container.querySelector('.insights-goal-today')?.textContent).toBe('41 of 250 words today');
    expect(container.querySelector('.insights-goal-history')).toBeNull();
  });

  it('keeps a hand-edited goal selectable in order', () => {
    expect(goalOptions(750).map((option) => option.value)).toEqual(['0', '250', '500', '750', '1000', '2000', '5000']);
    expect(goalOptions(0)).toHaveLength(6);
  });
});

describe('InsightsView daily goal', () => {
  it('shows no goal content while off and a progress ring once set', async () => {
    await render(<InsightsView statsVersion={0} dailyWordGoal={0} onDailyWordGoalChange={() => {}} />);
    expect(container.querySelector('.insights-goal')).toBeNull();
    expect(container.querySelector('[role="combobox"]')).toBeNull();
    await render(<InsightsView statsVersion={0} dailyWordGoal={500} onDailyWordGoalChange={() => {}} />);
    expect(container.querySelector('.insights-goal [role="progressbar"]')).not.toBeNull();
  });
});
