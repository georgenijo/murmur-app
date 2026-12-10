import type { MeetingSegment } from '../../lib/meetings';

/**
 * A pause longer than this starts a new paragraph even when the same person
 * keeps talking, so a timestamp is never far from the words it dates.
 */
export const TURN_PAUSE_MS = 30_000;

/**
 * Whether each segment continues the paragraph above it: the same speaker
 * (channel and diarized voice), neither line a speaker echo, and no long pause.
 * A continuation shows no speaker or time label of its own; its row keeps its
 * id, accessible name and playback, so search and audio still work per line.
 */
export function meetingTurnContinuations(segments: readonly MeetingSegment[]): boolean[] {
  return segments.map((segment, index) => {
    const previous = segments[index - 1];
    if (!previous) return false;
    return previous.speaker === segment.speaker
      && (previous.remoteSpeakerId ?? null) === (segment.remoteSpeakerId ?? null)
      && previous.echoOfSegmentId == null
      && segment.echoOfSegmentId == null
      && segment.startMs - previous.endMs <= TURN_PAUSE_MS;
  });
}
