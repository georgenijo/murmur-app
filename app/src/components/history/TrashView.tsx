import { MurmurWave } from '../ui/MurmurWave';
import { useId, useState } from 'react';
import { formatDay } from '../../lib/dates';
import { Mic, Trash2 } from 'lucide-react';
import { Button } from '../ui/FormControls';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useDialogFocus } from '../../lib/hooks/useDialogFocus';
import type { TrashKind } from '../../lib/hooks/useTrashUndo';
import { DAY_MS, TRASH_DAYS, TRASH_LIFETIME_MS } from '../../lib/trash';

export interface TrashRow {
  id: string;
  kind: TrashKind;
  originalDateMs: number;
  deletedAtMs: number;
  preview: string;
}

interface TrashViewProps {
  items: TrashRow[];
  loading: boolean;
  error: string | null;
  onRestore: (item: TrashRow) => Promise<void>;
  onDelete: (item: TrashRow) => Promise<void>;
  onEmpty: () => Promise<void>;
  onClose: () => void;
  returnFocus: () => HTMLElement | null;
}

export function TrashView({ items, loading, error, onRestore, onDelete, onEmpty, onClose, returnFocus }: TrashViewProps) {
  const titleId = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const dialogRef = useDialogFocus(onClose, returnFocus, true);
  const act = async (action: () => Promise<void>) => {
    const focusFallback = document.activeElement;
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
      if (document.activeElement === document.body || document.activeElement === focusFallback) {
        dialogRef.current?.querySelector<HTMLButtonElement>('[data-trash-close]')?.focus();
      }
    }
  };
  const now = Date.now();
  return (
    <div className="dialog-backdrop absolute inset-0 z-50 grid place-items-center p-4">
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
        {...(confirming ? { inert: '' } : {})}
        className="dialog-popover flex max-h-full min-h-0 w-full max-w-xl flex-col overflow-hidden">
        <header className="shrink-0 px-5 pt-4 pb-3">
          <div className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="flex items-center gap-2 text-[length:var(--ui-font-empty-title)] font-semibold text-on-surface">
              <Trash2 className="h-4 w-4 text-on-surface-variant" aria-hidden="true" /> Trash
            </h2>
            <Button size="sm" onClick={onClose} data-trash-close="">Done</Button>
          </div>
          <p className="mt-2 text-[length:var(--ui-font-caption)] leading-5 text-on-surface-variant">Deleted dictations and meetings are kept here for {TRASH_DAYS} days. Meeting audio is kept with its transcript.</p>
          {error && <p role="alert" className="mt-2 text-[length:var(--ui-font-caption)] text-error">{error}</p>}
        </header>
        <div className="min-h-0 flex-1 overflow-auto border-y border-outline-variant/40 px-5">
          {loading && <p role="status" className="py-4 text-[length:var(--ui-font-body)] text-on-surface-variant">Loading Trash…</p>}
          {!items.length && !loading && <p className="py-10 text-center text-[length:var(--ui-font-body)] text-on-surface-variant">Trash is empty.</p>}
          <ul className="divide-y divide-outline-variant/40">
            {items.map(item => {
              const days = Math.max(0, Math.ceil((item.deletedAtMs + TRASH_LIFETIME_MS - now) / DAY_MS));
              const kind = item.kind === 'dictation' ? 'Dictation' : 'Meeting';
              const Icon = item.kind === 'dictation' ? Mic : MurmurWave;
              return <li key={`${item.kind}:${item.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
                <div className="min-w-40 flex-1">
                  <p className="flex items-center gap-1.5 text-[length:var(--ui-font-caption)] text-on-surface-variant">
                    <Icon aria-hidden="true" className="h-3 w-3" /> {kind} · {formatDay(item.originalDateMs)} · {days} {days === 1 ? 'day' : 'days'} left
                  </p>
                  <p className="mt-1 line-clamp-2 break-words text-[length:var(--ui-font-body)] text-on-surface">{item.preview}</p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button size="sm" disabled={busy || loading || days === 0} onClick={() => void act(() => onRestore(item))}>Restore</Button>
                  <Button size="sm" disabled={busy || loading} onClick={() => void act(() => onDelete(item))}>Delete now</Button>
                </div>
              </li>;
            })}
          </ul>
        </div>
        <footer className="flex shrink-0 items-center justify-between gap-4 px-5 py-3">
          <span className="text-[length:var(--ui-font-caption)] text-on-surface-variant">{items.length} {items.length === 1 ? 'item' : 'items'}</span>
          <Button size="sm" data-empty-trash="" disabled={busy || loading || !items.length} onClick={() => setConfirming(true)}>Empty Trash…</Button>
        </footer>
      </div>
      {confirming && <ConfirmDialog title="Empty Trash?" dangerous confirmLabel="Empty Trash"
        restoreFocus={() => dialogRef.current?.querySelector('[data-empty-trash]') ?? null}
        onCancel={() => setConfirming(false)} onConfirm={() => {
          setConfirming(false);
          void act(onEmpty);
        }}>
        This permanently deletes all dictations, meetings, and retained meeting audio in Trash. This can’t be undone.
      </ConfirmDialog>}
    </div>
  );
}
