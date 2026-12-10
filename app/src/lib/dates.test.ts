import { describe, expect, it } from 'vitest';
import { formatDay, formatDayRange, formatDayTime } from './dates';

const now = new Date(2026, 11, 10, 9);

describe('shared date voice', () => {
  it('drops the year only for the current year', () => {
    expect(formatDay(new Date(2026, 10, 28), now)).toBe('Nov 28');
    expect(formatDay(new Date(2025, 10, 28), now)).toBe('Nov 28, 2025');
    expect(formatDay(new Date(2026, 10, 28).getTime(), now)).toBe('Nov 28');
  });

  it('writes a shared month once and keeps both years across a rollover', () => {
    expect(formatDayRange(new Date(2026, 11, 4), new Date(2026, 11, 10), now)).toMatch(/^Dec 4\s.\s10$/);
    const rollover = formatDayRange(new Date(2026, 11, 27), new Date(2027, 0, 3), now);
    expect(rollover).toContain('2026');
    expect(rollover).toContain('2027');
  });

  it('pairs a day with a clock time, without a weekday', () => {
    const value = formatDayTime(new Date(2026, 7, 31, 14, 30), now);
    expect(value).toMatch(/^Aug 31, 2:30\sPM$/);
    expect(formatDayTime(new Date(2025, 7, 31, 14, 30), now)).toContain('2025');
  });
});
