import type { HTMLAttributes } from 'react';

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
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      {...interaction}
      aria-atomic="true"
      data-testid={tone === 'error' ? 'main-error-banner' : 'trash-undo-notice'}
      className={tone === 'error' ? 'main-error-banner' : 'trash-undo-notice'}
    >
      <p className={`min-w-0 flex-1 break-words text-[length:var(--ui-font-caption)] leading-5 ${tone === 'error' ? 'text-error' : 'text-on-surface'}`}>
        {message}
      </p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          disabled={actionBusy}
          className="ui-dashboard-action h-7 shrink-0 px-2.5 text-[length:var(--ui-font-caption)] disabled:cursor-wait disabled:opacity-60"
        >
          {actionBusy ? 'Trying…' : actionLabel}
        </button>
      )}
      {onDismiss && <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss error"
        className="ui-icon-button -mr-1 -mt-1 h-7 w-7 shrink-0 text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M5 5l10 10M15 5L5 15" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>}
    </div>
  );
}
