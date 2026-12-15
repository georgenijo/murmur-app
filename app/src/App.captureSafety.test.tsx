import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { DEFAULT_SETTINGS, ONBOARDING_KEY, STORAGE_KEY } from './lib/settings';
import { IDLE_MEETING_STATUS } from './lib/meetings';
import type { ModelRuntimeSnapshot } from './lib/modelRuntime';
import type { DictationResponse } from './lib/dictation';

// Keep App, its UI, and all capture hooks real. Only native IPC is replaced.
const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  modelInstalled: true,
  captureBusy: false,
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, isTauri: () => false }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, callback: (event: { payload: unknown }) => void) => {
    const callbacks = native.listeners.get(name) ?? new Set();
    callbacks.add(callback);
    native.listeners.set(name, callbacks);
    return () => { callbacks.delete(callback); };
  }),
  emit: vi.fn(async () => {}),
  emitTo: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/plugin-autostart', () => ({
  enable: vi.fn(async () => {}), disable: vi.fn(async () => {}), isEnabled: vi.fn(async () => false),
}));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn(async () => '0.59.5') }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn(async () => false), requestPermission: vi.fn(async () => 'denied'), sendNotification: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function modelSnapshot(): ModelRuntimeSnapshot {
  return {
    generation: 1, modelName: 'base.en', label: 'Whisper Base', size: '142 MB',
    backend: 'whisper', accelerator: 'cpu', supportedPlatforms: ['macos'], supported: true,
    unavailableReason: null, installState: native.modelInstalled ? 'installed' : 'notInstalled',
    lifecycleState: 'unloaded', failurePresent: false,
    capabilities: { partialResults: false, initialPrompts: true, multilingual: false,
      translation: false, timestamps: true, confidence: false, punctuationControl: false },
  };
}

function response(command: string): unknown {
  switch (command) {
    case 'check_specific_model_exists': return native.modelInstalled;
    case 'check_accessibility_permission': return true;
    case 'check_microphone_permission_status': return 'granted';
    case 'get_model_runtime_catalog': return [modelSnapshot()];
    case 'get_meeting_audio_capture_busy': return native.captureBusy;
    case 'get_meeting_status': return IDLE_MEETING_STATUS;
    case 'get_system_audio_permission_status': return 'granted';
    case 'get_calendar_permission_status': return 'granted';
    case 'list_meetings': return { sessions: [], searchMatches: {}, total: 0, offset: 0, limit: 50 };
    case 'configure_dictation': return { status: 'success', state: 'idle', message: '' };
    case 'start_native_recording': return { status: 'success', state: 'recording', recordingId: 1, message: '' };
    case 'stop_native_recording': return { status: 'success', state: 'idle', message: '' };
    case 'list_running_applications': return [];
    default: return undefined;
  }
}

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function mount({ setup = false, modelInstalled = true, recordingMode = 'double_tap', preloadSettings = true, settings = {} as Record<string, unknown> } = {}) {
  native.modelInstalled = modelInstalled;
  if (!setup) localStorage.setItem(ONBOARDING_KEY, 'true');
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    ...DEFAULT_SETTINGS, model: 'base.en', recordingMode, microphoneIdMigrationComplete: true, ...settings,
  }));
  // A missing model prevents grandfathering for the initial setup fixture.
  if (setup) native.modelInstalled = false;
  await act(async () => root.render(<App />));
  // The app preloads its lazy Settings chunk after first render; wait for the
  // same module so these tests exercise the warmed path users normally see.
  if (preloadSettings) await act(async () => { await import('./components/settings/SettingsPanel'); });
  await settle();
}
async function emit(name: string, payload: unknown) {
  await act(async () => {
    for (const callback of native.listeners.get(name) ?? []) callback({ payload });
  });
}
async function shortcut(key: string) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true }));
  });
}
function button(label: string) {
  const result = Array.from(container.querySelectorAll('button')).find((node) => label === 'Download' ? node.textContent?.trim().startsWith('Download ·') : node.textContent?.trim() === label);
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}
async function click(label: string) {
  await act(async () => button(label).click());
  await settle();
}
async function rerun(entry: 'settings' | 'palette') {
  if (entry === 'settings') {
    await shortcut(',');
    await click('Open…');
  } else {
    await shortcut('k');
    const command = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((node) => node.textContent?.includes('Run setup again'));
    expect(command).toBeDefined();
    await act(async () => command!.click());
    await settle();
  }
}
async function finishSetup() {
  native.modelInstalled = true;
  await click('Get started');
  await click('Continue'); // Microphone
  await click('Continue'); // Accessibility
  await click('Continue'); // System Audio
  await click('Continue'); // Calendar
  await click('Continue'); // Installed model
  await click('Continue'); // Hotkey
  await click('Start using Murmur');
}
function expectMain() {
  expect(container.querySelector('.main-app-shell')).not.toBeNull();
  expect(container.querySelector('.main-first-run-onboarding')).toBeNull();
}

