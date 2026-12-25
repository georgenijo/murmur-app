import { describe, expect, it } from 'vitest';
import { carryRanges, countLines, mergeRanges, survivingRow, TranscriptHeights, type TextMetrics, type WindowRow } from './transcriptWindow';

const measure = (text: string) => text.length * 10;
const metrics = (width: number): TextMetrics => ({ width, lineHeight: 20, key: String(width), measure });
const row = (id: number, text = 'one', extra: Partial<WindowRow> = {}): WindowRow => ({ id, text, label: 'Me', continues: false, continued: false, ...extra });
const ids = (...list: number[]) => list.map((id) => ({ id }));

describe('countLines', () => {
  it.each([
    ['', 1],
    ['aaaa bbbb', 1],
    ['aaaa bbbb cc', 2],
    ['aaaa bbbb      ', 1], // trailing spaces hang
    ['aaaa\n\nbbbb', 3],
    ['a'.repeat(25), 3], // unbroken text breaks anywhere
    ['aa ' + 'b'.repeat(25), 4], // and starts on its own line
    ['aaaaaa-bbbbbb', 2], // a hyphen is a break
  ])('%j takes %i lines at ten characters', (text, lines) => {
    expect(countLines(text, 100, measure)).toBe(lines);
  });
});

describe('TranscriptHeights', () => {
  it('estimates unmounted rows from mounted rows of the same shape, then trusts measurements', () => {
    const heights = new TranscriptHeights();
    const two = 'aaaa bbbb cccc';
    heights.setRows([row(1), row(2, two), row(3), row(4, two), row(5, `${two} ${two}`)]);
    heights.setMetrics(metrics(100));
    heights.record(0, 28, 20); // one line, held up by its time label
    heights.record(1, 56, 40);
    expect(heights.offset(2)).toBe(84);
    expect(heights.offset(3) - heights.offset(2)).toBe(28);
    expect(heights.offset(4) - heights.offset(3)).toBe(56);
    // Unseen line counts extend from the two-line row, not the propped-up one.
    expect(heights.offset(5) - heights.offset(4)).toBe(56 + (countLines(`${two} ${two}`, 100, measure) - 2) * 20);
    heights.record(3, 61, 40);
    expect(heights.offset(4) - heights.offset(3)).toBe(61);
  });

  it('forgets measurements when the layout, the text or the grouping changes', () => {
    const heights = new TranscriptHeights();
    heights.setRows([row(1)]);
    expect(heights.setMetrics(metrics(100))).toBe(true);
    heights.record(0, 500, 20);
    expect(heights.setMetrics(metrics(100))).toBe(false);
    expect(heights.offset(1)).toBe(500);
    heights.setRows([row(1, 'aaaa bbbb cccc')]);
    expect(heights.offset(1)).toBe(520);
    heights.setMetrics(metrics(50));
    expect(heights.offset(1)).toBe(60);
  });

  it('finds the row at a distance', () => {
    const heights = new TranscriptHeights();
    heights.setRows([row(1), row(2), row(3)]);
    expect([-5, 0, 39, 40, 85, 9_999].map((y) => heights.indexAt(y))).toEqual([0, 0, 0, 1, 2, 2]);
  });
});

describe('ranges', () => {
  it('joins ranges that touch and drops what is out of bounds', () => {
    expect(mergeRanges([[8, 12], [-5, 2], [2, 4], [11, 30], [40, 50]], 20)).toEqual([[0, 4], [8, 20]]);
  });

  it('follows rows when lines are hidden, shown or inserted', () => {
    const before = ids(1, 2, 3, 4, 5, 6);
    expect(carryRanges([[0, 2], [4, 6]], before, ids(1, 2, 3, 4, 5, 6, 7))).toEqual([[0, 2], [4, 6]]);
    expect(carryRanges([[1, 4]], before, ids(1, 3, 5, 6))).toEqual([[1, 2]]);
    expect(carryRanges([[4, 6]], before, ids(9, 1, 2, 3, 4, 5, 6))).toEqual([[5, 7]]);
    expect(carryRanges([[1, 2]], before, ids(1, 3))).toEqual([]);
    expect(survivingRow(before, 1, ids(1, 4, 5))).toEqual([3, 1]);
    expect(survivingRow(before, 5, ids(1))).toBeNull();
  });
});
