import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaceTrendCard } from './PaceTrendCard';
import { InsightsView } from './InsightsView';
import { loadStats, type DailyBuckets, type DictationStats } from '../../lib/stats';

let container: HTMLDivElement;
let root: Root;

// Wednesday 2026-11-25; the twelve visible weeks start Sunday 2026-09-06.
const NOW = new Date(2026, 10, 25, 12);

function stats(dailyBuckets: DailyBuckets): DictationStats {
  return { ...loadStats(), dailyBuckets };
}

const day = (words: number, recordingSeconds: number, recordings = 1) => ({ words, recordings, recordingSeconds });

const populated = stats({
  '2026-10-05': day(600, 300), // previous window, 120 wpm
  '2026-10-12': day(625, 300), // previous window, 125 wpm
  '2026-11-02': day(780, 300), // recent window, 156 wpm (fastest)
  '2026-11-10': day(10, 30),   // under a minute of audio: a gap
  '2026-11-17': day(700, 300), // recent window, 140 wpm
  '2026-11-24': day(725, 300), // recent window, 145 wpm
});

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

describe('PaceTrendCard', () => {
  it('shows only the switch and an explanation while off', async () => {
    await render(<PaceTrendCard stats={populated} enabled={false} onEnabledChange={() => {}} now={NOW} />);
    const card = container.querySelector('.insights-pace')!;
    expect(card.getAttribute('data-pace-state')).toBe('off');
    expect(card.querySelector('.insights-pace-plot')).toBeNull();
    expect(card.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
    expect(card.textContent).toContain('Dictation itself is unchanged');
  });

  it('invites more dictation when no week has a minute of audio', async () => {
    await render(<PaceTrendCard stats={stats({ '2026-11-24': day(40, 20) })} enabled onEnabledChange={() => {}} now={NOW} />);
    const card = container.querySelector('.insights-pace')!;
    expect(card.getAttribute('data-pace-state')).toBe('empty');
    expect(card.textContent).toContain('after a minute of dictation');
  });

  it('plots twelve weeks with gaps, compares windows and marks the fastest week', async () => {
    await render(<PaceTrendCard stats={populated} enabled onEnabledChange={() => {}} now={NOW} />);
    const card = container.querySelector('.insights-pace')!;
    expect(card.getAttribute('data-pace-state')).toBe('on');

    // The recent window pools every recorded second, the gap week's too: 2,215 words over
    // 15.5 minutes = 143. The previous window is 1,225 / 10 = 123 (122.5 rounded).
    const summary = card.querySelector('.insights-pace-summary')!;
    expect(summary.querySelector('strong')?.textContent).toBe('143 wpm');
    expect(summary.querySelector('[data-pace-change]')?.getAttribute('data-pace-change')).toBe('faster');
    expect(summary.textContent).toContain('20 wpm faster than the 4 weeks before');

    const slots = card.querySelectorAll('.insights-pace-points > button');
    expect(slots).toHaveLength(12);
    expect(card.querySelectorAll('.insights-pace-points i')).toHaveLength(5);
    expect(card.querySelector('[data-week="2026-11-08"] i')).toBeNull();
    expect(card.querySelector('[data-fastest]')?.getAttribute('data-week')).toBe('2026-11-01');
    // The gap at Nov 8 splits the line: Oct 4–11 and Nov 15–22 are segments; Nov 1 stands alone.
    expect(card.querySelectorAll('polyline')).toHaveLength(2);

    const plot = card.querySelector('.insights-pace-plot')!;
    expect(plot.getAttribute('data-axis-min')).toBe('100');
    expect(plot.getAttribute('data-axis-max')).toBe('160');
    expect(card.querySelector('.insights-pace-chart[role="group"]')?.getAttribute('aria-label')).toContain('pace axis 100 to 160 words per minute');

    const rows = card.querySelectorAll('table tbody tr');
    expect(rows).toHaveLength(12);
    expect(rows[9].querySelectorAll('td')[0].textContent).toBe('Not enough dictation');

    const facts = Object.fromEntries(Array.from(card.querySelectorAll('.insights-pace-facts > div')).map((cell) => [
      cell.getAttribute('data-pace-fact'), cell.querySelector('dd')?.textContent,
    ]));
    expect(Object.keys(facts)).toEqual(['previous', 'fastest', 'slowest']);
    expect(facts.previous).toBe('123 wpm');
    expect(facts.fastest).toMatch(/^156 wpm/);
    expect(facts.slowest).toMatch(/^120 wpm/);
  });

  it('omits the comparison when the earlier window has no pace', async () => {
    await render(<PaceTrendCard stats={stats({ '2026-11-24': day(300, 120) })} enabled onEnabledChange={() => {}} now={NOW} />);
    const card = container.querySelector('.insights-pace')!;
    expect(card.querySelector('[data-pace-change]')).toBeNull();
    expect(card.querySelector('[data-pace-fact="previous"] dd')?.textContent).toBe('–');
    expect(card.querySelectorAll('polyline')).toHaveLength(0);
    expect(card.querySelectorAll('.insights-pace-points i')).toHaveLength(1);
  });

  it('reports the switch change', async () => {
    const onEnabledChange = vi.fn();
    await render(<PaceTrendCard stats={populated} enabled={false} onEnabledChange={onEnabledChange} now={NOW} />);
    await act(async () => (container.querySelector('[role="switch"]') as HTMLButtonElement).click());
    expect(onEnabledChange).toHaveBeenCalledWith(true);
  });
});

describe('PaceTrendCard week readout', () => {
  it('lets a keyboard user reach every week and read its exact pace', async () => {
    await render(<PaceTrendCard stats={populated} enabled onEnabledChange={() => {}} now={NOW} />);
    const card = container.querySelector('.insights-pace')!;
    const readout = card.querySelector('.insights-pace-readout')!;
    expect(readout.getAttribute('aria-hidden')).toBe('true');
    expect(readout.getAttribute('data-pace-readout')).toBe('hint');
    const targets = Array.from(card.querySelectorAll<HTMLButtonElement>('.insights-pace-points > button'));
    expect(targets).toHaveLength(12);
    // Each target names its own week; no shared description can point at another week.
    expect(targets.every((target) => target.tabIndex === 0 && !target.hasAttribute('aria-describedby'))).toBe(true);

    const fastest = card.querySelector<HTMLButtonElement>('[data-week="2026-11-01"]')!;
    expect(fastest.getAttribute('aria-label')).toBe(`Week of ${new Date(2026, 10, 1).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}: 156 wpm, 1 dictation`);
    await act(async () => fastest.focus());
    expect(fastest.getAttribute('data-active')).toBe('true');
    expect(readout.getAttribute('data-pace-readout')).toBe('week');
    expect(readout.textContent).toContain('156 wpm');
    expect(readout.textContent).toContain('1 dictation');

    const gap = card.querySelector<HTMLButtonElement>('[data-week="2026-11-08"]')!;
    await act(async () => gap.focus());
    expect(readout.textContent).toContain('not enough dictation');

    await act(async () => gap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(readout.getAttribute('data-pace-readout')).toBe('hint');
    expect(card.querySelector('[data-active]')).toBeNull();
  });

  it('keeps the focused week when the pointer leaves, and Escape clears a hover-only readout', async () => {
    await render(<PaceTrendCard stats={populated} enabled onEnabledChange={() => {}} now={NOW} />);
    const card = container.querySelector('.insights-pace')!;
    const readout = card.querySelector('.insights-pace-readout')!;
    const focused = card.querySelector<HTMLButtonElement>('[data-week="2026-11-01"]')!;
    const hovered = card.querySelector<HTMLButtonElement>('[data-week="2026-11-22"]')!;
    await act(async () => focused.focus());
    await act(async () => hovered.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })));
    expect(readout.textContent).toContain('145 wpm');
    // The focused target's accessible name is unchanged by the hover.
    expect(focused.getAttribute('aria-label')).toContain('156 wpm');
    await act(async () => hovered.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })));
    expect(readout.textContent).toContain('156 wpm');
    expect(document.activeElement).toBe(focused);

    // Hover only, with focus on the switch: Escape anywhere still dismisses it.
    const toggle = card.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => toggle.focus());
    expect(readout.getAttribute('data-pace-readout')).toBe('hint');
    await act(async () => hovered.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })));
    expect(readout.getAttribute('data-pace-readout')).toBe('week');
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(readout.getAttribute('data-pace-readout')).toBe('hint');
  });
});

