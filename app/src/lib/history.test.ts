import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  addHistoryEntry,
  clearHistory,
  entryProfile,
  combineHistoryText,
  entrySource,
  filterHistory,
  historyProfiles,
  MAX_HISTORY_PROFILE_OPTIONS,
  profileFilterLabel,
  profileFilterValue,
  formatDuration,
  formatExportTimestamp,
  formatHistoryExport,
  historyExportFileName,
  loadHistory,
  matchSegments,
  removeHistoryEntries,
  saveHistory,
  searchTokens,
  sortForDisplay,
  trimHistory,
  toggleHistoryEntryPinned,
  MAX_PINNED_ENTRIES,
  type HistoryEntry,
} from './history';

function entry(overrides: Partial<HistoryEntry> & { id: string }): HistoryEntry {
  return {
    text: 'hello world',
    timestamp: 1_700_000_000_000,
    duration: 3,
    source: 'recording',
    ...overrides,
  };
}

it('reports malformed history without passing the parser error to the console', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.setItem('dictation-history', 'synthetic-history-marker-07d6f9');
  try {
    expect(loadHistory()).toEqual([]);
    expect(log.mock.calls).toEqual([['Failed to load history']]);
  } finally {
    localStorage.removeItem('dictation-history');
    log.mockRestore();
  }
});

describe('trimHistory', () => {
  it('keeps the newest 200 entries', () => {
    const entries = Array.from({ length: 210 }, (_, i) =>
      entry({ id: `e${i}`, text: `entry ${i}` }));
    const trimmed = trimHistory(entries);
    expect(trimmed).toHaveLength(200);
    expect(trimmed[0].id).toBe('e10');
    expect(trimmed[199].id).toBe('e209');
  });

  it('leaves a list under the cap untouched', () => {
    const entries = Array.from({ length: 200 }, (_, i) => entry({ id: `e${i}` }));
    expect(trimHistory(entries)).toHaveLength(200);
  });

  it('preserves stored order and survives duplicate ids', () => {
    const entries = [
      entry({ id: 'same', text: 'first' }),
      entry({ id: 'same', text: 'second' }),
      entry({ id: 'other', text: 'third' }),
    ];
    expect(trimHistory(entries).map((e) => e.text)).toEqual(['first', 'second', 'third']);
  });

  it('keeps pinned entries while evicting the oldest unpinned entries', () => {
    const entries = Array.from({ length: 205 }, (_, i) => entry({ id: `e${i}`, pinned: i === 0 || i === 100 }));
    const trimmed = trimHistory(entries);
    expect(trimmed).toHaveLength(200);
    expect(trimmed.map((item) => item.id)).toContain('e0');
    expect(trimmed.map((item) => item.id)).toContain('e100');
    expect(trimmed[0].id).toBe('e0');
  });

  it('normalizes persisted pins to the newest bounded set', () => {
    const entries = Array.from({ length: MAX_PINNED_ENTRIES + 2 }, (_, i) => entry({ id: `p${i}`, pinned: true }));
    const trimmed = trimHistory(entries);
    expect(trimmed.filter((item) => item.pinned)).toHaveLength(MAX_PINNED_ENTRIES);
    expect(trimmed.find((item) => item.id === 'p0')?.pinned).toBe(false);
    expect(trimmed.find((item) => item.pinned)?.id).toBe('p2');
  });

  it('keeps duplicate-id pin state positional and preserves both caps', () => {
    const entries = Array.from({ length: 201 }, (_, i) => entry({ id: 'duplicate', timestamp: i, pinned: i % 2 === 0 }));
    const trimmed = trimHistory(entries);
    expect(trimmed).toHaveLength(200);
    expect(trimmed.filter((item) => item.pinned)).toHaveLength(MAX_PINNED_ENTRIES);
    expect(Math.min(...trimmed.filter((item) => item.pinned).map((item) => item.timestamp))).toBe(162);
  });
});

