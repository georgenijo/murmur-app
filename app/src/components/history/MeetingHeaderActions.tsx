import { useRef, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { ChevronRight, Copy, Ellipsis, Share } from 'lucide-react';
import { MEETING_EXPORT_FORMATS, type MeetingReviewExportFormat } from '../../lib/meetings';
import { activateDestructiveMenuKey } from '../../lib/keyboardShortcuts';

interface MeetingHeaderActionsProps {
  active: boolean;
  busy: boolean;
  calendarDisabled: boolean;
  retainedAudio: boolean;
  bundleBusy: boolean;
  onRename: () => void;
  onCalendar: () => void;
  onSpeakers: () => void;
  onCopyTranscript: () => void;
  onCopy: (format: MeetingReviewExportFormat) => void;
  onExport: (format: MeetingReviewExportFormat) => void;
  onBundle: () => void;
  onDelete?: () => void;
}

function Popup({ children, submenu = false, finalFocus }: { children: ReactNode; submenu?: boolean; finalFocus?: () => HTMLElement | boolean }) {
  return <Menu.Portal><Menu.Positioner side={submenu ? 'right' : 'bottom'} align={submenu ? 'start' : 'end'} sideOffset={6} className="z-50">
    <Menu.Popup finalFocus={finalFocus} className="ui-menu-popup meeting-action-menu">{children}</Menu.Popup>
  </Menu.Positioner></Menu.Portal>;
}

/** One quiet toolbar: three borderless icon buttons of the same 28pt shape,
 * like Notes and Mail. Names live in accessible labels and tooltips.
 * All menu items dispatch the same local export/naming handlers as the workspace. */
export function MeetingHeaderActions(props: MeetingHeaderActionsProps) {
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const focusAfterClose = useRef<string | null>(null);
  const formats = (action: MeetingHeaderActionsProps['onCopy']) => MEETING_EXPORT_FORMATS.map((format) => (
    <Menu.Item key={format.value} className="ui-menu-item" disabled={props.active && (format.value === 'srt' || format.value === 'vtt')} onClick={() => action(format.value)}>{format.label}</Menu.Item>
  ));
  return <div ref={actionsRef} className="meeting-header-actions">
    <button type="button" className="ui-icon-button meeting-toolbar-button meeting-copy" aria-label="Copy transcript" title="Copy transcript" onClick={props.onCopyTranscript}>
      <Copy aria-hidden="true" strokeWidth={1.8} />
    </button>
    <Menu.Root>
      <Menu.Trigger className="ui-icon-button meeting-toolbar-button meeting-export" aria-label="Export" title="Export"><Share aria-hidden="true" strokeWidth={1.8} /></Menu.Trigger>
      <Popup>{formats(props.onExport)}
        <p className="ui-menu-label whitespace-normal">
          {props.active
            ? 'Captions are available when this meeting finishes.'
            : 'One caption per recorded speech segment, with saved speaker names. Untranscribed sections are marked.'}
        </p>
        {props.retainedAudio && <><Menu.Separator className="ui-menu-separator" />
          <Menu.Item className="ui-menu-item" disabled={props.active || props.busy || props.bundleBusy} onClick={props.onBundle}>Export with audio…</Menu.Item>
        </>}
      </Popup>
    </Menu.Root>
    {!props.busy && <Menu.Root onOpenChange={(open) => {
      if (open) focusAfterClose.current = null;
    }}>
      <Menu.Trigger ref={moreTriggerRef} aria-label="More meeting actions" title="More" className="ui-icon-button meeting-toolbar-button meeting-more"><Ellipsis aria-hidden="true" strokeWidth={1.8} /></Menu.Trigger>
      <Popup finalFocus={() => {
        const workspace = actionsRef.current?.closest('.meeting-workspace');
        return focusAfterClose.current ? workspace?.querySelector<HTMLElement>(focusAfterClose.current) ?? moreTriggerRef.current ?? true : true;
      }}>
        <Menu.Item className="ui-menu-item" onClick={() => { focusAfterClose.current = 'form[aria-label="Name meeting"] input'; props.onRename(); }}>Rename…</Menu.Item>
        <Menu.Item className="ui-menu-item" disabled={props.calendarDisabled} onClick={() => { focusAfterClose.current = '.meeting-detail-header-panel input:not(:disabled), .meeting-detail-header-panel button:not(:disabled), form[aria-label="Name meeting"] input:not(:disabled)'; props.onCalendar(); }}>Name from calendar…</Menu.Item>
        <Menu.Item className="ui-menu-item" onClick={() => { focusAfterClose.current = '.meeting-speakers input'; props.onSpeakers(); }}>Edit speakers…</Menu.Item>
        <Menu.SubmenuRoot>
          <Menu.SubmenuTrigger className="ui-menu-item">Copy as <ChevronRight aria-hidden="true" className="ml-auto h-4 w-4" /></Menu.SubmenuTrigger>
          <Popup submenu>{formats(props.onCopy)}</Popup>
        </Menu.SubmenuRoot>
        {props.onDelete && <><Menu.Separator className="ui-menu-separator" />
          <Menu.Item className="ui-menu-item" data-variant="destructive"
            onKeyDownCapture={activateDestructiveMenuKey} onClick={(event) => { if (event.detail <= 1) props.onDelete?.(); }}>Delete meeting</Menu.Item>
        </>}
      </Popup>
    </Menu.Root>}
  </div>;
}
