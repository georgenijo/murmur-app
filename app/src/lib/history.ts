/** Where a history entry's text came from. */
import { clearDurableBlob, HISTORY_STORE, saveDurableBlob } from './durableUserData';

export type HistorySource = 'recording' | 'file';

export interface HistoryInterruption {
  reason: string;
  deliveredSamples: number;
  durationMs: number;
}

export type HistoryStageOutcome = 'applied' | 'skipped' | 'fallback' | 'failed';

export interface HistoryStageResult {
  stage: string;
  outcome: HistoryStageOutcome;
  changed: boolean;
}

export interface HistoryRecordingContext {
  recordingId: number;
  modelId: string;
  /** The resolved profile label at recording start; absent for global settings. */
  profileId: string | null;
  stages: HistoryStageResult[];
}

export interface HistoryEntry {
  /** Absent only on in-memory legacy fixtures before migration. */
  schemaVersion?: 2;
  id: string;
  /** User-selected favorite, bounded to the newest 20 pinned entries. */
  pinned?: boolean;
  /** Final text delivered to the clipboard and shown in History. */
  text: string;
  /** Exact backend recognition before transforms. Absent on migrated entries. */
  rawText?: string;
  timestamp: number;
  /** Permanent tie-breaker for restoring to the original stored position. */
  historyOrder?: number;
  /** A restore starts a new retention window without changing the display date. */
  restoredAt?: number;
  duration: number; // recording duration in seconds
  /** Origin of the entry. Absent on entries saved before this field existed
   *  (treated as 'recording' when displayed). */
  source?: HistorySource;
  /** For file transcriptions, the source file's base name (for display). */
  sourceName?: string;
  /** Capture ended unexpectedly; the retained prefix was still transcribed. */
  interruption?: HistoryInterruption;
  /** Present for live dictations recorded with the v2 completion contract. */
  recording?: HistoryRecordingContext;
  /** Provenance for a new entry derived by reformatting retained raw text. */
  derived?: { sourceEntryId: string; createdAt: number; stages: HistoryStageResult[] };
}

/** Rolling cap on stored entries. */
const MAX_ENTRIES = 200;

/**
 * Drop the oldest entries beyond the cap, preserving the stored oldest-first
 * order. Index-based: ids are millisecond timestamps and two entries created
 * in the same millisecond can collide.
 */
export function trimHistory(entries: HistoryEntry[]): HistoryEntry[] {
  const normalized = normalizePinned(entries);
  if (normalized.length <= MAX_ENTRIES) return normalized;
  const pinned = normalized.filter((entry) => entry.pinned);
  const unpinned = normalized.filter((entry) => !entry.pinned);
  const keepUnpinned = unpinned.sort((a, b) =>
    (a.restoredAt ?? a.timestamp) - (b.restoredAt ?? b.timestamp)
  ).slice(-(MAX_ENTRIES - pinned.length));
  const keep = new Set([...pinned, ...keepUnpinned]);
  return normalized.filter((entry) => keep.has(entry));
}

export const MAX_PINNED_ENTRIES = 20;

/** Keep the pin set bounded and deterministic, retaining the newest pins. */
function normalizePinned(entries: HistoryEntry[]): HistoryEntry[] {
  // Use positions rather than ids: legacy history explicitly permits duplicate
  // ids, and a pin on one duplicate must not spread to every matching row.
  const pinnedIndexes = new Set(
    entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.pinned === true)
      .sort((a, b) => (a.entry.restoredAt ?? a.entry.timestamp) - (b.entry.restoredAt ?? b.entry.timestamp))
      .slice(-MAX_PINNED_ENTRIES)
      .map(({ index }) => index),
  );
  return entries.map((entry, index) => {
    const pinned = pinnedIndexes.has(index);
    return entry.pinned === pinned ? entry : { ...entry, pinned };
  });
}

export function loadHistory(): HistoryEntry[] {
  try {
    const stored = localStorage.getItem(HISTORY_STORE.storageKey);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) return trimHistory(parsed.map(migrateHistoryEntry));
    }
  } catch {
    // JSON parse errors can quote the transcript-containing input.
    console.error('Failed to load history');
  }
  return [];
}

