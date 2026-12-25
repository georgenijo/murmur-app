/** Half-open range of transcript rows. */
export type RowRange = readonly [from: number, to: number];

export interface WindowRow {
  readonly id: number;
  /** What the row's paragraph shows, echo tag included. */
  readonly text: string;
  /** Visible speaker label, '' on a continuation row. */
  readonly label: string;
  readonly continues: boolean;
  /** The next row continues this one. */
  readonly continued: boolean;
}

/** How the transcript is currently laid out. Heights only hold for one of these. */
export interface TextMetrics {
  readonly width: number;
  readonly lineHeight: number;
  /** Changes whenever measured heights stop being comparable. */
  readonly key: string;
  readonly measure: (text: string) => number;
}

const FALLBACK_ROW_HEIGHT = 40;

const NEWLINE = 10;
const HYPHEN = 45;

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 13;
}

/**
 * Lines `text` takes at `width` with `white-space: pre-wrap; overflow-wrap:
 * break-word`, breaking after spaces and hyphens. Scans by hand because opening
 * a transcript runs it once per line.
 */
export function countLines(text: string, width: number, measure: (text: string) => number): number {
  const space = measure(' ');
  let lines = 1;
  let used = 0;
  let index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === NEWLINE) {
      lines += 1;
      used = 0;
      index += 1;
      continue;
    }
    if (isSpace(code)) {
      used += space; // A trailing space hangs past the edge.
      index += 1;
      continue;
    }
    const start = index;
    let next = code;
    do {
      const hyphen = next === HYPHEN;
      index += 1;
      next = text.charCodeAt(index);
      if (hyphen && next !== HYPHEN) break;
    } while (index < text.length && next !== NEWLINE && !isSpace(next));
    const size = measure(text.slice(start, index));
    if (used > 0 && used + size > width) {
      lines += 1;
      used = 0;
    }
    if (size > width) {
      const extra = Math.ceil(size / width) - 1;
      lines += extra;
      used = size - extra * width;
    } else used += size;
  }
  return lines;
}

/**
 * Row heights for a transcript that is only partly in the DOM. A row counts at
 * its measured height once it has been mounted, and at an estimate before that:
 * its line count from text widths, plus what mounted rows of the same shape
 * measured. No CSS value is repeated here.
 */
export class TranscriptHeights {
  private rows: readonly WindowRow[] = [];
  private metrics: TextMetrics | null = null;
  private readonly measured = new Map<number, { shape: string; text: string; height: number }>();
  private readonly shapes = new Map<string, Map<number, number>>();
  private readonly lines = new Map<number, { text: string; count: number }>();
  private offsets = new Float64Array(1);
  private stale = true;

  get length(): number { return this.rows.length; }

  setRows(rows: readonly WindowRow[]): void {
    if (rows === this.rows) return;
    this.rows = rows;
    this.stale = true;
  }

  /** True when the layout changed, which drops every measured height. */
  setMetrics(metrics: TextMetrics): boolean {
    if (this.metrics?.key === metrics.key) return false;
    this.metrics = metrics;
    this.measured.clear();
    this.shapes.clear();
    this.lines.clear();
    this.stale = true;
    return true;
  }

  /** Record a mounted row: its height, and its paragraph's height. */
  record(index: number, height: number, textHeight: number): void {
    const row = this.rows[index];
    const shape = shapeOf(row);
    const known = this.measured.get(row.id);
    if (known && known.height === height && known.shape === shape && known.text === row.text) return;
    this.measured.set(row.id, { shape, text: row.text, height });
    this.stale = true;
    if (!this.metrics) return;
    const count = Math.max(1, Math.round(textHeight / this.metrics.lineHeight));
    let heights = this.shapes.get(shape);
    if (!heights) this.shapes.set(shape, heights = new Map());
    heights.set(count, height);
  }

  /** Distance from the top of the list to the top of row `index`. */
  offset(index: number): number {
    if (this.stale) this.rebuild();
    return this.offsets[Math.min(index, this.rows.length)];
  }

