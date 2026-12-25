import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MeetingSegment } from '../../lib/meetings';

// Every line formats its own time exactly once per render.
const rendered = vi.hoisted(() => vi.fn());
vi.mock('../../lib/meetings', async (original) => {
  const actual = await original<typeof import('../../lib/meetings')>();
  return { ...actual, formatMeetingTimestamp: (ms: number) => { rendered(ms); return actual.formatMeetingTimestamp(ms); } };
});
import { WindowedTranscript } from './WindowedTranscript';

const ROW_HEIGHT = 30;
const VIEW_HEIGHT = 600;
const play = vi.fn();

const segment = (index: number): MeetingSegment => ({
  id: index + 1, sessionId: 'meeting', speaker: index % 2 ? 'them' : 'me', remoteSpeakerId: null, sequence: index,
  startMs: index * 4_000, endMs: index * 4_000 + 3_000, status: 'final', text: `Line ${index}`, audioAvailable: true, errorCode: null,
});

let host: HTMLElement;
let root: Root;
let segments: MeetingSegment[];

// jsdom has no layout: 30px rows, gaps at their set height, one 600px scroll area.
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(VIEW_HEIGHT);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1e6);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const top = this.classList.contains('meeting-transcript-window') ? -host.scrollTop : 0;
    const height = this.tagName === 'P' ? 22.5 : ROW_HEIGHT;
    return { top, bottom: top + height, left: 0, right: 700, width: 700, height, x: 0, y: top, toJSON: () => ({}) };
  });
  host = document.createElement('div');
  host.className = 'meeting-workspace';
  document.body.append(host);
  root = createRoot(host);
  segments = Array.from({ length: 5_000 }, (_, index) => segment(index));
  rendered.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const render = (props: Partial<Parameters<typeof WindowedTranscript>[0]> = {}) => act(async () => root.render(
  <WindowedTranscript segments={segments} continuations={continuations(segments.length)} displays={displays(segments.length)}
    retainAudio onPlaySegment={play} playbackDisabled={false} growing {...props} />,
));
const memo = <T,>(make: (length: number) => T) => { const made = new Map<number, T>(); return (length: number) => made.get(length) ?? made.set(length, make(length)).get(length)!; };
const continuations = memo((length) => Array<boolean>(length).fill(false));
const displays = memo((length) => Array.from({ length }, (_, index) => (index % 2 ? 'Them' : 'Me')));
const rows = () => host.querySelectorAll('article').length;
const scroll = (top: number) => act(async () => { host.scrollTop = top; host.dispatchEvent(new Event('scroll')); });

it('renders only the lines near the viewport, and only new ones as it scrolls', async () => {
  await render();
  expect(rows()).toBeLessThanOrEqual(81);
  expect(rendered.mock.calls.length).toBeLessThanOrEqual(81);

  rendered.mockClear();
  await scroll(40);
  expect(rendered).not.toHaveBeenCalled();

  await scroll(1_600);
  expect(rendered.mock.calls.length).toBeGreaterThan(0);
  expect(rendered.mock.calls.length).toBeLessThanOrEqual(60);

  rendered.mockClear();
  await scroll(75_000);
  expect(host.querySelector('#meeting-segment-2501')).not.toBeNull();
  expect(rows()).toBeLessThanOrEqual(103);
  expect(rendered.mock.calls.length).toBeLessThanOrEqual(101);
});

it('renders nothing for a playback tick, and one line when capture adds one', async () => {
  await render();
  rendered.mockClear();
  await render();
  expect(rendered).not.toHaveBeenCalled();

  segments = [...segments, segment(5_000)];
  await render();
  expect(rendered.mock.calls).toEqual([[5_000 * 4_000]]);
});

it('mounts nothing more while its panel is hidden', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0);
  await render();
  await scroll(500);
  expect(rows()).toBe(40);
});

it('stops listening when it closes', async () => {
  const added = vi.spyOn(document, 'addEventListener');
  const removed = vi.spyOn(document, 'removeEventListener');
  await render();
  await act(async () => root.render(null));
  const own = (spy: typeof added) => spy.mock.calls.filter(([type]) => ['copy', 'selectionchange'].includes(type)).map(([type, listener]) => [type, listener]);
  const kept = own(added).filter(([type, listener]) => !own(removed).some(([other, same]) => other === type && same === listener));
  // React keeps its own one-time selectionchange listener on the document.
  expect(kept.filter(([type]) => type === 'copy')).toEqual([]);
  expect(host.childElementCount).toBe(0);
});
