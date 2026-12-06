import { NO_TEXT_ASSIST } from '../../lib/textAssist';
import { Fragment, memo, useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Copy, GitCompareArrows, Star, Trash2 } from 'lucide-react';
import {
  HISTORY_EXPORT_FORMATS,
  combineHistoryText,
  entrySource,
  entryProfile,
  filterHistory,
  historyProfiles,
  profileFilterLabel,
  formatTimestamp,
  formatHistoryExport,
  historyDayKey,
  historyDayLabel,
  matchSegments,
  sortForDisplay,
  type HistoryEntry,
  type HistoryExportFormat,
  type HistoryFilter,
  type HistoryDateFilter,
  type HistoryPinnedFilter,
  type HistoryProfileFilter,
} from '../../lib/history';
import { copyHistoryExport, saveHistoryExport } from '../../lib/historyExport';
import { changedStageLabels, countDiffChanges, diffTranscript } from '../../lib/transcriptDiff';
import {
  AnimatedDropdown,
  AnimatedDropdownContent,
  AnimatedDropdownItem,
  AnimatedDropdownSeparator,
  AnimatedDropdownTrigger,
} from '@/components/ui/animated-dropdown/animated-dropdown';
import HoldToDeleteButton from '@/components/ui/hold-to-delete-button/hold-to-delete-button';
import SmartOverflow, { SmartOverflowAction } from '@/components/ui/smart-overflow/smart-overflow';
import { HistoryFilterMenu } from './HistoryFilterMenu';
import { POINTER_DELETE_CONFIRMATION_WINDOW_MS } from './MeetingHeaderActions';

interface HistoryPanelProps {
  /** Optional heading rendered at the start of the toolbar row. */
  title?: string;
  titleId?: string;
  entries: HistoryEntry[];
  /** Clear the whole history. */
  onClear: () => void;
  /** Delete a narrowed set of history entries. */
  onDeleteEntries: (entries: readonly HistoryEntry[]) => void;
  onTogglePinned?: (entry: HistoryEntry) => void;
  pinnedCount?: number;
  /** Bumped by the command palette to move focus into the search box. */
  focusSearchToken?: number;
  onTranscribeFile?: () => void;
  /** Offer the opt-in comparison of raw recognition with delivered text. */
  showRecognition?: boolean;
  /** Opt-in: tag rows with their app profile and offer an App filter. Display-only. */
  showProfile?: boolean;
}

const HISTORY_RENDER_BATCH = 30;
/** Matches the meeting delete confirmation. */
const DELETE_CONFIRMATION_TIMEOUT_MS = 4000;

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = useMemo(() => matchSegments(text, query), [text, query]);
  return (
    <>
      {segments.map((segment, index) => segment.match ? (
        <mark key={index} className="rounded-sm bg-warning/10 px-0.5 text-warning">{segment.text}</mark>
      ) : (
        <span key={index}>{segment.text}</span>
      ))}
    </>
  );
}

function ClampedTranscript({ text, query }: { text: string; query: string }) {
  const textRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const node = textRef.current;
    if (!node || expanded) return;
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [expanded, text, query]);

  return (
    <>
      <p
        ref={textRef}
        className="transcript-text"
        style={expanded ? undefined : {
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: 2,
          overflow: 'hidden',
        }}
      >
        <HighlightedText text={text} query={query} />
      </p>
      {(overflows || expanded) && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((value) => !value);
          }}
          className="transcript-expand"
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}

