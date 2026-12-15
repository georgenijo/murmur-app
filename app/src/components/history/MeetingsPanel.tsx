import { MurmurWave } from '../ui/MurmurWave';
import { NO_TEXT_ASSIST } from '../../lib/textAssist';
import { MEETING_SEARCH_FIELD_LABELS } from '../../lib/meetings';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { echoCancellationNotice, formatMeetingDuration, meetingErrorMessage, formatMeetingTimestamp } from '../../lib/meetings';
import { formatDayTime, formatTime } from '../../lib/dates';
import { historyDayKey, historyDayLabel } from '../../lib/history';
import type { useMeetings } from '../../lib/hooks/useMeetings';
import { meetingCapturePresentation } from './meetingCapturePresentation';
import { MeetingReviewWorkspace } from './MeetingReviewWorkspace';
import { useMeetingAudio } from '../../lib/hooks/useMeetingAudio';
import {
  AnimatedDropdown,
  AnimatedDropdownContent,
  AnimatedDropdownItem,
  AnimatedDropdownSeparator,
  AnimatedDropdownTrigger,
} from '@/components/ui/animated-dropdown/animated-dropdown';
import { Button } from '../ui/FormControls';
import HoldToDeleteButton from '@/components/ui/hold-to-delete-button/hold-to-delete-button';
import { InlineNotice } from '../ui/Notice';

interface MeetingsPanelProps {
  meetings: ReturnType<typeof useMeetings>;
  playbackBusy: boolean;
  trashCount?: number;
  meetingTrashCount?: number;
  onOpenTrash?: () => void;
  onTrashMeeting?: (id: string) => Promise<unknown>;
  onClearMeetings?: () => Promise<boolean>;
}

const CHANNEL_EXPLAINER = 'Me comes from your microphone; Them comes from Mac playback. If your own voice is played through speakers, it can also appear as Them.';
const SEARCH_DEBOUNCE_MS = 250;

/** A start this slow is almost always waiting on the macOS System Audio prompt. */
const SLOW_START_HINT_MS = 3_000;

function phaseLabel(phase: ReturnType<typeof useMeetings>['status']['phase'], elapsedMs: number): string {
  if (phase === 'starting' && elapsedMs >= SLOW_START_HINT_MS) return 'Waiting for macOS. If it asks to record system audio, choose Allow.';
  if (phase === 'starting') return 'Connecting both channels…';
  if (phase === 'recording') return 'Recording';
  if (phase === 'stopping') return 'Stopping capture…';
  if (phase === 'processing') return 'Finishing pending transcript chunks…';
  if (phase === 'failed') return 'Meeting stopped';
  return 'Meeting capture is idle';
}

const meetingTime = formatTime;

