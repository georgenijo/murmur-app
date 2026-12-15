import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadHistory, saveHistory, type HistoryEntry, type HistoryRetentionDays } from '../history';
import { loadDictationTrash, saveDictationTrash, TRASH_LIFETIME_MS, DAY_MS } from '../trash';
import { useHistoryManagement } from './useHistoryManagement';

type HistoryState = ReturnType<typeof useHistoryManagement>;

function storedEntry(id: string, text: string): HistoryEntry {
  return { id, text, timestamp: 1, duration: 1, source: 'recording' };
}

describe('useHistoryManagement retention boundary', () => {
  let container: HTMLDivElement;
  let root: Root;
  let current: HistoryState;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(retainHistory: boolean, retentionDays: HistoryRetentionDays = 0) {
    function Harness({ retain }: { retain: boolean }) {
      current = useHistoryManagement(retain, retentionDays);
      return null;
    }
    await act(async () => root.render(<Harness retain={retainHistory} />));
  }

  it('keeps existing durable-cache entries while discarding new content when disabled', async () => {
    saveHistory([storedEntry('existing', 'keep me')]);
    await render(false);

    await act(async () => current.addEntry('discard me', 2));

    expect(current.historyEntries.map((entry) => entry.text)).toEqual(['keep me']);
    expect(JSON.parse(localStorage.getItem('dictation-history') ?? '[]')).toHaveLength(1);
  });

  it('persists new content after retention is enabled', async () => {
    await render(true);

    await act(async () => current.addEntry('keep me', 2));

    expect(current.historyEntries.map((entry) => entry.text)).toEqual(['keep me']);
    expect(JSON.parse(localStorage.getItem('dictation-history') ?? '[]')).toHaveLength(1);
  });

  it('edits one exact entry, preserves evidence and rejects stale saves', async () => {
    saveHistory([storedEntry('same', 'first'), {
      ...storedEntry('same', 'second'), pinned: true, source: 'file', sourceName: 'demo.wav', rawText: 'original',
    }]);
    await render(true);
    const [other, target] = current.historyEntries;
    await act(async () => {
      expect(current.editEntry(target, '  ')).toBe(false);
      expect(current.editEntry(target, 'corrected')).toBe(true);
      expect(current.editEntry(target, 'stale')).toBe(false);
    });
    expect(loadHistory()).toEqual([other, { ...target, text: 'corrected', edited: true }]);
    await act(async () => { current.deleteEntries([other]); });
    expect(current.editEntry(other, 'gone')).toBe(false);
    expect(loadHistory()).toHaveLength(1);
  });

  it('persists pin changes across hook remounts and clears them with history', async () => {
    saveHistory([storedEntry('existing', 'keep me')]);
    await render(true);
    const target = current.historyEntries[0];
    await act(async () => current.togglePinned(target));
    expect(current.historyEntries[0].pinned).toBe(true);
    expect(JSON.parse(localStorage.getItem('dictation-history') ?? '[]')[0].pinned).toBe(true);

    await act(async () => root.unmount());
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await render(true);
    expect(current.historyEntries[0].pinned).toBe(true);
    await act(async () => current.clearHistory());
    expect(current.historyEntries).toEqual([]);
    expect(localStorage.getItem('dictation-history')).toBeNull();
  });

  it('deletes an exact pinned subset and frees its pin slot', async () => {
    saveHistory(Array.from({ length: 21 }, (_, index) => ({
      ...storedEntry(`entry-${index}`, `entry ${index}`),
      pinned: index < 20,
    })));
    await render(true);

    const removed = current.historyEntries[0];
    await act(async () => current.deleteEntries([removed]));

    expect(current.historyEntries.map((entry) => entry.id)).not.toContain('entry-0');
    expect(current.historyEntries.filter((entry) => entry.pinned)).toHaveLength(19);
    const newlyPinned = current.historyEntries.find((entry) => entry.id === 'entry-20')!;
    await act(async () => current.togglePinned(newlyPinned));
    expect(current.historyEntries.filter((entry) => entry.pinned)).toHaveLength(20);
    expect(JSON.parse(localStorage.getItem('dictation-history') ?? '[]')).toEqual(current.historyEntries);
  });

  it('keeps Trash on disk separately and restores the original order even for duplicate legacy IDs', async () => {
    saveHistory([
      storedEntry('same', 'first'),
      { ...storedEntry('same', 'middle'), pinned: true, rawText: 'synthetic source' },
      storedEntry('same', 'last'),
    ]);
    await render(true);
    let trashId = '';
    await act(async () => { trashId = current.deleteEntries([current.historyEntries[1]])[0].id; });
    expect(loadHistory().map(entry => entry.text)).toEqual(['first', 'last']);
    expect(loadDictationTrash()[0].entry).toMatchObject({ text: 'middle', pinned: true, rawText: 'synthetic source' });
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(true);
    expect(current.dictationTrash[0].id).toBe(trashId);
    await act(async () => { expect(current.restoreDictation(trashId)).toBe(true); });
    expect(current.historyEntries.map(entry => entry.text)).toEqual(['first', 'middle', 'last']);
    expect(current.historyEntries[1]).toMatchObject({ text: 'middle', pinned: true, timestamp: 1 });
    expect(loadDictationTrash()).toEqual([]);
  });

  it('moves retention-pruned items to Trash and starts a new retention window on restore', async () => {
    const now = Date.now();
    saveHistory([{ ...storedEntry('expired', 'synthetic'), timestamp: now - DAY_MS * 40 }]);
    await render(true, 30);
    expect(current.historyEntries).toEqual([]);
    expect(current.dictationTrash).toHaveLength(1);
    await act(async () => { expect(current.restoreDictation(current.dictationTrash[0].id)).toBe(true); });
    expect(current.countExpired(1)).toBe(0);
    expect(current.historyEntries[0].timestamp).toBe(now - DAY_MS * 40);
  });

  it('purges expired Trash on launch and does not recreate it when history keeping is off', async () => {
    const now = Date.now();
    saveDictationTrash([
      { id: 'expired', deletedAtMs: now - TRASH_LIFETIME_MS, entry: storedEntry('expired', 'synthetic') },
      { id: 'fresh', deletedAtMs: now, entry: storedEntry('fresh', 'synthetic') },
    ]);
    saveHistory([storedEntry('active', 'synthetic')]);
    await render(true);
    expect(loadDictationTrash().map(item => item.id)).toEqual(['fresh']);
    await render(false);
    expect(loadDictationTrash()).toEqual([]);
    await act(async () => { expect(current.deleteEntries(current.historyEntries)).toEqual([]); });
    expect(loadDictationTrash()).toEqual([]);
    expect(loadHistory()).toEqual([]);
  });

  it('privacy clear empties both active history and dictation Trash', async () => {
    saveHistory([storedEntry('active', 'synthetic'), storedEntry('trash', 'synthetic')]);
    await render(true);
    await act(async () => { current.deleteEntries([current.historyEntries[1]]); });
    expect(loadDictationTrash()).toHaveLength(1);
    await act(async () => current.clearHistory());
    expect(loadDictationTrash()).toEqual([]);
    expect(loadHistory()).toEqual([]);
  });
});
