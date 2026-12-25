import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { MeetingSegment } from '../../lib/meetings';
import { isSpeakerEcho, TranscriptRow, transcriptRowText } from './TranscriptRow';
import {
  carryRanges, mergeRanges, sameRanges, survivingRow, TranscriptHeights,
  type RowRange, type TextMetrics, type WindowRow,
} from './transcriptWindow';

/** Shorter transcripts keep every line mounted: about an hour of talk and below. */
export const WINDOWED_TRANSCRIPT_MIN_LINES = 1_000;

/** Distance kept mounted above and below the viewport. */
const OVERSCAN_PX = 800;
/** The mounted range moves in steps, so most scroll events render nothing. */
const STEP = 20;
/** Enough rows to learn the text width, font and row shapes before the first paint. */
const FIRST_ROWS = 40;

interface WindowedTranscriptProps {
  segments: MeetingSegment[];
  continuations: boolean[];
  displays: string[];
  retainAudio: boolean;
  onPlaySegment?: (target: { speaker: MeetingSegment['speaker']; startMs: number }) => void;
  playbackDisabled?: boolean;
  /** Capture is still adding lines, so the total is not known yet. */
  growing: boolean;
}

/**
 * A long transcript with only the lines near the viewport mounted, and sized
 * gaps for the rest. Lines that hold the text selection, the caret or keyboard
 * focus stay mounted wherever the reader scrolls, and a selection that reaches
 * across a gap mounts everything inside it, so copying is the browser's own.
 */
