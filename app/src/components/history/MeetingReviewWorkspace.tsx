import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { useMeetings } from '../../lib/hooks/useMeetings';
import { ChevronDown } from 'lucide-react';
import { MeetingHeaderActions } from './MeetingHeaderActions';
import { meetingCapturePresentation } from './meetingCapturePresentation';
import { MeetingMetadataEditor } from './MeetingMetadataEditor';
import { meetingTurnContinuations } from './meetingTranscriptTurns';
import {
  formatBundleSize,
  formatMeetingTranscript,
  formatMeetingTimestamp,
  MEETING_EXPORT_FORMATS,
  type MeetingBundlePreview,
  type MeetingReviewExportFormat,
  type MeetingSegment,
  type MeetingSpeakerLabels,
  type RemoteSpeakerLabel,
} from '../../lib/meetings';
import type { MeetingAudioController } from '../../lib/hooks/useMeetingAudio';
import { MeetingAudioPlayer } from './MeetingAudioPlayer';

interface MeetingReviewWorkspaceProps {
  meetings: ReturnType<typeof useMeetings>;
  segments: MeetingSegment[];
  captureBusy: boolean;
  meetingAudio?: MeetingAudioController;
  onNotice: (message: string) => void;
  onExportSaved?: (message: string, path: string) => void;
  /** Session facts shown under the meeting title. */
  headerMeta?: string;
  onDelete?: () => void;
}

interface WorkspaceActivation {
  readonly sessionId: string;
}

const TranscriptRow = memo(function TranscriptRow({ segment, continues, display, onPlaySegment, playable, playbackDisabled }: {
  segment: MeetingSegment;
  /** Same speaker as the row above: read as one paragraph under that row's label. */
  continues: boolean;
  display: string;
  onPlaySegment?: (target: { speaker: MeetingSegment['speaker']; startMs: number }) => void;
  playable: boolean;
  playbackDisabled?: boolean;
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
          {segment.status === 'final' ? segment.text : segment.status === 'pending' ? 'Transcript pending…' : 'Transcription failed.'}
        </p>
      </div>
    </article>
  );
});

function isSpeakerEcho(segment: MeetingSegment): boolean {
  return segment.echoOfSegmentId != null;
}

