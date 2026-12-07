import geometryFixture from '../../components/overlay/overlay-geometry.fixture.json';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverlayGeometry } from '../overlayGeometry';

type GeometryListener = (event: { payload: unknown }) => void;

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listener: null as GeometryListener | null,
  unlisten: vi.fn(),
  surfaceListener: null as GeometryListener | null,
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (event: string, listener: GeometryListener) => {
    if (event === 'overlay-surface-changed') mocks.surfaceListener = listener;
    else mocks.listener = listener;
    return mocks.unlisten;
  }),
}));
import { useOverlayGeometry } from './useOverlayGeometry';

const notched: OverlayGeometry = {
  windowW: 257,
  collapsedH: 32,
  expandedH: 96,
  pillIdleW: 257,
  pillActiveW: 257,
  pillMarginIdle: 0,
  pillMarginActive: 0,
  dropdownH: 64,
  wingW: 36,
  floating: false,
  island: geometryFixture.notched.island,
};

const fallback: OverlayGeometry = {
  windowW: 280,
  collapsedH: 36,
  expandedH: 100,
  pillIdleW: 280,
  pillActiveW: 280,
  pillMarginIdle: 0,
  pillMarginActive: 0,
  dropdownH: 64,
  wingW: 36,
  floating: true,
  island: geometryFixture.external.island,
};

const meetingSuggestion: OverlayGeometry = {
  windowW: 320,
  collapsedH: 32,
  expandedH: 168,
  pillIdleW: 221,
  pillActiveW: 320,
  pillMarginIdle: 31.5,
  pillMarginActive: 0,
  dropdownH: 136,
  wingW: 36,
  floating: false,
  island: geometryFixture.notched.island,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('useOverlayGeometry', () => {
  let container: HTMLDivElement;
  let root: Root;
  let current: OverlayGeometry | null = null;

  function geometryCallCount() {
    return mocks.invoke.mock.calls.filter((call) => call[0] === 'get_overlay_geometry').length;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invoke.mockReset();
    mocks.invoke.mockResolvedValue(undefined);
    mocks.listener = null;
    mocks.unlisten.mockReset();
    current = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('does not let the initial fetch overwrite a newer display-change event', async () => {
    const initialFetch = deferred<OverlayGeometry>();
    mocks.invoke.mockReturnValueOnce(initialFetch.promise);

    function Harness() {
      current = useOverlayGeometry();
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.listener).not.toBeNull();
    expect(mocks.invoke).toHaveBeenCalledWith('get_overlay_geometry', { content: 'controls' });

    await act(async () => {
      mocks.listener?.({ payload: fallback });
    });
    expect(current!).toEqual(fallback);

    await act(async () => {
      initialFetch.resolve(notched);
      await initialFetch.promise;
    });
    expect(current!).toEqual(fallback);
  });

  it('accepts acknowledged surface geometry without letting a pending fetch overwrite it', async () => {
    const pending = deferred<OverlayGeometry>();
    mocks.invoke.mockReturnValueOnce(pending.promise);
    function Harness() { current = useOverlayGeometry(); return null; }
    await act(async () => root.render(<Harness />));
    await act(async () => mocks.surfaceListener?.({ payload: geometryFixture.pillProcessing }));
    expect(current).toEqual(geometryFixture.pillProcessing);
    await act(async () => pending.resolve(notched));
    expect(current).toEqual(geometryFixture.pillProcessing);
    await act(async () => mocks.surfaceListener?.({ payload: { ...geometryFixture.pillProcessing, island: {} } }));
    expect(current).toEqual(geometryFixture.pillProcessing);
  });

  it('accepts the initial Rust geometry and unregisters on unmount', async () => {
    mocks.invoke.mockResolvedValueOnce(notched);

    function Harness() {
      current = useOverlayGeometry();
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(current!).toEqual(notched);

    await act(async () => root.unmount());
    expect(mocks.unlisten).toHaveBeenCalledTimes(2);
    root = createRoot(container);
  });

  it('retries a transient initial fetch failure after the configured backoff', async () => {
    const firstFetch = deferred<OverlayGeometry>();
    mocks.invoke
      .mockReturnValueOnce(firstFetch.promise)
      .mockResolvedValueOnce(notched);

    function Harness() {
      current = useOverlayGeometry();
      return null;
    }

    vi.useFakeTimers();
    try {
      await act(async () => {
        root.render(<Harness />);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(geometryCallCount()).toBe(1);
      firstFetch.reject(new Error('backend not ready'));
      await Promise.resolve();
      await Promise.resolve();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(geometryCallCount()).toBe(2);
      expect(current!).toEqual(notched);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a pending retry when a newer display geometry event arrives', async () => {
    const firstFetch = deferred<OverlayGeometry>();
    mocks.invoke.mockReturnValueOnce(firstFetch.promise);

    function Harness() {
      current = useOverlayGeometry();
      return null;
    }

    vi.useFakeTimers();
    try {
      await act(async () => {
        root.render(<Harness />);
        await Promise.resolve();
        await Promise.resolve();
      });
      firstFetch.reject(new Error('backend not ready'));
      await Promise.resolve();
      await Promise.resolve();
      expect(geometryCallCount()).toBe(1);
      await act(async () => { mocks.listener?.({ payload: fallback }); });
      expect(current!).toEqual(fallback);

      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(geometryCallCount()).toBe(1);
      expect(current!).toEqual(fallback);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-fetches the suggestion profile on mode and display changes', async () => {
    mocks.invoke.mockImplementation(async (_command: string, args?: { content?: string }) => (
      args?.content === 'meeting_suggestion' ? meetingSuggestion : notched
    ));

    function Harness({ content }: { content: 'controls' | 'meeting_suggestion' }) {
      current = useOverlayGeometry(content);
      return null;
    }

    await act(async () => {
      root.render(<Harness content="controls" />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(current!).toEqual(notched);

    await act(async () => {
      root.render(<Harness content="meeting_suggestion" />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(current!).toEqual(meetingSuggestion);
    const callsBeforeDisplayChange = geometryCallCount();

    await act(async () => {
      mocks.listener?.({ payload: fallback });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(geometryCallCount()).toBe(callsBeforeDisplayChange + 1);
    expect(current!).toEqual(meetingSuggestion);
  });
});
