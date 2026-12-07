import { useCallback, useEffect, useRef, useState } from 'react';
import { isEditableTarget } from '../keyboardShortcuts';

export type TrashKind = 'dictation' | 'meeting';
export const TRASH_UNDO_MS = 8000;

interface UndoAction {
  id: string;
  sequence: number;
  kind: TrashKind;
  restore: () => void | Promise<void>;
  remaining: number;
  started: number;
}

type PauseReason = 'pointer' | 'focus';

export function useTrashUndo(enabled: boolean) {
  const [action, setAction] = useState<UndoAction | null>(null);
  const current = useRef<UndoAction | null>(null);
  const sequence = useRef(0);
  const latest = useRef(0);
  const pauses = useRef(new Set<PauseReason>());
  const timer = useRef<number | undefined>(undefined);
  const clear = useCallback((kind?: TrashKind, id?: string) => {
    if (kind && current.current?.kind !== kind) return;
    if (id && current.current?.id !== id) return;
    window.clearTimeout(timer.current);
    current.current = null;
    pauses.current.clear();
    setAction(null);
  }, []);
  const tick = useCallback(() => {
    if (!current.current || pauses.current.size) return;
    current.current.started = performance.now();
    timer.current = window.setTimeout(() => clear(), current.current.remaining);
  }, [clear]);
  const setPaused = useCallback((reason: PauseReason, paused: boolean) => {
    if (!current.current) return;
    const wasPaused = pauses.current.size > 0;
    if (paused) pauses.current.add(reason);
    else pauses.current.delete(reason);
    if (!wasPaused && pauses.current.size) {
      window.clearTimeout(timer.current);
      current.current.remaining -= performance.now() - current.current.started;
    } else if (wasPaused && !pauses.current.size) tick();
  }, [tick]);
  const begin = useCallback(() => ++sequence.current, []);
  const present = useCallback((next: Pick<UndoAction, 'id' | 'sequence' | 'kind' | 'restore'>) => {
    if (next.sequence <= latest.current) return;
    latest.current = next.sequence;
    window.clearTimeout(timer.current);
    const value = { ...next, remaining: TRASH_UNDO_MS, started: 0 };
    current.current = value;
    setAction(value);
    tick();
  }, [tick]);
  const undo = useCallback(() => {
    const value = current.current;
    if (!value) return;
    clear();
    void value.restore();
  }, [clear]);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!enabled) {
      setPaused('pointer', false);
      setPaused('focus', false);
    }
    if (!enabled || !action) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || !event.metaKey || event.ctrlKey
        || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'z'
        || isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
      if (!current.current) return;
      event.preventDefault();
      undo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [action, enabled, setPaused, undo]);

  return { action: enabled ? action : null, clear, begin, present, undo, setPaused };
}
