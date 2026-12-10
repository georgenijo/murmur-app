import type { HTMLAttributes } from 'react';
import { CircleAlert, Trash2 } from 'lucide-react';
import { NoticeDismiss, NoticeGlyph } from './ui/Notice';

interface MainErrorBannerProps {
  message: string;
  onDismiss?: () => void;
  tone?: 'error' | 'notice';
  interaction?: Pick<HTMLAttributes<HTMLDivElement>, 'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur'>;
  actionLabel?: string;
  actionBusy?: boolean;
  onAction?: () => void;
}

export function MainErrorBanner({
  message,
  onDismiss,
  tone = 'error',
  interaction,
  actionLabel,
  actionBusy = false,
  onAction,
}: MainErrorBannerProps) {
  const error = tone === 'error';
  return (
    <div
      role={error ? 'alert' : 'status'}
      {...interaction}
      aria-atomic="true"
      data-testid={error ? 'main-error-banner' : 'trash-undo-notice'}
      data-tone={error ? 'error' : 'neutral'}
      className={`ui-notice ${error ? 'main-error-banner' : 'trash-undo-notice'}`}
    >
      <NoticeGlyph>{error ? <CircleAlert strokeWidth={2} /> : <Trash2 strokeWidth={1.8} />}</NoticeGlyph>
      <p className="ui-notice-text min-w-0 break-words" data-wrap={error ? '' : undefined}>{message}</p>
      {actionLabel && onAction && (
        <button type="button" onClick={onAction} disabled={actionBusy} className="ui-notice-action shrink-0">
          {actionBusy ? 'Trying…' : actionLabel}
        </button>
      )}
      {onDismiss && <NoticeDismiss label="Dismiss error" onClick={onDismiss} />}
    </div>
  );
}