  /** The row at distance `y` from the top of the list. */
  indexAt(y: number): number {
    if (this.stale) this.rebuild();
    let low = 0;
    let high = this.rows.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.offsets[middle] <= y) low = middle;
      else high = middle - 1;
    }
    return Math.max(0, low);
  }

  private rebuild(): void {
    this.stale = false;
    const { rows } = this;
    if (this.offsets.length !== rows.length + 1) this.offsets = new Float64Array(rows.length + 1);
    let y = 0;
    for (let index = 0; index < rows.length; index += 1) {
      this.offsets[index] = y;
      y += this.height(rows[index]);
    }
    this.offsets[rows.length] = y;
  }

  private height(row: WindowRow): number {
    const known = this.measured.get(row.id);
    const shape = shapeOf(row);
    if (known && known.text === row.text && known.shape === shape) return known.height;
    return this.estimate(row, shape);
  }

  private estimate(row: WindowRow, shape: string): number {
    if (!this.metrics) return FALLBACK_ROW_HEIGHT;
    let line = this.lines.get(row.id);
    if (line?.text !== row.text) {
      line = { text: row.text, count: countLines(row.text, this.metrics.width, this.metrics.measure) };
      this.lines.set(row.id, line);
    }
    const { count } = line;
    const heights = this.shapes.get(shape) ?? this.similarShape(row);
    const exact = heights?.get(count);
    if (exact !== undefined) return exact;
    // One line can be shorter than its time label, so extrapolate from the most lines seen.
    let nearest = 0;
    for (const seen of heights?.keys() ?? []) if (Math.abs(seen - count) < Math.abs(nearest - count) || nearest <= 1) nearest = seen;
    return nearest === 0
      ? count * this.metrics.lineHeight
      : Math.max(this.metrics.lineHeight, heights!.get(nearest)! + (count - nearest) * this.metrics.lineHeight);
  }

  /** Same grouping under another speaker's label: right unless that label wraps differently. */
  private similarShape(row: WindowRow): Map<number, number> | undefined {
    const grouping = groupingOf(row);
    for (const [shape, heights] of this.shapes) if (shape.startsWith(grouping)) return heights;
    return this.shapes.values().next().value;
  }
}

function groupingOf(row: WindowRow): string {
  return `${row.continues ? 1 : 0}${row.continued ? 1 : 0}|`;
}

function shapeOf(row: WindowRow): string {
  return groupingOf(row) + row.label;
}

/** Sort, clamp and join ranges that touch, so gaps between them are never empty. */
export function mergeRanges(ranges: readonly RowRange[], length: number): RowRange[] {
  const merged: [number, number][] = [];
  const sorted = ranges
    .map(([from, to]): [number, number] => [Math.max(0, from), Math.min(length, to)])
    .filter(([from, to]) => from < to)
    .sort((left, right) => left[0] - right[0]);
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  return merged;
}

export function sameRanges(left: readonly RowRange[], right: readonly RowRange[]): boolean {
  return left.length === right.length
    && left.every((range, index) => range[0] === right[index][0] && range[1] === right[index][1]);
}

type Identified = readonly { readonly id: number }[];

/** Where a row of `before` went in `after`; undefined when it is gone. */
function locator(before: Identified, after: Identified): (index: number) => number | undefined {
  let indexes: Map<number, number> | null = null;
  return (index) => {
    const { id } = before[index];
    if (after[index]?.id === id) return index;
    indexes ??= new Map(after.map((row, position) => [row.id, position]));
    return indexes.get(id);
  };
}

/** The first row from `index` on that is still listed, as its old and new index. */
export function survivingRow(before: Identified, index: number, after: Identified): [before: number, after: number] | null {
  const locate = locator(before, after);
  for (let old = index; old < before.length; old += 1) {
    const now = locate(old);
    if (now !== undefined) return [old, now];
  }
  return null;
}

/**
 * The same mounted rows after the list changed (echo lines shown or hidden, a
 * line inserted). Without this, one render would unmount a selected row.
 */
export function carryRanges(ranges: readonly RowRange[], before: Identified, after: Identified): RowRange[] {
  const locate = locator(before, after);
  const carried: RowRange[] = [];
  for (const [from, to] of ranges) {
    let first: number | undefined;
    let last: number | undefined;
    for (let index = from; index < to && first === undefined; index += 1) first = locate(index);
    for (let index = to - 1; index >= from && last === undefined; index -= 1) last = locate(index);
    if (first !== undefined && last !== undefined) carried.push([first, last + 1]);
  }
  return mergeRanges(carried, after.length);
}
