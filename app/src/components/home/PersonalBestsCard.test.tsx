import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatBestDay, formatBestRange, PersonalBestsCard } from './PersonalBestsCard';
import { InsightsView } from './InsightsView';
import { loadStats, type DictationStats } from '../../lib/stats';

let container: HTMLDivElement;
let root: Root;

const populated: DictationStats = {
  ...loadStats(),
  dailyBuckets: {
    '2026-11-01': { words: 300, recordings: 2, recordingSeconds: 60 },
    '2026-11-02': { words: 900, recordings: 7, recordingSeconds: 300 },
    '2026-11-03': { words: 1, recordings: 1, recordingSeconds: 5 },
  },
};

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

describe('PersonalBestsCard', () => {
  it('shows only the title while off', async () => {
    await render(<PersonalBestsCard stats={populated} enabled={false} />);
    const card = container.querySelector('.insights-bests')!;
    expect(card.getAttribute('data-bests-state')).toBe('off');
    expect(card.querySelector('dl')).toBeNull();
    expect(card.textContent).toBe('Personal bests');
  });

  it('lists the four bests with dates when on', async () => {
    await render(<PersonalBestsCard stats={populated} enabled />);
    const card = container.querySelector('.insights-bests')!;
    expect(card.getAttribute('data-bests-state')).toBe('on');
    const text = (best: string) => card.querySelector(`[data-best="${best}"] dd`)?.textContent;
    expect(text('words-day')).toBe(`900 words${formatBestDay('2026-11-02')}`);
    expect(text('week')).toBe(`1,201 words${formatBestDay('2026-11-01')}`);
    expect(text('dictations-day')).toBe(`7 dictations${formatBestDay('2026-11-02')}`);
    expect(text('streak')).toBe(`3 days${formatBestRange('2026-11-01', '2026-11-03')}`);
  });

  it('writes the year only for dates outside the current year', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 10) });
    try {
      expect(formatBestDay('2026-11-02')).toBe(new Date(2026, 10, 2).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
      expect(formatBestDay('2025-11-02')).toContain('2025');
      expect(formatBestRange('2026-11-01', '2026-11-03')).not.toContain('2026');
      expect(formatBestRange('2025-12-30', '2026-01-02')).toContain('2025');
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses singular units and a single date for a one-day streak', async () => {
    const one: DictationStats = { ...loadStats(), dailyBuckets: { '2026-11-03': { words: 1, recordings: 1, recordingSeconds: 5 } } };
    await render(<PersonalBestsCard stats={one} enabled />);
    expect(container.querySelector('[data-best="words-day"] strong')?.textContent).toBe('1 word');
    expect(container.querySelector('[data-best="dictations-day"] strong')?.textContent).toBe('1 dictation');
    expect(container.querySelector('[data-best="streak"] strong')?.textContent).toBe('1 day');
    expect(container.querySelector('[data-best="streak"] small')?.textContent).toBe(formatBestDay('2026-11-03'));
  });

  it('omits word bests when no words were transcribed', async () => {
    const silent: DictationStats = { ...loadStats(), dailyBuckets: { '2026-11-03': { words: 0, recordings: 2, recordingSeconds: 5 } } };
    await render(<PersonalBestsCard stats={silent} enabled />);
    expect(container.querySelector('[data-best="words-day"]')).toBeNull();
    expect(container.querySelector('[data-best="week"]')).toBeNull();
    expect(container.querySelector('[data-best="dictations-day"]')).not.toBeNull();
  });

  it('invites a first dictation when on with no statistics', async () => {
    await render(<PersonalBestsCard stats={{ ...loadStats(), dailyBuckets: {} }} enabled />);
    expect(container.querySelector('.insights-bests')?.getAttribute('data-bests-state')).toBe('empty');
    expect(container.querySelector('.insights-bests-hint')?.textContent).toBe('Your bests appear here after your first dictation.');
  });

});

describe('InsightsView personal bests', () => {
  it('renders the card only while it is turned on', async () => {
    await render(<InsightsView statsVersion={0} onShowPersonalBestsChange={() => {}} />);
    expect(container.querySelector('.insights-bests')).toBeNull();
    await render(<InsightsView statsVersion={0} showPersonalBests onShowPersonalBestsChange={() => {}} />);
    expect(container.querySelector('.insights-bests')).not.toBeNull();
  });
});
