import { Menu } from '@base-ui/react/menu';
import { ChevronLeft, ChevronRight, Copy, Ellipsis, FileText } from 'lucide-react';
import { formatTime } from '../../lib/dates';
import { historyDayKey, historyDayLabel } from '../../lib/history';
import {
  formatMeetingDuration, MEETING_SEARCH_FIELD_LABELS, type MeetingPage,
  type MeetingRuntimeStatus, type MeetingSession,
} from '../../lib/meetings';
import { meetingCapturePresentation } from './meetingCapturePresentation';

const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const fullDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const month = new Intl.DateTimeFormat(undefined, { month: 'long' });

// Calendar arithmetic at local noon also works across 23- and 25-hour days.
export function shiftDay(timestamp: number, days: number) {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12).getTime();
}

export function weekOf(timestamp: number) {
  const monday = shiftDay(timestamp, -((new Date(timestamp).getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => shiftDay(monday, i));
}

// Eight illustrated phases, starting at the January 2000 new moon.
export function moonPhase(timestamp: number) {
  const cycle = (timestamp - Date.UTC(2000, 0, 6, 18, 14)) / (29.53059 * 86_400_000);
  return Math.round((cycle - Math.floor(cycle)) * 8) % 8;
}

export function MeetingWeek({ day, sessions, partial, onDay }: {
  day: number;
  sessions: MeetingSession[];
  partial: boolean;
  onDay: (timestamp: number) => void;
}) {
  const days = weekOf(day);
  const counts = new Map<string, number>();
  for (const session of sessions) {
    const key = historyDayKey(session.startedAtMs);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const today = shiftDay(Date.now(), 0);
  const latest = Math.max(today, shiftDay(sessions[0]?.startedAtMs ?? today, 0));
  const oldest = sessions[sessions.length - 1]?.startedAtMs;
  return (
    <>
      <header className="almanac-month">
        <h1 id="meetings-view-title">{month.format(day)} <span>{new Date(day).getFullYear()}</span></h1>
        {historyDayKey(day) !== historyDayKey(today) && (
          <button type="button" className="ui-text-button" onClick={() => onDay(today)}>Today</button>
        )}
      </header>
      <nav className="almanac-week" aria-label="Meeting dates">
        <button type="button" className="ui-icon-button" aria-label="Previous week"
          disabled={oldest === undefined || shiftDay(oldest, 0) >= days[0]}
          onClick={() => onDay(shiftDay(day, -7))}><ChevronLeft aria-hidden="true" /></button>
        {days.map((date) => {
          const count = counts.get(historyDayKey(date)) ?? 0;
          const selected = day === date;
          const incomplete = partial && oldest !== undefined && date <= shiftDay(oldest, 0);
          return <button type="button" key={date} className="almanac-date" aria-pressed={selected}
            aria-label={`${fullDay.format(date)}, ${count} ${count === 1 ? 'meeting' : 'meetings'}${incomplete ? ' loaded' : ''}`}
            aria-current={date === today ? 'date' : undefined}
            onClick={() => onDay(date)}>
            <span className="almanac-moon" aria-hidden="true" style={{ backgroundPositionX: `${moonPhase(date) * 100 / 7}%` }} />
            <span>{weekday.format(date)} <strong>{new Date(date).getDate()}</strong></span>
            <span className="almanac-dots" aria-hidden="true">{Array.from({ length: Math.min(3, count) }, (_, i) => <i key={i} />)}</span>
          </button>;
        })}
        <button type="button" className="ui-icon-button" aria-label="Next week" disabled={latest <= days[6]}
          onClick={() => onDay(Math.min(latest, shiftDay(day, 7)))}><ChevronRight aria-hidden="true" /></button>
      </nav>
      <h2 className="almanac-day">{fullDay.format(day)}</h2>
    </>
  );
}

interface MeetingRowsProps {
  rows: MeetingSession[];
  matches: MeetingPage['searchMatches'];
  partial: boolean;
  status: MeetingRuntimeStatus;
  searching: boolean;
  onRead: (session: MeetingSession) => void;
  onCopy: (id: string) => void;
}

export function MeetingRows({ rows, matches: searchMatches, partial, status, searching, onRead, onCopy }: MeetingRowsProps) {
  if (!rows.length) return <p className="almanac-empty">{searching
    ? 'No meetings match this search. Try another word or clear the search.'
    : partial ? 'Load older meetings to see this day.' : 'No meetings on this day.'}</p>;
  return rows.map((session, index) => {
    const capture = meetingCapturePresentation(session.id, status);
    const matches = searchMatches[session.id] ?? [];
    const lead = !session.title && !capture && Boolean(session.preview);
    const title = lead ? session.preview : session.title || 'Meeting';
    const speakers = session.attendees.join(' & ');
    const segmentCount = `${session.segmentCount} ${session.segmentCount === 1 ? 'segment' : 'segments'}`;
    return <div key={session.id}>
      {searching && (index === 0 || historyDayKey(session.startedAtMs) !== historyDayKey(rows[index - 1].startedAtMs)) &&
        <h2 className="meetings-day-label">{historyDayLabel(session.startedAtMs)}</h2>}
      <div className="almanac-row">
        <button type="button" className="meetings-row" data-meeting-id={session.id} data-live={!!capture} onClick={() => onRead(session)}>
          <span className="meetings-row-time">{formatTime(session.startedAtMs)}</span>
          <span className="meetings-row-title" data-untitled={!session.title} data-lead={lead || undefined}>
            <span className="meetings-row-title-text" title={title}>{title}</span>
            {session.status !== 'complete' && session.status !== 'active' && (
              <span className="meetings-row-status" data-status={session.status}>{session.status === 'failed' ? 'Failed' : 'Interrupted'}</span>
            )}
          </span>
          {!capture && <span className="almanac-signature" aria-hidden="true">{session.segmentCount > 0 && <svg viewBox="0 0 66 20">
            {Array.from({ length: 22 }, (_, i) => {
              const height = 1 + Math.abs(Math.sin(i * 1.83 + session.segmentCount) * Math.cos(i * 0.31)) * 8;
              return <path key={i} d={`M${i * 3 + 1} ${10 - height}v${height * 2}`} />;
            })}
          </svg>}</span>}
          {capture ? <span className="meetings-row-preview">{capture.phase === 'recording' && <i className="meetings-live-dot" />}{capture.label}</span> : <>
            <span className="almanac-attendees" title={speakers || undefined}>{speakers || segmentCount}</span>
            <span className="meetings-row-duration">{formatMeetingDuration(session.durationMs)}</span>
          </>}
          {matches.length > 0 && <span className="meetings-row-matches">Matches: {matches.map(field => MEETING_SEARCH_FIELD_LABELS[field]).join(', ')}</span>}
        </button>
        <Menu.Root>
          <Menu.Trigger className="ui-icon-button almanac-more" aria-label={`More actions for ${title}`}><Ellipsis aria-hidden="true" /></Menu.Trigger>
          <Menu.Portal><Menu.Positioner align="end" sideOffset={4} className="z-50">
            <Menu.Popup className="ui-menu-popup meeting-action-menu">
              <Menu.Item className="ui-menu-item" onClick={() => onCopy(session.id)}><Copy aria-hidden="true" />Copy transcript</Menu.Item>
              <Menu.Item className="ui-menu-item" onClick={() => onRead(session)}><FileText aria-hidden="true" />Open transcript</Menu.Item>
            </Menu.Popup>
          </Menu.Positioner></Menu.Portal>
        </Menu.Root>
      </div>
    </div>;
  });
}