export const WindowedTranscript = memo(function WindowedTranscript({ segments, continuations, displays, retainAudio, onPlaySegment, playbackDisabled, growing }: WindowedTranscriptProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [heights] = useState(() => new TranscriptHeights());
  const [mounted, setMounted] = useState<{ segments: MeetingSegment[]; ranges: RowRange[] }>(
    () => ({ segments, ranges: mergeRanges([[0, FIRST_ROWS]], segments.length) }),
  );
  const ranges = mounted.segments === segments
    ? mounted.ranges
    : carryRanges(mounted.ranges, mounted.segments, segments);

  const rows = useMemo(() => segments.map((segment, index): WindowRow => ({
    id: segment.id,
    text: isSpeakerEcho(segment) ? `Speaker echo ${transcriptRowText(segment)}` : transcriptRowText(segment),
    label: continuations[index] ? '' : displays[index],
    continues: continuations[index],
    continued: continuations[index + 1] ?? false,
  })), [segments, continuations, displays]);

  const playable = useMemo(
    () => segments.map((segment) => Boolean(retainAudio && onPlaySegment && segment.audioAvailable)),
    [segments, retainAudio, onPlaySegment],
  );

  // The row at the top edge of the viewport, as of the last scroll or layout.
  const reading = useRef<{ rows: WindowRow[]; index: number | null; scrollTop: number; listTop: number; width: number } | null>(null);

  const remember = (list: HTMLElement, scroller: HTMLElement) => {
    const { scrollTop } = scroller;
    const listTop = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scrollTop;
    const above = scrollTop - listTop;
    reading.current = { rows, index: above > 0 ? heights.indexAt(above) : null, scrollTop, listTop, width: list.clientWidth };
  };

  const mountWanted = (list: HTMLElement, scroller: HTMLElement) => {
    if (!reading.current || list.clientWidth === 0) return;
    const { scrollTop, listTop } = reading.current;
    const top = scrollTop - listTop;
    const near: RowRange = [
      Math.floor(heights.indexAt(top - OVERSCAN_PX) / STEP) * STEP,
      Math.ceil((heights.indexAt(top + scroller.clientHeight + OVERSCAN_PX) + 1) / STEP) * STEP,
    ];
    const next = mergeRanges([near, ...heldRanges(list, ranges, playable)], segments.length);
    if (!sameRanges(next, ranges)) setMounted({ segments, ranges: next });
  };

  /** Measure what is mounted, size the gaps, and keep the line being read where it was. */
  const settle = () => {
    const list = listRef.current;
    const scroller = list && scrollerOf(list);
    if (!list || !scroller) return;
    const was = reading.current;
    const kept = was && was.index !== null ? survivingRow(was.rows, was.index, rows) : null;
    const wasAt = kept ? heights.offset(kept[0]) : 0;
    heights.setRows(rows);
    // New gaps have no height yet. Size them before anything reads layout, or
    // the browser clamps the scroll position to the short list.
    sizeGaps(list, ranges, heights);
    // Hidden or not laid out: every height would read as zero and mount every row.
    if (list.clientWidth === 0) return;
    const current = scroller.scrollTop;
    const clamped = was !== null && current < was.scrollTop
      && current >= scroller.scrollHeight - scroller.clientHeight - 1;
    const listTop = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + current;
    const metrics = readMetrics(list);
    const relaid = metrics !== null && heights.setMetrics(metrics);
    eachChild(list, ranges, segments.length, (element, from, _to, gap) => {
      if (gap) return;
      heights.record(from, element.getBoundingClientRect().height, element.querySelector('p')!.getBoundingClientRect().height);
    });
    sizeGaps(list, ranges, heights);
    if (was && kept) {
      const shift = heights.offset(kept[1]) - wasAt + (relaid ? listTop - was.listTop : 0);
      if (clamped || Math.abs(shift) >= 0.5) scroller.scrollTop = (clamped ? was.scrollTop : current) + shift;
    }
    remember(list, scroller);
    mountWanted(list, scroller);
  };
  useLayoutEffect(settle);

  const latest = useRef({ settle, remember, mountWanted });
  useLayoutEffect(() => { latest.current = { settle, remember, mountWanted }; });

  useEffect(() => {
    const list = listRef.current!;
    const scroller = scrollerOf(list);
    if (!scroller) return;
    // Synchronous, so rows are in place before the frame that reveals them.
    const resettle = () => flushSync(() => latest.current.settle());
    const onScroll = () => {
      if (list.clientWidth !== reading.current?.width) {
        resettle();
        return;
      }
      latest.current.remember(list, scroller);
      flushSync(() => latest.current.mountWanted(list, scroller));
    };
    // Focus is nowhere while it moves between lines. Releasing the old line at
    // once would unmount the one Tab is about to land on.
    let released = 0;
    const onFocusOut = () => {
      cancelAnimationFrame(released);
      released = requestAnimationFrame(resettle);
    };
    const onSelection = () => flushSync(() => latest.current.mountWanted(list, scroller));
    scroller.addEventListener('scroll', onScroll, { passive: true });
    list.addEventListener('focusin', resettle);
    list.addEventListener('focusout', onFocusOut);
    document.addEventListener('selectionchange', onSelection);
    document.addEventListener('copy', onSelection, true);
    // The scroll area, not the list: sizing gaps must not notify this observer.
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resettle);
    resize?.observe(scroller);
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      list.removeEventListener('focusin', resettle);
      list.removeEventListener('focusout', onFocusOut);
      cancelAnimationFrame(released);
      document.removeEventListener('selectionchange', onSelection);
      document.removeEventListener('copy', onSelection, true);
      resize?.disconnect();
    };
  }, []);

  const total = growing ? -1 : segments.length;
  const children: JSX.Element[] = [];
  let end = 0;
  const gapBefore = (index: number) => {
    // Named after the row above it, so React never has to move a mounted row.
    if (index > end) children.push(<div key={end === 0 ? 'top' : `after-${segments[end - 1].id}`} className="meeting-transcript-gap" aria-hidden="true" />);
  };
  for (const [from, to] of ranges) {
    gapBefore(from);
    for (let index = from; index < to; index += 1) {
      const segment = segments[index];
      children.push(<TranscriptRow key={segment.id} segment={segment} continues={continuations[index]} continued={rows[index].continued}
        display={displays[index]} position={index + 1} total={total}
        onPlaySegment={onPlaySegment} playable={playable[index]} playbackDisabled={playbackDisabled} />);
    }
    end = to;
  }
  gapBefore(segments.length);
  return <div ref={listRef} className="meeting-transcript-window" role="feed" aria-labelledby="meeting-transcript-title">{children}</div>;
});

