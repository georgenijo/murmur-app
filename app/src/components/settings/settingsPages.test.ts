import { describe, expect, it } from 'vitest';
import { searchSettingsItems } from './settingsPages';

const targets = (query: string, notchPill = false) =>
  searchSettingsItems(query, true, notchPill).map((item) => item.target);

describe('searchSettingsItems', () => {
  it('finds the Insights preferences that moved off the Insights page', () => {
    expect(targets('daily goal')[0]).toBe('daily-goal');
    expect(targets('personal bests')[0]).toBe('insights-personal-bests');
    expect(targets('time of day')[0]).toBe('insights-dictation-hours');
    expect(targets('pace trend')[0]).toBe('insights-pace-trend');
    expect(targets('insights')).toEqual(expect.arrayContaining(['daily-goal', 'insights-personal-bests', 'insights-dictation-hours', 'insights-pace-trend']));
  });

  it('finds a setting by its on-screen label', () => {
    expect(targets('keep meeting audio')[0]).toBe('meeting-audio');
    expect(targets('Label remote speakers')[0]).toBe('meeting-speakers');
    expect(targets('keep transcripts by age')[0]).toBe('meeting-retention');
    expect(targets('apply preferred spellings')[0]).toBe('smart-correction');
    expect(targets('save transcription history')[0]).toBe('history');
    expect(targets('save audio to file')[0]).toBe('save-audio');
  });

  it('matches label words in any order and as a subset', () => {
    expect(targets('audio meeting keep')[0]).toBe('meeting-audio');
    expect(targets('remote speakers')).toContain('meeting-speakers');
    expect(targets('preferred spell')[0]).toBe('smart-correction');
    expect(targets('keep meeting video')).toEqual([]);
  });

  it('ranks the exact label above settings that merely contain its words', () => {
    expect(targets('Microphone')[0]).toBe('microphone');
    expect(targets('Microphone')).toEqual(expect.arrayContaining(['standby', 'standby-window']));
    expect(targets('Session limit')[0]).toBe('meeting-session-limit');
    expect(targets('Volume')[0]).toBe('sound-volume');
  });

  it('still finds settings by description and keyword words', () => {
    expect(targets('silence')).toContain('stop-on-silence');
    expect(targets('diarization')[0]).toBe('meeting-speakers');
  });

  it('lists the NotchPill setting only when NotchPill is installed', () => {
    expect(targets('mirror captions')).not.toContain('notchpill-mirror');
    expect(targets('mirror captions', true)[0]).toBe('notchpill-mirror');
  });
});
