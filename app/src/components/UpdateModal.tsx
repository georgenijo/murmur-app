import { defaultButtonKeyDown } from '../lib/defaultButton';
import { useEffect, useRef } from 'react';
import { exit } from '@tauri-apps/plugin-process';
import { openUrl } from '@tauri-apps/plugin-opener';
import { motion, useReducedMotion } from 'motion/react';
import { ReleaseNotes, SheetHeader } from './ui/Sheet';
import type { UpdateStatus } from '../lib/updater';
import { cn } from '../lib/sona-utils';

export const LATEST_RELEASES_URL = 'https://github.com/georgenijo/murmur-app/releases/latest';

interface UpdateModalProps {
  status: UpdateStatus;
  onDownload: () => void;
  onRestart: () => void;
  onRetryCheck: () => void;
  onDismiss: () => void;
}

export function UpdateModal({
  status,
  onDownload,
  onRestart,
  onRetryCheck,
  onDismiss,
}: UpdateModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const primaryActionRef = useRef<HTMLButtonElement>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const shouldReduceMotion = useReducedMotion();
  const visible =
    status.phase === 'available' ||
    status.phase === 'preparing' ||
    status.phase === 'downloading' ||
    status.phase === 'ready' ||
    status.phase === 'restarting' ||
    status.phase === 'error';
  const canDismiss =
    (status.phase === 'available' || status.phase === 'ready' || status.phase === 'error') &&
    !status.isForced;

  useEffect(() => {
    if (!visible) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => { if (previouslyFocused?.isConnected) previouslyFocused.focus(); };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && canDismiss) {
        event.preventDefault();
        onDismissRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
      event.preventDefault();
      if (focusable.length === 0) {
        dialogRef.current?.focus();
        return;
      }

      const activeElement = document.activeElement;
      const currentIndex = activeElement instanceof HTMLElement
        ? focusable.indexOf(activeElement)
        : -1;
      const nextIndex = event.shiftKey
        ? (currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1)
        : (currentIndex === focusable.length - 1 ? 0 : currentIndex + 1);
      focusable[nextIndex]?.focus();
    };

    document.addEventListener('keydown', onKeyDown);
    const focusTimer = setTimeout(() => {
      if (primaryActionRef.current) primaryActionRef.current.focus();
      else dialogRef.current?.focus();
    }, 60);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      clearTimeout(focusTimer);
    };
  }, [canDismiss, status.phase, visible]);

  if (
    status.phase !== 'available' &&
    status.phase !== 'preparing' &&
    status.phase !== 'downloading' &&
    status.phase !== 'ready' &&
    status.phase !== 'restarting' &&
    status.phase !== 'error'
  ) {
    return null;
  }

  const isForced =
    (status.phase === 'available' || status.phase === 'ready' || status.phase === 'error') &&
    status.isForced;
  const isBusy =
    status.phase === 'preparing' ||
    status.phase === 'downloading' ||
    status.phase === 'restarting';
  const hasReleaseNotes = status.phase === 'available' && status.notes.trim().length > 0;
  const requiresReinstall = status.phase === 'error' && status.recovery === 'reinstall';
  const hasActions =
    status.phase === 'available' || status.phase === 'ready' || status.phase === 'error';
  const version = status.phase === 'error' ? null : status.version;
  const title =
    requiresReinstall
      ? 'Reinstall Murmur to update'
      : status.phase === 'available'
        ? isForced
          ? 'Required update'
          : 'Update available'
        : status.phase === 'preparing'
          ? 'Preparing update'
          : status.phase === 'downloading'
            ? 'Downloading update'
            : status.phase === 'ready'
              ? 'Ready to restart'
              : status.phase === 'restarting'
                ? 'Restarting Murmur'
                : 'Update failed';

  return (
    <div
      className="dialog-backdrop sheet-backdrop fixed inset-0 z-50 flex items-center justify-center p-5"
      onClick={(event) => {
        if (event.target === event.currentTarget && canDismiss) onDismiss();
      }}
    >
      <motion.div
        ref={dialogRef}
        role="dialog" onKeyDown={defaultButtonKeyDown}
        aria-modal="true"
        aria-labelledby="update-dialog-title"
        aria-busy={isBusy}
        tabIndex={-1}
        initial={shouldReduceMotion ? false : { opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: shouldReduceMotion ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
        className="dialog-popover sheet sheet-wide update-dialog"
      >
        <SheetHeader titleId="update-dialog-title" title={title} detail={version && `Version ${version}`} />

        <div className="sheet-body update-dialog-body">
          {isForced && <p className="sheet-text">Required to keep using Murmur.</p>}

          {hasReleaseNotes && status.phase === 'available' && <ReleaseNotes notes={status.notes} />}

          {(status.phase === 'preparing' || status.phase === 'restarting' || status.phase === 'downloading') && (
            <div className="sheet-progress">
              <div
                role="progressbar"
                aria-label={status.phase === 'downloading' ? 'Download progress' : title}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={status.phase === 'downloading' ? status.progress ?? undefined : undefined}
                className="sheet-progress-track"
              >
                <div
                  className={cn(
                    'sheet-progress-fill',
                    status.phase !== 'downloading' || status.progress === null ? 'is-indeterminate' : '',
                  )}
                  style={status.phase === 'downloading' && status.progress !== null ? { width: `${status.progress}%` } : undefined}
                />
              </div>
              {status.phase === 'downloading' && status.progress !== null && (
                <span className="sheet-progress-value">{Math.round(status.progress)}%</span>
              )}
            </div>
          )}

          {status.phase === 'ready' && (
            <p className="sheet-text">The update installs when Murmur restarts.</p>
          )}

          {status.phase === 'error' && (
            <>
              <p className="sheet-text">{status.message}</p>
              {status.stage === 'check' && (
                <p className="sheet-text sheet-text-quiet">
                  Or{' '}
                  <a
                    href={LATEST_RELEASES_URL}
                    onClick={(event) => {
                      event.preventDefault();
                      void openUrl(LATEST_RELEASES_URL);
                    }}
                  >
                    download the latest version manually
                  </a>
                  .
                </p>
              )}
            </>
          )}
        </div>

        {hasActions && (
          <div className="sheet-actions update-dialog-actions">
            {requiresReinstall ? (
              <>
                {!isForced && (
                  <button type="button" onClick={onDismiss} className="sheet-button sheet-secondary">
                    Later
                  </button>
                )}
                <button
                  ref={primaryActionRef}
                  type="button"
                  onClick={() => exit(0)}
                  className="sheet-button sheet-primary"
                >
                  Quit
                </button>

              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={isForced ? () => exit(0) : onDismiss}
                  className="sheet-button sheet-secondary"
                >
                  {isForced ? 'Quit' : 'Later'}
                </button>
                <button
                  ref={primaryActionRef}
                  type="button"
                  className="sheet-button sheet-primary"
                  onClick={
                    status.phase === 'available'
                      ? onDownload
                      : status.phase === 'ready'
                        ? onRestart
                        : status.stage === 'check'
                          ? onRetryCheck
                          : status.stage === 'install'
                            ? onDownload
                            : onRestart
                  }

                >
                  {status.phase === 'available'
                    ? 'Download update'
                    : status.phase === 'ready'
                      ? 'Restart now'
                      : 'Retry'}
                </button>

              </>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
}
