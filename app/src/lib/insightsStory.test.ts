import { describe, expect, it } from 'vitest';
import { getInsightsStory } from './insightsStory';
import { dayKey, type DailyBuckets } from './stats';

// Friday 4 September 2026, mid-afternoon local time.
const NOW = new Date(2026, 8, 4, 15, 0);

function day(offset: number, words: number, recordingSeconds = 0, recordings = 1): DailyBuckets {
  return { [dayKey(new Date(2026, 8, 4 + offset))]: { words, recordings, recordingSeconds } };
}

function story(...buckets: DailyBuckets[]) {
  return getInsightsStory(Object.assign({}, ...buckets), NOW, 'en-US');
}

describe('getInsightsStory', () => {
  it('says nothing on a new install, so the empty charts carry the invitation', () => {
    expect(story()).toBeNull();
  });

  it('points to the last dictation when the week is quiet', () => {
    expect(story(day(-12, 300, 60))).toEqual({
      lead: 'Nothing dictated in the last 7 days.',
      support: 'Your last dictation was on August 23.',
    });
  });

  it('leads with words and the typing time they saved', () => {
    // 3,810 words at 40 wpm is 95.25 minutes of typing, less 10 minutes speaking.
    expect(story(day(0, 1810, 300), day(-2, 2000, 300))?.lead)
      .toBe('You dictated 3,810 words in the last 7 days, saving about 85 minutes of typing.');
    // 100 minutes typed, 5 spoken: past an hour and a half, so hours to the nearest half.
    expect(story(day(0, 4000, 300))?.lead)
      .toBe('You dictated 4,000 words in the last 7 days, saving about 1.5 hours of typing.');
    expect(story(day(0, 1000, 300))?.lead)
      .toBe('You dictated 1,000 words in the last 7 days, saving about 20 minutes of typing.');
  });

  it('drops the saving when it rounds to less than a minute', () => {
    expect(story(day(0, 1, 2))).toEqual({ lead: 'You dictated 1 word in the last 7 days.' });
    expect(story(day(0, 30, 60))?.lead).toBe('You dictated 30 words in the last 7 days.');
  });

  it('uses the singular minute', () => {
    expect(story(day(0, 80, 60))?.lead).toBe('You dictated 80 words in the last 7 days, saving about 1 minute of typing.');
  });

  it('compares with the week before when the change is meaningful', () => {
    expect(story(day(0, 600), day(-8, 400))?.support).toBe('50% more words than the week before.');
    expect(story(day(0, 300), day(-8, 400))?.support).toBe('25% fewer words than the week before.');
  });

  it('ignores small changes and names the busiest day instead', () => {
    expect(story(day(-3, 500), day(-1, 100), day(-9, 580))?.support).toBe('Busiest on Tuesday.');
    expect(story(day(0, 500), day(-1, 100))?.support).toBe('Busiest today.');
    expect(story(day(0, 50), day(-1, 100))?.support).toBe('Busiest yesterday.');
  });

  it('names no busiest day for a single active day or a tie', () => {
    expect(story(day(-2, 500))?.support).toBeUndefined();
    expect(story(day(-2, 500), day(-4, 500))?.support).toBeUndefined();
  });

  it('keeps day 7 in this week and day 8 in the week before, matching the chart', () => {
    expect(story(day(-6, 100))?.lead).toBe('You dictated 100 words in the last 7 days, saving about 3 minutes of typing.');
    expect(story(day(-7, 100))?.lead).toBe('Nothing dictated in the last 7 days.');
  });

  it('skips days with no recordings even when a stale word count remains', () => {
    expect(story(day(-1, 100, 0, 0))).toBeNull();
  });
});