describe('persistence', () => {
  beforeEach(() => {
    clearHistory();
  });

  it('round-trips through localStorage and trims on save', () => {
    const entries = Array.from({ length: 205 }, (_, i) => entry({ id: `e${i}` }));
    saveHistory(entries);
    expect(loadHistory()).toHaveLength(200);
  });

  it('reapplies the rolling cap when loading a migrated or tampered cache', () => {
    const entries = Array.from({ length: 205 }, (_, i) => entry({ id: `e${i}` }));
    localStorage.setItem('dictation-history', JSON.stringify(entries));
    expect(loadHistory()).toHaveLength(200);
    expect(loadHistory()[0].id).toBe('e5');
  });

  it('loads records saved with the retired Mode ids and ignores those ids', () => {
    localStorage.setItem('dictation-history', JSON.stringify([
      entry({
        id: 'old', schemaVersion: 2, text: 'kept', rawText: 'kept raw',
        recording: { recordingId: 7, modelId: 'base.en', modeId: 'builtin.email', profileId: null, stages: [] } as never,
        derived: { sourceEntryId: 'src', modeId: 'builtin.notes', createdAt: 1, stages: [] } as never,
      }),
      { id: 'legacy', text: 'older', timestamp: 1, duration: 1, recording: { modeId: 'custom.x' } },
    ]));
    const [old, legacy] = loadHistory();
    expect(old).toMatchObject({ text: 'kept', recording: { recordingId: 7, modelId: 'base.en' } });
    expect(old.recording).not.toHaveProperty('modeId');
    expect(old.derived).toEqual({ sourceEntryId: 'src', createdAt: 1, stages: [] });
    expect(legacy.recording).toEqual({});
    expect(JSON.stringify(formatHistoryExport([old, legacy], 'json', new Date(0)))).not.toContain('modeId');
  });

  it('drops the retired Correct and Teach scope metadata when loading', () => {
    localStorage.setItem('dictation-history', JSON.stringify([
      { id: 'taught', text: 'kept', timestamp: 1, duration: 1, schemaVersion: 2,
        teachingContext: { bundleId: 'com.example.app', projectRoot: '/private/project' } },
    ]));
    const [loaded] = loadHistory();
    expect(loaded.text).toBe('kept');
    expect(loaded).not.toHaveProperty('teachingContext');
    expect(JSON.stringify(loaded)).not.toContain('com.example.app');
  });

  it('returns an empty list when the stored blob is not an array', () => {
    localStorage.setItem('dictation-history', JSON.stringify({ nope: true }));
    expect(loadHistory()).toEqual([]);
  });

  it('returns an empty list when the stored blob is corrupt', () => {
    localStorage.setItem('dictation-history', '{not json');
    expect(loadHistory()).toEqual([]);
  });

  it('migrates legacy entries without inventing raw recognition', () => {
    localStorage.setItem('dictation-history', JSON.stringify([{ id: 'old', text: 'delivered', timestamp: 1, duration: 2 }]));
    const [migrated] = loadHistory();
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.text).toBe('delivered');
    expect(migrated).not.toHaveProperty('rawText');
    expect(migrated).not.toHaveProperty('recording');
  });
});

describe('addHistoryEntry', () => {
  it('assigns unique ids even within the same millisecond', () => {
    let entries: HistoryEntry[] = [];
    entries = addHistoryEntry(entries, 'one', 1);
    entries = addHistoryEntry(entries, 'two', 1);
    expect(entries[0].id).not.toBe(entries[1].id);
  });

  it('trims to the cap as new entries arrive', () => {
    let entries: HistoryEntry[] = [];
    for (let i = 0; i < 210; i++) entries = addHistoryEntry(entries, `text ${i}`, 1);
    expect(entries).toHaveLength(200);
    expect(entries[entries.length - 1].text).toBe('text 209');
  });
});

describe('removeHistoryEntries', () => {
  it('removes exact entry objects without treating duplicate ids as the same row', () => {
    const matching = entry({ id: 'duplicate', text: 'remove me', pinned: true });
    const nonmatching = entry({ id: 'duplicate', text: 'keep me', pinned: true });

    const next = removeHistoryEntries([matching, nonmatching], [matching]);

    expect(next).toEqual([nonmatching]);
    expect(next[0].pinned).toBe(true);
  });
});

