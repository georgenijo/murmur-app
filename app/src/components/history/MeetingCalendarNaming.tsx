import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatDayTime, formatTime } from '../../lib/dates';
import {
  getCalendarPermissionStatus,
  getMeetingCalendarEvents,
  openCalendarPreferences,
  requestCalendarPermission,
  resetCalendarPermission,
  type CalendarEventCandidate,
  type CalendarPermissionState,
} from '../../lib/calendar';

type PickerState =
  | { kind: 'closed' }
  | { kind: 'loading' }
  | { kind: 'unavailable'; message: string; permission: CalendarPermissionState | null }
  | { kind: 'choosing'; events: CalendarEventCandidate[]; selectedToken: string | null }
  | { kind: 'applying'; events: CalendarEventCandidate[]; selectedToken: string };

interface MeetingCalendarNamingProps {
  sessionId: string;
  disabled: boolean;
  onApply: (sessionId: string, selectionToken: string) => Promise<boolean>;
  onManualNaming: () => void;
  onNotice: (message: string) => void;
  renderTrigger?: (lookup: () => void, disabled: boolean) => ReactNode;
}

function formatEventTimeRange(event: CalendarEventCandidate): string {
  // Same-day events name the day once: `Aug 31, 2:30 PM – 3:00 PM`.
  const sameDay = new Date(event.startMs).toDateString() === new Date(event.endMs).toDateString();
  return `${formatDayTime(event.startMs)} – ${sameDay ? formatTime(event.endMs) : formatDayTime(event.endMs)}`;
}

export function MeetingCalendarNaming({ sessionId, disabled, onApply, onManualNaming, onNotice, renderTrigger }: MeetingCalendarNamingProps) {
  const [state, setState] = useState<PickerState>({ kind: 'closed' });
  const generation = useRef(0);
  const pickerRef = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (state.kind === 'choosing') pickerRef.current?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)')?.focus();
  }, [state.kind]);
  useEffect(() => () => { generation.current += 1; }, []);
  useEffect(() => {
    if (disabled) {
      generation.current += 1;
      setState({ kind: 'closed' });
    }
  }, [disabled]);

  const close = () => {
    generation.current += 1;
    setState({ kind: 'closed' });
  };

  const lookup = async () => {
    if (disabled) return;
    const ticket = ++generation.current;
    setState({ kind: 'loading' });
    try {
      let permission = await getCalendarPermissionStatus();
      if (ticket !== generation.current) return;
      if (permission === 'notDetermined') permission = await requestCalendarPermission();
      if (ticket !== generation.current) return;
      if (permission !== 'granted') {
        setState({ kind: 'unavailable', permission, message: permission === 'unsupported'
          ? 'Calendar lookup is unavailable on this Mac. You can name this meeting manually.'
          : 'Calendar access is not allowed. Enable it in System Settings, or name this meeting manually.' });
        onManualNaming();
        return;
      }
      const events = await getMeetingCalendarEvents(sessionId);
      if (ticket !== generation.current) return;
      setState({ kind: 'choosing', events, selectedToken: null });
    } catch {
      if (ticket !== generation.current) return;
      setState({ kind: 'unavailable', permission: null, message: 'Calendar events could not be read. Try again, or name this meeting manually.' });
      onManualNaming();
    }
  };

  const apply = async () => {
    if (disabled || state.kind !== 'choosing' || !state.selectedToken) return;
    const ticket = ++generation.current;
    setState({ kind: 'applying', events: state.events, selectedToken: state.selectedToken });
    const saved = await onApply(sessionId, state.selectedToken);
    if (ticket !== generation.current) return;
    if (saved) {
      setState({ kind: 'closed' });
      onNotice('Meeting named from calendar.');
    } else {
      setState({ kind: 'unavailable', permission: null, message: 'The event may have changed. Look it up again, or name this meeting manually.' });
      onManualNaming();
    }
  };

  const openSettings = async () => {
    try { await openCalendarPreferences(); } catch { onNotice('Calendar settings could not be opened. Open System Settings, then Privacy & Security, then Calendars.'); }
  };

  const reset = async () => {
    const ticket = ++generation.current;
    setState({ kind: 'loading' });
    try {
      await resetCalendarPermission();
      if (ticket !== generation.current) return;
      setState({ kind: 'closed' });
      onNotice('Calendar access reset. Choose Name from calendar to request access again.');
    } catch {
      if (ticket !== generation.current) return;
      setState({ kind: 'unavailable', permission: 'denied', message: 'Calendar access could not be reset. Check System Settings, or keep naming meetings manually.' });
    }
  };

  const picking = state.kind === 'choosing' || state.kind === 'applying';
  return (
    <div className="contents text-xs">
      {renderTrigger ? renderTrigger(() => void lookup(), disabled || state.kind === 'loading' || state.kind === 'applying') : <button type="button" disabled={disabled || state.kind === 'loading' || state.kind === 'applying'} onClick={() => void lookup()} className="ui-form-button meeting-header-action">{state.kind === 'loading' ? 'Reading calendar…' : 'Name from calendar…'}</button>}
      {state.kind === 'unavailable' && (
        <div role="status" className="meeting-detail-header-panel space-y-2 text-xs text-on-surface-variant">
          <p>{state.message}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onManualNaming} className="ui-form-button meeting-header-action" data-tone="accent">Name manually</button>
            {state.permission !== 'unsupported' && <button type="button" onClick={() => void openSettings()} className="ui-form-button meeting-header-action">Open Calendar settings…</button>}
            {state.permission === 'denied' && <button type="button" onClick={() => void reset()} className="ui-form-button meeting-header-action">Reset Calendar access…</button>}
          </div>
        </div>
      )}
      {picking && (
        <fieldset ref={pickerRef} disabled={disabled || state.kind === 'applying'} aria-busy={state.kind === 'applying'} className="meeting-detail-header-panel space-y-2 text-xs">
          <legend className="font-medium text-on-surface">Choose an overlapping event</legend>
          {state.events.length === 0 ? <p className="text-on-surface-variant">No calendar events overlap this meeting. You can still name it manually.</p> : (
            <>
              <p className="text-on-surface-variant">Only the title and attendee names of the event you apply will be saved.</p>
              <div className="meeting-calendar-events">
                {state.events.map((event) => (
                  <label key={event.selectionToken} className="meeting-calendar-event">
                    <input type="radio" name={`calendar-event-${sessionId}`} checked={state.selectedToken === event.selectionToken} onChange={() => setState({ kind: 'choosing', events: state.events, selectedToken: event.selectionToken })} />
                    <span className="min-w-0 break-words">
                      <span className="block font-medium text-on-surface">{event.title}</span>
                      <span className="block text-on-surface-variant">{formatEventTimeRange(event)}</span>
                      {event.attendees.length > 0 && <span className="block text-on-surface-variant">Attendees: {event.attendees.join(', ')}</span>}
                    </span>
                  </label>
                ))}
              </div>
            </>
          )}
          <div className="flex gap-2">
            <button type="button" disabled={!state.selectedToken} onClick={() => void apply()} className="ui-form-button meeting-header-action" data-tone="accent">{state.kind === 'applying' ? 'Applying…' : 'Apply event'}</button>
            <button type="button" onClick={close} className="ui-form-button meeting-header-action">Cancel calendar lookup</button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
