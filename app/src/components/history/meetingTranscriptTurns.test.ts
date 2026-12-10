import { describe, expect, it } from 'vitest';
import type { MeetingSegment } from '../../lib/meetings';
import { meetingTurnContinuations } from './meetingTranscriptTurns';

let nextId = 1;
function segment(speaker: 'me' | 'them', startMs: number, extra: Partial<MeetingSegment> = {}): MeetingSegment {
  return {
    id: nextId++, sessionId: 's', speaker, remoteSpeakerId: null, sequence: 0,
    startMs, endMs: startMs + 10_000, status: 'final', text: 'Synthetic line.',
    audioAvailable: false, errorCode: null, ...extra,
  };
}

describe('meetingTurnContinuations', () => {
  it('joins consecutive lines from one speaker into a paragraph', () => {
    expect(meetingTurnContinuations([
      segment('me', 0), segment('me', 12_000), segment('them', 24_000), segment('them', 36_000), segment('me', 48_000),
    ])).toEqual([false, true, false, true, false]);
  });

  it('starts a new paragraph after a long pause', () => {
    expect(meetingTurnContinuations([segment('me', 0), segment('me', 40_000), segment('me', 81_000)]))
      .toEqual([false, true, false]);
  });

  it('keeps different diarized voices on the system-audio channel apart', () => {
    expect(meetingTurnContinuations([
      segment('them', 0, { remoteSpeakerId: 1 }), segment('them', 12_000, { remoteSpeakerId: 2 }), segment('them', 24_000, { remoteSpeakerId: 2 }),
    ])).toEqual([false, false, true]);
  });

  it('never folds a speaker echo into a paragraph, or a line into an echo', () => {
    expect(meetingTurnContinuations([
      segment('me', 0), segment('me', 12_000, { echoOfSegmentId: 9 }), segment('me', 24_000),
    ])).toEqual([false, false, false]);
  });

  it('handles an empty transcript', () => {
    expect(meetingTurnContinuations([])).toEqual([]);
  });
});