describe('toggleHistoryEntryPinned', () => {
  it('toggles an existing entry without changing history length', () => {
    const target = entry({ id: 'one' });
    const result = toggleHistoryEntryPinned([target], target);
    expect(result.changed).toBe(true);
    expect(result.entries).toEqual([expect.objectContaining({ id: 'one', pinned: true })]);
  });

  it('rejects a new pin at the bounded limit', () => {
    const entries = Array.from({ length: MAX_PINNED_ENTRIES + 1 }, (_, i) => entry({ id: `p${i}`, pinned: i < MAX_PINNED_ENTRIES }));
    const result = toggleHistoryEntryPinned(entries, entries[MAX_PINNED_ENTRIES]);
    expect(result.changed).toBe(false);
    expect(result.limitReached).toBe(true);
    expect(result.entries).toBe(entries);
  });

  it('toggles only one row when duplicate ids are present', () => {
    const entries = [entry({ id: 'duplicate' }), entry({ id: 'duplicate' })];
    const result = toggleHistoryEntryPinned(entries, entries[1]);
    expect(result.entries.map((item) => item.pinned)).toEqual([false, true]);
    const unpinned = toggleHistoryEntryPinned(result.entries, result.entries[1]);
    expect(unpinned.entries.map((item) => item.pinned)).toEqual([false, false]);
  });

  it('ignores a stale target object after the row is removed', () => {
    const target = entry({ id: 'stale' });
    const result = toggleHistoryEntryPinned([], target);
    expect(result.changed).toBe(false);
    expect(result.entries).toEqual([]);
  });
});

describe('searchTokens', () => {
  it('lowercases and splits on whitespace', () => {
    expect(searchTokens('  Tauri   Rust ')).toEqual(['tauri', 'rust']);
  });
  it('returns nothing for a blank query', () => {
    expect(searchTokens('   ')).toEqual([]);
  });
});

function profiled(id: string, profileId: string | null, overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return entry({
    id,
    schemaVersion: 2,
    recording: { recordingId: 1, modelId: 'parakeet-v3', profileId, stages: [] },
    ...overrides,
  });
}

describe('app profile helpers', () => {
  it('reads the recording-start profile label and treats blank or missing labels as none', () => {
    expect(entryProfile(profiled('a', 'Slack'))).toBe('Slack');
    expect(entryProfile(profiled('b', '  Editor  '))).toBe('Editor');
    expect(entryProfile(profiled('c', '   '))).toBeNull();
    expect(entryProfile(profiled('d', null))).toBeNull();
    expect(entryProfile(entry({ id: 'legacy' }))).toBeNull();
    expect(entryProfile(entry({ id: 'file', source: 'file', sourceName: 'x.wav' }))).toBeNull();
  });

  it('lists distinct profiles most-used first, ties by name, and bounds the list', () => {
    const entries = [
      profiled('1', 'Slack'), profiled('2', 'Editor'), profiled('3', 'Slack'),
      profiled('4', 'Bear'), profiled('5', null), entry({ id: '6' }),
    ];
    expect(historyProfiles(entries)).toEqual(['Slack', 'Bear', 'Editor']);
    const many = Array.from({ length: MAX_HISTORY_PROFILE_OPTIONS + 5 }, (_, i) => profiled(`m${i}`, `App ${String(i).padStart(2, '0')}`));
    expect(historyProfiles(many)).toHaveLength(MAX_HISTORY_PROFILE_OPTIONS);
    expect(historyProfiles([])).toEqual([]);
  });

  it('round-trips a profile filter value, including labels with colons', () => {
    expect(profileFilterLabel(profileFilterValue('Mail: work'))).toBe('Mail: work');
    expect(profileFilterLabel('any')).toBeNull();
    expect(profileFilterLabel('none')).toBeNull();
  });

  it('filters by profile and composes with search and source', () => {
    const entries = [
      profiled('slack', 'Slack', { text: 'ship the release' }),
      profiled('editor', 'Editor', { text: 'ship the fix' }),
      profiled('global', null, { text: 'ship lunch' }),
      entry({ id: 'file', source: 'file', sourceName: 'ship.wav', text: 'imported' }),
    ];
    const ids = (options: Parameters<typeof filterHistory>[1]) => filterHistory(entries, options).map((e) => e.id);
    expect(ids({ profileFilter: 'any' })).toEqual(['slack', 'editor', 'global', 'file']);
    expect(ids({ profileFilter: profileFilterValue('Slack') })).toEqual(['slack']);
    expect(ids({ profileFilter: 'none' })).toEqual(['global', 'file']);
    expect(ids({ profileFilter: 'none', filter: 'recording' })).toEqual(['global']);
    expect(ids({ profileFilter: profileFilterValue('Editor'), query: 'release' })).toEqual([]);
    expect(ids({ profileFilter: profileFilterValue('Missing') })).toEqual([]);
  });
});