describe('PaceTrendCard readout dismissal', () => {
  it('clears a clicked week on an outside pointer-down even when the button never took focus', async () => {
    await render(<PaceTrendCard stats={populated} enabled onEnabledChange={() => {}} now={NOW} />);
    const card = container.querySelector('.insights-pace')!;
    const readout = card.querySelector('.insights-pace-readout')!;
    const week = card.querySelector<HTMLButtonElement>('[data-week="2026-11-01"]')!;
    // WebKit may not focus a clicked button: click without focusing it.
    await act(async () => week.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(document.activeElement).not.toBe(week);
    expect(readout.getAttribute('data-pace-readout')).toBe('week');
    // A pointer-down on another week keeps the readout open.
    const other = card.querySelector<HTMLButtonElement>('[data-week="2026-11-22"]')!;
    await act(async () => other.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(readout.getAttribute('data-pace-readout')).toBe('week');
    await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(readout.getAttribute('data-pace-readout')).toBe('hint');
  });

  it('drops a hover readout and its listeners when the card is switched off and on again', async () => {
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    try {
      await render(<PaceTrendCard stats={populated} enabled onEnabledChange={() => {}} now={NOW} />);
      const hovered = container.querySelector<HTMLButtonElement>('[data-week="2026-11-22"]')!;
      await act(async () => hovered.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })));
      expect(container.querySelector('.insights-pace-readout')?.getAttribute('data-pace-readout')).toBe('week');
      // Off from the keyboard: the plot unmounts without any mouseleave.
      await render(<PaceTrendCard stats={populated} enabled={false} onEnabledChange={() => {}} now={NOW} />);
      expect(removeSpy.mock.calls.some(([type]) => type === 'keydown')).toBe(true);
      expect(removeSpy.mock.calls.some(([type]) => type === 'pointerdown')).toBe(true);
      await render(<PaceTrendCard stats={populated} enabled onEnabledChange={() => {}} now={NOW} />);
      expect(container.querySelector('.insights-pace-readout')?.getAttribute('data-pace-readout')).toBe('hint');
      expect(container.querySelector('[data-active]')).toBeNull();
    } finally {
      removeSpy.mockRestore();
    }
  });
});

