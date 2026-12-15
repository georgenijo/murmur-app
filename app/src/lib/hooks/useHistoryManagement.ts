import { useState, useCallback, useEffect, useRef } from 'react';
import {
  type HistoryEntry,
  type HistorySource,
  type HistoryInterruption,
  type HistoryRecordingContext,
  type HistoryRetentionDays,
  loadHistory,
  saveHistory,
  addHistoryEntry,
  countExpiredHistory,
  isExpiredHistoryEntry,
  toggleHistoryEntryPinned,
  trimHistory,
} from '../history';
import { commitHistoryBlobs } from '../durableUserData';
import { DAY_MS, isTrashExpired, loadDictationTrash, saveDictationTrash, type TrashedDictation } from '../trash';

/** Recheck active-history retention daily while the app stays open. */
export const HISTORY_RETENTION_SWEEP_MS = DAY_MS;

type HistoryState = { historyEntries: HistoryEntry[]; dictationTrash: TrashedDictation[] };

function initialHistory(): HistoryState {
  const historyEntries = loadHistory();
  const dictationTrash = loadDictationTrash();
  let order = maxHistoryOrder(historyEntries, dictationTrash);
  return {
    historyEntries: historyEntries.map(entry => entry.historyOrder === undefined ? { ...entry, historyOrder: ++order } : entry),
    dictationTrash,
  };
}

function maxHistoryOrder(entries: HistoryEntry[], trash: TrashedDictation[]) {
  const maxOrder = (max: number, entry: HistoryEntry) => Math.max(max, entry.historyOrder ?? 0);
  return trash.reduce((max, item) => maxOrder(max, item.entry), entries.reduce(maxOrder, 0));
}

