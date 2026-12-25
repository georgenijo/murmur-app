import { memo } from 'react';
import { formatMeetingTimestamp, type MeetingSegment } from '../../lib/meetings';

export const TranscriptRow = memo(function TranscriptRow({ segment, continues, display, onPlaySegment, playable, playbackDisabled, continued, position, total }: {
  segment: MeetingSegment;
  /** Same speaker as the row above: read as one paragraph under that row's label. */
  continues: boolean;
  display: string;
  onPlaySegment?: (target: { speaker: MeetingSegment['speaker']; startMs: number }) => void;
  playable: boolean;
  playbackDisabled?: boolean;
  /** Windowed transcript only: the next row continues this one, whether or not it is mounted. */
  continued?: boolean;
  /** Windowed transcript only: place among all lines, for assistive technology. */
  position?: number;
  total?: number;
}) {
  const canonical = segment.speaker === 'me' ? 'Me' : 'Them';
  const echo = isSpeakerEcho(segment);
  const formattedTime = formatMeetingTimestamp(segment.startMs);
  return (
    <article
      id={`meeting-segment-${segment.id}`}
      tabIndex={-1}
      aria-label={`${canonical} channel, ${display}, at ${formattedTime}${echo ? ', speaker echo' : ''}`}
      className="meeting-transcript-row"
      data-echo={echo || undefined}
      data-continues={continues || undefined}
      data-continued={continued || undefined}
      aria-posinset={position}
      aria-setsize={total}
    >
      {playable && onPlaySegment ? (
        <button
          type="button"
          disabled={playbackDisabled}
          aria-label={`Play segment at ${formattedTime}, ${canonical} channel`}
          onClick={() => onPlaySegment({ speaker: segment.speaker, startMs: segment.startMs })}
          className="meeting-transcript-time"
          data-playable="true"
        >
          <span className="meeting-segment-play" aria-hidden="true">▶</span><span className="meeting-transcript-time-text">{formattedTime}</span>
        </button>
      ) : (
        <span className="meeting-transcript-time" aria-hidden={continues || undefined}>{continues ? null : formattedTime}</span>
      )}
      {continues ? <span className="meeting-transcript-speaker" data-speaker={segment.speaker} aria-hidden="true" /> : (
        <span className="meeting-transcript-speaker" data-speaker={segment.speaker} title={`${display} (${canonical})`}>
          {display}{display !== canonical && <span className="font-normal text-on-surface-variant"> ({canonical})</span>}
        </span>
      )}
      <div className="flex min-w-0 items-start gap-2">
        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-on-surface">
          {echo && <span className="meeting-echo-tag" title="Your microphone picked up this remote line from the speakers.">Speaker echo</span>}
          {transcriptRowText(segment)}
        </p>
      </div>
    </article>
  );
});

export function isSpeakerEcho(segment: MeetingSegment): boolean {
  return segment.echoOfSegmentId != null;
}

export function transcriptRowText(segment: MeetingSegment): string {
  if (segment.status === 'final') return segment.text;
  return segment.status === 'pending' ? 'Transcript pending…' : 'Transcription failed.';
}