function RecognitionComparison({ entry, onCopyOriginal }: { entry: HistoryEntry; onCopyOriginal: () => void }) {
  const rawText = entry.rawText ?? '';
  const segments = useMemo(() => diffTranscript(rawText, entry.text), [rawText, entry.text]);
  const stages = changedStageLabels(entry.recording?.stages);
  const changes = segments ? countDiffChanges(segments) : null;
  const summary = changes === 0
    ? 'Delivered exactly as recognized.'
    : changes === null
      ? 'Too long to compare word by word.'
      : `${changes} ${changes === 1 ? 'change' : 'changes'} from what was heard.`;
  return (
    <section className="transcript-compare" aria-label="What Murmur changed" onClick={(event) => event.stopPropagation()}>
      <p className="transcript-compare-summary">
        {summary}
        {stages.length > 0 && changes !== 0 && <span> Changed by {stages.join(', ')}.</span>}
      </p>
      {segments === null ? (
        <p className="transcript-compare-raw"><span className="transcript-compare-label">Heard</span>{rawText}</p>
      ) : changes !== 0 && (
        <p className="transcript-compare-diff" data-testid="transcript-diff">
          {segments.map((segment, index) => segment.kind === 'removed' ? (
            <del key={index}><span className="ui-visually-hidden">removed: </span>{segment.text}</del>
          ) : segment.kind === 'added' ? (
            <ins key={index}>
              <span className="ui-visually-hidden">added: </span>
              {segment.text.trim() === '' ? <span aria-hidden="true">{'⏎'}</span> : null}
              {segment.text}
            </ins>
          ) : (
            <span key={index}>{segment.text}</span>
          ))}
        </p>
      )}
      {changes !== 0 && (
        <button type="button" className="transcript-expand" onClick={onCopyOriginal}>
          Copy what was heard
        </button>
      )}
    </section>
  );
}

