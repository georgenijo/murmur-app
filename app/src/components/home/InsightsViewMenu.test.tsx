import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InsightsView } from './InsightsView';

let container: HTMLDivElement;
let root: Root;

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

async function openMenu() {
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Insights view options"]')!;
  await act(async () => trigger.click());
  return trigger;
}

describe('Insights view menu', () => {
  it('keeps preferences out of the page: no switches, pickers or off-state cards', async () => {
    await act(async () => root.render(
      <InsightsView statsVersion={0} onDailyWordGoalChange={() => {}} onShowPersonalBestsChange={() => {}} onShowDictationHoursChange={() => {}} onShowPaceTrendChange={() => {}} />,
    ));
    expect(container.querySelector('[role="switch"], [role="combobox"]')).toBeNull();
    expect(container.querySelector('.insights-goal, .insights-bests, .insights-hours, .insights-pace')).toBeNull();
    expect(container.querySelector('.ui-workspace-page-trailing [aria-label="Insights view options"]')).not.toBeNull();
  });

  it('lists each optional section as a checkable item that reports its change', async () => {
    const onBests = vi.fn();
    const onHours = vi.fn();
    await act(async () => root.render(
      <InsightsView statsVersion={0} showPersonalBests onShowPersonalBestsChange={onBests} onShowDictationHoursChange={onHours} onShowPaceTrendChange={() => {}} onDailyWordGoalChange={() => {}} />,
    ));
    await openMenu();
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'));
    expect(items.map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([
      ['Personal bests', 'true'],
      ['When you dictate', 'false'],
      ['Pace trend', 'false'],
    ]);
    await act(async () => items[1].click());
    expect(onHours).toHaveBeenCalledWith(true);
    expect(onBests).not.toHaveBeenCalled();
  });

  it('shows the current daily goal and sets a new one from its submenu', async () => {
    const onGoal = vi.fn();
    await act(async () => root.render(<InsightsView statsVersion={0} dailyWordGoal={0} onDailyWordGoalChange={onGoal} />));
    await openMenu();
    const goal = document.querySelector<HTMLElement>('[data-insights-menu="goal"]')!;
    expect(goal.textContent).toBe('Daily goalOff');
    expect(document.querySelector('[role="menuitemcheckbox"]')).toBeNull();
    await act(async () => goal.click());
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find((el) => el.textContent === '1,000 words')!;
    expect(option).toBeDefined();
    await act(async () => option.click());
    expect(onGoal).toHaveBeenCalledWith(1000);
  });

  it('renders no menu when nothing on the page is configurable', async () => {
    await act(async () => root.render(<InsightsView statsVersion={0} />));
    expect(container.querySelector('[aria-label="Insights view options"]')).toBeNull();
  });
});
