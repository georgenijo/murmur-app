import { MurmurWave } from '../ui/MurmurWave';
import { NO_TEXT_ASSIST } from '../../lib/textAssist';
import { createPortal } from 'react-dom';
import { MeetingRows, MeetingWeek, shiftDay, weekOf } from './MeetingAlmanac';
import { MeetingExportNotice, RecentMeetingExports, type SavedExport } from './MeetingExports';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Mic, Search, Square, X } from 'lucide-react';
import { echoCancellationNotice, copySavedTranscript, formatMeetingDuration, meetingErrorMessage, formatMeetingTimestamp } from '../../lib/meetings';
import { formatDayTime } from '../../lib/dates';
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
  historyTools?: HTMLElement | null;
  onInputSettings?: () => void;
  trashCount?: number;
  meetingTrashCount?: number;
  onOpenTrash?: () => void;
  onTrashMeeting?: (id: string) => Promise<unknown>;
  onClearMeetings?: () => Promise<boolean>;
  windowedTranscript?: boolean;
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


export function MeetingsPanel({ meetings, playbackBusy, historyTools, onInputSettings, trashCount = 0, meetingTrashCount = 0, onOpenTrash, onTrashMeeting, onClearMeetings, windowedTranscript }: MeetingsPanelProps) {
  const [query, setQuery] = useState(meetings.appliedQuery);
  const { calendarDay: day, setCalendarDay: setDay } = meetings;
  const [searching, setSearching] = useState(Boolean(meetings.appliedQuery));
  const [saved, setSaved] = useState<SavedExport | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchOrigin = useRef<HTMLButtonElement | null>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const lastRead = useRef<string | null>(null);
  const copyTicket = useRef(0);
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
  const failure = meetings.permission === 'denied' && meetings.status.errorCode === 'system_audio_permission_denied' ? null : meetingErrorMessage(meetings.status.errorCode);
  const echoCancellationStatus = echoCancellationNotice(meetings.status.echoCancellation);
  const sessions = meetings.page.sessions;
  const { refresh, appliedQuery } = meetings;
  const selected = shiftDay(day ?? sessions[0]?.startedAtMs ?? Date.now(), 0);
  const results = Boolean(appliedQuery);
  const visible = results ? sessions : sessions.filter(s => shiftDay(s.startedAtMs, 0) === selected);
  const oldest = sessions[sessions.length - 1]?.startedAtMs;
  const partialWeek = !results && meetings.hasMore && oldest !== undefined && shiftDay(oldest, 0) >= weekOf(selected)[0];
  const partialDay = partialWeek && shiftDay(oldest, 0) >= selected;
  const detailId = meetings.detail?.session.id;

  useLayoutEffect(() => {
    if (detailId) {
      ++copyTicket.current;
      lastRead.current = detailId;
      backRef.current?.focus();
    } else if (lastRead.current) {
      const rows = listRef.current?.querySelectorAll<HTMLButtonElement>('.meetings-row');
      const previous = Array.from(rows ?? []).find(row => row.dataset.meetingId === lastRead.current);
      (previous ?? searchRef.current ?? listRef.current)?.focus();
      lastRead.current = null;
    }
  }, [detailId]);

  useEffect(() => () => { ++copyTicket.current; }, []);

  const copyRow = async (id: string) => {
    const ticket = ++copyTicket.current;
    try {
      await copySavedTranscript(id, () => ticket === copyTicket.current);
      if (ticket === copyTicket.current) showNotice('Meeting transcript copied.');
    } catch {
      if (ticket === copyTicket.current) showNotice('Could not copy this transcript. Try again.');
    }
  };

  const toggleSearch = (trigger?: HTMLButtonElement) => {
    const opening = !searching || !!detailId;
    if (opening) searchOrigin.current = trigger ?? null;
    void meetings.select(null);
    setSearching(opening);
    if (!opening) {
      setQuery('');
      (searchOrigin.current?.isConnected ? searchOrigin.current : searchToggle.current)?.focus();
      searchOrigin.current = null;
    } else requestAnimationFrame(() => searchRef.current?.focus());
  };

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

  const showNotice = (message: string, path?: string) => {
    setSaved(path ? { message, path } : null);
    if (path) {
      setNotice(null);
      return;
    }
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
  const startAction = denied ? (
    <Button size="sm" onClick={() => void meetings.start()} className="meetings-start">Start meeting</Button>
  ) : (
    <button type="button" disabled={(!active && playbackBusy) || processing || meetings.status.phase === 'stopping'}
      onClick={() => void (active ? meetings.stop() : meetings.start())}
      className="ui-dashboard-action meetings-start" data-action="primary" data-tone={active ? 'danger' : 'default'}>
      {active ? <Square aria-hidden="true" fill="currentColor" /> : !empty && <MurmurWave />}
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

  const statusBar = showStatusbar && <div className="meetings-statusbar" data-denied={denied} data-quiet={quietIdle}>
    {!quietIdle && <div className="meetings-phase">
      <span aria-hidden="true" className="meetings-phase-dot" data-phase={denied ? 'denied' : meetings.status.phase} />
      <p>{denied ? "Screen & System Audio Recording is off. Murmur can't capture what other people say until you allow it." : phaseLabel(meetings.status.phase, meetings.status.elapsedMs)}</p>
      {!denied && (meetings.status.elapsedMs > 0 || meetings.status.phase === 'recording') && <span className="meetings-elapsed">{formatMeetingTimestamp(meetings.status.elapsedMs)}</span>}
    </div>}
    {!denied && <div className="meetings-statusbar-detail" title={quietIdle ? undefined : CHANNEL_EXPLAINER}>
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
  </div>;

  const tools = <>
    {!empty && <button type="button" className="ui-icon-button" ref={searchToggle} aria-label="Search meetings" aria-expanded={searching && !detail} onClick={event => toggleSearch(event.currentTarget)}><Search aria-hidden="true" /></button>}
    <RecentMeetingExports paths={meetings.recentExports} onOpen={path => showNotice('Saved on this Mac', path)} />
    {listMenu}
  </>;
  const searchField = searching && <div className="meetings-search">
    <Search aria-hidden="true" />
    <input type="search" ref={searchRef} {...NO_TEXT_ASSIST} value={query}
      onChange={event => { void meetings.select(null); setQuery(event.target.value); }}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
          void refresh(query);
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          if (query) setQuery('');
          else toggleSearch();
        }
      }}
      placeholder="Search all meetings" aria-label="Search meetings" />
    <button type="button" className="ui-icon-button" aria-label="Close search" onClick={() => toggleSearch()}><X aria-hidden="true" /></button>
  </div>;
  return (
    <div className="meetings-panel flex min-h-0 flex-1 flex-col" data-review={!!detail}>
      {historyTools ? createPortal(tools, historyTools) : <div className="almanac-tools">{tools}</div>}
      {(detail || empty || results) && <h1 id="meetings-view-title" className="ui-visually-hidden">Meetings</h1>}
      {detail && <header className="almanac-back">
        <button type="button" className="ui-text-button" ref={backRef} onClick={() => void meetings.select(null)}>
          <ArrowLeft aria-hidden="true" />All meetings
        </button>
        {!active && !processing && startAction}
      </header>}
      {denied && <button type="button" className="ui-dashboard-action self-start" data-action="primary" onClick={() => void meetings.openSystemAudioPreferences()}>Open System Settings…</button>}
      {!active && !processing && statusBar}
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
      </div></section> : detail ? (
        <section className="meetings-detail-column" aria-label="Meeting detail">
          <MeetingReviewWorkspace
            meetings={meetings}
            segments={detail.segments}
            captureBusy={captureBusy}
            meetingAudio={meetingAudio}
            onNotice={showNotice}
            onExportSaved={showNotice}
            headerMeta={detailCapture
              ? formatDayTime(detail.session.startedAtMs)
              : [formatDayTime(detail.session.startedAtMs),
                formatMeetingDuration(detail.session.durationMs),
                !detail.session.retainAudio
                  ? 'Transcript only'
                  : meetingAudio.status === 'unavailable' && meetingAudio.unavailableReason !== 'notFinished'
                    ? 'No retained audio'
                    : 'Audio kept'].filter(Boolean).join(' · ')}
            onDelete={() => void deleteSelected()}
            windowedTranscript={windowedTranscript}
          />
        </section>
      ) : (
        <>
          {searchField}
          {!results && <MeetingWeek day={selected} sessions={sessions} partial={partialWeek} onDay={next => { void meetings.select(null); setDay(next); }} />}
          <div className="meetings-list" ref={listRef} tabIndex={-1} key={results ? 'search' : selected}>
            {meetings.loading && sessions.length === 0 ? <p>Loading meetings…</p> :
              <MeetingRows rows={visible} matches={meetings.page.searchMatches} partial={partialDay} searching={results} status={meetings.status}
                onRead={session => { if (!results) setDay(shiftDay(session.startedAtMs, 0)); void meetings.select(session.id); }}
                onCopy={id => void copyRow(id)} />}
            {(results || partialWeek) && meetings.hasMore && (
              <button type="button" className="ui-text-button" data-placement="list-end"
                disabled={meetings.loading || meetings.loadingMore || query.trim() !== appliedQuery}
                onClick={() => void meetings.loadMore()}>Show older meetings</button>
            )}
            <p role="status" className="ui-visually-hidden">
              {meetings.loadingMore ? 'Loading more meetings…' : `${visible.length} ${visible.length === 1 ? 'meeting' : 'meetings'} shown`}
            </p>
          </div>
        </>
      )}
      {!empty && (!detail || active || processing) && <div className="almanac-dock">
        {active || processing ? <>
          {statusBar}
          {!detailCapture && meetings.status.sessionId && <button type="button" className="ui-text-button"
            onClick={() => void meetings.select(meetings.status.sessionId)}>Live transcript</button>}
          {startAction}
        </> : <>
          {onInputSettings && <button type="button" className="almanac-input" aria-label="Microphone settings" onClick={onInputSettings}>
            <Mic aria-hidden="true" /><ChevronDown aria-hidden="true" />
          </button>}
          {startAction}
          <button type="button" className="almanac-find" onClick={event => toggleSearch(event.currentTarget)}><Search aria-hidden="true" />Find meeting</button>
        </>}
      </div>}
      {notice && <p role="status" className="meetings-notice">{notice}</p>}
      {saved && <MeetingExportNotice key={saved.path} saved={saved} onDismiss={() => setSaved(current => current === saved ? null : current)} />}
    </div>
  );
}