export function MeetingsPanel({ meetings, playbackBusy, trashCount = 0, meetingTrashCount = 0, onOpenTrash, onTrashMeeting, onClearMeetings }: MeetingsPanelProps) {
  const [query, setQuery] = useState(meetings.appliedQuery);
  const statusRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<HTMLDivElement>(null);
  const sourcesRef = useRef<HTMLDivElement>(null);
  const [statusWrapped, setStatusWrapped] = useState(false);
  const [permissionBusy, setPermissionBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [listMenuOpen, setListMenuOpen] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = ['starting', 'recording', 'stopping'].includes(meetings.status.phase);
  const processing = meetings.status.phase === 'processing';
  const captureBusy = active || processing || playbackBusy;
  const meetingAudio = useMeetingAudio({
    sessionId: meetings.detail?.session.retainAudio === true
      ? meetings.detail.session.id
      : null,
    captureBusy,
  });
  const visibleSegments = meetings.detail?.segments ?? (
    meetings.status.sessionId ? meetings.liveSegments.filter((segment) => segment.sessionId === meetings.status.sessionId) : []
  );
  const failure = meetings.permission === 'denied' && meetings.status.errorCode === 'system_audio_permission_denied' ? null : meetingErrorMessage(meetings.status.errorCode);
  const echoCancellationStatus = echoCancellationNotice(meetings.status.echoCancellation);
  const sessions = meetings.page.sessions;
  const { refresh, appliedQuery } = meetings;

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  // Search as you type; Enter still searches immediately.
  useEffect(() => {
    if (query.trim() === appliedQuery) return;
    searchTimerRef.current = setTimeout(() => void refresh(query), SEARCH_DEBOUNCE_MS);
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, [query, appliedQuery, refresh]);

  const showNotice = (message: string) => {
    setNotice(message);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setNotice(null), 3500);
  };

  const requestPermission = async () => {
    setPermissionBusy(true);
    try {
      const status = await meetings.requestPermission();
      if (status === 'granted') showNotice('System Audio access is ready.');
    } finally {
      setPermissionBusy(false);
    }
  };

  const deleteSelected = async () => {
    const id = meetings.detail?.session.id;
    if (!id || captureBusy) return;
    meetingAudio.invalidate();
    await (onTrashMeeting ?? meetings.remove)(id);
  };

  const clearAll = async () => {
    setListMenuOpen(false);
    meetingAudio.invalidate();
    if (await (onClearMeetings ?? meetings.clear)()) {
      showNotice('All meeting transcripts deleted from this Mac.');
    }
  };

  const showPermissionHint = meetings.permission !== 'granted' && meetings.permission !== 'unsupported' && !active && !processing;
  const detail = meetings.detail;
  const detailCapture = detail ? meetingCapturePresentation(detail.session.id, meetings.status) : null;

  const denied = meetings.permission === 'denied' && !active && !processing;
  const empty = !meetings.loading && sessions.length === 0 && !appliedQuery && !detail && !active && !processing;
  // Idle capture has nothing to report: the row only appears for live capture,
  // a denied permission, or an access check, like a Finder status bar.
  const quietIdle = !denied && meetings.status.phase === 'idle';
  // With no meetings yet, the access note lives in the empty state instead of a lone status row.
  const showStatusbar = !quietIdle || (showPermissionHint && !empty);
  useLayoutEffect(() => {
    const status = statusRef.current;
    const phase = phaseRef.current;
    const sources = sourcesRef.current;
    if (!status || !phase || !sources) return;
    const syncWrapped = () => setStatusWrapped(sources.getBoundingClientRect().top >= phase.getBoundingClientRect().bottom);
    syncWrapped();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncWrapped);
    observer.observe(status);
    observer.observe(phase);
    observer.observe(sources);
    return () => observer.disconnect();
  }, [denied, quietIdle, showStatusbar]);

  const startAction = denied ? (
    <Button size="sm" onClick={() => void meetings.start()} className="meetings-start">Start meeting</Button>
  ) : (
    <button type="button" disabled={processing || meetings.status.phase === 'stopping'}
      onClick={() => void (active ? meetings.stop() : meetings.start())}
      className="ui-dashboard-action meetings-start" data-action="primary" data-tone={active ? 'danger' : 'default'}>
      {meetings.status.phase === 'stopping' ? 'Stopping…' : active ? 'Stop meeting' : processing ? 'Finishing…' : 'Start meeting'}
    </button>
  );

  const listMenu = (onOpenTrash || (sessions.length > 0 && !active && !processing)) && (
    <AnimatedDropdown open={listMenuOpen} onOpenChange={setListMenuOpen}>
      <AnimatedDropdownTrigger className="history-export-trigger" aria-label="More meeting history actions">
        <span aria-hidden="true" className="leading-none">···</span>
      </AnimatedDropdownTrigger>
      <AnimatedDropdownContent align="end" side="bottom" className="history-export-menu min-w-56">
        {onOpenTrash && <>
          <AnimatedDropdownItem onClick={() => { setListMenuOpen(false); onOpenTrash(); }}>Trash ({trashCount})</AnimatedDropdownItem>
          <AnimatedDropdownSeparator />
        </>}
        <HoldToDeleteButton
          label="Hold to delete all meetings"
          confirmLabel="Click again to delete all meetings"
          holdDuration={1200}
          onDelete={() => void clearAll()}
          disabled={active || processing || (sessions.length === 0 && meetingTrashCount === 0)}
          className="h-auto min-h-(--ui-menu-row) w-full min-w-0 justify-start gap-2 rounded-(--ui-radius-menu-item) px-2 py-1 shadow-none"
        />
      </AnimatedDropdownContent>
    </AnimatedDropdown>
  );

  return (
    <div className="meetings-panel flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="meetings-page-header">
        <h1 id="meetings-view-title">Notetaker</h1>
        {!empty && startAction}
        {listMenu}
        {denied && <button type="button" className="ui-dashboard-action" data-action="primary" onClick={() => void meetings.openSystemAudioPreferences()}>Open System Settings…</button>}
      </header>
      {showStatusbar && <div ref={statusRef} className="meetings-statusbar" data-denied={denied} data-quiet={quietIdle} data-wrapped={statusWrapped}>
        {!quietIdle && <div ref={phaseRef} className="meetings-phase">
          <span aria-hidden="true" className="meetings-phase-dot" data-phase={denied ? 'denied' : meetings.status.phase} />
          <p>{denied ? "Screen & System Audio Recording is off. Murmur can't capture what other people say until you allow it." : phaseLabel(meetings.status.phase, meetings.status.elapsedMs)}</p>
          {!denied && meetings.status.elapsedMs > 0 && <span className="meetings-elapsed">{formatMeetingTimestamp(meetings.status.elapsedMs)}</span>}
        </div>}
        {!denied && <div ref={sourcesRef} className="meetings-statusbar-detail" title={quietIdle ? undefined : CHANNEL_EXPLAINER}>
          {!quietIdle && <>
            <span className="meetings-source" data-channel="me" data-active={meetings.status.microphoneActive}><span aria-hidden="true" className="meetings-source-dot" />Microphone</span>
            <span className="meetings-source" data-channel="them" data-active={meetings.status.systemAudioActive}><span aria-hidden="true" className="meetings-source-dot" />System audio</span>
            <span className="ui-visually-hidden">{CHANNEL_EXPLAINER}</span>
          </>}
          {showPermissionHint && <span className="meetings-permission-hint">
            <span>Other speakers need Mac audio access</span>
            <Button size="xs" disabled={permissionBusy} onClick={() => void requestPermission()} className="meetings-check-access">{permissionBusy ? 'Waiting…' : 'Check access'}</Button>
          </span>}
        </div>}
      </div>}
      {(failure || meetings.error || echoCancellationStatus) && (
        <div className="meetings-alerts">
          {(failure || meetings.error) && (
            <InlineNotice tone="error">{failure ?? meetings.error}</InlineNotice>
          )}
          {echoCancellationStatus && (
            <InlineNotice tone="warning">{echoCancellationStatus}</InlineNotice>
          )}
        </div>
      )}
      {empty ? <section className="meetings-first-meeting" aria-labelledby="meetings-empty-title"><div>
        <MurmurWave className="meetings-first-meeting-glyph" />
        <h2 id="meetings-empty-title">No meetings yet</h2>
        <p>Start one when a call begins. Both sides are transcribed on this Mac.</p>
        {startAction}
        {showPermissionHint && <small>macOS asks for audio access the first time.</small>}
      </div></section> : <div className="meetings-split">
        <aside className="meetings-list-column" aria-label="Saved meetings">
          <div className="meetings-list-toolbar">
            <label className="meetings-search">
              <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-on-surface-variant" />
              <input
                type="search"
                {...NO_TEXT_ASSIST}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
                    void refresh(query);
                  }
                  if (event.key === 'Escape' && query) {
                    event.preventDefault();
                    setQuery('');
                  }
                }}
                placeholder="Search meetings"
                aria-label="Search meetings"
              />
            </label>
          </div>
          <div className="meetings-list">
            {meetings.loading && sessions.length === 0 && <p className="p-3 text-xs text-on-surface-variant">Loading meetings…</p>}
            {!meetings.loading && sessions.length === 0 && (
              <p className="p-3 text-xs leading-relaxed text-on-surface-variant">
                {appliedQuery
                  ? 'No meetings match this search. Try another word or clear the search.'
                  : 'No meetings yet.'}
              </p>
            )}
            {sessions.map((session, index) => {
              const showDay = index === 0 || historyDayKey(session.startedAtMs) !== historyDayKey(sessions[index - 1].startedAtMs);
              const selected = detail?.session.id === session.id;
              const capture = meetingCapturePresentation(session.id, meetings.status);
              const matches = meetings.page.searchMatches[session.id] ?? [];
              // An untitled meeting leads with what was said, the way a note takes its first
              // line: a column of identical "Meeting" titles tells the rows apart by nothing.
              const leadsWithPreview = !session.title && !capture && Boolean(session.preview);
              return (
                <Fragment key={session.id}>
                  {showDay && <p className="meetings-day-label">{historyDayLabel(session.startedAtMs)}</p>}
                  <button
                    type="button"
                    onClick={() => void meetings.select(session.id)}
                    aria-current={selected || undefined}
                    className="meetings-row" data-live={capture !== null}
                  >
                    <span className="meetings-row-title" data-untitled={!session.title} data-lead={leadsWithPreview || undefined}>
                      <span className="meetings-row-title-text" title={session.title || undefined}>{leadsWithPreview ? session.preview : session.title || 'Meeting'}</span>
                      {session.status !== 'complete' && session.status !== 'active' && (
                        <span className="meetings-row-status" data-status={session.status}>{session.status === 'failed' ? 'Failed' : 'Interrupted'}</span>
                      )}
                    </span>
                    <span className="meetings-row-time">{meetingTime(session.startedAtMs)}</span>
                    {!leadsWithPreview && (
                      <span className="meetings-row-preview">
                        {capture ? <>{capture.phase === 'recording' && <span className="meetings-live-dot" aria-hidden="true" />}{capture.summary}</> : session.preview || `${session.segmentCount} transcript ${session.segmentCount === 1 ? 'segment' : 'segments'}`}
                      </span>
                    )}
                    {!capture && <span className="meetings-row-duration">{formatMeetingDuration(session.durationMs)}</span>}
                    {matches.length > 0 && (
                      <span className="meetings-row-matches">
                        Matches: {matches.map((field) => MEETING_SEARCH_FIELD_LABELS[field]).join(', ')}
                      </span>
                    )}
                  </button>
                </Fragment>
              );
            })}
            {meetings.hasMore && (
              <button
                type="button"
                className="ui-text-button"
                data-placement="list-end"
                disabled={meetings.loading || meetings.loadingMore || query.trim() !== appliedQuery}
                onClick={() => void meetings.loadMore()}
              >
                Show older meetings
              </button>
            )}
            <p role="status" className="ui-visually-hidden">
              {meetings.loadingMore
                ? 'Loading more meetings…'
                : `${sessions.length} ${sessions.length === 1 ? 'meeting' : 'meetings'} shown`}
            </p>
          </div>
        </aside>

        <section className="meetings-detail-column" aria-label="Meeting detail">
          {detail ? (
            <MeetingReviewWorkspace
              meetings={meetings}
              segments={visibleSegments}
              captureBusy={captureBusy}
              meetingAudio={meetingAudio}
              onNotice={showNotice}
              headerMeta={detailCapture
                ? detailCapture.summary
                : [formatDayTime(detail.session.startedAtMs),
                  formatMeetingDuration(detail.session.durationMs),
                  !detail.session.retainAudio
                    ? 'Transcript only'
                    : meetingAudio.status === 'unavailable' && meetingAudio.unavailableReason !== 'notFinished'
                      ? 'No retained audio'
                      : 'Audio kept'].filter(Boolean).join(' · ')}
              onDelete={() => void deleteSelected()}
            />
          ) : (
            <div className="grid h-full place-items-center p-8 text-center">
              <div>
                <p className="text-sm font-semibold text-on-surface">Select a meeting</p>
                <p className="mt-1 max-w-xs text-xs leading-relaxed text-on-surface-variant">
                  Pick one on the left to read its transcript.
                </p>
              </div>
            </div>
          )}
        </section>
      </div>}
      {notice && <p role="status" className="meetings-notice">{notice}</p>}
    </div>
  );
}
