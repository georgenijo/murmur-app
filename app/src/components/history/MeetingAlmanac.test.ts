import { describe, expect, it } from 'vitest';
import { moonPhase, shiftDay, weekOf } from './MeetingAlmanac';

describe('Almanac local calendar', () => {
  it('keeps Monday through Sunday together across month, year and clock changes', () => {
    for (const date of [new Date(2026, 2, 8), new Date(2026, 10, 1), new Date(2027, 0, 1)]) {
      const week = weekOf(date.getTime());
      expect(week.map(ms => new Date(ms).getDay())).toEqual([1, 2, 3, 4, 5, 6, 0]);
      expect(week.every(ms => new Date(ms).getHours() === 12)).toBe(true);
      expect(week).toContain(shiftDay(date.getTime(), 0));
      expect(shiftDay(week[6], 1)).toBe(weekOf(shiftDay(date.getTime(), 7))[0]);
    }
  });

  it('starts the lunar cycle at new moon and wraps in either direction', () => {
    const epoch = Date.UTC(2000, 0, 6, 18, 14);
    expect(moonPhase(epoch)).toBe(0);
    expect(moonPhase(epoch + 15 * 86_400_000)).toBe(4);
    expect(moonPhase(epoch - 4 * 86_400_000)).toBe(7);
  });
});
