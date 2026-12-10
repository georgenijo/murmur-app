import type { ReactNode } from 'react';
import { X } from 'lucide-react';

/** Severity for a main-window notice. Only `warning` (needs you) and `error` (real failure) get colour. */
export type NoticeTone = 'neutral' | 'warning' | 'error';

export function NoticeGlyph({ children }: { children: ReactNode }) {
  return <span className="ui-notice-glyph" aria-hidden="true">{children}</span>;
}

export function NoticeDismiss({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="ui-icon-button shrink-0">
      <X aria-hidden="true" strokeWidth={2} />
    </button>
  );
}
