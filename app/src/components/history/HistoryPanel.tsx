import { MurmurWave } from '../ui/MurmurWave';
import { MAIN_WINDOW_SHORTCUTS } from '../../lib/keyboardShortcuts';
import { createPortal } from 'react-dom';
import { domKeyId } from '../../lib/keys';
import { NO_TEXT_ASSIST } from '../../lib/textAssist';
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Check, Copy, Ellipsis, FileText, GitCompareArrows, Pencil, Search, SearchX, Star, Trash2, X } from 'lucide-react';
import {
  HISTORY_EXPORT_FORMATS,
  combineHistoryText,
  entrySource,
  entryProfile,
  filterHistory,
  historyProfiles,
  profileFilterLabel,
  formatClockDuration,
  formatDuration,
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
import { EditTranscriptDialog } from './EditTranscriptDialog';
import type { SaveTranscriptEdit } from '../../lib/transcriptEdit';
import { HistoryFilterMenu } from './HistoryFilterMenu';

interface HistoryPanelProps {
  /** Optional heading rendered at the start of the toolbar row. */
  title?: string;
  titleId?: string;
  entries: HistoryEntry[];
  /** Clear the whole history. */
  onClear: () => void;
  /** Delete a narrowed set of history entries. */
  onDeleteEntries: (entries: readonly HistoryEntry[]) => void;
  trashCount?: number;
  dictationTrashCount?: number;
  onOpenTrash?: () => void;
  onSaveEdit?: SaveTranscriptEdit;
  correctionEnabled?: boolean;
  onTogglePinned?: (entry: HistoryEntry) => void;
  pinnedCount?: number;
  /** Bumped by the command palette to move focus into the search box. */
  focusSearchToken?: number;
  historyTools?: HTMLDivElement | null;
  triggerKey?: string;
  /** Offer the opt-in comparison of raw recognition with delivered text. */
  showRecognition?: boolean;
  /** Opt-in: tag rows with their app profile and offer an App filter. Display-only. */
  showProfile?: boolean;
}

const HISTORY_RENDER_BATCH = 30;
const SEARCH_BINDING = MAIN_WINDOW_SHORTCUTS.find(({ action }) => action === 'search')!.binding;

function HighlightedText({ segments }: { segments: ReturnType<typeof matchSegments> }) {
  return segments.map((segment, index) => segment.match ? (
    <mark key={index} className="transcript-match">{segment.text}</mark>
  ) : (
    <span key={index}>{segment.text}</span>
  ));
}

// Keep a little context before a late match without splitting a word. The
// full entry stays intact for expansion, copying, combining and export.
function searchPreview(segments: ReturnType<typeof matchSegments>) {
  const prefix = segments[0];
  if (!prefix || prefix.match || segments.length === 1 || prefix.text.length <= 40) return segments;
  const context = prefix.text.slice(-32).replace(/^\S*\s*/u, '');
  return [{ text: `… ${context}`, match: false }, ...segments.slice(1)];
}

// Share one ResizeObserver across all transcript rows instead of allocating one
// observer instance per card.
const clampedResizeCallbacks = new WeakMap<Element, () => void>();
let clampedResizeObserver: ResizeObserver | null = null;
function observeClampedResize(node: Element, callback: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  clampedResizeObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) clampedResizeCallbacks.get(entry.target)?.();
  });
  clampedResizeCallbacks.set(node, callback);
  clampedResizeObserver.observe(node);
  return () => {
    clampedResizeCallbacks.delete(node);
    clampedResizeObserver?.unobserve(node);
  };
}

