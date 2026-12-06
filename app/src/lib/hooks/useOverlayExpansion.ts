import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { OverlayActivity, OverlayContent, OverlayPillSize, OverlayPlacement } from '../overlayGeometry';
import {
  COLLAPSE_DELAY_MS,
  HOVER_OPEN_DWELL_MS,
  SHRINK_DELAY_MS,
} from '../overlayMotion';

/**
 * The overlay expand/collapse lifecycle, owned end to end by this controller.
 *
 * After this hook, nothing else in the overlay may call `set_overlay_expanded` or
 * own the dwell / collapse / shrink timers. The controller is the single writer
 * to the native resize path, so the CSS reveal and the window resize can never
 * race (problem the PR fixes): opening enqueues the grow, waits for the Rust ack,
 * and only then reveals the dropdown.
 *
 * Phase model:
 *  - `collapsed` — pill only, window at collapsed height.
 *  - `opening`   — grow requested, awaiting the resize ack. CSS not yet revealed.
 *  - `open`      — ack received; the dropdown is revealed. Spans the leave-delay.
 *  - `closing`   — dropdown hidden immediately; window stays tall until the close
 *                  animation finishes, then shrinks back to collapsed.
 */
export type OverlayPhase = 'collapsed' | 'opening' | 'open' | 'closing';

// Poller constants (cursor bounds detection). Not motion tokens: these tune the
// native cursor-tracking safety net, not any visible transition.
const HOVER_POLL_MS = 150;
/** One poller reading from Rust: the overlay window's origin and the cursor, in
 *  logical points on one top-left desktop space (the island rect's CSS pixels). */
interface OverlayPointerSample {
  windowX: number;
  windowY: number;
  cursorX: number;
  cursorY: number;
}
const HOVER_BOUNDS_PADDING = 8;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const COLLAPSE_RETRY_DELAYS_MS = [100, 300] as const;
const SURFACE_ACK_TIMEOUT_MS = 2_000;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

interface AppliedSurface {
  windowW: number;
  windowH: number;
}

function withSurfaceAckTimeout<T>(request: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`set_overlay_expanded timed out after ${SURFACE_ACK_TIMEOUT_MS}ms`));
    }, SURFACE_ACK_TIMEOUT_MS);
    request.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

export interface OverlayExpansion {
  /** Current lifecycle phase. Drives re-renders. */
  phase: OverlayPhase;
  /** CSS reveal flag — true only once the grow ack has landed (`phase === 'open'`). */
  expanded: boolean;
  /**
   * Ref that is true while the card is opening or open. Async handlers (e.g. the
   * double-click guard) read this instead of the `expanded` snapshot so a click
   * mid-open is still treated as "card is up".
   */
  expandedRef: React.MutableRefObject<boolean>;
  /** Attach to the visible island element — the poller measures its bounds. */
  islandRef: React.MutableRefObject<HTMLDivElement | null>;
  /** Hover intent started (DOM enter/move or poller entry). Arms the dwell timer. */
  onHoverStart: () => void;
  /** Hover intent ended (DOM leave). Cancels dwell and schedules the close. */
  onHoverEnd: () => void;
}

// A superseded surface request never touches the window. Sentinel so callers can
// distinguish "the newer request won" from a real applied frame.
const SUPERSEDED = Symbol('overlay-surface-superseded');