/**
 * Older records carried the retired Modes' ids and the retired Correct and
 * Teach scope metadata (`teachingContext`: a bundle id and project root).
 * Both are ignored, never shown or exported, and leave storage on the next
 * save.
 */
function withoutRetiredFields(value: Record<string, unknown>): Record<string, unknown> {
  const strip = (field: unknown) => {
    if (!field || typeof field !== 'object' || Array.isArray(field) || !('modeId' in field)) return field;
    const { modeId: _modeId, ...rest } = field as Record<string, unknown>;
    return rest;
  };
  const { teachingContext: _teachingContext, ...next } = value;
  if ('recording' in next) next.recording = strip(next.recording);
  if ('derived' in next) next.derived = strip(next.derived);
  return next;
}

export function migrateHistoryEntry(raw: Record<string, unknown>): HistoryEntry {
  const value = withoutRetiredFields(raw);
  const pinned = value.pinned === true;
  if (value.schemaVersion === 2) return { ...value, pinned } as unknown as HistoryEntry;
  // Deliberately do not copy legacy delivered `text` into `rawText`: that
  // relationship cannot be reconstructed after the fact.
  return { ...value, schemaVersion: 2, pinned } as unknown as HistoryEntry;
}

export function saveHistory(entries: HistoryEntry[]): void {
  try {
    const blob = JSON.stringify(trimHistory(entries));
    saveDurableBlob(HISTORY_STORE, blob);
  } catch {
    console.error('Failed to save history');
  }
}

export function addHistoryEntry(
  entries: HistoryEntry[],
  text: string,
  duration: number,
  source: HistorySource = 'recording',
  sourceName?: string,
  interruption?: HistoryInterruption,
  details?: { rawText: string; recording: HistoryRecordingContext },
): HistoryEntry[] {
  const newEntry: HistoryEntry = {
    schemaVersion: 2,
    id: nextEntryId(),
    text,
    timestamp: Date.now(),
    duration,
    source,
    ...(sourceName ? { sourceName } : {}),
    ...(interruption ? { interruption } : {}),
    ...(details ? { rawText: details.rawText, recording: details.recording } : {}),
  };
  return trimHistory([...entries, newEntry]);
}

/**
 * Monotonic suffix so two entries created inside the same millisecond can't
 * share an id (which would make React keys and entry updates ambiguous).
 */
let entrySequence = 0;
function nextEntryId(): string {
  entrySequence += 1;
  return `${Date.now()}-${entrySequence}`;
}

/** Remove the exact entry objects selected from the current history. */
export function removeHistoryEntries(
  entries: HistoryEntry[],
  targets: readonly HistoryEntry[],
): HistoryEntry[] {
  const removed = new Set(targets);
  return trimHistory(entries.filter((entry) => !removed.has(entry)));
}

/**
 * Join the selected transcripts into one plain-text block, oldest first so a
 * thought dictated in several takes reads in the order it was spoken. Each
 * entry's stored text is kept as is apart from surrounding whitespace; entries
 * that are blank after trimming are skipped, and takes are separated by one
 * blank line. Same-timestamp entries keep their stored order.
 */
export function combineHistoryText(
  entries: readonly HistoryEntry[],
  storedOrder: readonly HistoryEntry[] = entries,
): string {
  const position = new Map(storedOrder.map((entry, index) => [entry, index] as const));
  return entries
    .map((entry, index) => ({ entry, index: position.get(entry) ?? index }))
    .sort((a, b) => a.entry.timestamp - b.entry.timestamp || a.index - b.index)
    .map(({ entry }) => entry.text.trim())
    .filter((text) => text !== '')
    .join('\n\n');
}

export interface TogglePinnedResult {
  entries: HistoryEntry[];
  changed: boolean;
  limitReached: boolean;
}

export function toggleHistoryEntryPinned(entries: HistoryEntry[], target: HistoryEntry): TogglePinnedResult {
  const targetIndex = entries.indexOf(target);
  if (targetIndex < 0) return { entries, changed: false, limitReached: false };
  if (!target.pinned && entries.filter((entry) => entry.pinned).length >= MAX_PINNED_ENTRIES) {
    return { entries, changed: false, limitReached: true };
  }
  const next = entries.map((entry, index) => index === targetIndex ? { ...entry, pinned: !entry.pinned } : entry);
  return { entries: trimHistory(next), changed: true, limitReached: false };
}

