import { describe, expect, it } from 'vitest';
import {
  echoCancellationNotice,
  formatMeetingTranscript,
  formatMeetingTimestamp,
  meetingSegmentDisplayLabel,
  orderedMeetingSegments,
  type MeetingSegment,
} from './meetings';

function segment(id: number, startMs: number): MeetingSegment {
  return {
    id,
    sessionId: 'session',
    speaker: id % 2 === 0 ? 'me' : 'them',
    remoteSpeakerId: null,
    sequence: id,
    startMs,
    endMs: startMs + 500,
    status: 'final',
    text: `segment ${id}`,
    audioAvailable: false,
    errorCode: null,
  };
}

describe('meeting presentation', () => {
  it('orders cross-channel completions by capture time and bounds the live window', () => {
    const ordered = orderedMeetingSegments([
      segment(4, 4_000),
      segment(1, 1_000),
      segment(3, 3_000),
      segment(2, 2_000),
    ], 3);
    expect(ordered.map((item) => item.id)).toEqual([2, 3, 4]);
  });

  it('deduplicates an event that races a detail refresh', () => {
    const newer = { ...segment(2, 2_000), text: 'committed text' };
    const ordered = orderedMeetingSegments([segment(1, 1_000), segment(2, 2_000), newer], 10);
    expect(ordered.map((item) => item.id)).toEqual([1, 2]);
    expect(ordered[1].text).toBe('committed text');
  });

  it('formats long meeting-relative timestamps', () => {
    expect(formatMeetingTimestamp(62_000)).toBe('1:02');
    expect(formatMeetingTimestamp(3_662_000)).toBe('1:01:02');
  });

  it('distinguishes temporary echo recovery from terminal raw-audio fallback', () => {
    expect(echoCancellationNotice({
      state: 'recovering',
      reason: 'renderDiscontinuity',
      episode: 4,
      attempt: 2,
      maxAttempts: 3,
    })).toContain('attempt 2 of 3');
    expect(echoCancellationNotice({
      state: 'bypassed',
      reason: 'processingBacklog',
    })).toContain('rest of this meeting');
    expect(echoCancellationNotice({ state: 'active' })).toBeNull();
  });

  it('resolves remote labels without changing the canonical channel fallback', () => {
    const remote = { ...segment(1, 1_000), remoteSpeakerId: 2 };
    const microphone = { ...segment(2, 2_000), remoteSpeakerId: null };
    const labels = { me: 'George', them: 'Team' };
    const speakers = [{ speakerId: 2, label: 'Casey' }];

    expect(meetingSegmentDisplayLabel(remote, labels, speakers)).toBe('Casey');
    expect(meetingSegmentDisplayLabel({ ...remote, remoteSpeakerId: 3 }, labels, speakers)).toBe('Team');
    expect(meetingSegmentDisplayLabel(microphone, labels, speakers)).toBe('George');
  });
});

describe('formatMeetingTranscript', () => {
  const labels = { me: 'Me', them: 'Them' };
  it('is plain speaker lines in the given order, without export markup or None placeholders', () => {
    const text = formatMeetingTranscript(null, [segment(10, 10_000), segment(9, 12_000)], labels, []);
    expect(text).toBe('[0:10] Me: segment 10\n[0:12] Them: segment 9\n');
    expect(text).not.toMatch(/None|<a |Attendees|Title:/);
  });
  it('leads with the title when there is one and marks unfinished segments', () => {
    const pending = { ...segment(1, 1_000), status: 'pending' as const, text: '' };
    const failed = { ...segment(2, 2_000), status: 'failed' as const, text: '' };
    expect(formatMeetingTranscript('Standup', [pending, failed], labels, []))
      .toBe('Standup\n\n[0:01] Them: [transcription pending]\n[0:02] Me: [transcription failed]\n');
  });
});
