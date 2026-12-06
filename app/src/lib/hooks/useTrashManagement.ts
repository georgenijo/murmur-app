import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TrashRow } from '../../components/history/TrashView';
import type { HistoryEntry } from '../history';
import { deleteTrashedMeeting, emptyMeetingTrash, listMeetingTrash, restoreTrashedMeeting, type TrashedMeeting } from '../meetings';
import type { useHistoryManagement } from './useHistoryManagement';
import type { useMeetings } from './useMeetings';
import { useTrashUndo } from './useTrashUndo';

export function useTrashManagement(
  history: ReturnType<typeof useHistoryManagement>,
  meetings: ReturnType<typeof useMeetings>,
  canUndo: boolean,
  notifyError: (message: string) => void,
) {
  const [returnFocus, setReturnFocus] = useState<(() => HTMLElement | null) | null>(null);
  const [meetingTrash, setMeetingTrash] = useState<TrashedMeeting[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const { begin, present, clear, ...undo } = useTrashUndo(canUndo && !returnFocus);
  const { dictationTrash, purgeTrash, restoreDictation, emptyDictationTrash, deleteDictationNow, deleteEntries, clearHistory } = history;
  const { remove, refresh, clear: clearAllMeetings } = meetings;

  const updateMeetings = useCallback(async (purgeExpired = false) => {
    const current = ++request.current;
    if (purgeExpired) setLoading(true);
    try {
      const items = await listMeetingTrash(purgeExpired);
      if (current === request.current) setMeetingTrash(items ?? []);
    } catch {
      if (current === request.current && purgeExpired) setError('Could not load meeting Trash. Close Trash and try again.');
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, []);

  // A capture can prune meetings without going through a row menu. Refresh the
  // count when the meeting list changes, as well as after explicit actions.
  useEffect(() => { void updateMeetings(); }, [meetings.page, updateMeetings]);

  const open = useCallback((triggerName: string) => {
    setError(null);
    purgeTrash();
    setReturnFocus(() => () => document.querySelector<HTMLElement>(`button[aria-label="${triggerName}"]`));
    void updateMeetings(true);
  }, [purgeTrash, updateMeetings]);
  const openFromHistory = useCallback(() => open('More history actions'), [open]);
  const openFromMeetings = useCallback(() => open('More meeting history actions'), [open]);

  const restoreMeeting = useCallback(async (id: string) => {
    await restoreTrashedMeeting(id);
    setMeetingTrash(items => items.filter(item => item.id !== id));
    await Promise.all([refresh(), updateMeetings()]);
  }, [refresh, updateMeetings]);

  const moveDictations = useCallback((entries: readonly HistoryEntry[]) => {
    const sequence = begin();
    const moved = deleteEntries(entries);
    if (entries.length === 1 && moved.length === 1) {
      const id = moved[0].id;
      present({ id, sequence, kind: 'dictation', restore: () => {
        if (!restoreDictation(id)) notifyError('This dictation is no longer available in Trash.');
      } });
    }
  }, [begin, deleteEntries, present, restoreDictation, notifyError]);

  const moveMeeting = useCallback(async (id: string) => {
    const sequence = begin();
    if (await remove(id)) {
      present({ id, sequence, kind: 'meeting', restore: async () => {
        try { await restoreMeeting(id); }
        catch { notifyError('Could not restore the meeting. Check Trash and try again.'); }
      } });
      void updateMeetings();
    }
  }, [begin, remove, present, restoreMeeting, notifyError, updateMeetings]);

  const clearDictations = useCallback(() => {
    clearHistory();
    clear('dictation');
  }, [clear, clearHistory]);

  const clearMeetings = useCallback(async () => {
    if (!await clearAllMeetings()) return false;
    clear('meeting');
    void updateMeetings();
    return true;
  }, [clearAllMeetings, clear, updateMeetings]);

  const restore = async (item: TrashRow) => {
    setError(null);
    try {
      if (item.kind === 'meeting') await restoreMeeting(item.id);
      else if (!restoreDictation(item.id)) throw new Error();
      clear(item.kind, item.id);
    } catch { setError('Could not restore this item. It may no longer be in Trash.'); }
  };

  const deleteNow = async (item: TrashRow) => {
    setError(null);
    try {
      if (item.kind === 'meeting') {
        await deleteTrashedMeeting(item.id);
        setMeetingTrash(items => items.filter(current => current.id !== item.id));
        void updateMeetings();
      } else deleteDictationNow(item.id);
      clear(item.kind, item.id);
    } catch { setError('Could not delete this item. Try again.'); }
  };

  const empty = async () => {
    setError(null);
    emptyDictationTrash();
    clear('dictation');
    try {
      await emptyMeetingTrash();
      clear('meeting');
      setMeetingTrash([]);
    } catch {
      setError('Could not delete all items in Trash. Try again.');
    } finally {
      void updateMeetings();
    }
  };

  const items = useMemo<TrashRow[]>(() => [
    ...dictationTrash.map(item => ({
      id: item.id, kind: 'dictation' as const, originalDateMs: item.entry.timestamp,
      deletedAtMs: item.deletedAtMs, preview: item.entry.text.slice(0, 240) || 'Untitled dictation',
    })),
    ...meetingTrash.map(item => ({
      id: item.id, kind: 'meeting' as const, originalDateMs: item.startedAtMs,
      deletedAtMs: item.deletedAtMs, preview: item.title || item.preview || 'Untitled meeting',
    })),
  ].sort((a, b) => b.deletedAtMs - a.deletedAtMs), [dictationTrash, meetingTrash]);

  return {
    undo, items, loading, error, returnFocus, meetingCount: meetingTrash.length,
    dictationCount: dictationTrash.length, openFromHistory, openFromMeetings, close: () => setReturnFocus(null),
    moveDictations, moveMeeting, clearDictations, clearMeetings, restore, deleteNow, empty,
  };
}
