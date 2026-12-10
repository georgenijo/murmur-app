import type { HTMLAttributes, ReactNode } from 'react';
import { CircleAlert, Info, TriangleAlert, X } from 'lucide-react';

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

const TONE_GLYPH = { neutral: Info, warning: TriangleAlert, error: CircleAlert } as const;

interface InlineNoticeProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  tone?: NoticeTone;
  /** Replaces the tone's default glyph. */
  glyph?: ReactNode;
  /** Optional bold lead line; `children` become its quieter detail. */
  title?: ReactNode;
  /** At most one or two trailing actions, rendered after the text. */
  actions?: ReactNode;
}

/**
 * The compact notice row for content areas (Settings cards, Notetaker): the
 * same glyph, hairline and neutral text as main-window notices, without the
 * floating shadow. Long text wraps; only the glyph carries severity.
 */
export function InlineNotice({ tone = 'neutral', glyph, title, actions, children, className = '', role, ...rest }: InlineNoticeProps) {
  const Glyph = TONE_GLYPH[tone];
  return (
    <div
      role={role ?? (tone === 'error' ? 'alert' : 'status')}
      data-tone={tone}
      className={`ui-notice ui-inline-notice ${className}`}
      {...rest}
    >
      <NoticeGlyph>{glyph ?? <Glyph strokeWidth={2} />}</NoticeGlyph>
      <div className="ui-notice-text" data-wrap="">
        {title && <p className="ui-notice-title">{title}</p>}
        {title ? <div className="ui-notice-detail">{children}</div> : children}
      </div>
      {actions && <div className="ui-inline-notice-actions">{actions}</div>}
    </div>
  );
}
