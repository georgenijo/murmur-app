import { describe, it, expect } from 'vitest';
import {
  buildQueueItems,
  updateItem,
  nextQueued,
  summarize,
  hasAnyTranscribableFile,
} from './fileQueue';

describe('buildQueueItems', () => {
  it('builds queued items only for supported media files', () => {
    const items = buildQueueItems([
      '/a/one.wav',
      '/a/note.txt',
      '/a/two.mp3',
      '/a/three.mp4',
      '/a/four.mov',
    ]);
    expect(items).toHaveLength(4);
    expect(items.map((i) => i.name)).toEqual(['one.wav', 'two.mp3', 'three.mp4', 'four.mov']);
    expect(items.every((i) => i.status === 'queued')).toBe(true);
  });

  it('dedupes against existing items and within the new batch', () => {
    const existing = buildQueueItems(['/a/one.wav']);
    const merged = buildQueueItems(['/a/one.wav', '/a/two.wav', '/a/two.wav'], existing);
    // /a/one.wav already queued -> skipped; /a/two.wav added once.
    expect(merged).toHaveLength(1);
    expect(merged[0].name).toBe('two.wav');
    // ordinal continues past existing length, keeping ids distinct.
    expect(merged[0].id).not.toBe(existing[0].id);
  });
});

describe('nextQueued', () => {
  it('returns the first queued item', () => {
    let queue = buildQueueItems(['/a/one.wav', '/a/two.wav', '/a/three.wav']);
    queue = updateItem(queue, queue[0].id, { status: 'done' });
    const next = nextQueued(queue);
    expect(next?.name).toBe('two.wav');
  });
});

describe('summarize', () => {
  it('is finished once nothing is queued or transcribing', () => {
    let queue = buildQueueItems(['/a/one.wav', '/a/two.wav']);
    queue = updateItem(queue, queue[0].id, { status: 'done' });
    queue = updateItem(queue, queue[1].id, { status: 'error', error: 'x' });
    const s = summarize(queue);
    expect(s.finished).toBe(true);
    expect(s.done).toBe(1);
    expect(s.error).toBe(1);
  });

  it('reports not finished for an empty queue', () => {
    expect(summarize([]).finished).toBe(false);
  });
});

describe('hasAnyTranscribableFile', () => {
  it('detects at least one supported media path', () => {
    expect(hasAnyTranscribableFile(['/a/note.txt', '/a/clip.mp3'])).toBe(true);
    expect(hasAnyTranscribableFile(['/a/note.txt', '/a/clip.mov'])).toBe(true);
    expect(hasAnyTranscribableFile(['/a/note.txt', '/a/img.png'])).toBe(false);
    expect(hasAnyTranscribableFile([])).toBe(false);
  });
});