function ClampedTranscript({ text, query }: { text: string; query: string }) {
  const textRef = useRef<HTMLParagraphElement>(null);
  const textId = useId();
  const segments = useMemo(() => matchSegments(text, query), [text, query]);
  const preview = useMemo(() => searchPreview(segments), [segments]);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [excerpt, setExcerpt] = useState<typeof segments | null>(null);
  const showingExcerpt = !expanded && excerpt === preview;

  useLayoutEffect(() => {
    const node = textRef.current;
    if (!node || expanded) return;
    // Measure the complete preview first. Even late hits can already fit
    // at wide window sizes. Recheck on width changes, not excerpt height.
    const width = node.clientWidth;
    const measure = () => {
      if (showingExcerpt) {
        if (node.clientWidth !== width) setExcerpt(null);
        return;
      }
      // WebKit includes the descenders of some book faces in scrollHeight.
      // A clipped line exceeds that ink overhang by a full line box.
      const clipped = node.scrollHeight - node.clientHeight > node.clientHeight / 4;
      setOverflows(clipped);
      if (clipped && preview !== segments) setExcerpt(preview);
    };
    measure();
    return observeClampedResize(node, measure);
  }, [expanded, preview, segments, showingExcerpt]);

  return (
    <>
      <p
        id={textId}
        ref={textRef}
        className="transcript-text"
        style={expanded ? undefined : {
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: 2,
          overflow: 'hidden',
        }}
      >
        <HighlightedText segments={showingExcerpt ? preview : segments} />
      </p>
      {(overflows || expanded) && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            setExcerpt(null);
            setExpanded((value) => !value);
          }}
          aria-controls={textId}
          aria-expanded={expanded}
          className="ui-text-button transcript-expand"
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
    ? entry.edited ? 'Matches the original recognition.' : 'Delivered exactly as recognized.'
    : changes === null
      ? 'Too long to compare word by word.'
      : `${changes} ${changes === 1 ? 'change' : 'changes'} from what was heard.`;
  return (
    <section className="transcript-compare" aria-label="What Murmur changed" onClick={(event) => event.stopPropagation()}>
      <p className="transcript-compare-summary">
        {summary}
        {entry.edited ? <span> Includes your edits.</span>
          : stages.length > 0 && changes !== 0 && <span> Changed by {stages.join(', ')}.</span>}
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
        <button type="button" className="ui-text-button transcript-expand" onClick={onCopyOriginal}>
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
  trashCount = 0,
  dictationTrashCount = 0,
  onOpenTrash,
  onSaveEdit,
  correctionEnabled = true,
  onTogglePinned = () => {},
  pinnedCount = 0,
  focusSearchToken,
  historyTools,
  triggerKey,
  showRecognition = false,
  showProfile = false,
}: HistoryPanelProps) {
  const [editing, setEditing] = useState<HistoryEntry | null>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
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
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const expanded = historyTools === undefined || (searchOpen && entries.length > 0);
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

  const openSearch = useCallback(() => {
    if (searchRef.current?.disabled) return;
    setSearchOpen(true);
    searchRef.current?.focus();
    searchRef.current?.select();
  }, []);

  useLayoutEffect(() => {
    if (searchOpen) {
      searchRef.current?.focus();
      const viewport = searchRef.current?.closest('.home-dashboard');
      if (viewport) viewport.scrollTop = 0;
    }
  }, [searchOpen]);

  useEffect(() => {
    if (focusSearchToken !== undefined) openSearch();
  }, [focusSearchToken, openSearch]);

  useEffect(() => {
    if (!historyTools || !entries.length || selecting) return;
    const typeToSearch = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey
        || event.metaKey || event.key.length !== 1 || !event.key.trim() || domKeyId(event) === triggerKey) return;
      const target = event.target;
      const inDaybook = target instanceof HTMLElement && target.matches(
        '.transcript-card, .ui-window-header:has(.home-nav) button, .home-talk button',
      );
      if (target !== document.body && !inDaybook) return;
      // Settings (including any open editor) stays mounted behind the timeline.
      const hidden = '[hidden], [inert], [aria-hidden="true"]';
      if (historyTools.closest(hidden)) return;
      const overlays = document.querySelectorAll('[role="dialog"], [role="menu"], [role="alertdialog"]');
      if (Array.from(overlays).some(element => !element.closest(hidden))) return;
      event.preventDefault();
      setQuery(event.key);
      openSearch();
    };
    window.addEventListener('keydown', typeToSearch);
    return () => window.removeEventListener('keydown', typeToSearch);
  }, [historyTools, entries.length, selecting, triggerKey, openSearch]);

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
      setSearchOpen(false);
      setQuery('');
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
  const newest = useMemo(() => entries.reduce<HistoryEntry | undefined>(
    (latest, entry) => !latest || entry.timestamp >= latest.timestamp ? entry : latest, undefined,
  ), [entries]);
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

  const dismissSearch = () => {
    setQuery('');
    setSearchOpen(false);
    searchButtonRef.current?.focus();
  };
  const closeSearch = () => {
    setQuery('');
    searchRef.current?.focus();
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
    if (expanded) searchRef.current?.focus();
    else searchButtonRef.current?.focus();
  };
  const searching = query.trim() !== '';
  const narrowed = filtersActive || searching;
  const resultSummary = visible.length === 0
    ? 'No matching transcripts'
    : `Showing ${visible.length} of ${entries.length}`;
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

  const actions = (
    <>
      {entries.length > 0 && historyTools && (
        <button ref={searchButtonRef} type="button" className="ui-icon-button"
          aria-label="Search transcripts" aria-expanded={expanded} aria-controls={searchInputId}
          title={`Search transcripts (${SEARCH_BINDING})`} onClick={expanded ? dismissSearch : openSearch}>
          <Search aria-hidden="true" size={16} />
        </button>
      )}
      {(entries.length > 0 || historyTools === undefined) && <HistoryFilterMenu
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
      />}
      <AnimatedDropdown disabled={entries.length === 0 && !onOpenTrash} open={exportOpen} onOpenChange={setExportOpen}>
        <AnimatedDropdownTrigger className="history-export-trigger" aria-label="More history actions">
          <Ellipsis aria-hidden="true" />
        </AnimatedDropdownTrigger>
        <AnimatedDropdownContent align="end" side="bottom" className="history-export-menu min-w-56">
          <AnimatedDropdownItem
            disabled={!selecting && visible.length === 0}
            onClick={() => {
              setExportOpen(false);
              if (selecting) exitSelection();
              else enterSelection();
            }}
          >
            {selecting ? 'Done selecting' : 'Select transcripts to combine…'}
          </AnimatedDropdownItem>
          <AnimatedDropdownSeparator />
          {onOpenTrash && <>
            <AnimatedDropdownItem onClick={() => { setExportOpen(false); onOpenTrash(); }}>Trash ({trashCount})</AnimatedDropdownItem>
            <AnimatedDropdownSeparator />
          </>}
          <p className="ui-menu-label">
            Copy {visible.length} shown
          </p>
          {HISTORY_EXPORT_FORMATS.map((format) => (
            <AnimatedDropdownItem
              disabled={visible.length === 0}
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
              disabled={visible.length === 0}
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
                  showNotice(`Removed ${count} ${count === 1 ? 'entry' : 'entries'}.`);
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
            disabled={entries.length === 0 && dictationTrashCount === 0}
            className="h-auto min-h-(--ui-menu-row) w-full min-w-0 justify-start gap-2 rounded-(--ui-radius-menu-item) px-2 py-1 shadow-none"
          />
        </AnimatedDropdownContent>
      </AnimatedDropdown>
    </>
  );
  const showMasthead = historyTools !== undefined && !expanded && !narrowed && !selecting;
  const firstDay = new Date(rendered[0]?.timestamp ?? filterNow);
  const dayLabel = historyDayLabel(firstDay.getTime());
  const relativeDay = dayLabel === 'Today' || dayLabel === 'Yesterday';

  return (
    <div className="flex flex-1 flex-col overflow-hidden" data-empty={entries.length === 0}>
      {editing && onSaveEdit && entries.includes(editing) && (
        <EditTranscriptDialog entry={editing} correctionEnabled={correctionEnabled}
          onSave={onSaveEdit} onClose={() => setEditing(null)} returnTo={menuTrigger.current} />
      )}
      <div className="shrink-0">
        <div className="history-toolbar">
          {title && <h2 id={titleId} className="ui-visually-hidden">{title}</h2>}
          {showMasthead && (
            <div className="daybook-date">
              <h2>{relativeDay ? dayLabel : firstDay.toLocaleDateString(undefined, { weekday: 'long' })}</h2>
              <time dateTime={firstDay.toISOString()}>
                {firstDay.toLocaleDateString(undefined, relativeDay
                  ? { weekday: 'long', month: 'long', day: 'numeric' }
                  : { dateStyle: 'long' })}
              </time>
            </div>
          )}
          <div
            data-testid="history-search-shell"
            data-expanded={expanded}
            hidden={!expanded}
            className="history-search"
            aria-disabled={entries.length === 0}
          >
            <Search aria-hidden="true" className="history-search-icon" />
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
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                if (historyTools) dismissSearch();
                else closeSearch();
              }}
              placeholder="Search"
              aria-label="Search transcripts"
              className="absolute inset-0 h-full w-full border-0 bg-transparent py-1 pl-7 pr-10 text-on-surface outline-none placeholder:text-on-surface-variant [&::-webkit-search-cancel-button]:appearance-none"
            />
            {query || historyTools ? (
              <button
                type="button"
                onClick={query ? closeSearch : dismissSearch}
                aria-label={query ? 'Clear transcript search' : 'Close transcript search'}
                className="history-search-clear"
              >
                <X aria-hidden="true" size={12} />
              </button>
            ) : (
              <kbd aria-hidden="true">{SEARCH_BINDING}</kbd>
            )}
          </div>

          {historyTools ? createPortal(actions, historyTools) : historyTools === undefined && actions}
        </div>

        <span className="ui-visually-hidden" role="status" aria-atomic="true">
          {narrowed && entries.length > 0 ? resultSummary : ''}
        </span>
        {narrowed && visible.length > 0 && (
          <p className="history-filtered-note">
            {resultSummary}
            <button type="button" className="ui-text-button" onClick={showAll}>Show all</button>
          </p>
        )}

        {notice && !selecting && (
          <p role="status" className="daybook-feedback">{notice}</p>
        )}
      </div>

      <div className="history-list">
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
              {notice ?? (selectedCount === 0 ? 'Select transcripts' : `${selectedCount} selected`)}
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
        {entries.length === 0 ? (
          <div className="home-history-empty">
            <MurmurWave />
            <h2>No dictations yet</h2>
            <p>Everything you dictate is kept here, on this Mac.</p>
          </div>
        ) : visible.length === 0 ? (
          <div className="home-history-empty">
            <SearchX aria-hidden="true" />
            <h2>{resultSummary}</h2>
            <p>{filtersActive ? 'Try a different filter or show all dictations.' : 'Try another word or a file name.'}</p>
            <button type="button" onClick={showAll} className="ui-text-button">Show all</button>
          </div>
        ) : rendered.map((entry, index) => {
          const isNewest = entry === newest;
          const showDayLabel = index === 0 || historyDayKey(entry.timestamp) !== historyDayKey(rendered[index - 1].timestamp);
          const endsDay = index === rendered.length - 1 || historyDayKey(entry.timestamp) !== historyDayKey(rendered[index + 1].timestamp);
          const profile = showProfile ? entryProfile(entry) : null;
          return (
            <Fragment key={entry.id}>
              {showDayLabel && !(index === 0 && showMasthead) && <p className="history-date-label">{historyDayLabel(entry.timestamp)}</p>}
              <article
                data-testid="transcript-card"
                data-copied={copiedId === entry.id}
                data-day-start={showDayLabel}
                data-day-end={endsDay}
                data-newest={isNewest}
                data-lead={showMasthead && index === 0 || undefined}
                data-selecting={selecting || undefined}
                data-selected={selecting ? selected.has(entry) : undefined}
                tabIndex={0}
                aria-label={selecting
                  ? `Transcription from ${formatTimestamp(entry.timestamp)}, ${selected.has(entry) ? 'selected' : 'not selected'}. Press Space to ${selected.has(entry) ? 'deselect' : 'select'}.`
                  : `Transcription from ${formatTimestamp(entry.timestamp)}. Press Enter or Space to copy.`}
                onClick={(event) => handleCardClick(event, entry)}
                onKeyDown={(event) => {
                  if (selecting && event.key === 'Escape') {
                    event.preventDefault();
                    event.currentTarget.focus();
                    exitSelection();
                    return;
                  }
                  if (event.target !== event.currentTarget) return;
                  if (event.key !== ' ' && event.key !== 'Enter') return;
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
              <div className="transcript-info">
                <time className="transcript-time" dateTime={new Date(entry.timestamp).toISOString()}>
                  {formatTimestamp(entry.timestamp)}
                </time>
                {(entry.duration > 0 || entry.pinned) && !selecting && (
                  <span className="transcript-duration">
                    {entry.pinned && (
                      <span title="Pinned" className="transcript-pin">
                        <Star aria-hidden="true" />
                        <span className="ui-visually-hidden">Pinned</span>
                      </span>
                    )}
                    {entry.duration > 0 && <>
                      <span className="ui-visually-hidden">Length </span>
                      {Math.round(entry.duration) < 60 ? formatDuration(entry.duration) : formatClockDuration(entry.duration)}
                    </>}
                  </span>
                )}
                {entrySource(entry) === 'file' ? (
                  <span title={entry.sourceName} className="transcript-file">
                    <svg className="transcript-file-icon" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
                    <span className="truncate">
                      <HighlightedText segments={matchSegments(entry.sourceName || 'File', query)} />
                    </span>
                  </span>
                ) : null}
              </div>
              <div className="transcript-body">
                <ClampedTranscript text={entry.text} query={query} />
                {(entry.interruption || profile !== null) && (
                  <div className="transcript-meta">
                    {profile !== null && (
                      <span title={`App profile: ${profile}`} className="transcript-profile-tag">
                        <span className="ui-visually-hidden">App profile: </span>
                        <span className="truncate">{profile}</span>
                      </span>
                    )}
                    {entry.interruption && (
                      <span title={`Capture interrupted: ${entry.interruption.reason}`} className="transcript-interrupted">
                        Interrupted
                      </span>
                    )}
                  </div>
                )}
                {entry.derived && <span className="transcript-derived">Reformatted</span>}
                {showRecognition && comparedEntry === entry && entry.rawText !== undefined && (
                  <RecognitionComparison entry={entry} onCopyOriginal={() => void handleCopyOriginal(entry)} />
                )}
              </div>
              <span className="transcript-copy-feedback" role="status" aria-live="polite">
                {copiedId === entry.id ? 'Copied' : ''}
              </span>
              <div className="transcript-actions" hidden={selecting} onClick={(event) => event.stopPropagation()}>
                <SmartOverflow
                  ariaLabel={`Actions for the transcript from ${formatTimestamp(entry.timestamp)}`}
                  moreLabel="More transcript actions"
                  onMenuOpenChange={(open, details) => {
                    if (open) menuTrigger.current = details.trigger instanceof HTMLElement ? details.trigger : null;
                  }}
                  actionClassName="transcript-action"
                  moreButtonClassName="transcript-more"
                  menuClassName="transcript-overflow-menu"
                >
                  <SmartOverflowAction
                    id="copy"
                    priority="overflow"
                    icon={copiedId === entry.id ? <Check /> : <Copy />}
                    onSelect={() => void handleCopy(entry)}
                  >
                    {copiedId === entry.id ? 'Copied' : 'Copy'}
                  </SmartOverflowAction>
                  <SmartOverflowAction
                    id="copy-markdown"
                    priority="overflow"
                    icon={<FileText />}
                    onSelect={() => void handleCopyMarkdown(entry)}
                  >
                    Copy as Markdown
                  </SmartOverflowAction>
                  {onSaveEdit && (
                    <SmartOverflowAction id="edit" priority="overflow" icon={<Pencil />} onSelect={() => setEditing(entry)}>
                      Edit transcript…
                    </SmartOverflowAction>
                  )}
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
                    icon={<Trash2 />}
                    onSelect={() => onDeleteEntries([entry])}
                  >
                    Delete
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
            className="ui-text-button"
            data-placement="list-end"
          >
            Show {Math.min(HISTORY_RENDER_BATCH, visible.length - rendered.length)} older
          </button>
        )}
      </div>

    </div>
  );
}

export const HistoryPanel = memo(HistoryPanelComponent);