describe('filterHistory', () => {
  const entries = [
    entry({ id: 'mic', text: 'ship the Tauri release notes' }),
    entry({ id: 'file', text: 'imported meeting audio', source: 'file', sourceName: 'standup.wav' }),
    entry({ id: 'note', text: 'remember the rust invariant' }),
  ];

  it('returns everything with no query or filter', () => {
    expect(filterHistory(entries)).toHaveLength(3);
  });

  it('matches case-insensitively', () => {
    expect(filterHistory(entries, { query: 'TAURI' }).map((e) => e.id)).toEqual(['mic']);
  });

  it('requires every token to match (AND, not OR)', () => {
    expect(filterHistory(entries, { query: 'the release' }).map((e) => e.id)).toEqual(['mic']);
    expect(filterHistory(entries, { query: 'tauri rust' })).toEqual([]);
  });

  it('matches the source file name too', () => {
    expect(filterHistory(entries, { query: 'standup' }).map((e) => e.id)).toEqual(['file']);
  });

  it('filters by source', () => {
    expect(filterHistory(entries, { filter: 'file' }).map((e) => e.id)).toEqual(['file']);
    expect(filterHistory(entries, { filter: 'recording' }).map((e) => e.id)).toEqual(['mic', 'note']);
  });

  it('combines a filter and a query', () => {
    expect(filterHistory(entries, { filter: 'file', query: 'tauri' })).toEqual([]);
  });

  it('filters pinned entries while preserving other filters', () => {
    expect(filterHistory(entries.map((item) => ({ ...item, pinned: item.id === 'mic' })), { pinnedFilter: 'pinned', query: 'tauri' }).map((e) => e.id)).toEqual(['mic']);
  });

  it('filters by a local calendar date window and composes with search', () => {
    const now = new Date(2026, 8, 10, 15, 0, 0).getTime();
    const today = new Date(2026, 8, 10, 9, 0, 0).getTime();
    const week = new Date(2026, 8, 5, 9, 0, 0).getTime();
    const old = new Date(2026, 7, 1, 9, 0, 0).getTime();
    const dated = [
      entry({ id: 'today', timestamp: today, text: 'today release' }),
      entry({ id: 'week', timestamp: week, text: 'week release' }),
      entry({ id: 'old', timestamp: old, text: 'old release' }),
      entry({ id: 'future', timestamp: now + 1, text: 'future release' }),
    ];
    expect(filterHistory(dated, { dateFilter: 'today', now }).map((e) => e.id)).toEqual(['today']);
    expect(filterHistory(dated, { dateFilter: 'week', query: 'release', now }).map((e) => e.id)).toEqual(['today', 'week']);
    expect(filterHistory(dated, { dateFilter: 'month', now }).map((e) => e.id)).toEqual(['today', 'week']);
  });

  it('uses calendar days across daylight-saving transitions', () => {
    const now = new Date(2026, 2, 9, 15, 0, 0).getTime();
    const boundary = new Date(2026, 2, 3, 0, 30, 0).getTime();
    const prior = new Date(2026, 2, 2, 23, 30, 0).getTime();
    const dated = [entry({ id: 'boundary', timestamp: boundary }), entry({ id: 'prior', timestamp: prior })];
    expect(filterHistory(dated, { dateFilter: 'week', now }).map((e) => e.id)).toEqual(['boundary']);
  });

  it('treats a missing source as a recording', () => {
    const legacy = [entry({ id: 'legacy', source: undefined })];
    expect(entrySource(legacy[0])).toBe('recording');
    expect(filterHistory(legacy, { filter: 'recording' })).toHaveLength(1);
  });

  it('preserves stored order', () => {
    expect(filterHistory(entries, { query: 'e' }).map((e) => e.id)).toEqual(['mic', 'file', 'note']);
  });
});