export function useOverlayExpansion({
  forcedOpen = false,
  content = 'controls',
  activity,
  placement,
  pillSize,
  hoverEnabled = true,
}: {
  forcedOpen?: boolean;
  content?: OverlayContent;
  activity?: OverlayActivity;
  placement?: OverlayPlacement;
  /** The floating pill's resting width. A change travels the same acknowledged,
   * contraction-deferred native resize as an activity change. */
  pillSize?: OverlayPillSize;
  /** False while the surface is invisible (the idle floating pill): hover may
   * not open a card nobody can see. An already-open card still closes normally. */
  hoverEnabled?: boolean;
} = {}): OverlayExpansion {
  const [phase, setPhase] = useState<OverlayPhase>('collapsed');
  const [surfaceVisible, setSurfaceVisible] = useState(true);

  const phaseRef = useRef<OverlayPhase>('collapsed');
  const expandedRef = useRef(false);
  const islandRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);

  // Timers.
  const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collapseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shrinkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Serialized surface writer state.
  const genRef = useRef(0);
  const chainRef = useRef<Promise<unknown>>(Promise.resolve());
  const desiredRef = useRef(false);
  const contentRef = useRef<OverlayContent>(content);
  const forcedOpenRef = useRef(forcedOpen);
  const wasForcedOpenRef = useRef(false);
  contentRef.current = content;
  forcedOpenRef.current = forcedOpen;
  const layoutRef = useRef({ activity, placement, pillSize });
  layoutRef.current = { activity, placement, pillSize };
  const hoverEnabledRef = useRef(hoverEnabled);
  hoverEnabledRef.current = hoverEnabled;

  // Inputs mirrored into refs for the poller and async callbacks.
  const visibleRef = useRef(true); // default visible on mount, matches show_overlay ordering
  const reducedMotionRef = useRef(prefersReducedMotion());
  const interactionGenerationRef = useRef(0);
  const pollInFlightRef = useRef(false);

  const setPhaseSync = useCallback((next: OverlayPhase) => {
    phaseRef.current = next;
    expandedRef.current = next === 'opening' || next === 'open';
    setPhase(next);
  }, []);

  // --- Phase reconciliation, driven by the surface writer's acks ------------

  const reconcileOnSuccess = useCallback((appliedExpanded: boolean) => {
    if (!mountedRef.current) return;
    if (appliedExpanded && phaseRef.current === 'opening') {
      // The window has actually grown — now it is safe to reveal the dropdown.
      setPhaseSync('open');
    } else if (!appliedExpanded && phaseRef.current === 'closing') {
      setPhaseSync('collapsed');
    }
  }, [setPhaseSync]);

  const reconcileOnFailure = useCallback((appliedExpanded: boolean) => {
    if (!mountedRef.current) return;
    // A failed grow must not reveal. A failed shrink reaches this reconciliation
    // only after the bounded retries below are exhausted; settle the CSS state so
    // the controller can recover on the next visibility/display/hover transition.
    if (appliedExpanded && phaseRef.current === 'opening') {
      setPhaseSync('collapsed');
    } else if (!appliedExpanded && phaseRef.current === 'closing') {
      setPhaseSync('collapsed');
    }
  }, [setPhaseSync]);

  // --- Serialized surface writer --------------------------------------------

  const applyIfLatest = useCallback(async (
    gen: number,
    collapseAttempt = 0,
    deferShrink = false,
  ): Promise<AppliedSurface | typeof SUPERSEDED> => {
    if (!mountedRef.current) return SUPERSEDED; // no post-unmount IPC
    if (gen !== genRef.current) return SUPERSEDED; // superseded while queued — skip resize
    const desiredExpanded = desiredRef.current;
    try {
      const applied = await withSurfaceAckTimeout(
        invoke<AppliedSurface>('set_overlay_expanded', {
          expanded: desiredExpanded,
          content: contentRef.current,
          ...(layoutRef.current.activity ? { activity: layoutRef.current.activity } : {}),
          ...(layoutRef.current.placement ? { placement: layoutRef.current.placement } : {}),
          ...(layoutRef.current.pillSize ? { pillSize: layoutRef.current.pillSize } : {}),
          ...(deferShrink ? { deferShrink: true } : {}),
        }),
      );
      if (gen !== genRef.current) return SUPERSEDED; // a newer request will reconcile
      reconcileOnSuccess(desiredExpanded);
      return applied;
    } catch {
      if (!mountedRef.current || gen !== genRef.current) return SUPERSEDED; // stale failure — ignore
      if (!desiredExpanded && collapseAttempt < COLLAPSE_RETRY_DELAYS_MS.length) {
        const delay = COLLAPSE_RETRY_DELAYS_MS[collapseAttempt];
        await new Promise<void>((resolve) => { setTimeout(resolve, delay); });
        return applyIfLatest(gen, collapseAttempt + 1, deferShrink);
      }
      reconcileOnFailure(desiredExpanded);
      return SUPERSEDED;
    }
  }, [reconcileOnSuccess, reconcileOnFailure]);

  // Enqueue a resize to the latest desired surface. A newer request supersedes any
  // queued or in-flight older one; stale acks are dropped by the generation guard.
  const pushSurface = useCallback((expanded: boolean, deferShrink = false) => {
    desiredRef.current = expanded;
    const gen = ++genRef.current;
    const pending = chainRef.current.then(
      () => applyIfLatest(gen, 0, deferShrink),
      () => applyIfLatest(gen, 0, deferShrink),
    );
    chainRef.current = pending;
    return pending;
  }, [applyIfLatest]);

  // Activity/placement use the SAME acknowledged writer as hover, never a
  // second effect issuing competing native resizes. Hidden changes are replayed
  // on show; they do not wake a hidden webview or grow an invisible hit target.
  useEffect(() => {
    if (activity === undefined && placement === undefined && pillSize === undefined
      || !visibleRef.current) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deferShrink = !reducedMotionRef.current;
    const pending = pushSurface(desiredRef.current, deferShrink);
    const generation = genRef.current;
    void pending.then((applied) => {
      if (!deferShrink || applied === SUPERSEDED || cancelled) return;
      // The first ack publishes the target geometry but retains larger native
      // bounds while CSS contracts. One settled request removes that temporary
      // hit area. It is serialized and generation-guarded like every hover RPC.
      timer = setTimeout(() => {
        if (!cancelled && mountedRef.current && visibleRef.current && generation === genRef.current) {
          void pushSurface(desiredRef.current);
        }
      }, SHRINK_DELAY_MS);
    });
    return () => { cancelled = true; clearTimeout(timer); };
  }, [activity, placement, pillSize, pushSurface]);

  // The card's content can change while it is open (the floating pill's
  // transcript replaces the controls once a line has rolled away, and gives
  // way to them when the dictation ends). Resize to the new card through the
  // same acknowledged writer; a collapsed surface is the same for every content.
  // A meeting suggestion opens and closes through `forcedOpen` below.
  const lastContentRef = useRef(content);
  useEffect(() => {
    const previous = lastContentRef.current;
    lastContentRef.current = content;
    if (previous === content || (previous !== 'transcript' && content !== 'transcript')) return;
    if (!visibleRef.current) return;
    if (phaseRef.current === 'open' || phaseRef.current === 'opening') void pushSurface(true);
  }, [content, pushSurface]);

  // --- Timer helpers --------------------------------------------------------

  const clearOpenDwell = useCallback(() => {
    if (dwellTimerRef.current) { clearTimeout(dwellTimerRef.current); dwellTimerRef.current = null; }
  }, []);

  const clearCloseTimers = useCallback(() => {
    if (collapseTimerRef.current) { clearTimeout(collapseTimerRef.current); collapseTimerRef.current = null; }
    if (shrinkTimerRef.current) { clearTimeout(shrinkTimerRef.current); shrinkTimerRef.current = null; }
  }, []);

  const clearAllTimers = useCallback(() => {
    clearOpenDwell();
    clearCloseTimers();
  }, [clearOpenDwell, clearCloseTimers]);

  // --- Open / close transitions ---------------------------------------------

  // Grow the window first, then reveal the card once the resize is acknowledged.
  const open = useCallback(() => {
    if (!visibleRef.current) return;
    const ph = phaseRef.current;
    if (ph === 'opening' || ph === 'open') return;
    clearCloseTimers();
    setPhaseSync('opening');
    pushSurface(true); // reveal happens in reconcileOnSuccess when the ack lands
  }, [clearCloseTimers, setPhaseSync, pushSurface]);

  // Hide the dropdown immediately, then shrink the window after the close
  // animation so it is never clipped mid-transition.
  const startClosing = useCallback(() => {
    if (phaseRef.current === 'collapsed') return; // nothing to close
    if (phaseRef.current !== 'closing') setPhaseSync('closing');
    if (shrinkTimerRef.current) clearTimeout(shrinkTimerRef.current);
    const shrinkDelay = reducedMotionRef.current ? 0 : SHRINK_DELAY_MS;
    shrinkTimerRef.current = setTimeout(() => {
      shrinkTimerRef.current = null;
      // Closing the dropdown can also contract the idle island itself. Publish
      // that target while retaining the old native bounds, then release them
      // only after the island's own transition has settled.
      const deferShrink = !reducedMotionRef.current && layoutRef.current.activity === 'idle';
      const pending = pushSurface(false, deferShrink);
      const generation = genRef.current;
      void pending.then((applied) => {
        if (!deferShrink || applied === SUPERSEDED || !mountedRef.current
          || generation !== genRef.current || desiredRef.current) return;
        shrinkTimerRef.current = setTimeout(() => {
          shrinkTimerRef.current = null;
          if (mountedRef.current && visibleRef.current && generation === genRef.current
            && !desiredRef.current) void pushSurface(false);
        }, SHRINK_DELAY_MS);
      });
    }, shrinkDelay);
  }, [setPhaseSync, pushSurface]);

  const beginClose = useCallback((delayMs: number) => {
    clearOpenDwell();
    if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current);
    collapseTimerRef.current = setTimeout(() => {
      collapseTimerRef.current = null;
      startClosing();
    }, delayMs);
  }, [clearOpenDwell, startClosing]);

  // --- Hover intent ---------------------------------------------------------

  // Opening requires hover intent: the cursor must dwell before the card expands,
  // so grazing the notch no longer pops the dropdown. Also cancels any pending
  // close so re-entry keeps the card up. During closing, keep the shrink armed
  // until open() commits: the poller may cancel a brief re-entry's dwell without
  // a DOM leave, and cancelling both timers would strand a tall invisible window.
  const onHoverStart = useCallback(() => {
    if (!visibleRef.current) return;
    if (collapseTimerRef.current) { clearTimeout(collapseTimerRef.current); collapseTimerRef.current = null; }
    const ph = phaseRef.current;
    if (ph === 'open' || ph === 'opening') return;
    if (!hoverEnabledRef.current) return;
    if (dwellTimerRef.current) return;
    dwellTimerRef.current = setTimeout(() => {
      dwellTimerRef.current = null;
      open();
    }, HOVER_OPEN_DWELL_MS);
  }, [open]);

  const onHoverEnd = useCallback(() => {
    if (forcedOpenRef.current) return;
    clearOpenDwell();
    if (phaseRef.current === 'opening') {
      // Content has not been revealed yet, so there is no animation to preserve.
      // Supersede the pending grow immediately; its late ack cannot reveal, and the
      // serialized collapse repairs the native frame if the grow already applied.
      clearCloseTimers();
      setPhaseSync('closing');
      pushSurface(false);
      return;
    }
    beginClose(COLLAPSE_DELAY_MS);
  }, [clearOpenDwell, clearCloseTimers, setPhaseSync, pushSurface, beginClose]);

  useEffect(() => {
    if (!hoverEnabled) clearOpenDwell();
  }, [hoverEnabled, clearOpenDwell]);

  useEffect(() => {
    const wasForcedOpen = wasForcedOpenRef.current;
    wasForcedOpenRef.current = forcedOpen;
    if (forcedOpen) {
      clearAllTimers();
      if (!wasForcedOpen && (phaseRef.current === 'open' || phaseRef.current === 'opening')) {
        setPhaseSync('opening');
        pushSurface(true);
      } else {
        open();
      }
    } else if (wasForcedOpen) {
      clearAllTimers();
      startClosing();
    }
  }, [forcedOpen, clearAllTimers, open, pushSurface, setPhaseSync, startClosing]);

  // Reduced-motion is an accessibility input to the close choreography. CSS
  // removes the transitions under this query, so the native frame can shrink
  // immediately instead of retaining a transparent hit area for 380ms.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(REDUCED_MOTION_QUERY);
    const update = () => { reducedMotionRef.current = media.matches; };
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);

  // --- Visibility gating for the poller -------------------------------------
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<boolean>('overlay-visible-changed', (event) => {
      const visible = Boolean(event.payload);
      if (visibleRef.current === visible) return;
      visibleRef.current = visible;
      setSurfaceVisible(visible);
      interactionGenerationRef.current += 1;
      if (!visible) {
        clearAllTimers();
        setPhaseSync('collapsed');
        pushSurface(false);
      } else if (forcedOpenRef.current) {
        open();
      } else if (layoutRef.current.activity || layoutRef.current.placement) {
        pushSurface(false);
      }
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    });
    return () => { cancelled = true; unlisten?.(); };
  }, [clearAllTimers, setPhaseSync, pushSurface, open]);

  // --- Display-change reset -------------------------------------------------
  // Rust repositions and resizes the overlay to collapsed on a display change, so
  // this listener is authoritative: cancel timers and force `collapsed`. It then
  // issues a corrective collapse THROUGH the writer rather than merely dropping
  // the generation. A grow invoke already dispatched could otherwise be applied
  // *after* Rust's reposition and re-grow the window, leaving a transparent
  // expanded window (and a click dead-zone) until the next hover. pushSurface
  // supersedes that straggler (dropping its ack) and serializes one idempotent
  // collapse resize behind it, repairing the window state.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen('overlay-geometry-changed', () => {
      interactionGenerationRef.current += 1;
      clearAllTimers();
      setPhaseSync('collapsed');
      pushSurface(false);
      if (forcedOpenRef.current) open();
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    });
    return () => { cancelled = true; unlisten?.(); };
  }, [clearAllTimers, setPhaseSync, pushSurface, open]);

  // --- Single cursor poller -------------------------------------------------
  // The overlay is non-activating and sits above the menu bar, so macOS can miss
  // DOM hover events. One interval branches on phase: strict entry bounds + dwell
  // while collapsed/closing, padded exit bounds while open. A hidden surface or
  // an invisible idle pill needs no timer. It runs regardless of global-disable so the
  // hover quick-settings card — which holds the "Enable Murmur" control — stays
  // reachable; disabling Murmur must never remove its own re-enable affordance.
  // Each tick is one `overlay_pointer_sample` call, answered off the main thread
  // from the applied overlay frame and a thread-safe cursor read. It replaces
  // `outerPosition()` + `cursorPosition()`, two blocking main-thread round trips
  // per tick that ran for as long as the overlay was visible.
  const pollCursor = surfaceVisible && (hoverEnabled || phase === 'open');
  useEffect(() => {
    if (!pollCursor) return;
    const intervalId = setInterval(async () => {
      if (!mountedRef.current) return;
      if (!visibleRef.current) return; // hidden: no IPC
      const ph = phaseRef.current;
      const pollGeneration = interactionGenerationRef.current;
      const island = islandRef.current;
      if (!island) return;
      if (ph === 'opening') return; // transient; nothing to poll
      if (ph !== 'open' && !hoverEnabledRef.current) return; // invisible: no entry IPC
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      try {
        const sample = await invoke<OverlayPointerSample | null>('overlay_pointer_sample');
        if (!mountedRef.current
          || !visibleRef.current
          || interactionGenerationRef.current !== pollGeneration
          || phaseRef.current !== ph) return;
        // No applied frame yet (mid-resize): nothing trustworthy to compare.
        if (!sample) return;
        const windowPosition = { x: sample.windowX, y: sample.windowY };
        const cursor = { x: sample.cursorX, y: sample.cursorY };
        const rect = island.getBoundingClientRect();

        if (ph === 'open') {
          // Padded exit bounds: collapse once the cursor leaves the visible card.
          const padding = HOVER_BOUNDS_PADDING;
          const left = windowPosition.x + rect.left - padding;
          const right = windowPosition.x + rect.right + padding;
          const top = windowPosition.y + rect.top - padding;
          const bottom = windowPosition.y + rect.bottom + padding;
          if (!forcedOpenRef.current
            && (cursor.x < left || cursor.x > right || cursor.y < top || cursor.y > bottom)) {
            beginClose(0);
          }
        } else {
          // Strict entry bounds (collapsed / closing): arm the dwell on hover.
          const left = windowPosition.x + rect.left;
          const right = windowPosition.x + rect.right;
          const top = windowPosition.y + rect.top;
          const bottom = windowPosition.y + rect.bottom;
          if (cursor.x >= left && cursor.x <= right && cursor.y >= top && cursor.y <= bottom) {
            onHoverStart();
          } else {
            clearOpenDwell();
          }
        }
      } catch {
        // The next poll retries.
      } finally {
        pollInFlightRef.current = false;
      }
    }, HOVER_POLL_MS);
    return () => clearInterval(intervalId);
  }, [pollCursor, beginClose, onHoverStart, clearOpenDwell]);

  // --- Mount / unmount lifecycle --------------------------------------------
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAllTimers();
    };
  }, [clearAllTimers]);

  return {
    phase,
    expanded: phase === 'open',
    expandedRef,
    islandRef,
    onHoverStart,
    onHoverEnd,
  };
}