export function useHistoryManagement(
  retainHistory = true,
  retentionDays: HistoryRetentionDays = 0,
  onPersistError?: () => void,
) {
  const [state, setState] = useState(initialHistory);
  // Mutate outside React updaters: Strict Mode may call those twice, and
  // consecutive commands must see the latest result even before React paints.
  const stateRef = useRef(state);
  const retainHistoryRef = useRef(retainHistory);
  retainHistoryRef.current = retainHistory;

  const publish = useCallback((next: HistoryState) => {
    const prev = stateRef.current;
    const activeChanged = next.historyEntries !== prev.historyEntries;
    const trashChanged = next.dictationTrash !== prev.dictationTrash;
    if (activeChanged && trashChanged) {
      commitHistoryBlobs(JSON.stringify(trimHistory(next.historyEntries)), JSON.stringify(next.dictationTrash), onPersistError);
    } else if (activeChanged) {
      saveHistory(next.historyEntries, onPersistError);
    } else if (trashChanged) {
      saveDictationTrash(next.dictationTrash, onPersistError);
    } else return;
    stateRef.current = next;
    setState(next);
  }, [onPersistError]);

  const purgeTrash = useCallback(() => {
    const prev = stateRef.current;
    const now = Date.now();
    const dictationTrash = prev.dictationTrash.filter(item => !isTrashExpired(item.deletedAtMs, now));
    if (dictationTrash.length !== prev.dictationTrash.length) publish({ ...prev, dictationTrash });
  }, [publish]);

  const emptyDictationTrash = useCallback(() => {
    const prev = stateRef.current;
    if (prev.dictationTrash.length) publish({ ...prev, dictationTrash: [] });
    else saveDictationTrash([], onPersistError);
  }, [onPersistError, publish]);

  const moveToTrash = useCallback((targets: readonly HistoryEntry[], now: number) => {
    const prev = stateRef.current;
    const targetSet = new Set(targets);
    const removed = prev.historyEntries.filter(entry => targetSet.has(entry));
    if (!removed.length) return [];
    const moved = retainHistoryRef.current ? removed.map(entry => ({
      id: crypto.randomUUID(), deletedAtMs: now, entry,
    })) : [];
    publish({
      historyEntries: prev.historyEntries.filter(entry => !targetSet.has(entry)),
      dictationTrash: moved.length ? [...moved, ...prev.dictationTrash] : prev.dictationTrash,
    });
    return moved;
  }, [publish]);

  useEffect(() => {
    if (!retainHistory) emptyDictationTrash();
    else purgeTrash();
  }, [emptyDictationTrash, purgeTrash, retainHistory]);

  useEffect(() => {
    if (retentionDays === 0) return;
    const sweep = () => {
      const now = Date.now();
      moveToTrash(stateRef.current.historyEntries.filter(entry => isExpiredHistoryEntry(entry, retentionDays, now)), now);
    };
    sweep();
    const timer = window.setInterval(sweep, HISTORY_RETENTION_SWEEP_MS);
    return () => window.clearInterval(timer);
  }, [moveToTrash, retentionDays]);

  const countExpired = useCallback(
    (days: HistoryRetentionDays) => countExpiredHistory(stateRef.current.historyEntries, days, Date.now()),
    [],
  );

  const addEntry = useCallback((text: string, duration: number, source: HistorySource = 'recording', sourceName?: string, interruption?: HistoryInterruption, details?: { rawText: string; recording: HistoryRecordingContext }) => {
    if (!retainHistoryRef.current) return;
    const prev = stateRef.current;
    const historyEntries = addHistoryEntry(prev.historyEntries, text, duration, source, sourceName, interruption, details);
    const last = historyEntries[historyEntries.length - 1];
    if (!last || last.historyOrder !== undefined) return;
    const historyOrder = 1 + maxHistoryOrder(prev.historyEntries, prev.dictationTrash);
    historyEntries[historyEntries.length - 1] = { ...last, historyOrder };
    publish({ ...prev, historyEntries });
  }, [publish]);

  const editEntry = useCallback((target: HistoryEntry, text: string) => {
    const prev = stateRef.current;
    // Legacy IDs can collide. Never revive a removed or replaced entry.
    const index = prev.historyEntries.indexOf(target);
    if (index < 0 || !text.trim() || text === target.text) return false;
    const historyEntries = [...prev.historyEntries];
    historyEntries[index] = { ...target, text, edited: true };
    publish({ ...prev, historyEntries });
    return true;
  }, [publish]);

  const togglePinned = useCallback((target: HistoryEntry) => {
    const prev = stateRef.current;
    const result = toggleHistoryEntryPinned(prev.historyEntries, target);
    if (result.changed) publish({ ...prev, historyEntries: result.entries });
  }, [publish]);

  const deleteEntries = useCallback((targets: readonly HistoryEntry[]) => moveToTrash(targets, Date.now()), [moveToTrash]);

  const deleteDictationNow = useCallback((id: string) => {
    const prev = stateRef.current;
    const dictationTrash = prev.dictationTrash.filter(item => item.id !== id);
    if (dictationTrash.length !== prev.dictationTrash.length) publish({ ...prev, dictationTrash });
  }, [publish]);

  const restoreDictation = useCallback((id: string) => {
    const prev = stateRef.current;
    const item = prev.dictationTrash.find(item => item.id === id);
    const now = Date.now();
    if (!retainHistoryRef.current || !item || isTrashExpired(item.deletedAtMs, now)) return false;
    const entry = { ...item.entry, restoredAt: now };
    const entries = [...prev.historyEntries];
    const index = entries.findIndex(other => entry.historyOrder === undefined || other.historyOrder === undefined
      ? other.timestamp > entry.timestamp
      : other.historyOrder > entry.historyOrder);
    entries.splice(index === -1 ? entries.length : index, 0, entry);
    publish({
      historyEntries: trimHistory(entries),
      dictationTrash: prev.dictationTrash.filter(other => other !== item),
    });
    return true;
  }, [publish]);

  const clearHistory = useCallback(() => {
    publish({ historyEntries: [], dictationTrash: [] });
  }, [publish]);

  return {
    ...state, addEntry, editEntry, togglePinned, deleteEntries, clearHistory, countExpired,
    purgeTrash, emptyDictationTrash, deleteDictationNow, restoreDictation,
  };
}