describe('PaceTrendCard edge states', () => {
  it('keeps a pooled comparison when no single week has a minute of audio', async () => {
    // 30 s weeks: no week qualifies, but each four-week window pools 60 s.
    const pooledOnly = stats({
      '2026-10-05': day(30, 30), '2026-10-12': day(30, 30), // previous: 60 words / 1 min
      '2026-11-17': day(40, 30), '2026-11-24': day(35, 30), // recent: 75 words / 1 min
    });
    await render(<PaceTrendCard stats={pooledOnly} enabled onEnabledChange={() => {}} now={NOW} />);
    const card = container.querySelector('.insights-pace')!;
    expect(card.getAttribute('data-pace-state')).toBe('on');
    expect(card.querySelector('.insights-pace-summary strong')?.textContent).toBe('75 wpm');
    expect(card.textContent).toContain('15 wpm faster than the 4 weeks before');
    expect(card.querySelector('.insights-pace-plot')).toBeNull();
    expect(card.querySelector('[data-pace-no-weeks]')).not.toBeNull();
    expect(card.querySelector('[data-pace-fact="previous"] dd')?.textContent).toBe('60 wpm');
    expect(card.querySelector('[data-pace-fact="fastest"]')).toBeNull();
  });

  it('moves "This week" forward when the local day rolls over to Sunday', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      vi.setSystemTime(new Date(2026, 10, 28, 23, 59, 30)); // Saturday
      await render(<PaceTrendCard stats={populated} enabled onEnabledChange={() => {}} />);
      const lastWeek = () => container.querySelector('.insights-pace-points > button:last-child')?.getAttribute('data-week');
      expect(lastWeek()).toBe('2026-11-22');
      await act(async () => { vi.advanceTimersByTime(60_000); }); // now Sunday 00:00:30
      expect(lastWeek()).toBe('2026-11-29');
      await act(async () => {
        vi.setSystemTime(new Date(2026, 11, 6, 9));
        window.dispatchEvent(new Event('focus'));
      });
      expect(lastWeek()).toBe('2026-12-06');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('InsightsView pace trend card', () => {
  it('renders the card only when a change handler is wired', async () => {
    await render(<InsightsView statsVersion={0} onBackToHome={() => {}} />);
    expect(container.querySelector('.insights-pace')).toBeNull();
    await render(<InsightsView statsVersion={0} onBackToHome={() => {}} showPaceTrend={false} onShowPaceTrendChange={() => {}} />);
    expect(container.querySelector('.insights-pace')?.getAttribute('data-pace-state')).toBe('off');
  });
});