describe('sortForDisplay', () => {
  it('puts newest first', () => {
    const entries = [
      entry({ id: 'old', timestamp: 100 }),
      entry({ id: 'new', timestamp: 300 }),
      entry({ id: 'mid', timestamp: 200 }),
    ];
    expect(sortForDisplay(entries).map((e) => e.id)).toEqual(['new', 'mid', 'old']);
  });

  it('is stable for equal timestamps (newest stored last wins)', () => {
    const entries = [
      entry({ id: 'a', timestamp: 100 }),
      entry({ id: 'b', timestamp: 100 }),
    ];
    expect(sortForDisplay(entries).map((e) => e.id)).toEqual(['b', 'a']);
  });

  it('does not mutate the input', () => {
    const entries = [entry({ id: 'a', timestamp: 1 }), entry({ id: 'b', timestamp: 2 })];
    sortForDisplay(entries);
    expect(entries.map((e) => e.id)).toEqual(['a', 'b']);
  });
});

describe('matchSegments', () => {
  it('returns one plain segment for an empty query', () => {
    expect(matchSegments('hello', '')).toEqual([{ text: 'hello', match: false }]);
  });

  it('highlights a case-insensitive match while preserving original casing', () => {
    expect(matchSegments('Hello Tauri', 'tauri')).toEqual([
      { text: 'Hello ', match: false },
      { text: 'Tauri', match: true },
    ]);
  });

  it('highlights every occurrence', () => {
    expect(matchSegments('a b a', 'a')).toEqual([
      { text: 'a', match: true },
      { text: ' b ', match: false },
      { text: 'a', match: true },
    ]);
  });

  it('merges overlapping token matches into one range', () => {
    expect(matchSegments('therein', 'there here')).toEqual([
      { text: 'there', match: true },
      { text: 'in', match: false },
    ]);
  });

  it('reassembles to the original text', () => {
    const text = 'The quick brown fox jumps over the lazy dog';
    const joined = matchSegments(text, 'the o').map((s) => s.text).join('');
    expect(joined).toBe(text);
  });

  it('treats regex metacharacters literally', () => {
    expect(matchSegments('cost is $5.00 (net)', '$5.00')).toEqual([
      { text: 'cost is ', match: false },
      { text: '$5.00', match: true },
      { text: ' (net)', match: false },
    ]);
  });

  it('returns a single plain segment when nothing matches', () => {
    expect(matchSegments('hello', 'zzz')).toEqual([{ text: 'hello', match: false }]);
  });

  it('handles empty text', () => {
    expect(matchSegments('', 'a')).toEqual([{ text: '', match: false }]);
  });
});

describe('formatting helpers', () => {
  it('formats durations under and over a minute', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(12.4)).toBe('12s');
    expect(formatDuration(75)).toBe('1m 15s');
    expect(formatDuration(-3)).toBe('0s');
  });

  it('formats export timestamps as local YYYY-MM-DD HH:MM:SS', () => {
    const at = new Date(2026, 6, 27, 9, 5, 3);
    expect(formatExportTimestamp(at.getTime())).toBe('2026-07-27 09:05:03');
  });

  it('builds a dated export file name per format', () => {
    const at = new Date(2026, 6, 27, 14, 32);
    expect(historyExportFileName('markdown', at)).toBe('murmur-history-2026-07-27-1432.md');
    expect(historyExportFileName('text', at)).toBe('murmur-history-2026-07-27-1432.txt');
    expect(historyExportFileName('json', at)).toBe('murmur-history-2026-07-27-1432.json');
  });
});