export function MeetingReviewWorkspace({ meetings, segments: allSegments, captureBusy, meetingAudio, onNotice, onExportSaved, headerMeta, onDelete }: MeetingReviewWorkspaceProps) {
  const detail = meetings.detail!;
  const capture = meetingCapturePresentation(detail.session.id, meetings.status);
  // A Me line the microphone re-recorded from the speakers stays hidden unless
  // the reader asks for it; the stored segment and its audio are untouched.
  const [echoesShownFor, setEchoesShownFor] = useState<string | null>(null);
  const showEchoes = echoesShownFor === detail.session.id;
  const echoCount = useMemo(
    () => allSegments.reduce((count, segment) => count + (isSpeakerEcho(segment) ? 1 : 0), 0),
    [allSegments],
  );
  const segments = useMemo(
    () => (showEchoes || echoCount === 0 ? allSegments : allSegments.filter((segment) => !isSpeakerEcho(segment))),
    [allSegments, showEchoes, echoCount],
  );
  const activeWorkspace = useRef<WorkspaceActivation | null>(null);
  const [labelDrafts, setLabelDrafts] = useState<Partial<MeetingSpeakerLabels>>({});
  const [remoteSpeakerDrafts, setRemoteSpeakerDrafts] = useState<Partial<Record<number, string>>>({});
  const speakersRef = useRef<HTMLDetailsElement>(null);
  const [bundlePlan, setBundlePlan] = useState<{ sessionId: string; preview: MeetingBundlePreview; format: MeetingReviewExportFormat } | null>(null);
  const format = bundlePlan?.format ?? 'markdown';
  const captions = format === 'srt' || format === 'vtt';
  const [bundleBusy, setBundleBusy] = useState(false);
  const { labels, remoteSpeakers } = detail;
  const draftLabels = {
    me: labelDrafts.me ?? labels.me,
    them: labelDrafts.them ?? labels.them,
  };
  const draftRemoteSpeakers = remoteSpeakers.map((speaker) => ({
    ...speaker,
    label: remoteSpeakerDrafts[speaker.speakerId] ?? speaker.label,
  }));

  const discardSpeakerDrafts = useCallback(() => {
    setLabelDrafts({});
    setRemoteSpeakerDrafts({});
  }, []);
  useEffect(discardSpeakerDrafts, [detail.session.id, discardSpeakerDrafts]);

  const closeSpeakers = useCallback((restoreFocus: boolean) => {
    const details = speakersRef.current;
    if (!details?.open) return;
    details.open = false;
    if (restoreFocus) details.querySelector('summary')?.focus();
  }, []);
  const cancelSpeakers = useCallback((restoreFocus: boolean) => {
    discardSpeakerDrafts();
    closeSpeakers(restoreFocus);
  }, [closeSpeakers, discardSpeakerDrafts]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && speakersRef.current?.open) cancelSpeakers(true);
    };
    const onPointerDown = (event: Event) => {
      const details = speakersRef.current;
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) cancelSpeakers(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [cancelSpeakers]);

  useLayoutEffect(() => {
    const activation: WorkspaceActivation = { sessionId: detail.session.id };
    activeWorkspace.current = activation;
    return () => {
      if (activeWorkspace.current === activation) activeWorkspace.current = null;
    };
  }, [detail.session.id]);

  const isCurrentWorkspace = (activation: WorkspaceActivation | null) => (
    activation !== null && activeWorkspace.current === activation
  );

  const saveLabels = async () => {
    const activation = activeWorkspace.current;
    const sessionId = detail.session.id;
    const submitted = draftLabels;
    const saved = await meetings.saveReview({
      sessionId,
      expectedReviewRevision: detail.review?.revision ?? null,
      base: { kind: 'labels_only' },
      labels: submitted,
      document: null,
    });
    if (saved && isCurrentWorkspace(activation)) {
      setLabelDrafts((current) => {
        const next = { ...current };
        if (current.me === submitted.me) delete next.me;
        if (current.them === submitted.them) delete next.them;
        return next;
      });
      closeSpeakers(true);
      onNotice('Speaker labels saved on this Mac.');
    }
  };

  const saveRemoteSpeaker = async (speaker: RemoteSpeakerLabel) => {
    const activation = activeWorkspace.current;
    const sessionId = detail.session.id;
    if (
      await meetings.renameRemoteSpeaker(sessionId, speaker.speakerId, speaker.label)
      && isCurrentWorkspace(activation)
    ) {
      setRemoteSpeakerDrafts((current) => {
        if (current[speaker.speakerId] !== speaker.label) return current;
        const next = { ...current };
        delete next[speaker.speakerId];
        return next;
      });
      onNotice(`${speaker.label.trim()} saved for this meeting.`);
    }
  };

  const copy = async (selectedFormat: MeetingReviewExportFormat = 'markdown') => {
    const activation = activeWorkspace.current;
    const sessionId = detail.session.id;
    if (await meetings.copy(sessionId, selectedFormat) && isCurrentWorkspace(activation)) {
      onNotice(`Meeting ${selectedFormat === 'srt' || selectedFormat === 'vtt' ? 'captions' : 'transcript'} copied as ${selectedFormat}.`);
    }
  };

  const copyTranscript = async () => {
    const activation = activeWorkspace.current;
    const text = formatMeetingTranscript(detail.session.title, segments, labels, remoteSpeakers);
    if (await meetings.copyTranscript(text) && isCurrentWorkspace(activation)) onNotice('Meeting transcript copied.');
  };

  const exportReview = async (selectedFormat: MeetingReviewExportFormat) => {
    const activation = activeWorkspace.current;
    const sessionId = detail.session.id;
    const path = await meetings.exportReview(sessionId, detail.session.startedAtMs, selectedFormat);
    if (path && isCurrentWorkspace(activation)) {
      const message = `Meeting ${selectedFormat === 'srt' || selectedFormat === 'vtt' ? 'captions' : 'transcript'} exported as ${selectedFormat}.`;
      if (onExportSaved) onExportSaved(message, path);
      else onNotice(message);
    }
  };

  const planBundle = async () => {
    const activation = activeWorkspace.current;
    const sessionId = detail.session.id;
    setBundleBusy(true);
    const preview = await meetings.previewBundle(sessionId);
    setBundleBusy(false);
    if (preview && isCurrentWorkspace(activation)) setBundlePlan({ sessionId, preview, format: 'markdown' });
  };

  const exportBundle = async () => {
    const activation = activeWorkspace.current;
    const sessionId = detail.session.id;
    setBundleBusy(true);
    const saved = await meetings.exportBundle(sessionId, detail.session.startedAtMs, format);
    setBundleBusy(false);
    if (!saved || !isCurrentWorkspace(activation)) return;
    setBundlePlan(null);
    const { includedSegments, omittedSegments } = saved.receipt;
    const message = omittedSegments > 0
      ? `Meeting exported with ${includedSegments} audio segments; ${omittedSegments} unavailable segments are listed in manifest.json.`
      : `Meeting exported with ${includedSegments} audio segments.`;
    if (onExportSaved) onExportSaved(message, saved.path);
    else onNotice(message);
  };

  const continuations = useMemo(() => meetingTurnContinuations(segments), [segments]);
  const speakerSummary = useMemo(
    () => [labels.me, labels.them, ...remoteSpeakers.map((speaker) => speaker.label)].filter(Boolean).join(', '),
    [labels.me, labels.them, remoteSpeakers],
  );
  const remoteSpeakerMap = useMemo(() => {
    const map = new Map<number, string>();
    for (let i = 0; i < remoteSpeakers.length; i += 1) {
      map.set(remoteSpeakers[i].speakerId, remoteSpeakers[i].label);
    }
    return map;
  }, [remoteSpeakers]);
  const segmentDisplays = useMemo(() => segments.map((segment) => {
    if (segment.speaker === 'me') return labels.me;
    if (segment.remoteSpeakerId === null) return labels.them;
    return remoteSpeakerMap.get(segment.remoteSpeakerId) ?? labels.them;
  }), [segments, labels.me, labels.them, remoteSpeakerMap]);
  const speakerColumnWidth = useMemo(() => {
    let maxWidth = 48;
    for (let i = 0; i < segments.length; i += 1) {
      const canonical = segments[i].speaker === 'me' ? 'Me' : 'Them';
      const display = segmentDisplays[i];
      const len = display === canonical ? display.length : display.length + canonical.length + 3;
      const w = len * 7;
      if (w > maxWidth) maxWidth = w;
    }
    return Math.min(120, maxWidth);
  }, [segments, segmentDisplays]);
  const playSegment = meetingAudio?.playSegment;
  const playbackDisabled = captureBusy
    || meetingAudio?.status === 'loading'
    || meetingAudio?.status === 'buffering'
    || meetingAudio?.status === 'unavailable'
    || meetingAudio?.status === 'error';

  return (
    <div className="meeting-workspace">
      <MeetingMetadataEditor
        key={detail.session.id}
        session={detail.session}
        disabled={captureBusy}
        onSave={meetings.saveMetadata}
        onApplyCalendar={meetings.applyCalendarEvent}
        onNotice={onNotice}
        meta={headerMeta}
        renderActions={(rename, calendar, calendarDisabled) => <MeetingHeaderActions
          active={detail.session.status === 'active'} busy={captureBusy} calendarDisabled={calendarDisabled}
          retainedAudio={detail.session.retainAudio} bundleBusy={bundleBusy}
          onRename={rename} onCalendar={calendar} onDelete={onDelete}
          onSpeakers={() => { if (speakersRef.current) { speakersRef.current.open = true; speakersRef.current.querySelector('input')?.focus(); } }}
          onCopyTranscript={() => void copyTranscript()} onCopy={(value) => void copy(value)} onExport={(value) => void exportReview(value)} onBundle={() => void planBundle()}
        />}
      />

      {detail.session.retainAudio && meetingAudio ? (
        <MeetingAudioPlayer audio={meetingAudio} captureBusy={captureBusy} />
      ) : null}

      {bundlePlan && bundlePlan.sessionId === detail.session.id && (
        <section aria-label="Export with audio" className="meeting-quiet-note leading-relaxed">
          <label className="meeting-export-format">Format
            <select aria-label="Meeting audio bundle format" value={format} disabled={bundleBusy} onChange={(event) => {
              const option = MEETING_EXPORT_FORMATS.find((candidate) => candidate.value === event.target.value);
              if (option) setBundlePlan({ ...bundlePlan, format: option.value });
            }}>
              {MEETING_EXPORT_FORMATS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <p role="status">
            The .zip holds the {captions ? 'captions' : 'transcript'} as {format}, {bundlePlan.preview.audioSegments} audio segments ({formatBundleSize(bundlePlan.preview.audioBytes)}), and a manifest. Audio is saved exactly as recorded.
          </p>
          {bundlePlan.preview.unavailableSegments > 0 && (
            <p role="alert" className="mt-1 text-error">
              {bundlePlan.preview.unavailableSegments} retained audio segments are missing and will be left out. The manifest lists them, so the bundle is incomplete.
            </p>
          )}
          {bundlePlan.preview.audioBytes > bundlePlan.preview.maxAudioBytes && (
            <p role="alert" className="mt-1 text-error">
              This is over the {formatBundleSize(bundlePlan.preview.maxAudioBytes)} bundle limit. Use Export… for the {captions ? 'captions' : 'transcript'} on its own.
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={bundleBusy || captureBusy || bundlePlan.preview.audioBytes > bundlePlan.preview.maxAudioBytes} onClick={() => void exportBundle()} className="ui-form-button meeting-header-action" data-tone="accent">Choose location…</button>
            <button type="button" disabled={bundleBusy} onClick={() => setBundlePlan(null)} className="ui-form-button meeting-header-action">Cancel</button>
          </div>
        </section>
      )}

      <section
        className="meeting-transcript"
        aria-labelledby="meeting-transcript-title"
        style={{ '--meeting-speaker-column': `${speakerColumnWidth}px` } as CSSProperties}
      >
        <div className="meeting-transcript-header">
          <h3 id="meeting-transcript-title">Transcript</h3>
          {echoCount > 0 && <button
            type="button"
            className="meeting-echo-toggle"
            aria-pressed={showEchoes}
            title="Lines your microphone picked up from the speakers. They are left out of copies and exports."
            onClick={() => setEchoesShownFor(showEchoes ? null : detail.session.id)}
          >{showEchoes ? 'Hide' : 'Show'} {echoCount} speaker {echoCount === 1 ? 'echo' : 'echoes'}</button>}
          <span className="flex-1" />
          <details ref={speakersRef} className="meeting-speakers">
            <summary className="ui-form-button meeting-header-action" onClick={() => { if (speakersRef.current?.open) discardSpeakerDrafts(); }}><span className="meeting-speakers-summary-text">Speakers: {speakerSummary}</span><ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" /></summary>
            <div className="meeting-speakers-panel">
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-32 flex-1 text-(length:--ui-font-caption) font-semibold text-on-surface">Me channel
                  <input aria-label="Me speaker label" value={draftLabels.me} maxLength={80} onChange={(event) => setLabelDrafts((current) => ({ ...current, me: event.target.value }))} className="meeting-field mt-1" />
                </label>
                <label className="min-w-32 flex-1 text-(length:--ui-font-caption) font-semibold text-on-surface">Them channel
                  <input aria-label="Them speaker label" value={draftLabels.them} maxLength={80} onChange={(event) => setLabelDrafts((current) => ({ ...current, them: event.target.value }))} className="meeting-field mt-1" />
                </label>
                <button type="button" onClick={() => void saveLabels()} className="ui-form-button meeting-header-action" data-tone="accent">Save labels</button>
              </div>
              {draftRemoteSpeakers.length > 0 && (
                <div className="mt-3 border-t border-[var(--ui-hairline)] pt-3">
                  <h4 className="text-xs font-semibold text-on-surface">Remote speakers</h4>
                  <p className="mt-1 text-(length:--ui-font-caption) text-on-surface-variant">Names apply only to this meeting. Uncertain passages remain {labels.them}.</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {draftRemoteSpeakers.map((speaker) => (
                      <label key={speaker.speakerId} className="text-(length:--ui-font-caption) font-semibold text-on-surface">
                        Speaker {speaker.speakerId}
                        <span className="mt-1 flex gap-2">
                          <input
                            aria-label={`Remote speaker ${speaker.speakerId} label`}
                            value={speaker.label}
                            maxLength={80}
                            onChange={(event) => setRemoteSpeakerDrafts((current) => ({
                              ...current,
                              [speaker.speakerId]: event.target.value,
                            }))}
                            className="meeting-field min-w-0 flex-1"
                          />
                          <button type="button" onClick={() => void saveRemoteSpeaker(speaker)} className="ui-form-button meeting-header-action" data-tone="accent">Save</button>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <button type="button" aria-label="Cancel speaker editing" onClick={() => cancelSpeakers(true)} className="ui-form-button meeting-header-action mt-2">Cancel</button>
            </div>
          </details>
        </div>
        {segments.length === 0 ? <p className="py-8 text-center text-xs text-on-surface-variant">{capture?.footer ?? 'No speech segments were saved.'}</p> : segments.map((segment, index) => <TranscriptRow key={segment.id} segment={segment} continues={continuations[index]} display={segmentDisplays[index]} onPlaySegment={playSegment} playable={Boolean(detail.session.retainAudio && playSegment && segment.audioAvailable)} playbackDisabled={playbackDisabled} />)}
        {segments.length > 0 && capture && <p className="meeting-listening" role="status">{capture.footer}</p>}
      </section>
    </div>
  );
}