// ---------------------------------------------------------------------------
// Automatic deletion (opt-in)
// ---------------------------------------------------------------------------

/** Days a transcript is kept before automatic deletion; 0 means never. */
export type HistoryRetentionDays = 0 | 1 | 7 | 30 | 90;

export const DEFAULT_HISTORY_RETENTION_DAYS: HistoryRetentionDays = 0;

export const HISTORY_RETENTION_OPTIONS: { value: HistoryRetentionDays; label: string; age: string }[] = [
  { value: 0, label: 'Never', age: '' },
  { value: 1, label: 'After 1 day', age: '1 day' },
  { value: 7, label: 'After 7 days', age: '7 days' },
  { value: 30, label: 'After 30 days', age: '30 days' },
  { value: 90, label: 'After 90 days', age: '90 days' },
];

export function isHistoryRetentionDays(value: unknown): value is HistoryRetentionDays {
  return HISTORY_RETENTION_OPTIONS.some((option) => option.value === value);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether automatic deletion removes this entry: an unpinned entry whose
 * timestamp is more than `days` full days before `now`. The window is a
 * rolling age, not a calendar boundary. Pinned entries are always kept, and
 * an entry with an unusable or future timestamp is kept rather than guessed at.
 */
export function isExpiredHistoryEntry(entry: HistoryEntry, days: HistoryRetentionDays, now: number): boolean {
  if (days === 0 || entry.pinned === true) return false;
  const retainedSince = entry.restoredAt ?? entry.timestamp;
  if (!Number.isFinite(retainedSince) || !Number.isFinite(now)) return false;
  return retainedSince < now - days * DAY_MS;
}

export function countExpiredHistory(entries: readonly HistoryEntry[], days: HistoryRetentionDays, now: number): number {
  return entries.reduce((count, entry) => count + (isExpiredHistoryEntry(entry, days, now) ? 1 : 0), 0);
}

/** Remove expired entries. Returns the same array when nothing expired. */
export function pruneExpiredHistory(entries: HistoryEntry[], days: HistoryRetentionDays, now: number): HistoryEntry[] {
  if (countExpiredHistory(entries, days, now) === 0) return entries;
  return trimHistory(entries.filter((entry) => !isExpiredHistoryEntry(entry, days, now)));
}

export function clearHistory(): void {
  clearDurableBlob(HISTORY_STORE);
}

// ---------------------------------------------------------------------------
// Search and filtering
// ---------------------------------------------------------------------------

export type HistoryFilter = 'all' | 'recording' | 'file';

export type HistoryDateFilter = 'all' | 'today' | 'week' | 'month';
export type HistoryPinnedFilter = 'all' | 'pinned';

export const HISTORY_FILTER_OPTIONS: { value: HistoryFilter; label: string }[] = [
  { value: 'all', label: 'Everything' },
  { value: 'recording', label: 'Spoken' },
  { value: 'file', label: 'Files' },
];

export const HISTORY_DATE_FILTER_OPTIONS: { value: HistoryDateFilter; label: string }[] = [
  { value: 'all', label: 'Any time' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Past 7 days' },
  { value: 'month', label: 'Past 30 days' },
];

export function entrySource(entry: HistoryEntry): HistorySource {
  return entry.source ?? 'recording';
}

/**
 * App-profile narrowing for the opt-in "Show app profile" view. `any` keeps
 * everything, `none` keeps entries recorded with global settings (and imported
 * files), and `profile:<label>` keeps one profile's dictations.
 */
export type HistoryProfileFilter = 'any' | 'none' | `profile:${string}`;

/** Bound on distinct profile labels offered by the filter menu. */
export const MAX_HISTORY_PROFILE_OPTIONS = 8;

/**
 * The app profile a live dictation resolved at recording start, or null for
 * global settings, imported files, and entries saved before v2 recorded it.
 * Whitespace-only labels count as no profile.
 */
export function entryProfile(entry: HistoryEntry): string | null {
  const label = entry.recording?.profileId;
  if (typeof label !== 'string') return null;
  const trimmed = label.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Distinct profile labels in history, most-used first (ties by name), capped
 * so a long-lived history cannot grow the menu without bound.
 */
export function historyProfiles(entries: readonly HistoryEntry[]): string[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const label = entryProfile(entry);
    if (label !== null) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_HISTORY_PROFILE_OPTIONS)
    .map(([label]) => label);
}

export function profileFilterValue(label: string): HistoryProfileFilter {
  return `profile:${label}`;
}

/** The profile label a filter selects, or null for `any` and `none`. */
export function profileFilterLabel(filter: HistoryProfileFilter): string | null {
  return filter.startsWith('profile:') ? filter.slice('profile:'.length) : null;
}

/** Split a raw search box value into the tokens every match must contain. */
export function searchTokens(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesTokens(entry: HistoryEntry, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const haystack = `${entry.text} ${entry.sourceName ?? ''}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/**
 * Apply the source chip and the search box. Order is preserved, so the
 * caller still owns presentation order.
 */
export function filterHistory(
  entries: HistoryEntry[],
  options: {
    query?: string;
    filter?: HistoryFilter;
    dateFilter?: HistoryDateFilter;
    pinnedFilter?: HistoryPinnedFilter;
    profileFilter?: HistoryProfileFilter;
    now?: number;
  } = {},
): HistoryEntry[] {
  const tokens = searchTokens(options.query ?? '');
  const filter = options.filter ?? 'all';
  const dateFilter = options.dateFilter ?? 'all';
  const pinnedFilter = options.pinnedFilter ?? 'all';
  const profileFilter = options.profileFilter ?? 'any';
  const profileLabel = profileFilterLabel(profileFilter);
  const now = options.now ?? Date.now();
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const cutoff = dateFilter === 'today'
    ? today.getTime()
    : dateFilter === 'week' || dateFilter === 'month'
      ? (() => {
        const start = new Date(today);
        start.setDate(start.getDate() - (dateFilter === 'week' ? 6 : 29));
        return start.getTime();
      })()
      : null;
  return entries.filter((entry) => {
    if ((filter === 'recording' || filter === 'file') && entrySource(entry) !== filter) return false;
    if (pinnedFilter === 'pinned' && entry.pinned !== true) return false;
    if (profileFilter === 'none' && entryProfile(entry) !== null) return false;
    if (profileLabel !== null && entryProfile(entry) !== profileLabel) return false;
    if (cutoff !== null && (entry.timestamp < cutoff || entry.timestamp > now)) return false;
    return matchesTokens(entry, tokens);
  });
}

/**
 * Presentation order: newest first. Stable for equal timestamps (falls back
 * to stored order).
 */
export function sortForDisplay(entries: HistoryEntry[]): HistoryEntry[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const timeDelta = b.entry.timestamp - a.entry.timestamp;
      if (timeDelta !== 0) return timeDelta;
      return b.index - a.index;
    })
    .map(({ entry }) => entry);
}

export interface MatchSegment {
  text: string;
  match: boolean;
}

/** Bound on highlighted ranges per entry so a one-character query can't emit
 *  thousands of spans for a long transcript. */
const MAX_HIGHLIGHT_RANGES = 200;

/**
 * Split `text` into alternating plain/matched segments for every search token.
 * Overlapping and adjacent matches are merged, so highlighting "the there"
 * against "there" produces one range rather than two nested ones.
 */
export function matchSegments(text: string, query: string): MatchSegment[] {
  const tokens = searchTokens(query);
  if (tokens.length === 0 || text.length === 0) return [{ text, match: false }];

  const haystack = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const token of tokens) {
    let from = 0;
    while (ranges.length < MAX_HIGHLIGHT_RANGES) {
      const at = haystack.indexOf(token, from);
      if (at === -1) break;
      ranges.push([at, at + token.length]);
      from = at + token.length;
    }
  }
  if (ranges.length === 0) return [{ text, match: false }];

  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }

  const segments: MatchSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export type HistoryExportFormat = 'markdown' | 'text' | 'json';

export const HISTORY_EXPORT_FORMATS: {
  value: HistoryExportFormat;
  label: string;
  extension: string;
}[] = [
  { value: 'markdown', label: 'Markdown', extension: 'md' },
  { value: 'text', label: 'Plain text', extension: 'txt' },
  { value: 'json', label: 'JSON', extension: 'json' },
];

export function exportExtension(format: HistoryExportFormat): string {
  return HISTORY_EXPORT_FORMATS.find((f) => f.value === format)?.extension ?? 'txt';
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local calendar-day key used to group history and meeting lists. */
export function historyDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** "Today", "Yesterday", or a short date for a day group heading. */
export function historyDayLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const key = historyDayKey(timestamp);
  if (key === historyDayKey(today.getTime())) return 'Today';
  if (key === historyDayKey(yesterday.getTime())) return 'Yesterday';
  // Like Mail: the past week reads as weekdays, this year drops its year.
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const daysAgo = Math.round((startOfDay(today) - startOfDay(date)) / 86_400_000);
  if (daysAgo > 1 && daysAgo < 7) return date.toLocaleDateString(undefined, { weekday: 'long' });
  return date.toLocaleDateString(undefined, date.getFullYear() === today.getFullYear()
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Clock-style length, like Voice Memos: `0:08`, `1:02`, `1:02:03`. */
export function formatClockDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = pad(whole % 60);
  return hours > 0 ? `${hours}:${pad(minutes)}:${rest}` : `${minutes}:${rest}`;
}

export function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Local `YYYY-MM-DD HH:MM:SS`, used in exports so they read the same on every
 *  machine regardless of locale formatting. */
export function formatExportTimestamp(timestamp: number): string {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole}s`;
  return `${Math.floor(whole / 60)}m ${whole % 60}s`;
}

export function historyExportFileName(format: HistoryExportFormat, at: Date): string {
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
    + `-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `murmur-history-${stamp}.${exportExtension(format)}`;
}

function sourceLabel(entry: HistoryEntry): string {
  return entrySource(entry) === 'file' ? (entry.sourceName || 'File') : 'Mic';
}

/**
 * Render entries for export, newest first.
 *
 * Only what the user can already see is written out: text, timestamp,
 * duration and source. Fields are written from an explicit list, so stored
 * metadata that is not part of a transcript (such as the retired
 * `teachingContext`) can never leak into an export.
 */
export function formatHistoryExport(
  entries: HistoryEntry[],
  format: HistoryExportFormat,
  exportedAt: Date,
): string {
  const ordered = sortForDisplay(entries);

  if (format === 'json') {
    return `${JSON.stringify({
      schema: 'murmur.history.v2',
      exportedAt: exportedAt.toISOString(),
      count: ordered.length,
      entries: ordered.map((entry) => ({
        schemaVersion: entry.schemaVersion ?? 2,
        id: entry.id,
        pinned: entry.pinned === true,
        timestamp: entry.timestamp,
        durationSeconds: entry.duration,
        source: entrySource(entry),
        ...(entry.sourceName ? { sourceName: entry.sourceName } : {}),
        text: entry.text,
        ...(entry.rawText !== undefined ? { rawText: entry.rawText } : {}),
        ...(entry.recording ? { recording: entry.recording } : {}),
        ...(entry.derived ? { derived: entry.derived } : {}),
      })),
    }, null, 2)}\n`;
  }

  if (format === 'markdown') {
    const lines = [
      '# Murmur transcript history',
      '',
      `Exported ${formatExportTimestamp(exportedAt.getTime())} · ${ordered.length} `
        + `${ordered.length === 1 ? 'entry' : 'entries'}`,
      '',
    ];
    for (const entry of ordered) {
      lines.push(
        `## ${formatExportTimestamp(entry.timestamp)}`,
        '',
        `- Source: ${sourceLabel(entry)}`,
        `- Duration: ${formatDuration(entry.duration)}`,
        '',
        entry.text,
        '',
      );
    }
    return `${lines.join('\n').trimEnd()}\n`;
  }

  const blocks = ordered.map((entry) => {
    const meta = [
      formatExportTimestamp(entry.timestamp),
      sourceLabel(entry),
      formatDuration(entry.duration),
    ].join(' · ');
    return `[${meta}]\n${entry.text}`;
  });
  return `${blocks.join('\n\n').trimEnd()}\n`;
}
