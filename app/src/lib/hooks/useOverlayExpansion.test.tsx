import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COLLAPSE_DELAY_MS,
  HOVER_OPEN_DWELL_MS,
  OVERLAY_HEIGHT_MS,
  SHRINK_DELAY_MS,
} from '../overlayMotion';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  // The two readings behind the `overlay_pointer_sample` command: the overlay
  // window's origin and the cursor, in logical points.
  cursorPosition: vi.fn(),
  outerPosition: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));
import { useOverlayExpansion, type OverlayExpansion } from './useOverlayExpansion';

// A pending set_overlay_expanded invocation the test controls.
interface SurfaceCall {
  args: { expanded: boolean; content: 'controls' | 'meeting_suggestion'; activity?: 'idle' | 'recording' | 'processing'; placement?: 'notch' | 'floating_pill'; pillSize?: 'compact' | 'words' | 'warning'; deferShrink?: boolean };
  resolve: (v: { windowW: number; windowH: number }) => void;
  reject: (e: unknown) => void;
}

const APPLIED = { windowW: 305, windowH: 76 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('useOverlayExpansion', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let current: OverlayExpansion;
  let surfaceCalls: SurfaceCall[];
  const listeners = new Map<string, (e: { payload: unknown }) => void>();

  function Harness(props: {
    withIsland?: boolean;
    forcedOpen?: boolean;
    content?: 'controls' | 'meeting_suggestion' | 'transcript';
    activity?: 'idle' | 'recording' | 'processing';
    placement?: 'notch' | 'floating_pill';
    pillSize?: 'compact' | 'words' | 'warning';
    hoverEnabled?: boolean;
  }) {
    current = useOverlayExpansion({ forcedOpen: props.forcedOpen, content: props.content, activity: props.activity, placement: props.placement, pillSize: props.pillSize, hoverEnabled: props.hoverEnabled });
    return props.withIsland ? <div ref={current.islandRef} /> : null;
  }

  function emitEvent(event: string, payload: unknown) {
    listeners.get(event)?.({ payload });
  }

  function surfaceCallCount() {
    return mocks.invoke.mock.calls.filter((c) => c[0] === 'set_overlay_expanded').length;
  }

  async function flush() {
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  }

  async function mount(props: {
    withIsland?: boolean;
    forcedOpen?: boolean;
    content?: 'controls' | 'meeting_suggestion' | 'transcript';
    activity?: 'idle' | 'recording' | 'processing';
    placement?: 'notch' | 'floating_pill';
    pillSize?: 'compact' | 'words' | 'warning';
    hoverEnabled?: boolean;
  } = {}) {
    // mount owns the root's whole lifecycle so beforeEach never leaks an empty
    // container. A prior mount (a test that re-mounts) is torn down first.
    if (root) { await act(async () => { root!.unmount(); }); }
    if (container) { container.remove(); }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(<Harness {...props} />); });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    surfaceCalls = [];
    listeners.clear();

    mocks.invoke.mockReset();
    mocks.invoke.mockImplementation((cmd: string, args: unknown) => {
      if (cmd === 'set_overlay_expanded') {
        return new Promise((resolve, reject) => {
          surfaceCalls.push({ args: args as SurfaceCall['args'], resolve, reject });
        });
      }
      if (cmd === 'overlay_pointer_sample') {
        return Promise.all([mocks.outerPosition(), mocks.cursorPosition()]).then(
          ([windowAt, cursor]: { x: number; y: number }[]) => ({
            windowX: windowAt.x,
            windowY: windowAt.y,
            cursorX: cursor.x,
            cursorY: cursor.y,
          }),
        );
      }
      return Promise.resolve();
    });

    mocks.listen.mockReset();
    mocks.listen.mockImplementation(async (event: string, handler: (e: { payload: unknown }) => void) => {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    });

    mocks.cursorPosition.mockReset();
    mocks.cursorPosition.mockResolvedValue({ x: -9999, y: -9999 });
    mocks.outerPosition.mockReset();
    mocks.outerPosition.mockResolvedValue({ x: 0, y: 0 });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });

    root = null;
    container = null;
  });

  afterEach(async () => {
    if (root) { await act(async () => { root!.unmount(); }); root = null; }
    if (container) { container.remove(); container = null; }
    vi.useRealTimers();
  });

  it('settles state-driven bounds only after the latest resize acknowledgement and animation', async () => {
    await mount({ activity: 'recording', placement: 'floating_pill' });
    expect(surfaceCalls[0].args).toEqual({ expanded: false, content: 'controls', activity: 'recording', placement: 'floating_pill', deferShrink: true });
    await act(async () => surfaceCalls[0].resolve(APPLIED));
    await act(async () => root!.render(<Harness activity="processing" placement="floating_pill" />));
    expect(surfaceCalls).toHaveLength(2);
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    expect(surfaceCalls).toHaveLength(2); // No settlement before the new ack.
    await act(async () => surfaceCalls[1].resolve(APPLIED));
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS - 1));
    expect(surfaceCalls).toHaveLength(2);
    await act(async () => vi.advanceTimersByTime(1));
    expect(surfaceCalls[2].args).toEqual({ expanded: false, content: 'controls', activity: 'processing', placement: 'floating_pill' });
  });

  it('sends the pill width through the same acknowledged writer, widening for a warning and narrowing back after the animation', async () => {
    await mount({ activity: 'recording', placement: 'floating_pill', pillSize: 'words' });
    expect(surfaceCalls[0].args).toEqual({ expanded: false, content: 'controls', activity: 'recording', placement: 'floating_pill', pillSize: 'words', deferShrink: true });
    await act(async () => surfaceCalls[0].resolve(APPLIED));
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    await act(async () => surfaceCalls[1].resolve(APPLIED));
    expect(surfaceCalls[1].args.pillSize).toBe('words'); // the settled release of the first resize
    // A warning widens it: one resize, retained bounds only while contracting.
    await act(async () => root!.render(<Harness activity="idle" placement="floating_pill" pillSize="warning" />));
    expect(surfaceCalls[2].args).toEqual({ expanded: false, content: 'controls', activity: 'idle', placement: 'floating_pill', pillSize: 'warning', deferShrink: true });
    await act(async () => surfaceCalls[2].resolve(APPLIED));
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    await act(async () => surfaceCalls[3].resolve(APPLIED));
    // The cue clears: the pill returns to its normal width.
    await act(async () => root!.render(<Harness activity="idle" placement="floating_pill" pillSize="words" />));
    expect(surfaceCalls[4].args).toMatchObject({ pillSize: 'words', deferShrink: true });
    await act(async () => surfaceCalls[4].resolve(APPLIED));
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    expect(surfaceCalls[5].args).toEqual({ expanded: false, content: 'controls', activity: 'idle', placement: 'floating_pill', pillSize: 'words' });
  });

  it('never sends a pill size for the notch', async () => {
    await mount({ activity: 'recording', placement: 'notch' });
    expect(surfaceCalls[0].args).not.toHaveProperty('pillSize');
  });

  it('does not replay hidden layout changes until show, then applies only the latest placement', async () => {
    await mount({ activity: 'recording', placement: 'notch' });
    await act(async () => surfaceCalls[0].resolve(APPLIED));
    await act(async () => emitEvent('overlay-visible-changed', false));
    const hiddenCall = surfaceCalls[surfaceCalls.length - 1];
    await act(async () => hiddenCall.resolve(APPLIED));
    const count = surfaceCalls.length;
    await act(async () => root!.render(<Harness activity="processing" placement="floating_pill" />));
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    expect(surfaceCalls).toHaveLength(count);
    await act(async () => emitEvent('overlay-visible-changed', true));
    expect(surfaceCalls[surfaceCalls.length - 1].args).toEqual({ expanded: false, content: 'controls', activity: 'processing', placement: 'floating_pill' });
  });

  it('a hover grow supersedes pending layout settlement without later shrinking the open card', async () => {
    await mount({ activity: 'recording', placement: 'notch' });
    await act(async () => surfaceCalls[0].resolve(APPLIED));
    await act(async () => current.onHoverStart());
    await act(async () => vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS));
    expect(surfaceCalls[1].args.expanded).toBe(true);
    expect(current.expanded).toBe(false);
    await act(async () => surfaceCalls[1].resolve(APPLIED));
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    expect(current.expanded).toBe(true);
    expect(surfaceCalls).toHaveLength(2);
  });

  it.each(['notch', 'floating_pill'] as const)('retains native bounds for the idle %s contraction and supersedes release on reversal', async (placement) => {
    await mount({ activity: 'idle', placement });
    await act(async () => surfaceCalls[0].resolve(APPLIED));
    await act(async () => current.onHoverStart());
    await act(async () => vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS));
    await act(async () => surfaceCalls[1].resolve(APPLIED));
    await act(async () => current.onHoverEnd());
    await act(async () => vi.advanceTimersByTime(COLLAPSE_DELAY_MS + SHRINK_DELAY_MS));
    expect(surfaceCalls[2].args).toMatchObject({ expanded: false, activity: 'idle', placement, deferShrink: true });
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    expect(surfaceCalls).toHaveLength(3);
    await act(async () => surfaceCalls[2].resolve(APPLIED));
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS - 1));
    expect(surfaceCalls).toHaveLength(3);
    await act(async () => vi.advanceTimersByTime(1));
    expect(surfaceCalls[3].args).toEqual({ expanded: false, content: 'controls', activity: 'idle', placement });
    await act(async () => surfaceCalls[3].resolve(APPLIED));
    await act(async () => current.onHoverStart());
    await act(async () => vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS));
    await act(async () => surfaceCalls[4].resolve(APPLIED));
    await act(async () => current.onHoverEnd());
    await act(async () => vi.advanceTimersByTime(COLLAPSE_DELAY_MS + SHRINK_DELAY_MS));
    await act(async () => surfaceCalls[5].resolve(APPLIED));
    await act(async () => current.onHoverStart());
    await act(async () => vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS));
    expect(surfaceCalls[6].args.expanded).toBe(true);
    await act(async () => surfaceCalls[6].resolve(APPLIED));
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    expect(surfaceCalls).toHaveLength(7); expect(current.expanded).toBe(true);
  });

  it('reveals the card only after the grow resize is acknowledged (dwell → opening → ack → open)', async () => {
    await mount();

    await act(async () => { current.onHoverStart(); });
    // Dwell has not elapsed yet — still collapsed.
    expect(current.phase).toBe('collapsed');

    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    // Opening: the resize is enqueued but the card is NOT revealed yet.
    expect(current.phase).toBe('opening');
    expect(current.expanded).toBe(false);
    const grow = surfaceCalls.find((c) => c.args.expanded);
    expect(grow).toBeTruthy();

    await act(async () => { grow!.resolve(APPLIED); });
    await flush();
    // Ack landed — now the card reveals.
    expect(current.phase).toBe('open');
    expect(current.expanded).toBe(true);
  });

  it('force-opens a suggestion through the single writer and restores controls on dismissal', async () => {
    await mount({ forcedOpen: true, content: 'meeting_suggestion' });
    await flush();
    const grow = surfaceCalls.find((call) => call.args.expanded);
    expect(grow?.args).toEqual({ expanded: true, content: 'meeting_suggestion' });
    await act(async () => grow?.resolve(APPLIED));
    await flush();
    expect(current.phase).toBe('open');

    await act(async () => current.onHoverEnd());
    await act(async () => vi.advanceTimersByTime(COLLAPSE_DELAY_MS + SHRINK_DELAY_MS));
    expect(surfaceCalls.filter((call) => !call.args.expanded)).toHaveLength(0);

    await act(async () => {
      root?.render(<Harness forcedOpen={false} content="controls" />);
    });
    expect(current.phase).toBe('closing');
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    await flush();
    const collapse = surfaceCalls.find((call) => !call.args.expanded);
    expect(collapse?.args).toEqual({ expanded: false, content: 'controls' });
  });

  it('resizes an open card when the transcript replaces the controls, and back', async () => {
    await mount({ placement: 'floating_pill', activity: 'recording', pillSize: 'words' });
    await flush();
    surfaceCalls.forEach((call) => call.resolve(APPLIED));
    await flush();
    await act(async () => current.onHoverStart());
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    surfaceCalls.filter((call) => call.args.expanded).forEach((call) => call.resolve(APPLIED));
    await flush();
    expect(current.phase).toBe('open');
    const before = surfaceCalls.length;

    await act(async () => {
      root?.render(<Harness placement="floating_pill" activity="recording" pillSize="words" content="transcript" />);
    });
    await flush();
    expect(surfaceCalls.slice(before).map((call) => [call.args.expanded, call.args.content]))
      .toEqual([[true, 'transcript']]);
    surfaceCalls.slice(before).forEach((call) => call.resolve(APPLIED));
    await flush();
    expect(current.phase).toBe('open');

    const after = surfaceCalls.length;
    await act(async () => {
      root?.render(<Harness placement="floating_pill" activity="recording" pillSize="words" content="controls" />);
    });
    await flush();
    expect(surfaceCalls.slice(after).map((call) => [call.args.expanded, call.args.content]))
      .toEqual([[true, 'controls']]);
  });

  it('does not resize a collapsed card when the transcript becomes available', async () => {
    await mount({ placement: 'floating_pill', activity: 'recording', pillSize: 'words' });
    await flush();
    const before = surfaceCalls.length;
    await act(async () => {
      root?.render(<Harness placement="floating_pill" activity="recording" pillSize="words" content="transcript" />);
    });
    await flush();
    expect(surfaceCalls.length).toBe(before);
  });

  it('reapplies an already-open controls surface before revealing suggestion content', async () => {
    await mount();
    await act(async () => current.onHoverStart());
    await act(async () => vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS));
    await flush();
    const controlsGrow = surfaceCalls.find((call) => call.args.expanded);
    await act(async () => controlsGrow?.resolve(APPLIED));
    await flush();
    expect(current.phase).toBe('open');

    await act(async () => {
      root?.render(<Harness forcedOpen content="meeting_suggestion" />);
    });
    await flush();
    expect(current.phase).toBe('opening');
    expect(current.expanded).toBe(false);
    const suggestionGrow = surfaceCalls.filter((call) => call.args.expanded)[1];
    expect(suggestionGrow.args.content).toBe('meeting_suggestion');

    await act(async () => suggestionGrow.resolve(APPLIED));
    await flush();
    expect(current.phase).toBe('open');
  });

  it('supersedes an in-flight controls grow when suggestion content arrives', async () => {
    await mount();
    await act(async () => current.onHoverStart());
    await act(async () => vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS));
    await flush();
    const controlsGrow = surfaceCalls.find((call) => call.args.expanded);
    expect(controlsGrow?.args.content).toBe('controls');

    await act(async () => {
      root?.render(<Harness forcedOpen content="meeting_suggestion" />);
    });
    expect(current.phase).toBe('opening');
    await act(async () => controlsGrow?.resolve(APPLIED));
    await flush();
    expect(current.phase).toBe('opening');

    const suggestionGrow = surfaceCalls.filter((call) => call.args.expanded)[1];
    expect(suggestionGrow.args.content).toBe('meeting_suggestion');
    await act(async () => suggestionGrow.resolve(APPLIED));
    await flush();
    expect(current.phase).toBe('open');
  });

  it('leaves → closing → enqueues the shrink after the close animation → collapsed', async () => {
    await mount();
    // Open fully.
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { surfaceCalls.find((c) => c.args.expanded)!.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');
    surfaceCalls.length = 0;

    await act(async () => { current.onHoverEnd(); });
    // Still open during the leave-delay.
    expect(current.phase).toBe('open');

    await act(async () => { vi.advanceTimersByTime(COLLAPSE_DELAY_MS); });
    // Closing: dropdown hidden immediately, but the shrink is not enqueued yet.
    expect(current.phase).toBe('closing');
    expect(current.expanded).toBe(false);
    expect(surfaceCalls.some((c) => !c.args.expanded)).toBe(false);

    await act(async () => { vi.advanceTimersByTime(SHRINK_DELAY_MS); });
    await flush();
    const shrink = surfaceCalls.find((c) => !c.args.expanded);
    expect(shrink).toBeTruthy();

    await act(async () => { shrink!.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('collapsed');
  });

  it('rapid enter/leave/enter applies no stale resize, ends open, and ignores the older-generation ack', async () => {
    await mount();

    // Enter → opening (gen A grow, left pending).
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    expect(current.phase).toBe('opening');
    const growA = surfaceCalls.find((c) => c.args.expanded);
    expect(growA).toBeTruthy();

    // Leave → closing → shrink fires (gen B collapse), but it is queued behind the
    // still-in-flight grow and never actually invokes.
    await act(async () => { current.onHoverEnd(); });
    await act(async () => { vi.advanceTimersByTime(COLLAPSE_DELAY_MS); });
    expect(current.phase).toBe('closing');
    await act(async () => { vi.advanceTimersByTime(SHRINK_DELAY_MS); });
    await flush();

    // Re-enter → opening again (gen C grow), also queued behind gen A.
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    expect(current.phase).toBe('opening');

    // Resolve the ORIGINAL (now stale) grow ack. It must not reveal, and the
    // superseded collapse must never resize. Draining the chain runs the newest
    // grow, which is the only other actual resize.
    await act(async () => { growA!.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('opening'); // stale ack ignored — no premature reveal

    // No collapse resize was ever applied (the superseded shrink was skipped).
    expect(surfaceCalls.some((c) => !c.args.expanded)).toBe(false);

    // The newest grow is now in flight — resolving it reveals.
    const grows = surfaceCalls.filter((c) => c.args.expanded);
    const growC = grows[grows.length - 1];
    await act(async () => { growC.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');
  });

  it('leave during opening immediately supersedes the grow and never reveals from its stale ack', async () => {
    await mount();

    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    expect(current.phase).toBe('opening');
    const grow = surfaceCalls.find((c) => c.args.expanded)!;

    await act(async () => { current.onHoverEnd(); });
    expect(current.phase).toBe('closing');
    expect(current.expanded).toBe(false);

    await act(async () => { grow.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('closing');
    expect(current.expanded).toBe(false);

    const collapse = surfaceCalls.find((c) => !c.args.expanded)!;
    await act(async () => { collapse.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('collapsed');
  });

  it('re-entry while closing reopens cleanly and cancels the pending shrink', async () => {
    await mount();
    // Open fully.
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { surfaceCalls.find((c) => c.args.expanded)!.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');

    // Leave → advance into closing.
    await act(async () => { current.onHoverEnd(); });
    await act(async () => { vi.advanceTimersByTime(COLLAPSE_DELAY_MS); });
    expect(current.phase).toBe('closing');
    surfaceCalls.length = 0;

    // Re-enter while closing: arm dwell, then cancel shrink when reopening commits.
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    expect(current.phase).toBe('opening');
    await act(async () => { surfaceCalls.find((c) => c.args.expanded)!.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');

    // The cancelled shrink must never have resized.
    expect(surfaceCalls.some((c) => !c.args.expanded)).toBe(false);
  });

  it('reverts to collapsed without revealing when the grow resize is rejected', async () => {
    await mount();

    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    expect(current.phase).toBe('opening');
    const grow = surfaceCalls.find((c) => c.args.expanded);

    await act(async () => { grow!.reject(new Error('resize failed')); });
    await flush();
    expect(current.phase).toBe('collapsed');
    expect(current.expanded).toBe(false);
  });

  it('times out a hung grow so the serialized writer can process a later request', async () => {
    await mount();

    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    const hungGrow = surfaceCalls.find((c) => c.args.expanded)!;
    expect(current.phase).toBe('opening');

    await act(async () => { vi.advanceTimersByTime(2_000); });
    await flush();
    expect(current.phase).toBe('collapsed');
    expect(current.expanded).toBe(false);

    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    const grows = surfaceCalls.filter((c) => c.args.expanded);
    expect(grows).toHaveLength(2);
    await act(async () => { grows[1].resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');

    // The timed-out request can settle later, but its wrapper is already rejected
    // and therefore cannot reconcile over the newer successful generation.
    await act(async () => { hungGrow.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');
  });

  it('display change mid-open cancels timers, forces collapsed, and issues one corrective collapse', async () => {
    await mount();
    // Open fully.
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { surfaceCalls.find((c) => c.args.expanded)!.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');
    surfaceCalls.length = 0;

    // Arm a close, then a display change arrives.
    await act(async () => { current.onHoverEnd(); });
    await act(async () => { emitEvent('overlay-geometry-changed', {}); });
    await flush();
    expect(current.phase).toBe('collapsed');

    // Exactly one corrective collapse resize is enqueued — it supersedes any
    // straggler grow that could re-grow the window after Rust's reposition.
    const collapseWrites = surfaceCalls.filter((c) => !c.args.expanded);
    expect(collapseWrites.length).toBe(1);
    await act(async () => { collapseWrites[0].resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('collapsed');

    // Timers were cancelled — advancing does not resurrect closing/shrink.
    const before = surfaceCallCount();
    await act(async () => { vi.advanceTimersByTime(SHRINK_DELAY_MS + COLLAPSE_DELAY_MS); });
    await flush();
    expect(current.phase).toBe('collapsed');
    expect(surfaceCallCount()).toBe(before);
  });

  it('clears timers on unmount and issues no further resizes', async () => {
    await mount();
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    expect(current.phase).toBe('opening');
    const pending = surfaceCalls.find((c) => c.args.expanded);
    const before = surfaceCallCount();

    await act(async () => { root!.unmount(); });
    root = null;

    // Nothing new should invoke after unmount, even as timers advance and the
    // in-flight ack resolves.
    await act(async () => { vi.advanceTimersByTime(SHRINK_DELAY_MS * 4); });
    await act(async () => { pending!.resolve(APPLIED); await Promise.resolve(); });
    expect(surfaceCallCount()).toBe(before);
  });

  it('poller performs no IPC while the overlay is hidden', async () => {
    // Hidden → fully gated regardless of phase.
    await mount({ withIsland: true });
    await act(async () => { emitEvent('overlay-visible-changed', false); });
    mocks.cursorPosition.mockClear();
    mocks.outerPosition.mockClear();
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS * 4); });
    await flush();
    expect(mocks.cursorPosition).not.toHaveBeenCalled();
    expect(mocks.outerPosition).not.toHaveBeenCalled();

    // Prove visibility is what stops it: visible → the poller does IPC.
    await act(async () => { emitEvent('overlay-visible-changed', true); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    expect(mocks.cursorPosition).toHaveBeenCalled();
  });

  it('disarms the hover timer when hidden and re-arms it when shown', async () => {
    await mount({ withIsland: true });
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => { emitEvent('overlay-visible-changed', false); });
    const collapse = surfaceCalls.find((call) => !call.args.expanded)!;
    await act(async () => collapse.resolve(APPLIED));
    expect(vi.getTimerCount()).toBe(0);

    await act(async () => { emitEvent('overlay-visible-changed', true); });
    expect(vi.getTimerCount()).toBe(1);
  });

  it('does not arm a hover timer for the invisible idle pill', async () => {
    await mount({ withIsland: true, placement: 'floating_pill', hoverEnabled: false });
    await act(async () => surfaceCalls[0].resolve(APPLIED));
    await act(async () => vi.advanceTimersByTime(SHRINK_DELAY_MS));
    const settle = surfaceCalls[1];
    if (settle) await act(async () => settle.resolve(APPLIED));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('polls with one off-main call per tick, not two main-thread round trips', async () => {
    await mount({ withIsland: true });
    mocks.invoke.mockClear();
    // Step tick by tick: a tick whose call has not resolved yet blocks the next.
    for (let tick = 0; tick < 10; tick += 1) {
      await act(async () => { vi.advanceTimersByTime(150); });
      await flush();
    }
    const polls = mocks.invoke.mock.calls.filter((c) => c[0] === 'overlay_pointer_sample');
    // 1.5 s at the 150 ms cadence: ten ticks, one call each.
    expect(polls).toHaveLength(10);
    expect(mocks.invoke.mock.calls.every((c) => c[0] === 'overlay_pointer_sample')).toBe(true);
  });

  it('skips a tick while Rust has no applied frame to report', async () => {
    mocks.invoke.mockImplementation((cmd: string) => Promise.resolve(
      cmd === 'overlay_pointer_sample' ? null : undefined,
    ));
    await mount({ withIsland: true });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS * 4); });
    await flush();
    expect(current.phase).toBe('collapsed');
    expect(surfaceCallCount()).toBe(0);
  });

  it('compares the sample with the island in points, whatever the display scale', async () => {
    const previous = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
    try {
      // Cursor inside the (zero-sized) island at the window origin: hover arms
      // even though a 2x display would have doubled the old physical rect.
      mocks.cursorPosition.mockResolvedValue({ x: 0, y: 0 });
      await mount({ withIsland: true });
      for (let tick = 0; tick < 4; tick += 1) {
        await act(async () => { vi.advanceTimersByTime(150); });
        await flush();
      }
      expect(surfaceCalls.some((c) => c.args.expanded)).toBe(true);
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: previous });
    }
  });

  it('opens the dropdown on hover while disabled so the Enable control stays reachable', async () => {
    // Global-disable must not gate the overlay expansion: the hover quick-settings
    // card holds the "Enable Murmur" power button, so disabling Murmur must never
    // remove its own re-enable affordance. (`disabled` is a global-disable state
    // this hook no longer consumes — it drives Rust gating + visual dimming only.)
    await mount({ withIsland: true });
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    // Grow requested; resolve the surface ack to reveal the card.
    const grow = surfaceCalls.find((c) => c.args.expanded);
    expect(grow).toBeTruthy();
    await act(async () => { grow!.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');
  });

  it('ignores hover while the hidden idle pill has hover disabled', async () => {
    await mount({ withIsland: true, placement: 'floating_pill', hoverEnabled: false });
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS * 2); });
    await flush();
    expect(surfaceCalls.some((c) => c.args.expanded)).toBe(false);
    expect(current.phase).toBe('collapsed');
  });

  it('drops a cursor result that resolves after the overlay becomes hidden', async () => {
    const outer = deferred<{ x: number; y: number }>();
    const cursor = deferred<{ x: number; y: number }>();
    mocks.outerPosition.mockReturnValueOnce(outer.promise);
    mocks.cursorPosition.mockReturnValueOnce(cursor.promise);
    await mount({ withIsland: true });

    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await act(async () => { emitEvent('overlay-visible-changed', false); });
    await flush();
    const collapse = surfaceCalls.find((c) => !c.args.expanded)!;
    await act(async () => { collapse.resolve(APPLIED); });

    await act(async () => {
      outer.resolve({ x: 0, y: 0 });
      cursor.resolve({ x: 0, y: 0 });
      await Promise.all([outer.promise, cursor.promise]);
    });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS * 2); });
    await flush();
    expect(current.phase).toBe('collapsed');
    expect(surfaceCalls.some((c) => c.args.expanded)).toBe(false);
  });

  it('runs the exit watchdog while open to close the card after a missed mouseleave', async () => {
    // Cursor inside the (zero-sized jsdom) island bounds so the poller never
    // closes the card while we drive it open.
    mocks.cursorPosition.mockResolvedValue({ x: 0, y: 0 });
    await mount({ withIsland: true });

    // Open fully.
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { surfaceCalls.find((c) => c.args.expanded)!.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');

    // A DOM mouseleave is missed and the cursor moves outside the card — the poller
    // is the safety net that must still detect the exit and collapse the card.
    mocks.cursorPosition.mockResolvedValue({ x: 9999, y: 9999 });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { vi.advanceTimersByTime(1); }); // fire the immediate close timer
    expect(current.phase).toBe('closing');
  });

  it('still shrinks after a brief re-entry during closing when DOM leave is missed', async () => {
    mocks.cursorPosition.mockResolvedValue({ x: 0, y: 0 });
    await mount({ withIsland: true });
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { surfaceCalls[0].resolve(APPLIED); });

    await act(async () => { current.onHoverEnd(); });
    await act(async () => { vi.advanceTimersByTime(COLLAPSE_DELAY_MS); });
    expect(current.phase).toBe('closing');

    // Re-enter the animating island, then leave before the open dwell commits.
    // macOS can miss mouseleave; the cursor poller cancels the dwell instead.
    await act(async () => { vi.advanceTimersByTime(50); });
    await act(async () => { current.onHoverStart(); });
    mocks.cursorPosition.mockResolvedValue({ x: 9999, y: 9999 });
    await act(async () => { vi.advanceTimersByTime(100); });
    await flush();
    await act(async () => { vi.advanceTimersByTime(SHRINK_DELAY_MS + HOVER_OPEN_DWELL_MS); });
    await flush();

    const shrink = surfaceCalls.find((call) => !call.args.expanded);
    expect(shrink).toBeDefined();
    await act(async () => { shrink!.resolve(APPLIED); });
    expect(current.phase).toBe('collapsed');
  });

  it('retries a rejected shrink in the serialized writer before settling collapsed', async () => {
    await mount();
    // Open fully.
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { surfaceCalls.find((c) => c.args.expanded)!.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');
    surfaceCalls.length = 0;

    // Leave → closing → shrink enqueued.
    await act(async () => { current.onHoverEnd(); });
    await act(async () => { vi.advanceTimersByTime(COLLAPSE_DELAY_MS); });
    expect(current.phase).toBe('closing');
    await act(async () => { vi.advanceTimersByTime(SHRINK_DELAY_MS); });
    await flush();
    const shrink = surfaceCalls.find((c) => !c.args.expanded);
    expect(shrink).toBeTruthy();

    // A transient native failure must keep the controller in closing and retry the
    // collapse rather than declaring success with a tall transparent window.
    await act(async () => { shrink!.reject(new Error('resize failed')); });
    await flush();
    expect(current.phase).toBe('closing');
    expect(surfaceCalls.filter((c) => !c.args.expanded)).toHaveLength(1);

    await act(async () => { vi.advanceTimersByTime(100); });
    await flush();
    const retry = surfaceCalls.filter((c) => !c.args.expanded)[1];
    expect(retry).toBeTruthy();

    await act(async () => { retry.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('collapsed');
    expect(current.expanded).toBe(false);
  });

  it('serializes a collapse retry ahead of a re-entry grow without racing the frame', async () => {
    await mount();
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { surfaceCalls.find((c) => c.args.expanded)!.resolve(APPLIED); });
    await flush();

    await act(async () => { current.onHoverEnd(); });
    await act(async () => { vi.advanceTimersByTime(COLLAPSE_DELAY_MS + SHRINK_DELAY_MS); });
    await flush();
    const shrink = surfaceCalls.find((c) => !c.args.expanded)!;
    await act(async () => { shrink.reject(new Error('resize failed')); });
    await flush();
    expect(current.phase).toBe('closing');

    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(100); });
    await flush();
    const retry = surfaceCalls.filter((c) => !c.args.expanded)[1];
    expect(retry).toBeTruthy();
    expect(current.phase).toBe('closing');

    // The dwell completes while the retry is in flight. The next grow is queued,
    // not dispatched concurrently, until the collapse retry acknowledges.
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS - 100); });
    await flush();
    expect(current.phase).toBe('opening');
    expect(surfaceCalls.filter((c) => c.args.expanded)).toHaveLength(1);

    await act(async () => { retry.resolve(APPLIED); });
    await flush();
    const newest = surfaceCalls[surfaceCalls.length - 1];
    expect(newest.args.expanded).toBe(true);

    await act(async () => { newest.resolve(APPLIED); });
    await flush();
    expect(current.phase).toBe('open');
  });

  it('bounds collapse retries and settles after the final native failure', async () => {
    await mount();
    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { surfaceCalls.find((c) => c.args.expanded)!.resolve(APPLIED); });
    await flush();
    surfaceCalls.length = 0;

    await act(async () => { current.onHoverEnd(); });
    await act(async () => { vi.advanceTimersByTime(COLLAPSE_DELAY_MS + SHRINK_DELAY_MS); });
    await flush();
    await act(async () => { surfaceCalls[0].reject(new Error('first failure')); });
    await flush();
    await act(async () => { vi.advanceTimersByTime(100); });
    await flush();
    await act(async () => { surfaceCalls[1].reject(new Error('second failure')); });
    await flush();
    await act(async () => { vi.advanceTimersByTime(300); });
    await flush();
    await act(async () => { surfaceCalls[2].reject(new Error('final failure')); });
    await flush();

    expect(surfaceCalls).toHaveLength(3);
    expect(current.phase).toBe('collapsed');
    expect(current.expanded).toBe(false);
  });

  it('shrinks immediately after the leave delay when reduced motion is preferred', async () => {
    vi.mocked(window.matchMedia).mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaQueryList);
    await mount();

    await act(async () => { current.onHoverStart(); });
    await act(async () => { vi.advanceTimersByTime(HOVER_OPEN_DWELL_MS); });
    await flush();
    await act(async () => { surfaceCalls.find((c) => c.args.expanded)!.resolve(APPLIED); });
    await flush();
    surfaceCalls.length = 0;

    await act(async () => { current.onHoverEnd(); });
    await act(async () => { vi.advanceTimersByTime(COLLAPSE_DELAY_MS + 1); });
    await flush();
    expect(surfaceCalls.some((c) => !c.args.expanded)).toBe(true);
  });
});

describe('overlay motion tokens', () => {
  it('derives the shrink delay from the height transition (heightMs + 20)', () => {
    expect(SHRINK_DELAY_MS).toBe(OVERLAY_HEIGHT_MS + 20);
  });
});