function HistoryPanelComponent({
  title,
  titleId,
  entries,
  onClear,
  onDeleteEntries,
  onTogglePinned = () => {},
  pinnedCount = 0,
  focusSearchToken,
  onTranscribeFile = () => {},
  showRecognition = false,
  showProfile = false,
}: HistoryPanelProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteEntry, setConfirmDeleteEntry] = useState<HistoryEntry | null>(null);
  const deleteArmedAtRef = useRef(0);
  // The menu stays open while armed, so an untouched confirmation expires.
  useEffect(() => {
    if (!confirmDeleteEntry) return;
    const timer = window.setTimeout(() => setConfirmDeleteEntry(null), DELETE_CONFIRMATION_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteEntry]);
  // Keyed by object identity: legacy history permits duplicate ids.
  const [comparedEntry, setComparedEntry] = useState<HistoryEntry | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [dateFilter, setDateFilter] = useState<HistoryDateFilter>('all');
  const [pinnedFilter, setPinnedFilter] = useState<HistoryPinnedFilter>('all');
  const [selectedProfileFilter, setProfileFilter] = useState<HistoryProfileFilter>('any');
  const [filterNow, setFilterNow] = useState(() => Date.now());
  const [exportOpen, setExportOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [renderLimit, setRenderLimit] = useState(HISTORY_RENDER_BATCH);
  // Selection mode: rows toggle membership instead of copying, and a bar
  // copies the chosen takes as one block. Never on until the user asks.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<HistoryEntry>>(() => new Set());
  const searchInputId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deleteEntryTokensRef = useRef(new WeakMap<HistoryEntry, number>());
  const nextDeleteEntryTokenRef = useRef(0);

  useEffect(() => {
    const refresh = () => setFilterNow(Date.now());
    const scheduleMidnightRefresh = (): ReturnType<typeof setTimeout> => {
      const now = new Date();
      const nextMidnight = new Date(now);
      nextMidnight.setHours(24, 0, 0, 0);
      return setTimeout(() => {
        refresh();
        midnightTimer = scheduleMidnightRefresh();
      }, Math.max(1000, nextMidnight.getTime() - now.getTime()));
    };
    let midnightTimer = scheduleMidnightRefresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(midnightTimer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  useEffect(() => {
    if (focusSearchToken === undefined) return;
    searchRef.current?.focus();
    searchRef.current?.select();
  }, [focusSearchToken]);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 4000);
  }, []);

  const profiles = useMemo(() => (showProfile ? historyProfiles(entries) : []), [entries, showProfile]);
  // A profile filter never outlives its menu: turning the setting off, or the
  // profile leaving the offered list, falls back to any app.
  const selectedProfile = profileFilterLabel(selectedProfileFilter);
  const profileFilter: HistoryProfileFilter = !showProfile || profiles.length === 0
    || (selectedProfile !== null && !profiles.includes(selectedProfile))
    ? 'any'
    : selectedProfileFilter;
  useEffect(() => {
    // Forget a dropped choice so it cannot silently return with the setting.
    if (profileFilter !== selectedProfileFilter) setProfileFilter('any');
  }, [profileFilter, selectedProfileFilter]);
  const visible = useMemo(
    // The clock state triggers rollover/resume refreshes; each new entry must
    // still be compared with the current time, not the last refresh time.
    () => sortForDisplay(filterHistory(entries, { query, filter, dateFilter, pinnedFilter, profileFilter, now: Date.now() })),
    [entries, query, filter, dateFilter, pinnedFilter, profileFilter, filterNow],
  );
  const rendered = useMemo(
    () => visible.slice(0, renderLimit),
    [visible, renderLimit],
  );
  useEffect(() => {
    setRenderLimit(HISTORY_RENDER_BATCH);
  }, [query, filter, dateFilter, pinnedFilter, profileFilter]);
  // Only rows that are still shown count as selected, so a later filter or
  // deletion can never copy text the user can no longer see. Oldest first for
  // the combined block: `visible` is newest first with stored order reversed on
  // ties. The Markdown export applies its own newest-first export order.
  const selectedShown = useMemo(
    () => visible.filter((entry) => selected.has(entry)).reverse(),
    [visible, selected],
  );
  const selectedCount = selectedShown.length;
  const allShownSelected = visible.length > 0 && selectedCount === visible.length;
  const clearNotice = useCallback(() => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = null;
    setNotice(null);
  }, []);
  // Entering or leaving the mode drops any pending notice so feedback from one
  // place never surfaces in the other.
  const enterSelection = useCallback(() => {
    clearNotice();
    setSelected(new Set());
    setSelecting(true);
  }, [clearNotice]);
  const exitSelection = useCallback(() => {
    clearNotice();
    setSelecting(false);
    setSelected(new Set());
  }, [clearNotice]);
  useEffect(() => {
    if (entries.length === 0) {
      setSelecting(false);
      setSelected(new Set());
    }
  }, [entries.length]);
  const toggleSelected = (entry: HistoryEntry) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(entry)) next.delete(entry);
      else next.add(entry);
      return next;
    });
  };
  const toggleSelectAllShown = () => {
    setSelected(allShownSelected ? new Set() : new Set(visible));
  };
  // The newest entry in the whole history, not the first row on screen:
  // sorting and filtering reorder the list.
  const newestId = entries[entries.length - 1]?.id;
  const handleCopy = async (entry: HistoryEntry) => {
    try {
      await navigator.clipboard.writeText(entry.text);
      setCopiedId(entry.id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(null), 2000);
    } catch {
      showNotice('Could not copy to the clipboard.');
    }
  };

  const handleTogglePinned = (entry: HistoryEntry) => {
    if (!entry.pinned && pinnedCount >= 20) {
      showNotice('You can pin up to 20 transcripts. Unpin one to pin another.');
      return;
    }
    onTogglePinned(entry);
    showNotice(entry.pinned ? 'Transcript unpinned.' : 'Transcript pinned.');
  };

  const handleCopyMarkdown = async (entry: HistoryEntry) => {
    try {
      await navigator.clipboard.writeText(formatHistoryExport([entry], 'markdown', new Date()));
      setCopiedId(entry.id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(null), 2000);
      showNotice('Copied transcript as Markdown.');
    } catch {
      showNotice('Could not copy the Markdown transcript.');
    }
  };

  const handleCopyOriginal = async (entry: HistoryEntry) => {
    if (entry.rawText === undefined) return;
    try {
      await navigator.clipboard.writeText(entry.rawText);
      showNotice('Copied what was heard.');
    } catch {
      showNotice('Could not copy to the clipboard.');
    }
  };

  const handleCardClick = (event: ReactMouseEvent<HTMLElement>, entry: HistoryEntry) => {
    if (event.target !== event.currentTarget && (event.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    if (selecting) {
      toggleSelected(entry);
      return;
    }
    void handleCopy(entry);
  };

  const handleCopySelected = async (format: 'text' | 'markdown') => {
    if (selectedCount === 0) return;
    const count = selectedCount;
    const noun = count === 1 ? 'transcript' : 'transcripts';
    try {
      await navigator.clipboard.writeText(format === 'text'
        ? combineHistoryText(selectedShown)
        : formatHistoryExport(selectedShown, 'markdown', new Date()));
      showNotice(format === 'text'
        ? `Copied ${count} ${noun} as one block.`
        : `Copied ${count} ${noun} as Markdown.`);
    } catch {
      showNotice('Could not copy to the clipboard.');
    }
  };

  const handleCopyExport = async (format: HistoryExportFormat) => {
    setExportOpen(false);
    try {
      const count = await copyHistoryExport(visible, format);
      showNotice(`Copied ${count} ${count === 1 ? 'entry' : 'entries'} to the clipboard.`);
    } catch {
      showNotice('Export to clipboard failed.');
    }
  };

  const handleSaveExport = async (format: HistoryExportFormat) => {
    setExportOpen(false);
    try {
      const path = await saveHistoryExport(visible, format);
      if (path) showNotice(`Saved ${visible.length} ${visible.length === 1 ? 'entry' : 'entries'}.`);
    } catch (err) {
      showNotice(`Could not save the export: ${String(err)}`);
    }
  };

  const closeSearch = () => {
    setQuery('');
  };

  const filtersActive = filter !== 'all' || dateFilter !== 'all' || pinnedFilter !== 'all' || profileFilter !== 'any';
  const clearFilters = () => {
    setFilter('all');
    setDateFilter('all');
    setPinnedFilter('all');
    setProfileFilter('any');
  };
  // Show all removes the note or empty state that holds its own button, so focus moves to search.
  const showAll = () => {
    setQuery('');
    clearFilters();
    searchRef.current?.focus();
  };
  const searching = query.trim() !== '';
  const narrowed = filtersActive || searching;
  const deleteScopeKey = useMemo(() => {
    const entryTokens = visible.map((entry) => {
      const existing = deleteEntryTokensRef.current.get(entry);
      if (existing !== undefined) return existing;
      nextDeleteEntryTokenRef.current += 1;
      const created = nextDeleteEntryTokenRef.current;
      deleteEntryTokensRef.current.set(entry, created);
      return created;
    });
    return JSON.stringify({ query, filter, dateFilter, pinnedFilter, profileFilter, entryTokens });
  }, [query, filter, dateFilter, pinnedFilter, profileFilter, visible]);

  return (
    <div className="flex flex-1 flex-col overflow-hidden" data-empty={entries.length === 0}>
      <div className="shrink-0">
        <div className="history-toolbar">
          <div className="history-heading">
          {title && <h2 id={titleId} className="history-title">{title}</h2>}
          <AnimatedDropdown disabled={entries.length === 0} open={exportOpen} onOpenChange={setExportOpen}>
            <AnimatedDropdownTrigger className="history-export-trigger" aria-label="More history actions">
              <span aria-hidden="true" className="leading-none">···</span>
            </AnimatedDropdownTrigger>
            <AnimatedDropdownContent align="end" side="bottom" className="history-export-menu min-w-56">
              <AnimatedDropdownItem
                onClick={() => {
                  setExportOpen(false);
                  onTranscribeFile();
                }}
              >
                Transcribe audio or video file…
              </AnimatedDropdownItem>
              <AnimatedDropdownItem
                onClick={() => {
                  setExportOpen(false);
                  if (selecting) exitSelection();
                  else enterSelection();
                }}
              >
                {selecting ? 'Done selecting' : 'Select transcripts to combine…'}
              </AnimatedDropdownItem>
              <AnimatedDropdownSeparator />
              <p className="ui-menu-label">
                Copy {visible.length} shown
              </p>
              {HISTORY_EXPORT_FORMATS.map((format) => (
                <AnimatedDropdownItem
                  key={`copy-${format.value}`}
                  aria-label={`Copy ${visible.length} shown as ${format.label}`}
                  onClick={() => void handleCopyExport(format.value)}
                >
                  {format.label}
                </AnimatedDropdownItem>
              ))}
              <AnimatedDropdownSeparator />
              <p className="ui-menu-label">Save to file</p>
              {HISTORY_EXPORT_FORMATS.map((format) => (
                <AnimatedDropdownItem
                  key={`save-${format.value}`}
                  aria-label={`Save ${visible.length} shown as ${format.label}`}
                  onClick={() => void handleSaveExport(format.value)}
                >
                  {format.label}…
                </AnimatedDropdownItem>
              ))}
              <AnimatedDropdownSeparator />
              {narrowed && (
                <>
                  <HoldToDeleteButton
                    key={deleteScopeKey}
                    label={`Hold to delete ${visible.length} shown`}
                    confirmLabel={`Click again to delete ${visible.length} shown`}
                    holdDuration={1200}
                    onDelete={() => {
                      const count = visible.length;
                      onDeleteEntries(visible);
                      setExportOpen(false);
                      showNotice(`Deleted ${count} ${count === 1 ? 'entry' : 'entries'}.`);
                    }}
                    disabled={visible.length === 0}
                    className="h-auto min-h-(--ui-menu-row) w-full min-w-0 justify-start gap-2 rounded-(--ui-radius-menu-item) px-2 py-1 shadow-none"
                  />
                  <AnimatedDropdownSeparator />
                </>
              )}
              <HoldToDeleteButton
                label="Hold to clear history"
                confirmLabel="Click again to clear history"
                holdDuration={1200}
                onDelete={() => {
                  onClear();
                  setExportOpen(false);
                }}
                disabled={entries.length === 0}
                className="h-auto min-h-(--ui-menu-row) w-full min-w-0 justify-start gap-2 rounded-(--ui-radius-menu-item) px-2 py-1 shadow-none"
              />
            </AnimatedDropdownContent>
          </AnimatedDropdown>
          </div>
          <div
            data-testid="history-search-shell"
            data-expanded="true"
            className="history-search"
            aria-disabled={entries.length === 0}
          >
            <span className="pointer-events-none absolute inset-y-0 left-0 z-10 grid w-7 place-items-center text-on-surface-variant">
              <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
              </svg>
            </span>
            <input
              id={searchInputId}
              ref={searchRef}
              type="search"
              {...NO_TEXT_ASSIST}
              disabled={entries.length === 0}
              aria-disabled={entries.length === 0}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                closeSearch();
              }}
              placeholder="Search"
              aria-label="Search transcripts"
              className="absolute inset-0 h-full w-full border-0 bg-transparent py-1 pl-7 pr-7 text-sm text-on-surface outline-none placeholder:text-on-surface-variant [&::-webkit-search-cancel-button]:appearance-none"
            />
            {query ? (
              <button
                type="button"
                onClick={closeSearch}
                aria-label="Clear transcript search"
                className="absolute right-1 top-1 z-10 grid h-5 w-5 place-items-center rounded bg-on-surface/5 text-xs leading-none text-on-surface-variant transition-colors hover:bg-on-surface/10 hover:text-on-surface focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              >
                ×
              </button>
            ) : (
              <kbd className="pointer-events-none absolute right-2 top-1 rounded-full bg-on-surface/6 px-1 py-0.5 font-mono text-[9px] text-on-surface-variant">/</kbd>
            )}
          </div>

          <HistoryFilterMenu
            disabled={entries.length === 0}
            filter={filter}
            dateFilter={dateFilter}
            pinnedFilter={pinnedFilter}
            onFilterChange={setFilter}
            onDateFilterChange={setDateFilter}
            onPinnedFilterChange={setPinnedFilter}
            profiles={profiles}
            profileFilter={profileFilter}
            onProfileFilterChange={setProfileFilter}
            onClear={clearFilters}
          />


        </div>

        {narrowed && entries.length > 0 && (
          <p className="history-filtered-note">
            Showing {visible.length} of {entries.length}
            <button type="button" onClick={showAll}>Show all</button>
          </p>
        )}

        {notice && !selecting && (
          <p role="status" className="mx-3.5 mb-1.5 rounded-lg bg-surface-container px-2.5 py-1.5 text-[11px] text-on-surface-variant">{notice}</p>
        )}
      </div>

      <div className="history-list">
        {entries.length === 0 ? (
          <div className="home-history-empty">
            <h2>No dictations yet</h2>
            <p>Your dictations will appear here.</p>
          </div>
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-on-surface-variant">
            <p className="text-sm">No matching transcripts</p>
            <button type="button" onClick={showAll} className="mt-2 rounded-md px-2 py-1 text-xs font-medium text-on-surface hover:bg-surface-container">Show all</button>
          </div>
        ) : rendered.map((entry, index) => {
          const isNewest = entry.id === newestId;
          const showDayLabel = index === 0 || historyDayKey(entry.timestamp) !== historyDayKey(rendered[index - 1].timestamp);
          const endsDay = index === rendered.length - 1 || historyDayKey(entry.timestamp) !== historyDayKey(rendered[index + 1].timestamp);
          const profile = showProfile ? entryProfile(entry) : null;
          return (
            <Fragment key={entry.id}>
              {showDayLabel && <p className="history-date-label">{historyDayLabel(entry.timestamp)}</p>}
              <article
                data-testid="transcript-card"
                data-copied={copiedId === entry.id}
                data-day-start={showDayLabel}
                data-day-end={endsDay}
                data-newest={isNewest}
                data-selecting={selecting || undefined}
                data-selected={selecting ? selected.has(entry) : undefined}
                role="group"
                tabIndex={0}
                aria-label={selecting
                  ? `Transcription from ${formatTimestamp(entry.timestamp)}, ${selected.has(entry) ? 'selected' : 'not selected'}. Press Space to ${selected.has(entry) ? 'deselect' : 'select'}.`
                  : `Transcription from ${formatTimestamp(entry.timestamp)}. Press Enter or Space to copy.`}
                onClick={(event) => handleCardClick(event, entry)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (selecting && event.key === 'Escape') {
                    event.preventDefault();
                    exitSelection();
                    return;
                  }
                  if (event.key !== ' ' && !(selecting && event.key === 'Enter')) return;
                  event.preventDefault();
                  if (selecting) toggleSelected(entry);
                  else void handleCopy(entry);
                }}
                className="transcript-card group"
              >
              {selecting && (
                <input
                  type="checkbox"
                  className="transcript-select"
                  checked={selected.has(entry)}
                  onChange={() => toggleSelected(entry)}
                  onClick={(event) => event.stopPropagation()}
                  aria-label={`Select the transcript from ${formatTimestamp(entry.timestamp)}`}
                />
              )}
              <time className="transcript-time" dateTime={new Date(entry.timestamp).toISOString()}>
                {formatTimestamp(entry.timestamp)}
              </time>
              <div className="transcript-body">
                {(entrySource(entry) === 'file' || entry.pinned || entry.interruption || profile !== null) && (
                  <div className="transcript-meta">
                    {entrySource(entry) === 'file' ? (
                      <span title={entry.sourceName} className="inline-flex max-w-[12rem] min-w-0 items-center gap-0.5 rounded-full bg-primary/11 px-1.5 text-[10.5px] font-semibold text-primary">
                        <svg className="h-2 w-2 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
                        <span className="truncate">{entry.sourceName || 'File'}</span>
                      </span>
                    ) : null}
                    {profile !== null && (
                      <span title={`App profile: ${profile}`} className="transcript-profile-tag">
                        <span className="ui-visually-hidden">App profile: </span>
                        <span className="truncate">{profile}</span>
                      </span>
                    )}
                    {entry.pinned && (
                      <span title="Pinned" className="inline-flex shrink-0 text-warning">
                        <Star size={11} aria-hidden="true" className="fill-current" />
                        <span className="ui-visually-hidden">Pinned</span>
                      </span>
                    )}
                    {entry.interruption && (
                      <span
                        title={`Capture interrupted: ${entry.interruption.reason}`}
                        className="inline-flex shrink-0 items-center rounded-full bg-error-container px-2 py-0.5 text-[10px] font-semibold text-on-error-container"
                      >
                        Interrupted · partial
                      </span>
                    )}
                  </div>
                )}
                <ClampedTranscript text={entry.text} query={query} />
                {entry.derived && <span className="transcript-derived">Reformatted</span>}
                {showRecognition && comparedEntry === entry && entry.rawText !== undefined && (
                  <RecognitionComparison entry={entry} onCopyOriginal={() => void handleCopyOriginal(entry)} />
                )}
              </div>
              <span className="transcript-copy-feedback ui-visually-hidden" role="status" aria-live="polite">
                {copiedId === entry.id ? 'Copied' : ''}
              </span>
              <div className="transcript-actions" hidden={selecting} onClick={(event) => event.stopPropagation()}>
                <SmartOverflow
                  ariaLabel={`Actions for the transcript from ${formatTimestamp(entry.timestamp)}`}
                  moreLabel="More transcript actions"
                  actionClassName="transcript-action"
                  moreButtonClassName="transcript-more"
                  menuClassName="transcript-overflow-menu"
                  onMenuOpenChange={(open) => { if (!open) setConfirmDeleteEntry(null); }}
                >
                  <SmartOverflowAction
                    id="copy"
                    ariaLabel={copiedId === entry.id ? 'Copied transcript' : 'Copy transcript'}
                    priority="primary"
                    icon={<Copy />}
                    onSelect={() => void handleCopy(entry)}
                  >
                    {copiedId === entry.id ? 'Copied' : 'Copy'}
                  </SmartOverflowAction>
                  <SmartOverflowAction
                    id="copy-markdown"
                    priority="overflow"
                    onSelect={() => void handleCopyMarkdown(entry)}
                  >
                    Copy as Markdown
                  </SmartOverflowAction>
                  {showRecognition && entry.rawText !== undefined && (
                    <SmartOverflowAction
                      id="compare"
                      priority="overflow"
                      icon={<GitCompareArrows />}
                      onSelect={() => setComparedEntry((current) => current === entry ? null : entry)}
                    >
                      {comparedEntry === entry ? 'Hide what changed' : 'Show what changed'}
                    </SmartOverflowAction>
                  )}
                  <SmartOverflowAction
                    id="pin"
                    priority="overflow"
                    icon={<Star className={entry.pinned ? 'fill-current' : undefined} />}
                    onSelect={() => handleTogglePinned(entry)}
                  >
                    {entry.pinned ? 'Unpin transcript' : 'Pin transcript'}
                  </SmartOverflowAction>
                  <SmartOverflowAction
                    id="delete"
                    priority="overflow"
                    destructive
                    keepOpen
                    icon={<Trash2 />}
                    onSelect={() => {
                      if (confirmDeleteEntry !== entry) {
                        deleteArmedAtRef.current = performance.now();
                        setConfirmDeleteEntry(entry);
                        return;
                      }
                      // A double-click's second press must not confirm.
                      if (performance.now() - deleteArmedAtRef.current < POINTER_DELETE_CONFIRMATION_WINDOW_MS) return;
                      onDeleteEntries([entry]);
                      setConfirmDeleteEntry(null);
                      showNotice('Deleted transcript.');
                    }}
                  >
                    {confirmDeleteEntry === entry ? 'Confirm delete…' : 'Delete…'}
                  </SmartOverflowAction>
                </SmartOverflow>
              </div>
              </article>
            </Fragment>
          );
        })}
        {rendered.length < visible.length && (
          <button
            type="button"
            onClick={() => setRenderLimit((limit) => limit + HISTORY_RENDER_BATCH)}
            className="mx-auto my-3 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Show {Math.min(HISTORY_RENDER_BATCH, visible.length - rendered.length)} older
          </button>
        )}

        {selecting && entries.length > 0 && (
          <div
            role="group"
            aria-label="Selected transcripts"
            className="history-selection-bar"
            data-testid="history-selection-bar"
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              exitSelection();
            }}
          >
            {/* While selecting, copy feedback replaces the count here because
                the toolbar notice can be scrolled out of view. */}
            <span className="history-selection-count" role="status" aria-live="polite">
              {notice ?? (selectedCount === 0 ? 'Select transcripts to combine' : `${selectedCount} selected`)}
            </span>
            <button type="button" onClick={toggleSelectAllShown} disabled={visible.length === 0}>
              {allShownSelected ? 'Select none' : `Select all ${visible.length} shown`}
            </button>
            <button
              type="button"
              className="history-selection-primary"
              disabled={selectedCount === 0}
              onClick={() => void handleCopySelected('text')}
            >
              Copy combined
            </button>
            <button type="button" disabled={selectedCount === 0} onClick={() => void handleCopySelected('markdown')}>
              Copy as Markdown
            </button>
            <button type="button" onClick={exitSelection}>Done</button>
          </div>
        )}
      </div>

    </div>
  );
}

export const HistoryPanel = memo(HistoryPanelComponent);
