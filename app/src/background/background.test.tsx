import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_STOP_SILENCE_OPTIONS, DEFAULT_SETTINGS, STORAGE_KEY } from '../lib/settings';

// Real hooks, history and statistics; only native IPC is replaced.
const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, isTauri: () => true }));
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

const SILENCE_MS = AUTO_STOP_SILENCE_OPTIONS.find((option) => option.value > 0)!.value;
const disk: Record<string, string | null> = {};
let claim: () => unknown;

function store(name: string) {
  return {
    [`load_${name}_blob`]: () => disk[name],
    [`save_${name}_blob`]: (args: { blob: string }) => { disk[name] = args.blob; },
  };
}

const commands: Record<string, (args: never) => unknown> = {
  ...store('settings'), ...store('history'), ...store('history_trash'), ...store('stats'),
  claim_dictation_owner: () => claim(),
  check_accessibility_permission: () => true,
  get_lid_state: () => 'open',
  get_status: () => ({ state: 'idle' }),
  start_native_recording: () => ({ type: 'recording_starting', state: 'starting', recordingId: 7 }),
  stop_native_recording: () => ({ type: 'ok', state: 'processing' }),
};

function calls(command: string) {
  return native.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
}
async function settle() {
  await act(async () => { for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function emit(name: string, payload: unknown = null) {
  await act(async () => { native.listeners.get(name)?.forEach((callback) => callback({ payload })); });
  await settle();
}
function completion(recordingId: number, text = 'hello there world') {
  return { recordingId, text, rawText: text, duration: 2, interrupted: null,
    recording: { recordingId, modelId: 'tiny.en', profileId: null, stages: [] } };
}
const history = () => JSON.parse(disk.history ?? '[]') as Array<{ text: string; historyOrder: number }>;
const stats = () => JSON.parse(disk.stats ?? '{}') as { totalRecordings?: number };

async function boot(settings: Record<string, unknown> = {}) {
  disk.settings = JSON.stringify({ ...DEFAULT_SETTINGS, recordingMode: 'both', soundCuesEnabled: false, ...settings });
  localStorage.setItem(STORAGE_KEY, disk.settings);
  const { startBackgroundHost } = await import('./host');
  startBackgroundHost();
  await settle();
}
async function takeOver() {
  await emit('dictation-owner-start');
  await vi.waitFor(async () => { await settle(); expect(calls('dictation_owner_listening')).toHaveLength(1); });
}

beforeEach(() => {
  vi.resetModules();
  native.listeners.clear();
  native.invoke.mockReset().mockImplementation(async (name: string, args: never) => commands[name]?.(args));
  Object.assign(disk, { settings: null, history: null, history_trash: null, stats: null });
  claim = () => ({ status: 'idle', holding: false });
  localStorage.clear();
});
afterEach(async () => {
  await emit('dictation-owner-yield', { page: 'overlay', handoff: 99 });
});

describe('background dictation', () => {
  it('does nothing until the main window offers its work', async () => {
    await boot();
    expect(calls('claim_dictation_owner')).toHaveLength(0);
    await emit('hold-down-start', { gestureToken: 'g' });
    expect(calls('start_native_recording')).toHaveLength(0);
  });

  it('takes its role back after the page reloads', async () => {
    commands.overlay_owns_dictation = () => true;
    try {
      await boot();
      await vi.waitFor(async () => { await settle(); expect(calls('dictation_owner_listening')).toHaveLength(1); });
      expect(calls('claim_dictation_owner')).toHaveLength(1);
    } finally {
      delete commands.overlay_owns_dictation;
    }
  });

  it('stays out when the main window keeps ownership', async () => {
    claim = () => { throw new Error('The main window is in use'); };
    await boot();
    await emit('dictation-owner-start');
    expect(calls('start_keyboard_listener')).toHaveLength(0);
    // The next offer is taken.
    claim = () => ({ status: 'idle', holding: false });
    await takeOver();
  });

  it('records with the saved microphone, and saves history and statistics', async () => {
    disk.history = JSON.stringify([{ id: '1', text: 'older', timestamp: 1, duration: 1, historyOrder: 41 }]);
    await boot({ microphone: 'mic-1' });
    await takeOver();
    expect(calls('start_keyboard_listener')).toEqual([{ hotkey: DEFAULT_SETTINGS.doubleTapKey, mode: 'both' }]);

    await emit('hold-down-start', { gestureToken: 'g' });
    expect(calls('start_native_recording')).toHaveLength(1);
    expect(JSON.stringify(calls('start_native_recording')[0])).toContain('mic-1');
    await emit('recording-status-changed', 'recording');
    await emit('hold-down-stop');
    expect(calls('stop_native_recording')).toHaveLength(1);
    await emit('transcription-complete', completion(7));
    // A held copy of a completion the page already heard changes nothing.
    await emit('transcription-complete', completion(7));

    expect(history().map((entry) => [entry.text, entry.historyOrder])).toEqual([['older', 41], ['hello there world', 42]]);
    expect(stats().totalRecordings).toBe(1);
  });

  it('ends a hands-free recording it took over once the speaker is silent', async () => {
    claim = () => ({ status: 'recording', holding: false });
    commands.get_status = () => ({ state: 'recording' });
    const now = vi.spyOn(Date, 'now');
    let ms = 1_000_000;
    now.mockImplementation(() => ms);
    try {
      await boot({ autoStopSilenceMs: SILENCE_MS });
      await takeOver();
      const level = async (value: number, samples: number) => {
        for (let i = 0; i < samples; i++) { ms += 100; await act(async () => { native.listeners.get('audio-level')?.forEach((cb) => cb({ payload: value })); }); }
        await settle();
      };
      await level(0.3, 6);
      expect(calls('stop_native_recording')).toHaveLength(0);
      await level(0.001, SILENCE_MS / 100 + 2);
      expect(calls('stop_native_recording')).toHaveLength(1);
    } finally {
      now.mockRestore();
      commands.get_status = () => ({ state: 'idle' });
    }
  });

  it('never ends a held recording it took over because of silence', async () => {
    claim = () => ({ status: 'recording', holding: true });
    commands.get_status = () => ({ state: 'recording' });
    const now = vi.spyOn(Date, 'now');
    let ms = 1_000_000;
    now.mockImplementation(() => ms);
    try {
      await boot({ autoStopSilenceMs: SILENCE_MS });
      await takeOver();
      for (const [value, samples] of [[0.3, 6], [0.001, SILENCE_MS / 100 * 3]]) {
        for (let i = 0; i < samples; i++) { ms += 100; await act(async () => { native.listeners.get('audio-level')?.forEach((cb) => cb({ payload: value })); }); }
      }
      await settle();
      expect(calls('stop_native_recording')).toHaveLength(0);
      await emit('hold-down-stop');
      expect(calls('stop_native_recording')).toHaveLength(1);
    } finally {
      now.mockRestore();
      commands.get_status = () => ({ state: 'idle' });
    }
  });

  it('answers a yield only after its last write reached the disk, then stops', async () => {
    let finishWrite!: () => void;
    await boot();
    await takeOver();
    const save = commands.save_history_blob;
    commands.save_history_blob = (args: never) => new Promise<void>((resolve) => {
      finishWrite = () => { save(args); resolve(); };
    });
    try {
      await emit('transcription-complete', completion(8));
      await emit('dictation-owner-yield', { page: 'main', handoff: 3 });
      await emit('dictation-owner-yield', { page: 'overlay', handoff: 4 });
      expect(calls('dictation_owner_yielded')).toHaveLength(0);
      finishWrite();
      await settle();
      expect(calls('dictation_owner_yielded')).toEqual([{ handoff: 4, completed: [8] }]);
      expect(history()).toHaveLength(1);
      const starts = calls('start_native_recording').length;
      await emit('hold-down-start', { gestureToken: 'late' });
      expect(calls('start_native_recording')).toHaveLength(starts);
    } finally {
      commands.save_history_blob = save;
    }
  });

  it('gives way when the window reopens while it is still loading', async () => {
    let finishLoad!: () => void;
    commands.load_history_blob = () => new Promise((resolve) => { finishLoad = () => resolve(null); });
    try {
      await boot();
      await emit('dictation-owner-start');
      await vi.waitFor(async () => { await settle(); expect(calls('load_history_blob')).toHaveLength(1); });
      await emit('dictation-owner-yield', { page: 'overlay', handoff: 5 });
      expect(calls('dictation_owner_yielded')).toEqual([{ handoff: 5, completed: [] }]);
      finishLoad();
      await settle();
      expect(calls('start_keyboard_listener')).toHaveLength(0);
    } finally {
      commands.load_history_blob = () => disk.history;
    }
  });

  it('keeps the last known settings when a settings read fails', async () => {
    await boot({ retainHistory: false });
    await takeOver();
    const load = commands.load_settings_blob;
    commands.load_settings_blob = () => { throw new Error('disk'); };
    try {
      await emit('overlay-settings-persisted');
      await emit('transcription-complete', completion(9));
      expect(disk.history).toBeNull();
      expect(stats().totalRecordings).toBe(1);
    } finally {
      commands.load_settings_blob = load;
    }
  });

  it('forwards what only the main window can do, and saves a menu bar toggle', async () => {
    await boot();
    await takeOver();
    await emit('open-settings', { page: 'ai' });
    await emit('accept-meeting-suggestion', { token: 't' });
    await emit('check-for-updates-requested');
    expect(calls('forward_to_main')).toEqual([
      { event: 'open-settings', payload: { page: 'ai' } },
      { event: 'accept-meeting-suggestion', payload: { token: 't' } },
      { event: 'check-for-updates-requested', payload: null },
    ]);
    await emit('app-disabled-changed', true);
    await emit('app-disabled-changed', false);
    expect(calls('patch_overlay_setting')).toEqual([{ field: 'disabled', value: true }]);
  });

  it('counts Paste Last while the window is closed', async () => {
    await boot();
    await takeOver();
    const before = disk.stats;
    await emit('delivery-retry-feedback', { kind: 'auto_pasted' });
    expect(disk.stats).not.toBe(before);
  });
});