describe('formatHistoryExport', () => {
  const exportedAt = new Date(2026, 6, 27, 14, 32, 0);
  const entries = [
    entry({
      id: 'a',
      text: 'first transcript',
      timestamp: new Date(2026, 6, 27, 9, 0, 0).getTime(),
      duration: 4,
    }),
    entry({
      id: 'b',
      text: 'second transcript',
      timestamp: new Date(2026, 6, 27, 10, 0, 0).getTime(),
      duration: 65,
      source: 'file',
      sourceName: 'notes.m4a',
    }),
  ];

  it('writes markdown newest first with metadata', () => {
    const md = formatHistoryExport(entries, 'markdown', exportedAt);
    expect(md).toContain('# Murmur transcript history');
    expect(md).toContain('Exported 2026-07-27 14:32:00 · 2 entries');
    expect(md.indexOf('second transcript')).toBeLessThan(md.indexOf('first transcript'));
    expect(md).toContain('- Source: notes.m4a');
    expect(md).toContain('- Duration: 1m 5s');
    expect(md.endsWith('\n')).toBe(true);
  });

  it('writes plain text blocks', () => {
    const txt = formatHistoryExport(entries, 'text', exportedAt);
    expect(txt).toContain('[2026-07-27 10:00:00 · notes.m4a · 1m 5s]');
    expect(txt).toContain('[2026-07-27 09:00:00 · Mic · 4s]');
    expect(txt).toContain('first transcript');
  });

  it('writes self-identifying JSON', () => {
    const parsed = JSON.parse(formatHistoryExport(entries, 'json', exportedAt));
    expect(parsed.schema).toBe('murmur.history.v2');
    expect(parsed.count).toBe(2);
    expect(parsed.entries[0].id).toBe('b');
    expect(parsed.entries[0].sourceName).toBe('notes.m4a');
    expect(parsed.entries[1].source).toBe('recording');
    expect(parsed.entries[0].pinned).toBe(false);
  });

  it('exports v2 recognition metadata only in the explicit JSON export', () => {
    const enriched = entry({
      id: 'v2', schemaVersion: 2, text: 'Delivered text.', rawText: 'delivered text',
      recording: {
        recordingId: 42, modelId: 'parakeet-v3', profileId: 'Editor',
        stages: [{ stage: 'cleanup', outcome: 'applied', changed: true }],
      },
    });
    const json = JSON.parse(formatHistoryExport([enriched], 'json', exportedAt));
    expect(json.entries[0]).toMatchObject({
      schemaVersion: 2, text: 'Delivered text.', rawText: 'delivered text',
      recording: { recordingId: 42, modelId: 'parakeet-v3' },
    });
    expect(json.entries[0]).not.toHaveProperty('audio');
    expect(formatHistoryExport([enriched], 'markdown', exportedAt)).not.toContain('delivered text');
    expect(formatHistoryExport([enriched], 'text', exportedAt)).not.toContain('delivered text');
  });

  it('never exports teaching context in any format', () => {
    for (const format of ['markdown', 'text', 'json'] as const) {
      const output = formatHistoryExport(entries, format, exportedAt);
      expect(output).not.toContain('com.example.app');
      expect(output).not.toContain('teachingContext');
    }
  });

  it('handles an empty selection', () => {
    expect(formatHistoryExport([], 'text', exportedAt)).toBe('\n');
    expect(JSON.parse(formatHistoryExport([], 'json', exportedAt)).count).toBe(0);
  });
});

describe('combineHistoryText', () => {
  it('joins oldest first with one blank line, trimming each take', () => {
    const later = entry({ id: 'b', text: 'second part\n', timestamp: 2 });
    const earlier = entry({ id: 'a', text: '  first part', timestamp: 1 });
    expect(combineHistoryText([later, earlier])).toBe('first part\n\nsecond part');
  });

  it('skips blank entries and keeps internal line breaks', () => {
    expect(combineHistoryText([
      entry({ id: 'a', text: 'line one\nline two', timestamp: 1 }),
      entry({ id: 'b', text: '   ', timestamp: 2 }),
      entry({ id: 'c', text: 'end', timestamp: 3 }),
    ])).toBe('line one\nline two\n\nend');
  });

  it('keeps stored order for equal timestamps', () => {
    const one = entry({ id: 'one', text: 'one', timestamp: 5 });
    const two = entry({ id: 'two', text: 'two', timestamp: 5 });
    expect(combineHistoryText([two, one], [one, two])).toBe('one\n\ntwo');
  });

  it('returns an empty string for no entries', () => {
    expect(combineHistoryText([])).toBe('');
  });
});
