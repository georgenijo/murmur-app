import { Menu } from '@base-ui/react/menu';
import { invoke } from '@tauri-apps/api/core';
import { ArrowDownToLine, CheckCircle2, FolderOpen, X } from 'lucide-react';
import { useState } from 'react';

export interface SavedExport { path: string; message: string }

function filename(path: string) {
  return path.split('/').pop();
}

export function RecentMeetingExports({ paths, onOpen }: { paths: string[]; onOpen: (path: string) => void }) {
  if (!paths.length) return null;
  return <Menu.Root>
    <Menu.Trigger className="ui-icon-button" aria-label="Recent exports"><ArrowDownToLine aria-hidden="true" /></Menu.Trigger>
    <Menu.Portal><Menu.Positioner align="end" sideOffset={6} className="z-50">
      <Menu.Popup className="ui-menu-popup">
        <Menu.Group>
          <Menu.GroupLabel className="ui-menu-label">Recent exports</Menu.GroupLabel>
          {paths.map(path => <Menu.Item key={path} className="ui-menu-item" title={path} onClick={() => onOpen(path)}>
            <span className="truncate">{filename(path)}</span>
          </Menu.Item>)}
        </Menu.Group>
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>;
}

export function MeetingExportNotice({ saved, onDismiss }: { saved: SavedExport; onDismiss: () => void }) {
  const [failed, setFailed] = useState(false);
  const open = async (reveal: boolean) => {
    try {
      await invoke('open_meeting_export', { path: saved.path, reveal });
      onDismiss();
    } catch {
      setFailed(true);
    }
  };
  return <div className="almanac-export" role="status">
    <CheckCircle2 aria-hidden="true" />
    <button type="button" className="almanac-filename" onClick={() => void open(false)} title={saved.path}>
      <strong>{filename(saved.path)}</strong>
      <span>{failed ? 'Could not open this file. Check its location or export again.' : saved.message}</span>
    </button>
    <button type="button" className="ui-form-button" onClick={() => void open(false)}>Open</button>
    <button type="button" className="ui-text-button" onClick={() => void open(true)}><FolderOpen aria-hidden="true" />Show in Finder</button>
    <button type="button" className="ui-icon-button" aria-label="Dismiss export notification" onClick={onDismiss}><X aria-hidden="true" /></button>
  </div>;
}