beforeEach(() => {
  localStorage.clear();
  native.listeners.clear();
  native.captureBusy = false;
  native.modelInstalled = true;
  native.invoke.mockReset().mockImplementation(async (command: string) => response(command));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('App setup capture safety', () => {
  // Keep this first: the lazy Settings module is cached once loaded, so only
  // the first render in this file can see the cold (not yet preloaded) path.
  it('lands a settings deep link on the requested page even before the chunk has loaded', async () => {
    await mount({ preloadSettings: false });
    await emit('open-settings', { page: 'delivery' });
    await act(async () => { await import('./components/settings/SettingsPanel'); });
    await settle();
    expect(container.querySelector('main')?.getAttribute('aria-hidden')).toBe('true');
    const nav = container.querySelector('nav[aria-label="Settings pages"]');
    const current = nav?.querySelector('[aria-current="page"]');
    expect(current?.getAttribute('aria-label')).toBe('Delivery');
  });

  it.each([
    ['hold_down', 'idle', 'Start dictation', 'Hold'],
    ['hold_down', 'starting', 'Cancel dictation', undefined],
    ['hold_down', 'recording', 'Stop recording', 'Release'],
    ['double_tap', 'idle', 'Start dictation', 'Double-tap'],
    ['double_tap', 'starting', 'Cancel dictation', undefined],
    ['double_tap', 'recording', 'Stop recording', 'Tap'],
    ['both', 'idle', 'Start dictation', 'Hold'],
    ['both', 'starting', 'Cancel dictation', undefined],
    ['both', 'recording', 'Stop recording', undefined],
  ] as const)('shows the %s/%s palette gesture', async (recordingMode, status, title, gesture) => {
    await mount({ recordingMode });
    if (status !== 'idle') await emit('recording-status-changed', status);
    await shortcut('k');
    const command = container.querySelector('#command-recording-toggle');
    expect(command).not.toBeNull();
    expect(command?.querySelector('.palette-title')?.textContent).toBe(title);
    if (gesture) {
      expect(command?.querySelector('.palette-binding > span')?.textContent).toBe(gesture);
      expect(command?.querySelector('kbd')?.textContent).toBe('⇧ Left Shift');
    } else {
      expect(command?.querySelector('.palette-binding')).toBeNull();
    }
  });

  it('names palette actions as short verb phrases and places as bare names', async () => {
    await mount();
    await shortcut('k');
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'));
    const titles = rows.map((row) => row.querySelector('.palette-title')?.textContent ?? '');
    expect(titles).toEqual(expect.arrayContaining(['Paste last', 'Transcribe file…', 'Run setup again', 'Diagnostics', 'Performance Lab']));
    for (const title of titles) {
      // One idea per row, the way a menu item reads: no "this or that", no destination clause.
      expect(title.split(/\s+/).length, title).toBeLessThanOrEqual(3);
      expect(title, title).not.toMatch(/ or | to a /);
    }
    const places = rows.filter((row) => /^command-(show|settings)-/.test(row.id));
    expect(places.length).toBeGreaterThan(3);
    for (const place of places) expect(place.textContent, place.id).not.toMatch(/^Open /);
  });

  it.each(['settings', 'palette'] as const)('enters setup through %s when idle', async (entry) => {
    await mount();
    await rerun(entry);
    expect(container.querySelector('.main-first-run-onboarding')).not.toBeNull();
    expect(localStorage.getItem(ONBOARDING_KEY)).toBeNull();
  });

  it.each(['settings', 'palette'] as const)('preserves dictation stop controls through %s', async (entry) => {
    await mount();
    await emit('recording-status-changed', 'recording');
    native.captureBusy = true;
    await rerun(entry);
    expectMain();
    expect(localStorage.getItem(ONBOARDING_KEY)).toBe('true');
    expect(container.textContent).toContain('Stop recording first');
    expect(native.listeners.get('double-tap-toggle')?.size).toBeGreaterThan(0);
    expect(native.listeners.get('escape-cancel')?.size).toBeGreaterThan(0);
    await emit('double-tap-toggle', null);
    expect(native.invoke).toHaveBeenCalledWith('stop_native_recording', { stopTrigger: 'toggle' });
  });

  it.each(['hold_down', 'double_tap', 'both'])('does not arm %s capture behind the missing-model screen', async (recordingMode) => {
    await mount({ modelInstalled: false, recordingMode });
    expect(container.querySelector('.main-app-shell')).toBeNull();
    expect(native.invoke.mock.calls.filter(([command]) => command === 'start_keyboard_listener')).toEqual([]);
    expect(native.invoke.mock.calls.filter(([command]) => command === 'start_keyboard_listener')).toEqual([]);
    await emit('hold-down-start', null);
    await emit('double-tap-toggle', null);
    expect(native.invoke.mock.calls.filter(([command]) => command === 'start_native_recording')).toEqual([]);
  });

  for (const entry of ['settings', 'palette'] as const) {
    it.each(['starting', 'recording'] as const)(`keeps %s meeting stop controls available through ${entry}`, async (phase) => {
      await mount();
      await emit('meeting-status-changed', { ...IDLE_MEETING_STATUS, generation: 1, phase, sessionId: 'meeting-1' });
      // Exercise the frontend's starting/recording check even before the native
      // ownership read catches up with the local Start action.
      await rerun(entry);
      expectMain();
      expect(container.textContent).toContain('Stop recording first');
      expect(localStorage.getItem(ONBOARDING_KEY)).toBe('true');
      await shortcut('k');
      const stop = container.querySelector<HTMLButtonElement>('#command-meeting-toggle');
      expect(stop?.textContent).toContain('Stop meeting');
      await act(async () => stop!.click());
      expect(native.invoke).toHaveBeenCalledWith('stop_meeting');
    });
  }

  it('keeps setup closed when the ownership check fails', async () => {
    await mount();
    native.invoke.mockImplementation(async (command: string) => {
      if (command === 'get_meeting_audio_capture_busy') throw new Error('unavailable');
      return response(command);
    });
    await rerun('settings');
    expectMain();
    expect(container.textContent).toContain('Could not check recording state');
    expect(localStorage.getItem(ONBOARDING_KEY)).toBe('true');
  });

  it('rechecks dictation that starts while the setup ownership read is pending', async () => {
    await mount();
    let resolveOwnership!: (busy: boolean) => void;
    const ownership = new Promise<boolean>((resolve) => { resolveOwnership = resolve; });
    native.invoke.mockImplementation(async (command: string) => command === 'get_meeting_audio_capture_busy'
      ? ownership : response(command));
    await rerun('settings');
    await emit('recording-status-changed', 'starting');
    await act(async () => resolveOwnership(false));
    expectMain();
    expect(container.textContent).toContain('Stop recording first');
    expect(localStorage.getItem(ONBOARDING_KEY)).toBe('true');
    await emit('escape-cancel', {});
    expect(native.invoke).toHaveBeenCalledWith('cancel_native_recording');
  });

  it.each(['hold_down', 'double_tap', 'both'])('treats an unconfirmed %s start as busy after an idle ownership snapshot', async (recordingMode) => {
    await mount({ recordingMode });
    const ownership = deferred<boolean>();
    const start = deferred<DictationResponse>();
    native.invoke.mockImplementation(async (command: string) => {
      if (command === 'get_meeting_audio_capture_busy') return ownership.promise;
      if (command === 'start_native_recording') return start.promise;
      return response(command);
    });
    await rerun('settings');
    await emit(recordingMode === 'hold_down' ? 'hold-down-start' : 'double-tap-toggle', null);
    expect(native.invoke).toHaveBeenCalledWith('start_native_recording', expect.any(Object));

    // Neither native confirmation nor a lifecycle event has reached JS yet.
    await act(async () => ownership.resolve(false));
    expectMain();
    expect(container.textContent).toContain('Stop recording first');
    expect(localStorage.getItem(ONBOARDING_KEY)).toBe('true');

    await emit('recording-status-changed', 'starting');
    await act(async () => start.resolve({ type: 'recording_starting', state: 'starting', recordingId: 1 }));
    await emit('recording-status-changed', 'recording');
    await emit('escape-cancel', {});
    expect(native.invoke).toHaveBeenCalledWith('cancel_native_recording');
  });

  it.each(['rejected', 'refused', 'confirmed'] as const)('settles pending admission when a start is %s', async (outcome) => {
    await mount();
    const start = deferred<DictationResponse>();
    native.invoke.mockImplementation(async (command: string) => command === 'start_native_recording'
      ? start.promise : response(command));
    await emit('double-tap-toggle', null);
    await act(async () => {
      if (outcome === 'rejected') start.reject(new Error('start failed'));
      else start.resolve(outcome === 'refused'
        ? { type: 'error', error: 'start refused' }
        : { type: 'recording_starting', state: 'starting', recordingId: 1 });
    });
    await rerun('settings');
    if (outcome === 'confirmed') {
      expectMain();
      expect(container.textContent).toContain('Stop recording first');
    } else {
      expect(container.querySelector('.main-first-run-onboarding')).not.toBeNull();
    }
  });

  it.each(['hold_down', 'double_tap', 'both'])('ignores a queued %s start once setup is admitted, then rearms after completion', async (recordingMode) => {
    await mount({ recordingMode });
    const ownership = deferred<boolean>();
    native.invoke.mockImplementation(async (command: string) => command === 'get_meeting_audio_capture_busy'
      ? ownership.promise : response(command));
    const event = recordingMode === 'hold_down' ? 'hold-down-start' : 'double-tap-toggle';
    const queuedCallbacks = [...native.listeners.get(event)!];
    expect(queuedCallbacks.length).toBeGreaterThan(0);
    await rerun('settings');
    await act(async () => {
      ownership.resolve(false);
      // Let admission settle while React still batches the setup render. The
      // queued callback retains the main surface's currently armed handler.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(localStorage.getItem(ONBOARDING_KEY)).toBeNull();
      expect(container.querySelector('.main-app-shell')).not.toBeNull();
      for (const callback of queuedCallbacks) callback({ payload: null });
    });
    expect(container.querySelector('.main-first-run-onboarding')).not.toBeNull();
    for (const callback of queuedCallbacks) callback({ payload: null });
    expect(native.invoke.mock.calls.filter(([command]) => command === 'start_native_recording')).toEqual([]);
    await finishSetup();
    await emit(event, null);
    expect(native.invoke).toHaveBeenCalledWith('start_native_recording', expect.any(Object));
  });

  it.each([',', 'k', 'open-settings'])('ignores %s during setup and finishes on Home', async (action) => {
    await mount({ setup: true });
    expect(container.querySelector('.main-first-run-onboarding')).not.toBeNull();
    if (action === 'open-settings') await emit('open-settings', null);
    else await shortcut(action);
    await finishSetup();
    expectMain();
    expect(container.querySelector('[role="listbox"][aria-label="Commands"]')).toBeNull();
    expect(container.querySelector('main')?.getAttribute('aria-hidden')).toBe('false');
    // The same actions still work once the main surface is available.
    if (action === 'open-settings') await emit('open-settings', null);
    else await shortcut(action);
    if (action === 'k') expect(container.querySelector('[role="listbox"][aria-label="Commands"]')).not.toBeNull();
    else expect(container.querySelector('main')?.getAttribute('aria-hidden')).toBe('true');
  });

  it.each([',', 'k', 'open-settings'])('ignores %s during model download and finishes on Home', async (action) => {
    await mount({ modelInstalled: false });
    if (action === 'open-settings') await emit('open-settings', null);
    else await shortcut(action);
    await click('Download');
    expectMain();
    expect(container.querySelector('[role="listbox"][aria-label="Commands"]')).toBeNull();
    expect(container.querySelector('main')?.getAttribute('aria-hidden')).toBe('false');
    expect(native.invoke).toHaveBeenCalledWith('start_keyboard_listener', { hotkey: DEFAULT_SETTINGS.doubleTapKey, mode: 'double_tap' });
  });
});

describe('App palette transcript search (opt-in)', () => {
  const saved = [
    { schemaVersion: 2, id: 'h1', text: 'Book the quarterly budget review for Friday', timestamp: Date.now() - 60_000, duration: 4, source: 'recording' },
    { schemaVersion: 2, id: 'h2', text: 'Lunch plans with Sam', timestamp: Date.now() - 30_000, duration: 2, source: 'recording' },
  ];
  async function typeInPalette(value: string) {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Command"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    localStorage.setItem('dictation-history', JSON.stringify(saved));
    writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  });

  it('allows type-to-search after Command-F leaves a mounted Settings editor', async () => {
    await mount();
    await shortcut(',');
    await click('Text & vocabulary');
    const aliases = container.querySelector<HTMLButtonElement>('button[data-setting-target="aliases"]')!;
    await act(async () => aliases.click());
    await settle();
    const editor = container.querySelector('[role="dialog"][aria-modal="true"]');
    expect(editor?.textContent).toContain('Aliases');
    await shortcut('f');
    expect(editor?.closest('[inert]')).not.toBeNull();
    const search = container.querySelector<HTMLInputElement>('input[aria-label="Search transcripts"]')!;
    expect(document.activeElement).toBe(search);
    await act(async () => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    const row = container.querySelector<HTMLElement>('.transcript-card')!;
    row.focus();
    await act(async () => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ', bubbles: true })));
    expect(document.activeElement).toBe(search);
    expect(search.value).toBe('q');
  });

  it('lists no transcripts while the setting is off', async () => {
    await mount();
    await shortcut('k');
    await typeInPalette('budget');
    expect(container.querySelector('#command-transcript-h1')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Command"]')?.placeholder).toBe('Search commands');
  });

  it('lists a matching saved transcript and copies its full text when chosen', async () => {
    await mount({ settings: { paletteTranscriptSearch: true } });
    await shortcut('k');
    await typeInPalette('budget friday');
    const row = container.querySelector<HTMLElement>('#command-transcript-h1');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain('Book the quarterly budget review for Friday');
    expect(container.querySelector('#command-transcript-h2')).toBeNull();
    await act(async () => row!.click());
    await settle();
    expect(writeText).toHaveBeenCalledWith('Book the quarterly budget review for Friday');
    expect(container.querySelector('[aria-label="Command palette"]')).toBeNull();
  });
});

describe('App bottom toast coexistence', () => {
  it('defers the discovery hint toast while an active error banner is visible and restores it on dismiss', async () => {
    localStorage.setItem('murmur_discovery_v2', JSON.stringify({
      version: 2,
      pendingHints: ['double_tap_timing'],
      dismissedHints: [],
    }));
    await mount({ settings: { hotkeyMissFeedback: false } });
    expect(container.querySelector('.discovery-hint')).not.toBeNull();

    // Triggering a main error banner hides the passive discovery hint so bottom banners never overlap.
    await emit('auto-paste-failed', 'Auto-paste could not finish.');
    expect(container.querySelector('[data-testid="main-error-banner"]')).not.toBeNull();
    expect(container.querySelector('.discovery-hint')).toBeNull();

    const dismiss = container.querySelector<HTMLButtonElement>('[data-testid="main-error-banner"] button[aria-label="Dismiss error"]');
    expect(dismiss).not.toBeNull();
    await act(async () => dismiss!.click());
    await settle();
    expect(container.querySelector('[data-testid="main-error-banner"]')).toBeNull();
    expect(container.querySelector('.discovery-hint')).not.toBeNull();
  });
});

describe('App memory lifecycle', () => {
  it('keeps Settings unmounted until opened, unmounts visual UI while hidden, and keeps dictation listeners armed', async () => {
    await mount({ preloadSettings: false });
    expect(container.querySelector('.main-app-shell')).not.toBeNull();
    expect(container.querySelector('nav[aria-label="Settings pages"]')).toBeNull();

    // Hiding the main window unmounts the heavy visual tree while keeping
    // headless dictation hooks active so global hotkeys still trigger capture.
    await emit('main-window-visibility', false);
    expect(container.querySelector('.main-app-shell')).toBeNull();

    native.invoke.mockClear();
    await emit('double-tap-toggle', null);
    await settle();
    expect(native.invoke).toHaveBeenCalledWith('start_native_recording', expect.anything());

    // Reopening the main window restores the full shell immediately.
    await emit('main-window-visibility', true);
    expect(container.querySelector('.main-app-shell')).not.toBeNull();
  });
});
