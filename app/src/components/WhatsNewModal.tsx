import { defaultButtonKeyDown } from '../lib/defaultButton';
import { useEffect, useRef } from 'react';
import { ReleaseNotes, SheetHeader } from './ui/Sheet';
import { motion, useReducedMotion } from 'motion/react';
import type { CompletedUpdate } from '../lib/updater';

interface WhatsNewModalProps {
  update: CompletedUpdate | null;
  onDismiss: () => void;
}

export function WhatsNewModal({ update, onDismiss }: WhatsNewModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const shouldReduceMotion = useReducedMotion();

  useEffect(() => {
    if (!update) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onDismissRef.current();
      } else if (event.key === 'Tab') {
        const focusable = Array.from(
          dialogRef.current?.querySelectorAll<HTMLElement>(
            'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ) ?? [],
        );
        if (focusable.length === 0) return;

        event.preventDefault();
        const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
        const nextIndex = event.shiftKey
          ? (currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1)
          : (currentIndex === focusable.length - 1 ? 0 : currentIndex + 1);
        focusable[nextIndex]?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const focusTimer = setTimeout(() => doneRef.current?.focus(), 60);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      clearTimeout(focusTimer);
      previouslyFocused?.focus();
    };
  }, [update]);

  if (!update) return null;

  return (
    <div
      className="dialog-backdrop sheet-backdrop fixed inset-0 z-50 flex items-center justify-center p-5"
      onClick={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      <motion.div
        ref={dialogRef}
        role="dialog" onKeyDown={defaultButtonKeyDown}
        aria-modal="true"
        aria-labelledby="whats-new-title"
        tabIndex={-1}
        initial={shouldReduceMotion ? false : { opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: shouldReduceMotion ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
        className="dialog-popover sheet sheet-wide whats-new-dialog"
      >
        <SheetHeader titleId="whats-new-title" title="What’s new in Murmur" detail={`Version ${update.version}`} />

        <div className="sheet-body">
          {update.notes.trim()
            ? <ReleaseNotes notes={update.notes} />
            : <p className="sheet-text">Fixes and improvements.</p>}
        </div>

        <div className="sheet-actions">
          <button
            ref={doneRef} data-default-button
            type="button"
            onClick={onDismiss}
            className="sheet-button sheet-primary"
          >
            Continue
          </button>
        </div>
      </motion.div>
    </div>
  );
}