function scrollerOf(list: HTMLElement): HTMLElement | null {
  return list.closest<HTMLElement>('.meeting-workspace');
}

/** Visit the list's children with the rows each stands for: one row, or a whole gap. */
function eachChild(
  list: HTMLElement,
  ranges: readonly RowRange[],
  length: number,
  visit: (element: Element, from: number, to: number, gap: boolean) => void,
): void {
  let element = list.firstElementChild;
  let end = 0;
  const step = (from: number, to: number, gap: boolean) => {
    if (!element) return;
    visit(element, from, to, gap);
    element = element.nextElementSibling;
  };
  for (const [from, to] of ranges) {
    if (from > end) step(end, from, true);
    for (let index = from; index < to; index += 1) step(index, index + 1, false);
    end = to;
  }
  if (length > end) step(end, length, true);
}

function sizeGaps(list: HTMLElement, ranges: readonly RowRange[], heights: TranscriptHeights): void {
  eachChild(list, ranges, heights.length, (element, from, to, gap) => {
    if (gap) (element as HTMLElement).style.height = `${heights.offset(to) - heights.offset(from)}px`;
  });
}

/** Rows that must stay mounted although they may be far from the viewport. */
function heldRanges(list: HTMLElement, ranges: readonly RowRange[], playable: readonly boolean[]): RowRange[] {
  const { length } = playable;
  // Select All ends at the last text in the page, so the last line has to be in it.
  const held: RowRange[] = [[0, 1], [length - 1, length]];
  // Tab reaches the list from either side at its first or last play button.
  const first = playable.indexOf(true);
  if (first >= 0) held.push([first, first + 1], [playable.lastIndexOf(true), playable.lastIndexOf(true) + 1]);

  const selection = document.getSelection();
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  const focused = document.activeElement;
  let from = Infinity;
  let to = 0;
  eachChild(list, ranges, length, (element, start, end) => {
    if (range && !range.collapsed && range.intersectsNode(element)) {
      from = Math.min(from, start);
      to = end;
    }
    // Keep the next stop for Tab and Shift+Tab too, so focus never skips lines.
    if ((focused && element.contains(focused)) || (range?.collapsed && element.contains(range.startContainer))) {
      const before = playable.lastIndexOf(true, start - 1);
      const after = playable.indexOf(true, start + 1);
      held.push([start > 0 && before >= 0 ? before : start, after >= 0 ? after + 1 : start + 1]);
    }
  });
  if (from < to) held.push([from, to]);
  return held;
}

let context: CanvasRenderingContext2D | null | undefined;

function readMetrics(list: HTMLElement): TextMetrics | null {
  const paragraph = list.querySelector('.meeting-transcript-row p');
  if (!paragraph) return null;
  const { width } = paragraph.getBoundingClientRect();
  const { font, fontSize, lineHeight } = getComputedStyle(paragraph);
  const size = parseFloat(fontSize) || 15;
  context ??= document.createElement('canvas').getContext('2d');
  // Adding up character widths ignores kerning, but costs one canvas read per
  // character of the alphabet instead of one per distinct word.
  const widths = new Map<string, number>();
  const measure = (text: string) => {
    let known = widths.get(text);
    if (known === undefined) {
      if (context) context.font = font;
      known = context ? context.measureText(text).width : text.length * size * 0.5;
      widths.set(text, known);
    }
    return known;
  };
  const ascii = new Float64Array(128);
  return {
    width: width || Infinity,
    lineHeight: parseFloat(lineHeight) || size * 1.5,
    key: `${width}|${lineHeight}|${font}|${window.devicePixelRatio}`,
    measure: (text) => {
      let sum = 0;
      for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        // Joined scripts and emoji have no per-character width.
        if (code >= 128) return measure(text);
        sum += ascii[code] ||= measure(text[index]);
      }
      return sum;
    },
  };
}
