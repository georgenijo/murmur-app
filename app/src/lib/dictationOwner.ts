import { useEffect, useRef } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { pageWritesSettled } from './pageWork';
import { isDictationStatus, type DictationStatus } from './types';

/**
 * One page runs the dictation hooks: `main`, or the overlay page after a closed
 * main window was released. `dictation_owner.rs` has the rules; this file is
 * the page side of a handoff.
 */
export interface OwnerStart {
  /** Native state is already configured: adopt it instead of initializing it. */
  resumed: boolean;
  /** Render the interface now. False for a page loaded behind a closed window. */
  visible: boolean;
  /** The recording this page took over, if any. */
  status: DictationStatus;
  holding: boolean;
}

const LAUNCH: OwnerStart = { resumed: false, visible: true, status: 'idle', holding: false };
let start: OwnerStart = LAUNCH;

/** How this page began. Constant after the first render. */
export function ownerStart(): OwnerStart {
  return start;
}

export async function claimDictationOwner(): Promise<Pick<OwnerStart, 'status' | 'holding'>> {
  const claim = await invoke<{ status?: unknown; holding?: unknown }>('claim_dictation_owner');
  return {
    status: isDictationStatus(claim?.status) ? claim.status : 'idle',
    holding: claim?.holding === true,
  };
}

/**
 * Run before the main page reads any stored data. A page that replaces a
 * released one takes dictation back first, so the overlay page has finished
 * writing history and statistics by the time they are loaded.
 */
export async function startMainPage(): Promise<void> {
  if (!isTauri()) return;
  try {
    const boot = await invoke<{ resumed?: unknown; visible?: unknown }>('main_page_boot');
    if (boot?.resumed !== true) return;
    start = { ...LAUNCH, resumed: true, visible: boot.visible === true };
    start = { ...start, ...await claimDictationOwner() };
  } catch {
    // Render anyway: a window without its interface is worse than a repeat of
    // the launch initialization.
    console.error('Failed to take over dictation');
  }
}

export function startOverlayOwner(claim: Pick<OwnerStart, 'status' | 'holding'>): void {
  start = { resumed: true, visible: false, ...claim };
  hotkeysArmed = false;
}

/** Enough to cover every recording that can finish during one handoff. */
const COMPLETED_MEMORY = 16;
let completed: number[] = [];

/** This page saved the recording, so the next owner must not save it again. */
export function noteCompletedRecording(recordingId: number): void {
  completed = [...completed, recordingId].slice(-COMPLETED_MEMORY);
}

/** Answer a handoff: stop, save, then let the next page load. */
export function onOwnerYield(page: 'main' | 'overlay', stop: () => void): () => void {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void listen<{ page?: unknown; handoff?: unknown } | null>('dictation-owner-yield', async ({ payload }) => {
    // `listen` hears events emitted to any window.
    if (disposed || payload?.page !== page || typeof payload.handoff !== 'number') return;
    stop();
    await pageWritesSettled();
    await invoke('dictation_owner_yielded', { handoff: payload.handoff, completed });
  }).then((fn) => {
    if (disposed) fn(); else unlisten = fn;
  }).catch(() => {});
  return () => { disposed = true; unlisten?.(); };
}

let hotkeysArmed = false;
const armedWaiters = new Set<() => void>();

/** Every hotkey listener of this page is registered. */
export function reportHotkeysArmed(): void {
  hotkeysArmed = true;
  armedWaiters.forEach((resolve) => resolve());
  armedWaiters.clear();
}

/** Longest wait for hotkeys that may never arm, such as a failed listener. */
const HOTKEYS_ARM_TIMEOUT_MS = 1500;

/**
 * Tell the native side that this page's listeners are registered, so it
 * delivers what arrived during the handoff and stops holding events back.
 */
export function useReportListening(ready: boolean, expectsHotkeys: boolean): void {
  const reportedRef = useRef(false);
  useEffect(() => {
    if (!ready || !start.resumed || reportedRef.current) return;
    let cancelled = false;
    const report = () => {
      if (cancelled || reportedRef.current) return;
      reportedRef.current = true;
      void invoke('dictation_owner_listening').catch(() => {});
    };
    if (!expectsHotkeys || hotkeysArmed) {
      // One round trip after the listeners registered in this same commit.
      void listen('dictation-owner-probe', () => {}).then((unlisten) => { unlisten(); report(); }, report);
      return () => { cancelled = true; };
    }
    armedWaiters.add(report);
    const timer = setTimeout(report, HOTKEYS_ARM_TIMEOUT_MS);
    return () => { cancelled = true; armedWaiters.delete(report); clearTimeout(timer); };
  }, [ready, expectsHotkeys]);
}

const MAIN_VIEW_KEY = 'murmur-main-view';

/** The view a released main window comes back to. */
export function rememberMainView(view: { destination: string; settingsOpen: boolean }): void {
  try { localStorage.setItem(MAIN_VIEW_KEY, JSON.stringify(view)); } catch { /* opens on Home */ }
}

/** Only a window reopened in the same session returns to its view. */
export function resumedMainView(): { destination: 'home' | 'meetings' | 'insights'; settingsOpen: boolean } {
  const home = { destination: 'home', settingsOpen: false } as const;
  if (!start.resumed) return home;
  try {
    const view = JSON.parse(localStorage.getItem(MAIN_VIEW_KEY) ?? 'null') as { destination?: unknown; settingsOpen?: unknown } | null;
    const destination = view?.destination;
    return {
      destination: destination === 'meetings' || destination === 'insights' ? destination : 'home',
      settingsOpen: view?.settingsOpen === true,
    };
  } catch {
    return home;
  }
}
