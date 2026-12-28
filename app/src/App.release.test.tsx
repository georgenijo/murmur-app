import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, ONBOARDING_KEY, STORAGE_KEY } from './lib/settings';
import { IDLE_MEETING_STATUS } from './lib/meetings';

// The real App; only native IPC is replaced.
const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  tauri: false,
  update: null as unknown,
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, isTauri: () => native.tauri }));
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
const check = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-updater', () => ({ check }));
vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn(async () => false), requestPermission: vi.fn(async () => 'denied'), sendNotification: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;
const boot = { resumed: false, visible: true };

function response(command: string): unknown {
  switch (command) {
    case 'main_page_boot': return boot;
    case 'claim_dictation_owner': return { status: 'idle', holding: false };
    case 'check_specific_model_exists': return true;
    case 'check_accessibility_permission': return true;
    case 'check_microphone_permission_status': return 'granted';
    case 'get_meeting_status': return IDLE_MEETING_STATUS;
    case 'get_status': return { state: 'idle' };
    case 'updater_canary': return { path: null, result: null, dryRun: false };
    case 'list_meetings': return { sessions: [], searchMatches: {}, total: 0, offset: 0, limit: 50 };
    case 'configure_dictation': return { status: 'success', state: 'idle', message: '' };
    default: return undefined;
  }
}
const calls = (command: string) => native.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const releasable = () => (calls('set_main_window_releasable').slice(-1)[0] as { releasable: boolean } | undefined)?.releasable;
async function settle() {
  await act(async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function emit(name: string, payload: unknown) {
  await act(async () => { native.listeners.get(name)?.forEach((callback) => callback({ payload })); });
  await settle();
}

/** The same order as main.tsx: take over first, then render. */
async function mount(start: { resumed: boolean; visible: boolean }) {
  Object.assign(boot, start);
  native.tauri = true;
  const { startMainPage } = await import('./lib/dictationOwner');
  await startMainPage();
  native.tauri = false;
  const { default: App } = await import('./App');
  await act(async () => root.render(<App />));
  await settle();
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  native.listeners.clear();
  native.invoke.mockReset().mockImplementation(async (command: string) => response(command));
  check.mockReset().mockResolvedValue(null);
  localStorage.clear();
  localStorage.setItem(ONBOARDING_KEY, 'true');
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    ...DEFAULT_SETTINGS, model: 'base.en', recordingMode: 'both', microphoneIdMigrationComplete: true,
  }));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('releasing the main page', () => {
  it('launches exactly as before and offers itself only while nothing is running', async () => {
    await mount({ resumed: false, visible: true });
    expect(calls('claim_dictation_owner')).toHaveLength(0);
    expect(calls('dictation_owner_listening')).toHaveLength(0);
    expect(calls('configure_dictation')).toHaveLength(1);
    expect(releasable()).toBe(true);

    await emit('recording-status-changed', 'recording');
    expect(releasable()).toBe(false);
    await emit('recording-status-changed', 'idle');
    expect(releasable()).toBe(true);

    await emit('meeting-status-changed', { ...IDLE_MEETING_STATUS, generation: 1, phase: 'recording' });
    expect(releasable()).toBe(false);
  });

  it('is kept while a download runs, and offered again when it ends', async () => {
    await mount({ resumed: false, visible: true });
    let finish!: () => void;
    native.invoke.mockImplementation(async (command: string) => command === 'download_model'
      ? new Promise<void>((resolve) => { finish = resolve; }) : response(command));
    const { downloadModel } = await import('./lib/dictation');
    await act(async () => { void downloadModel('small.en'); });
    await settle();
    expect(releasable()).toBe(false);
    await act(async () => finish());
    await settle();
    expect(releasable()).toBe(true);
  });

  it('is kept while an update waits, because the offer lives in the page', async () => {
    check.mockResolvedValue({ available: true, version: '99.0.0', body: '', rawJson: {}, close: vi.fn(async () => {}) });
    await mount({ resumed: false, visible: true });
    await vi.waitFor(async () => { await settle(); expect(releasable()).toBe(false); });
  });
});

describe('a page that replaces a released one', () => {
  it('adopts the running native state instead of configuring it again', async () => {
    localStorage.setItem('updater:last-check', String(Date.now()));
    await mount({ resumed: true, visible: true });
    expect(calls('claim_dictation_owner')).toHaveLength(1);
    expect(calls('init_dictation')).toHaveLength(0);
    expect(calls('configure_dictation')).toHaveLength(0);
    expect(calls('set_app_disabled')).toHaveLength(0);
    // Its listeners are registered, so held events can be delivered.
    expect(calls('start_keyboard_listener')).toHaveLength(1);
    expect(calls('dictation_owner_listening')).toHaveLength(1);
    const order = native.invoke.mock.calls.map(([name]) => name);
    expect(order.indexOf('start_keyboard_listener')).toBeLessThan(order.indexOf('dictation_owner_listening'));
    expect(container.querySelector('.main-app-shell')).not.toBeNull();
  });

  it('stays empty behind a closed window until that window is opened', async () => {
    await mount({ resumed: true, visible: false });
    expect(container.querySelector('.main-app-shell')).toBeNull();
    expect(calls('start_keyboard_listener')).toHaveLength(1);
    await emit('main-window-visibility', true);
    expect(container.querySelector('.main-app-shell')).not.toBeNull();
  });

  it('renders when the window was opened before its listener registered', async () => {
    await mount({ resumed: true, visible: false });
    expect(container.querySelector('.main-app-shell')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);
    boot.visible = true;
    const { default: App } = await import('./App');
    await act(async () => root.render(<App />));
    await settle();
    expect(container.querySelector('.main-app-shell')).not.toBeNull();
  });

  it('returns to the view it was released from', async () => {
    const { rememberMainView, resumedMainView } = await import('./lib/dictationOwner');
    rememberMainView({ destination: 'insights', settingsOpen: true });
    // A launch always starts on Home.
    expect(resumedMainView()).toEqual({ destination: 'home', settingsOpen: false });
    vi.resetModules();
    native.tauri = true;
    Object.assign(boot, { resumed: true, visible: true });
    const next = await import('./lib/dictationOwner');
    await next.startMainPage();
    native.tauri = false;
    expect(next.resumedMainView()).toEqual({ destination: 'insights', settingsOpen: true });
  });
});
