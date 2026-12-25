import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => false),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mocks.invoke(...args),
  isTauri: () => mocks.isTauri(),
}));

import {
  hydrateSettingsFromDisk,
  ONBOARDING_KEY,
  persistOnboardingComplete,
  parseSettingsBlob,
  loadSettings,
  saveSettings,
  AUTO_STOP_SILENCE_OPTIONS,
  AVAILABLE_MODEL_OPTIONS,
  DEFAULT_SETTINGS,
  dictationKeyLabel,
  effectivePasteLastShortcut,
  effectiveTriggerKey,
  pasteLastShortcutConflict,
  pasteLastShortcutLabel,
  isFunctionDictationKey,
  IDLE_TIMEOUT_NEVER_ON_POWER_ADAPTER,
  IDLE_TIMEOUT_OPTIONS,
  LEGACY_OVERLAY_OFFSET_KEY,
  microphoneDeviceNameArg,
  MODEL_OPTIONS,
  ownSettingsMigrations,
  STORAGE_KEY,
  recordingShortcutHint,
  WRITING_STYLE_OPTIONS,
  WRITING_STYLE_VALUES,
} from './settings';

beforeEach(() => {
  localStorage.clear();
  ownSettingsMigrations();
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue(undefined);
  // Default to "not running under Tauri" so the existing localStorage-only
  // expectations below are unaffected by the durable store.
  mocks.isTauri.mockReturnValue(false);
});

describe('WRITING_STYLE_VALUES', () => {
  it('matches the concrete writing-style values, excluding the inherit sentinel', () => {
    expect(WRITING_STYLE_VALUES).toEqual([
      'conversational',
      'polished',
      'code_technical',
      'verbatim',
      'notes',
    ]);
  });

  it('stays in sync with every non-inherit option in WRITING_STYLE_OPTIONS', () => {
    const expected = WRITING_STYLE_OPTIONS
      .map(option => option.value)
      .filter(value => value !== 'inherit');
    expect(WRITING_STYLE_VALUES).toEqual(expected);
  });
});

it('logs malformed settings without quoting private cached input', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.setItem(STORAGE_KEY, 'synthetic-private-vocabulary-16d935');
  try {
    expect(loadSettings()).toBe(DEFAULT_SETTINGS);
    expect(log.mock.calls).toEqual([['Failed to load settings']]);
  } finally {
    log.mockRestore();
  }
});

describe('dictation keys', () => {
  it('labels every modifier by side and keeps the earlier picker ids', () => {
    expect(['shift_l', 'shift_r', 'alt_l', 'alt_r', 'ctrl_l', 'ctrl_r', 'cmd_l', 'cmd_r', 'fn'].map(dictationKeyLabel)).toEqual([
      '⇧ Left Shift', '⇧ Right Shift', '⌥ Left Option', '⌥ Right Option',
      '⌃ Left Control', '⌃ Right Control', '⌘ Left Command', '⌘ Right Command', '🌐 Fn / Globe',
    ]);
    for (let index = 1; index <= 24; index++) expect(dictationKeyLabel(`f${index}`)).toBe(`F${index}`);
  });

  it('treats Fn / Globe as a modifier-style trigger, not an F-key', () => {
    expect(isFunctionDictationKey('fn')).toBe(false);
    expect(isFunctionDictationKey('f1')).toBe(true);
    saveSettings({ ...DEFAULT_SETTINGS, doubleTapKey: 'fn' });
    expect(loadSettings().doubleTapKey).toBe('fn');
    expect(dictationKeyLabel('fn')).toBe('🌐 Fn / Globe');
  });

  it('reloads function keys with the same labels and recording hints', () => {
    saveSettings({ ...DEFAULT_SETTINGS, doubleTapKey: 'f20', recordingMode: 'both' });
    const reloaded = loadSettings();

    expect(reloaded.doubleTapKey).toBe('f20');
    expect(dictationKeyLabel(reloaded.doubleTapKey)).toBe('F20');
    expect(recordingShortcutHint(reloaded.recordingMode, reloaded.doubleTapKey))
      .toBe('Hold or double-tap F20');
  });

  it('preserves legacy modifier values and rejects unsupported persisted keys', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      settingsVersion: 0,
      doubleTapKey: 'alt_l',
    }));
    expect(dictationKeyLabel(loadSettings().doubleTapKey)).toBe('⌥ Left Option');

    for (const good of ['shift_r', 'cmd_r', 'f21', 'f24', 'up', 'code_115']) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, doubleTapKey: good }));
      expect(loadSettings().doubleTapKey).toBe(good);
    }
    for (const bad of ['F1', 'f0', 'f25', 'space', 'a', 'code_10', 'code_179', 'escape', 'mouse_4', null, 8]) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        ...DEFAULT_SETTINGS,
        doubleTapKey: bad,
      }));
      expect(loadSettings().doubleTapKey).toBe(DEFAULT_SETTINGS.doubleTapKey);
    }
  });
});

describe('loadSettings', () => {

  it('keeps the five-minute idle default and persists the power-adapter idle choice', () => {
    expect(DEFAULT_SETTINGS.idleTimeoutMinutes).toBe(5);
    expect(IDLE_TIMEOUT_OPTIONS.map(option => option.value)).toEqual([5, 15, IDLE_TIMEOUT_NEVER_ON_POWER_ADAPTER, 0]);
    saveSettings({ ...DEFAULT_SETTINGS, idleTimeoutMinutes: IDLE_TIMEOUT_NEVER_ON_POWER_ADAPTER });
    expect(loadSettings().idleTimeoutMinutes).toBe(-1);
  });

  it('returns defaults when localStorage is empty', () => {
    const settings = loadSettings();
    expect(settings).toEqual(DEFAULT_SETTINGS);
    expect(settings.meetingSuggestionsEnabled).toBe(false);
  });

  it('keeps the History comparison off by default and persists the opt-in', () => {
    expect(DEFAULT_SETTINGS.historyShowRecognition).toBe(false);
    saveSettings({ ...DEFAULT_SETTINGS, historyShowRecognition: true });
    expect(loadSettings().historyShowRecognition).toBe(true);

    const { historyShowRecognition: _omitted, ...older } = DEFAULT_SETTINGS;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(older));
    expect(loadSettings().historyShowRecognition).toBe(false);

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, historyShowRecognition: 'yes' }));
    expect(loadSettings().historyShowRecognition).toBe(false);
  });

  it('keeps the History app-profile view off by default and persists the opt-in', () => {
    expect(DEFAULT_SETTINGS.historyShowProfile).toBe(false);
    saveSettings({ ...DEFAULT_SETTINGS, historyShowProfile: true });
    expect(loadSettings().historyShowProfile).toBe(true);

    const { historyShowProfile: _omitted, ...older } = DEFAULT_SETTINGS;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(older));
    expect(loadSettings().historyShowProfile).toBe(false);

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, historyShowProfile: 1 }));
    expect(loadSettings().historyShowProfile).toBe(false);
  });

  it('keeps palette transcript search off by default and persists the opt-in', () => {
    expect(DEFAULT_SETTINGS.paletteTranscriptSearch).toBe(false);
    saveSettings({ ...DEFAULT_SETTINGS, paletteTranscriptSearch: true });
    expect(loadSettings().paletteTranscriptSearch).toBe(true);

    const { paletteTranscriptSearch: _omitted, ...older } = DEFAULT_SETTINGS;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(older));
    expect(loadSettings().paletteTranscriptSearch).toBe(false);

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, paletteTranscriptSearch: 'yes' }));
    expect(loadSettings().paletteTranscriptSearch).toBe(false);
  });

  it('persists the explicit meeting-suggestion opt-in and rejects malformed consent', () => {
    saveSettings({ ...DEFAULT_SETTINGS, meetingSuggestionsEnabled: true });
    expect(loadSettings().meetingSuggestionsEnabled).toBe(true);

    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      meetingSuggestionsEnabled: 'yes',
    }));
    expect(loadSettings().meetingSuggestionsEnabled).toBe(false);
  });

  it('keeps Smart Auto opt-in and retains only bounded approved stable IDs', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      smartAutoMicrophoneEnabled: true,
      smartAutoApprovedDeviceIds: ['anker', 'anker', '', 'bad\u0000id', 'studio'],
      smartAutoPreferredDeviceIds: ['studio', 'missing', 'anker'],
      smartAutoAllowContinuity: true,
    }));

    expect(loadSettings()).toMatchObject({
      smartAutoMicrophoneEnabled: true,
      smartAutoApprovedDeviceIds: ['anker', 'studio'],
      smartAutoPreferredDeviceIds: ['studio', 'anker'],
      smartAutoAllowContinuity: true,
    });
  });

  it('does not grant background-probe consent to existing Smart Auto users', () => {
    const existing = {
      ...DEFAULT_SETTINGS,
      smartAutoMicrophoneEnabled: true,
      smartAutoApprovedDeviceIds: ['usb'],
    } as Record<string, unknown>;
    delete existing.smartAutoProbeEnabled;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(existing));
    expect(loadSettings().smartAutoProbeEnabled).toBe(false);

    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...existing,
      smartAutoProbeEnabled: 'yes',
    }));
    expect(loadSettings().smartAutoProbeEnabled).toBe(false);
  });

  it('keeps explicit background-probe consent', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      smartAutoMicrophoneEnabled: true,
      smartAutoProbeEnabled: true,
    }));
    expect(loadSettings().smartAutoProbeEnabled).toBe(true);
  });

  it('marks an old System Default selection migration-complete without inventory proof', () => {
    const old = { ...DEFAULT_SETTINGS, settingsVersion: 2 } as Record<string, unknown>;
    delete old.microphoneIdMigrationComplete;
    localStorage.setItem('dictation-settings', JSON.stringify(old));
    expect(loadSettings().microphoneIdMigrationComplete).toBe(true);
  });

  it('normalizes System Default migration proof to complete even when stored false', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      microphone: 'system_default',
      microphoneIdMigrationComplete: false,
      settingsVersion: 3,
    }));
    expect(loadSettings().microphoneIdMigrationComplete).toBe(true);
  });

  it('leaves an old opaque microphone value pending live inventory proof', () => {
    const old = {
      ...DEFAULT_SETTINGS,
      settingsVersion: 3,
      microphone: 'UID or legacy display name',
    } as Record<string, unknown>;
    delete old.microphoneIdMigrationComplete;
    localStorage.setItem('dictation-settings', JSON.stringify(old));
    expect(loadSettings().microphoneIdMigrationComplete).toBe(false);
  });

  it('returns defaults when localStorage has invalid JSON', () => {
    localStorage.setItem('dictation-settings', 'not json{{{');
    const settings = loadSettings();
    expect(settings).toEqual(DEFAULT_SETTINGS);
  });

  it('preserves valid stored settings', () => {
    const stored = { ...DEFAULT_SETTINGS, language: 'es', autoPaste: true };
    localStorage.setItem('dictation-settings', JSON.stringify(stored));
    const settings = loadSettings();
    expect(settings.language).toBe('es');
    expect(settings.autoPaste).toBe(true);
  });

  it('migrates Smart destination as an explicit opt-in and rejects corrupt values', () => {
    const legacy = { ...DEFAULT_SETTINGS, settingsVersion: 5 } as Record<string, unknown>;
    delete legacy.smartDestinationEnabled;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(legacy));

    expect(loadSettings().smartDestinationEnabled).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({
      smartDestinationEnabled: false,
      settingsVersion: 7,
    });

    for (const corrupt of [null, 'true', 1, {}]) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        ...DEFAULT_SETTINGS,
        settingsVersion: 7,
        smartDestinationEnabled: corrupt,
      }));
      expect(loadSettings().smartDestinationEnabled).toBe(false);
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      settingsVersion: 7,
      smartDestinationEnabled: true,
    }));
    expect(loadSettings().smartDestinationEnabled).toBe(true);
  });

  it('allows zero-delay paste and bounds malformed persisted delays', () => {
    for (const [stored, expected] of [
      [0, 0],
      [23.9, 23],
      [900, 500],
      [-10, 0],
      ['slow', DEFAULT_SETTINGS.autoPasteDelayMs],
    ] as const) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS,
        autoPasteDelayMs: stored,
      }));
      expect(loadSettings().autoPasteDelayMs).toBe(expected);
    }
  });

  it('migrates the legacy enabled Paste Last shortcut to Command-Shift-V', () => {
    const persisted: Record<string, unknown> = {
      ...DEFAULT_SETTINGS,
      settingsVersion: 3,
      pasteLastShortcutEnabled: true,
    };
    delete persisted.pasteLastShortcut;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
    expect(loadSettings().pasteLastShortcut).toBe('shift+cmd+v');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).not.toHaveProperty(
      'pasteLastShortcutEnabled',
    );
  });

  it('migrates legacy disabled and malformed Paste Last settings to Disabled', () => {
    for (const pasteLastShortcutEnabled of [false, 'yes', undefined]) {
      const persisted: Record<string, unknown> = {
        ...DEFAULT_SETTINGS,
        settingsVersion: 3,
        pasteLastShortcutEnabled,
      };
      delete persisted.pasteLastShortcut;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
      expect(loadSettings().pasteLastShortcut).toBeNull();
    }
  });

  it('restores valid Paste Last chords and fails closed for unknown values', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      settingsVersion: 4,
      pasteLastShortcut: 'command_option_v',
    }));
    expect(loadSettings().pasteLastShortcut).toBe('alt+cmd+v');
    for (const [stored, loaded] of [
      ['command_control_v', 'ctrl+cmd+v'],
      ['ctrl+alt+f5', 'ctrl+alt+f5'],
      ['shift+cmd+code_115', 'shift+cmd+code_115'],
      ['command_shift_p', null],
      ['cmd+v', null],
      ['shift+v', null],
      ['cmd+shift+v', null],
      ['cmd+shift_l', null],
      [42, null],
    ] as const) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        ...DEFAULT_SETTINGS,
        settingsVersion: 4,
        pasteLastShortcut: stored,
        pasteLastShortcutLidClosed: stored,
      }));
      expect(loadSettings().pasteLastShortcut).toBe(loaded);
      expect(loadSettings().pasteLastShortcutLidClosed).toBe(loaded);
    }
  });

  it('labels recorded Paste Last shortcuts in macOS modifier order', () => {
    expect(pasteLastShortcutLabel('shift+cmd+v')).toBe('⇧⌘V');
    expect(pasteLastShortcutLabel('ctrl+alt+shift+cmd+f5')).toBe('⌃⌥⇧⌘F5');
    expect(pasteLastShortcutLabel('cmd+code_115')).toBe('⌘↖');
    expect(pasteLastShortcutLabel(null)).toBeUndefined();
    expect(pasteLastShortcutConflict('cmd+v')).toMatch(/already uses/);
    expect(pasteLastShortcutConflict('shift+v')).toMatch(/Include ⌘, ⌥ or ⌃/);
    expect(pasteLastShortcutConflict('alt+cmd+v')).toBeNull();
  });

  it('keeps lid-closed keys off until chosen, and validates them like the main key', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, lidClosedKeyEnabled: 'yes', lidClosedKey: 'a' }));
    const loaded = loadSettings();
    expect(loaded.lidClosedKeyEnabled).toBe(false);
    expect(loaded.lidClosedKey).toBe(DEFAULT_SETTINGS.lidClosedKey);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, lidClosedKeyEnabled: true, lidClosedKey: 'shift_r' }));
    expect(loadSettings()).toMatchObject({ lidClosedKeyEnabled: true, lidClosedKey: 'shift_r' });
  });

  it('chooses keys from the lid only when lid-closed keys are on', () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      doubleTapKey: 'fn',
      lidClosedKey: 'shift_l',
      pasteLastShortcut: 'shift+cmd+v',
      pasteLastShortcutLidClosed: null,
    };
    expect(effectiveTriggerKey(settings, 'closed')).toBe('fn');
    const on = { ...settings, lidClosedKeyEnabled: true };
    expect(effectiveTriggerKey(on, 'open')).toBe('fn');
    expect(effectiveTriggerKey(on, 'unknown')).toBe('fn');
    expect(effectiveTriggerKey(on, 'closed')).toBe('shift_l');
    expect(effectivePasteLastShortcut(on, 'closed')).toEqual({ slot: 'open', shortcut: 'shift+cmd+v' });
    expect(effectivePasteLastShortcut({ ...on, pasteLastShortcutLidClosed: 'ctrl+alt+v' }, 'closed'))
      .toEqual({ slot: 'closed', shortcut: 'ctrl+alt+v' });
    expect(effectivePasteLastShortcut({ ...on, pasteLastShortcutLidClosed: 'ctrl+alt+v' }, 'open'))
      .toEqual({ slot: 'open', shortcut: 'shift+cmd+v' });
  });

  it('defaults and bounds persisted sound cue settings', () => {
    for (const [stored, expected] of [
      [undefined, DEFAULT_SETTINGS.soundCueVolume],
      ['loud', DEFAULT_SETTINGS.soundCueVolume],
      [42.6, 43],
      [-5, 0],
      [500, 100],
    ] as const) {
      const persisted: Record<string, unknown> = {
        ...DEFAULT_SETTINGS,
        soundCueVolume: stored,
        soundCuesEnabled: 'yes',
        meetingSoundCuesEnabled: 1,
      };
      if (stored === undefined) delete persisted.soundCueVolume;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
      const loaded = loadSettings();
      expect(loaded.soundCueVolume).toBe(expected);
      expect(loaded.soundCuesEnabled).toBe(DEFAULT_SETTINGS.soundCuesEnabled);
      expect(loaded.meetingSoundCuesEnabled).toBe(DEFAULT_SETTINGS.meetingSoundCuesEnabled);
    }
  });

  it('keeps remote speaker labeling opt-in and rejects malformed persisted values', () => {
    expect(DEFAULT_SETTINGS.meetingDiarization).toBe(false);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      meetingDiarization: true,
    }));
    expect(loadSettings().meetingDiarization).toBe(true);

    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      meetingDiarization: 'yes',
    }));
    expect(loadSettings().meetingDiarization).toBe(false);
  });

  it('migrates the exact legacy 50 ms paste delay to zero once', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      autoPasteDelayMs: 50,
    }));

    expect(loadSettings().autoPasteDelayMs).toBe(0);
    expect(JSON.parse(localStorage.getItem('dictation-settings') ?? '{}')).toMatchObject({
      autoPasteDelayMs: 0,
      settingsVersion: 7,
    });

    saveSettings({ ...loadSettings(), autoPasteDelayMs: 50 });
    expect(loadSettings().autoPasteDelayMs).toBe(50);
  });

  it('preserves a deliberate 50 ms paste delay after the migration version', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      autoPasteDelayMs: 50,
      settingsVersion: 4,
    }));

    expect(loadSettings().autoPasteDelayMs).toBe(50);
  });

  it('versions legacy settings even when their paste delay does not change', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      autoPasteDelayMs: 23,
    }));

    expect(loadSettings().autoPasteDelayMs).toBe(23);
    expect(JSON.parse(localStorage.getItem('dictation-settings') ?? '{}')).toMatchObject({
      autoPasteDelayMs: 23,
      settingsVersion: 7,
    });
  });

  it('resets offsets from the broken calibration flow once and removes its standalone key', () => {
    localStorage.setItem(LEGACY_OVERLAY_OFFSET_KEY, '48');
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS,
      overlayVerticalOffset: 12,
      settingsVersion: 1,
    }));

    expect(loadSettings().overlayVerticalOffset).toBe(0);
    expect(localStorage.getItem(LEGACY_OVERLAY_OFFSET_KEY)).toBeNull();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({
      overlayVerticalOffset: 0,
      settingsVersion: 7,
    });
  });

  it('preserves and bounds confirmed overlay offsets after migration', () => {
    for (const [stored, expected] of [
      [7, 7],
      [99, 12],
      [-99, -12],
      [4.9, 4],
      ['down', 0],
    ] as const) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        ...DEFAULT_SETTINGS,
        overlayVerticalOffset: stored,
        settingsVersion: 2,
      }));
      expect(loadSettings().overlayVerticalOffset).toBe(expected);
    }
  });

  it('removes a legacy overlay offset even when no settings document exists', () => {
    localStorage.setItem(LEGACY_OVERLAY_OFFSET_KEY, '48');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    expect(localStorage.getItem(LEGACY_OVERLAY_OFFSET_KEY)).toBeNull();
  });

  it('migrates and validates per-app smart and CLI formatting overrides', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      appProfiles: [
        {
          bundleId: 'com.apple.Terminal',
          label: 'Terminal',
          autoPasteOverride: null,
          cleanupOverride: false,
          smartFormattingOverride: true,
          cliFormattingOverride: true,
          writingStyle: 'polished',
        },
        {
          bundleId: 'com.apple.mail',
          label: 'Mail',
          autoPasteOverride: null,
          cleanupOverride: null,
          smartFormattingOverride: 'yes',
          cliFormattingOverride: 'yes',
          writingStyle: 'automatic',
        },
        {
          bundleId: 'com.apple.TextEdit',
          label: 'Legacy profile',
          autoPasteOverride: false,
          cleanupOverride: null,
        },
      ],
    }));

    const [terminal, mail, legacy] = loadSettings().appProfiles;
    expect(terminal.smartFormattingOverride).toBe(true);
    expect(terminal.cliFormattingOverride).toBe(true);
    expect(terminal.writingStyle).toBe('polished');
    expect(mail.smartFormattingOverride).toBeNull();
    expect(mail.cliFormattingOverride).toBeNull();
    expect(mail.writingStyle).toBeNull();
    expect(legacy.smartFormattingOverride).toBeNull();
    expect(legacy.cliFormattingOverride).toBeNull();
    expect(legacy.writingStyle).toBeNull();
    expect('modeId' in legacy).toBe(false);
  });

  it('does not expose Mode settings on the loaded document', () => {
    const settings = loadSettings() as unknown as Record<string, unknown>;
    for (const key of ['modes', 'activeModeId', 'siteModeLookupEnabled', 'browserSiteRules']) {
      expect(settings).not.toHaveProperty(key);
    }
  });

  it('migrates IDE context as explicit opt-in with bounded persisted roots only', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      appProfiles: [
        {
          bundleId: 'com.example.Editor',
          label: 'Editor',
          ideContextEnabled: true,
          ideProjectRoots: [
            ' /project/one ',
            '/project/one',
            `/${'x'.repeat(4096)}`,
            '/project/two',
            '/project/three',
            '/project/four',
            '/project/five',
            42,
          ],
          persistedSymbols: ['must-not-survive'],
          scanResults: { filename: 'must-not-survive.rs' },
        },
        {
          bundleId: 'com.example.Legacy',
          label: 'Legacy',
        },
        {
          bundleId: 'com.example.Malformed',
          label: 'Malformed',
          ideContextEnabled: 'yes',
          ideProjectRoots: '/project/not-an-array',
        },
      ],
    }));

    const [editor, legacy, malformed] = loadSettings().appProfiles;
    expect(editor.ideContextEnabled).toBe(true);
    expect(editor.ideProjectRoots).toEqual([
      '/project/one',
      '/project/two',
      '/project/three',
      '/project/four',
    ]);
    expect(editor).not.toHaveProperty('persistedSymbols');
    expect(editor).not.toHaveProperty('scanResults');
    expect(legacy.ideContextEnabled).toBe(false);
    expect(legacy.ideProjectRoots).toEqual([]);
    expect(malformed.ideContextEnabled).toBe(false);
    expect(malformed.ideProjectRoots).toEqual([]);
  });

  it('keeps smart formatting opt-in across settings migrations', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      smartFormattingEnabled: true,
    }));
    expect(loadSettings().smartFormattingEnabled).toBe(true);

    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      smartFormattingEnabled: 'yes',
    }));
    expect(loadSettings().smartFormattingEnabled).toBe(false);

    const legacy = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    delete legacy.smartFormattingEnabled;
    localStorage.setItem('dictation-settings', JSON.stringify(legacy));
    expect(loadSettings().smartFormattingEnabled).toBe(false);
  });

  it('keeps the spoken formatting switch and drops retired custom Voice Command pairs', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      voiceCommandsEnabled: true,
      voiceCommands: [{ phrase: 'insert standup', replacement: 'Yesterday:\n- done' }],
    }));
    const settings = loadSettings();
    expect(settings.voiceCommandsEnabled).toBe(true);
    expect(settings).not.toHaveProperty('voiceCommands');
  });

  it('fills missing fields from defaults', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      model: 'base.en',
      doubleTapKey: 'shift_l',
      language: 'en',
      recordingMode: 'double_tap',
    }));
    const settings = loadSettings();
    expect(settings.autoPaste).toBe(DEFAULT_SETTINGS.autoPaste);
    expect(settings.recordingMode).toBe('double_tap');
    expect(settings.hotkeyMissFeedback).toBe(false);
  });

  it('keeps the daily word goal off by default and sanitizes stored goals', () => {
    expect(DEFAULT_SETTINGS.dailyWordGoal).toBe(0);
    for (const [stored, expected] of [[500, 500], [749.6, 750], [-5, 0], ['500', 0], [null, 0], [1e9, 100_000]] as const) {
      localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, dailyWordGoal: stored }));
      expect(loadSettings().dailyWordGoal).toBe(expected);
    }
    const { dailyWordGoal: _omitted, ...legacy } = DEFAULT_SETTINGS;
    localStorage.setItem('dictation-settings', JSON.stringify(legacy));
    expect(loadSettings().dailyWordGoal).toBe(0);
  });

  it('keeps personal bests off unless explicitly enabled', () => {
    expect(DEFAULT_SETTINGS.showPersonalBests).toBe(false);
    for (const [stored, expected] of [[true, true], [false, false], ['true', false], [1, false], [null, false]] as const) {
      localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, showPersonalBests: stored }));
      expect(loadSettings().showPersonalBests).toBe(expected);
    }
    const { showPersonalBests: _omitted, ...legacy } = DEFAULT_SETTINGS;
    localStorage.setItem('dictation-settings', JSON.stringify(legacy));
    expect(loadSettings().showPersonalBests).toBe(false);
  });

  it('keeps the time-of-day card off unless explicitly enabled', () => {
    expect(DEFAULT_SETTINGS.showDictationHours).toBe(false);
    for (const [stored, expected] of [[true, true], [false, false], ['true', false], [1, false], [null, false]] as const) {
      localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, showDictationHours: stored }));
      expect(loadSettings().showDictationHours).toBe(expected);
    }
    const { showDictationHours: _omitted, ...legacy } = DEFAULT_SETTINGS;
    localStorage.setItem('dictation-settings', JSON.stringify(legacy));
    expect(loadSettings().showDictationHours).toBe(false);
  });

  it('keeps the pace trend card off unless explicitly enabled', () => {
    expect(DEFAULT_SETTINGS.showPaceTrend).toBe(false);
    for (const [stored, expected] of [[true, true], [false, false], ['true', false], [1, false], [null, false]] as const) {
      localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, showPaceTrend: stored }));
      expect(loadSettings().showPaceTrend).toBe(expected);
    }
    const { showPaceTrend: _omitted, ...legacy } = DEFAULT_SETTINGS;
    localStorage.setItem('dictation-settings', JSON.stringify(legacy));
    expect(loadSettings().showPaceTrend).toBe(false);
  });

  it('validates the opt-in hotkey timing feedback setting', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      hotkeyMissFeedback: true,
    }));
    expect(loadSettings().hotkeyMissFeedback).toBe(true);

    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      hotkeyMissFeedback: 'yes',
    }));
    expect(loadSettings().hotkeyMissFeedback).toBe(false);
  });

  it('accepts only allow-listed stop-on-silence durations', () => {
    for (const value of AUTO_STOP_SILENCE_OPTIONS.map((option) => option.value)) {
      localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, autoStopSilenceMs: value }));
      expect(loadSettings().autoStopSilenceMs).toBe(value);
    }
  });

  it('coerces an unknown, tampered or absent stop-on-silence value back to Off', () => {
    for (const value of [900, -2500, 'soon', null, Number.NaN, 2500.5]) {
      localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, autoStopSilenceMs: value }));
      expect(loadSettings().autoStopSilenceMs).toBe(0);
    }
    localStorage.setItem('dictation-settings', JSON.stringify({
      model: 'base.en', doubleTapKey: 'shift_l', language: 'en', recordingMode: 'double_tap',
    }));
    expect(loadSettings().autoStopSilenceMs).toBe(0);
  });

  it('keeps Smart Auto-Stop off unless explicitly enabled', () => {
    expect(DEFAULT_SETTINGS.smartAutoStopEnabled).toBe(false);
    for (const value of ['true', 1, null, undefined]) {
      localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, smartAutoStopEnabled: value }));
      expect(loadSettings().smartAutoStopEnabled).toBe(false);
    }
    localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, smartAutoStopEnabled: true }));
    expect(loadSettings().smartAutoStopEnabled).toBe(true);
  });

  it('removes the retired live transcript preview setting', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      liveTranscriptPreview: true,
    }));
    expect(loadSettings()).not.toHaveProperty('liveTranscriptPreview');
  });

  it('migrates legacy "hotkey" recordingMode to "hold_down"', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      model: 'base.en',
      doubleTapKey: 'shift_l',
      language: 'en',
      recordingMode: 'hotkey',
      hotkey: 'ctrl+shift+space',
    }));
    const settings = loadSettings();
    expect(settings.recordingMode).toBe('hold_down');
    expect((settings as unknown as Record<string, unknown>).hotkey).toBeUndefined();
  });

  it('migrates missing recordingMode to default', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      model: 'tiny.en',
      doubleTapKey: 'alt_l',
      language: 'en',
    }));
    const settings = loadSettings();
    expect(settings.recordingMode).toBe(DEFAULT_SETTINGS.recordingMode);
  });

  it('migrates moonshine model to default', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      model: 'moonshine-tiny',
    }));
    const settings = loadSettings();
    expect(settings.model).toBe(DEFAULT_SETTINGS.model);
  });

  it('migrates moonshine-base model to default', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      model: 'moonshine-base',
    }));
    const settings = loadSettings();
    expect(settings.model).toBe(DEFAULT_SETTINGS.model);
  });

  it('resets unknown model to default', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      model: 'nonexistent-model',
    }));
    const settings = loadSettings();
    expect(settings.model).toBe(DEFAULT_SETTINGS.model);
  });

  it('uses Core ML for new installs and exposes the complete macOS catalog', () => {
    expect(DEFAULT_SETTINGS.model).toBe('parakeet-tdt-0.6b-v3-coreml');
    expect(AVAILABLE_MODEL_OPTIONS).toBe(MODEL_OPTIONS);
    expect(AVAILABLE_MODEL_OPTIONS.some((model) => model.backend === 'coreml')).toBe(true);
  });

  it('preserves an existing CPU Parakeet selection', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      model: 'parakeet-tdt-0.6b-v2-fp16',
    }));
    expect(loadSettings().model).toBe('parakeet-tdt-0.6b-v2-fp16');
  });

  it('preserves valid recordingMode values', () => {
    for (const mode of ['hold_down', 'double_tap'] as const) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS,
        recordingMode: mode,
      }));
      const settings = loadSettings();
      expect(settings.recordingMode).toBe(mode);
    }
  });

  it('defaults cleanupEnabled when absent from stored settings', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      model: 'base.en',
      doubleTapKey: 'shift_l',
      language: 'en',
      recordingMode: 'hold_down',
    }));
    const settings = loadSettings();
    expect(settings.cleanupEnabled).toBe(DEFAULT_SETTINGS.cleanupEnabled);
  });

  it('coerces non-boolean cleanupEnabled to default', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      cleanupEnabled: 'yes',
    }));
    const settings = loadSettings();
    expect(settings.cleanupEnabled).toBe(DEFAULT_SETTINGS.cleanupEnabled);
  });

  it('preserves an explicit cleanupEnabled value', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      cleanupEnabled: true,
    }));
    const settings = loadSettings();
    expect(settings.cleanupEnabled).toBe(true);
  });

  it('defaults language to auto when absent from stored settings', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      model: 'base.en',
      doubleTapKey: 'shift_l',
      recordingMode: 'hold_down',
    }));
    const settings = loadSettings();
    expect(settings.language).toBe(DEFAULT_SETTINGS.language);
    expect(settings.language).toBe('auto');
  });

  it('coerces an unknown language code to default', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      language: 'klingon',
    }));
    const settings = loadSettings();
    expect(settings.language).toBe(DEFAULT_SETTINGS.language);
  });

  it('coerces a non-string language to default', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      language: 42,
    }));
    const settings = loadSettings();
    expect(settings.language).toBe(DEFAULT_SETTINGS.language);
  });

  it('preserves a valid non-default language code', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      language: 'nl',
    }));
    const settings = loadSettings();
    expect(settings.language).toBe('nl');
  });

  it('defaults codeVocabEnabled and codeVocabFolder when absent', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      model: 'base.en',
      doubleTapKey: 'shift_l',
      language: 'en',
      recordingMode: 'hold_down',
    }));
    const settings = loadSettings();
    expect(settings.codeVocabEnabled).toBe(DEFAULT_SETTINGS.codeVocabEnabled);
    expect(settings.codeVocabFolder).toBe(DEFAULT_SETTINGS.codeVocabFolder);
  });

  it('coerces non-boolean codeVocabEnabled to default', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      codeVocabEnabled: 'yes',
    }));
    const settings = loadSettings();
    expect(settings.codeVocabEnabled).toBe(DEFAULT_SETTINGS.codeVocabEnabled);
  });

  it('coerces non-string codeVocabFolder to default', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      codeVocabFolder: 123,
    }));
    const settings = loadSettings();
    expect(settings.codeVocabFolder).toBe(DEFAULT_SETTINGS.codeVocabFolder);
  });

  it('preserves explicit codeVocab settings', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      codeVocabEnabled: true,
      codeVocabFolder: '/Users/me/project',
    }));
    const settings = loadSettings();
    expect(settings.codeVocabEnabled).toBe(true);
    expect(settings.codeVocabFolder).toBe('/Users/me/project');
  });

  it('opts pre-feature settings into correction (correctionEnabled defaults on)', () => {
    // An older blob predating the correction feature should migrate to ON.
    localStorage.setItem('dictation-settings', JSON.stringify({
      model: 'base.en',
      doubleTapKey: 'shift_l',
      language: 'en',
      recordingMode: 'hold_down',
    }));
    const settings = loadSettings();
    expect(settings.correctionEnabled).toBe(true);
    expect(settings.correctionFuzzy).toBe(true);
  });

  it('coerces non-boolean correction toggles to defaults', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      correctionEnabled: 'yes',
      correctionFuzzy: 1,
    }));
    const settings = loadSettings();
    expect(settings.correctionEnabled).toBe(DEFAULT_SETTINGS.correctionEnabled);
    expect(settings.correctionFuzzy).toBe(DEFAULT_SETTINGS.correctionFuzzy);
  });

  it('preserves explicit correction settings', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      correctionEnabled: false,
      correctionFuzzy: false,
    }));
    const settings = loadSettings();
    expect(settings.correctionEnabled).toBe(false);
    expect(settings.correctionFuzzy).toBe(false);
  });

  it('keeps on-device homophones off for old and malformed settings, preserving explicit opt-in', () => {
    for (const value of [undefined, 'true', 1, null, false, true]) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS, homophoneContextEnabled: value,
      }));
      expect(loadSettings().homophoneContextEnabled).toBe(value === true);
    }
  });

  it('keeps the experimental streaming pipeline off for old and malformed settings, preserving explicit opt-in', () => {
    expect(DEFAULT_SETTINGS.streamingPipelineEnabled).toBe(false);
    for (const value of [undefined, 'true', 1, null, false, true]) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS, streamingPipelineEnabled: value,
      }));
      expect(loadSettings().streamingPipelineEnabled).toBe(value === true);
    }
  });

  it('keeps faster meeting opening off for old and malformed settings, preserving explicit opt-in', () => {
    expect(DEFAULT_SETTINGS.meetingFastOpenEnabled).toBe(false);
    for (const value of [undefined, 'true', 1, null, false, true]) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS, meetingFastOpenEnabled: value,
      }));
      expect(loadSettings().meetingFastOpenEnabled).toBe(value === true);
    }
  });

  it('keeps unchanged meeting backups on for old and malformed settings, preserving explicit opt-in', () => {
    expect(DEFAULT_SETTINGS.skipUnchangedMeetingBackup).toBe(false);
    for (const value of [undefined, 'true', 1, null, false, true]) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS, skipUnchangedMeetingBackup: value,
      }));
      expect(loadSettings().skipUnchangedMeetingBackup).toBe(value === true);
    }
  });

  it.each(['incrementalVadEnabled', 'decodeDuringSpeechEnabled'] as const)(
    'keeps %s off for old and malformed settings, preserving explicit opt-in',
    (key) => {
      expect(DEFAULT_SETTINGS[key]).toBe(false);
      for (const value of [undefined, 'true', 1, null, false, true]) {
        localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, [key]: value }));
        expect(loadSettings()[key]).toBe(value === true);
      }
    },
  );

  it('keeps the resumable Core ML install off for old and malformed settings, preserving explicit opt-in', () => {
    expect(DEFAULT_SETTINGS.resumableCoremlInstall).toBe(false);
    for (const value of [undefined, 'true', 1, null, false, true]) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS, resumableCoremlInstall: value,
      }));
      expect(loadSettings().resumableCoremlInstall).toBe(value === true);
    }
  });

  it('keeps disk-backed import off for old and malformed settings, preserving explicit opt-in', () => {
    expect(DEFAULT_SETTINGS.diskBackedImport).toBe(false);
    for (const value of [undefined, 'true', 1, null, false, true]) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS, diskBackedImport: value,
      }));
      expect(loadSettings().diskBackedImport).toBe(value === true);
    }
  });

  it('keeps the windowed meeting transcript off for old and malformed settings, preserving explicit opt-in', () => {
    expect(DEFAULT_SETTINGS.meetingWindowedTranscript).toBe(false);
    for (const value of [undefined, 'true', 1, null, false, true]) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS, meetingWindowedTranscript: value,
      }));
      expect(loadSettings().meetingWindowedTranscript).toBe(value === true);
    }
  });

  it('keeps mute speakers while dictating off for old and malformed settings, preserving explicit opt-in', () => {
    expect(DEFAULT_SETTINGS.muteSpeakersWhileDictating).toBe(false);
    for (const value of [undefined, 'true', 1, null, false, true]) {
      localStorage.setItem('dictation-settings', JSON.stringify({
        ...DEFAULT_SETTINGS, muteSpeakersWhileDictating: value,
      }));
      expect(loadSettings().muteSpeakersWhileDictating).toBe(value === true);
    }
  });

  it('migrates legacy custom vocabulary into enabled global entries', () => {
    const legacy = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    delete legacy.vocabularyEntries;
    legacy.customVocabulary = 'Tauri, API Gateway\nMünchen';
    localStorage.setItem('dictation-settings', JSON.stringify(legacy));

    const settings = loadSettings();
    expect(settings.vocabularyEntries).toEqual([
      { id: 'legacy-0', written: 'Tauri', aliases: [], enabled: true, scope: { kind: 'global' } },
      { id: 'legacy-1', written: 'API Gateway', aliases: [], enabled: true, scope: { kind: 'global' } },
      { id: 'legacy-2', written: 'München', aliases: [], enabled: true, scope: { kind: 'global' } },
    ]);
    expect(settings.customVocabulary).toBe('Tauri, API Gateway, München');
  });

  it('reloads an explicit alias with its enabled state and scope after restart', () => {
    const entry = {
      id: 'term', written: 'Tauri', aliases: ['Tori', 'Tory'], enabled: true,
      scope: { kind: 'app' as const, bundleId: 'com.example.Editor' },
    };
    saveSettings({
      ...DEFAULT_SETTINGS,
      vocabularyEntries: [entry],
      customVocabulary: '',
    });

    const reloaded = loadSettings();
    expect(reloaded.vocabularyEntries).toEqual([entry]);
    expect(reloaded.customVocabulary).toBe('');
  });

  it('sanitizes structured vocabulary and derives the legacy prompt mirror', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      customVocabulary: 'stale value',
      vocabularyEntries: [
        {
          id: 'tauri',
          written: ' Tauri ',
          aliases: [' Tori ', 'tori', ' Tory '],
          enabled: true,
          scope: { kind: 'global' },
        },
        {
          id: 'disabled',
          written: 'Hidden',
          aliases: ['heard'],
          enabled: false,
          scope: { kind: 'global' },
        },
        { id: 'bad', written: '', aliases: [], enabled: true },
      ],
    }));

    const settings = loadSettings();
    expect(settings.vocabularyEntries).toEqual([
      { id: 'tauri', written: 'Tauri', aliases: ['Tori', 'Tory'], enabled: true, scope: { kind: 'global' } },
      { id: 'disabled', written: 'Hidden', aliases: ['heard'], enabled: false, scope: { kind: 'global' } },
    ]);
    expect(settings.customVocabulary).toBe('Tauri');
  });

  it('defaults codeVocabLastScan to null when absent', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      model: 'base.en',
      doubleTapKey: 'shift_l',
      language: 'en',
      recordingMode: 'hold_down',
    }));
    const settings = loadSettings();
    expect(settings.codeVocabLastScan).toBeNull();
  });

  it('sanitizes a valid codeVocabLastScan with ranked terms', () => {
    const scan = {
      files: 87,
      skipped: 6,
      terms: 268,
      bytes: 2_400_000,
      capped: false,
      ms: 610,
      sampleTerms: ['useRecordingState', 'TranscriptionBackend'],
      rankedTerms: [
        { term: 'useRecordingState', freq: 42 },
        { term: 'TranscriptionBackend', freq: 31 },
      ],
      whisperCount: 2,
      adopted: true,
    };
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      codeVocabLastScan: scan,
    }));
    const settings = loadSettings();
    expect(settings.codeVocabLastScan).toEqual(scan);
  });

  it('defaults rankedTerms/whisperCount on a pre-feature scan blob', () => {
    // A scan summary persisted before this feature lacks rankedTerms/whisperCount.
    const legacyScan = {
      files: 10,
      skipped: 1,
      terms: 5,
      bytes: 1000,
      capped: false,
      ms: 100,
      sampleTerms: ['foo', 'bar'],
    };
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      codeVocabLastScan: legacyScan,
    }));
    const settings = loadSettings();
    expect(settings.codeVocabLastScan).not.toBeNull();
    expect(settings.codeVocabLastScan!.rankedTerms).toEqual([]);
    expect(settings.codeVocabLastScan!.whisperCount).toBe(0);
    expect(settings.codeVocabLastScan!.sampleTerms).toEqual(['foo', 'bar']);
    expect(settings.codeVocabLastScan!.adopted).toBe(true);
  });

  it('drops malformed ranked-term entries and clamps the list to 500', () => {
    const ranked = [
      { term: 'good', freq: 9 },
      { term: 'noFreq' }, // missing freq -> dropped
      { freq: 3 }, // missing term -> dropped
      { term: '', freq: 1 }, // empty term -> dropped
      { term: 'nanFreq', freq: Number.NaN }, // non-finite -> dropped
      ...Array.from({ length: 600 }, (_, i) => ({ term: `t${i}`, freq: 1 })),
    ];
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      codeVocabLastScan: {
        ...DEFAULT_SETTINGS,
        files: 1,
        skipped: 0,
        terms: 601,
        bytes: 1,
        capped: true,
        ms: 1,
        sampleTerms: ['good'],
        rankedTerms: ranked,
        whisperCount: 96,
      },
    }));
    const settings = loadSettings();
    const kept = settings.codeVocabLastScan!.rankedTerms;
    expect(kept.length).toBe(500);
    expect(kept[0]).toEqual({ term: 'good', freq: 9 });
    // whisperCount stays valid since 96 <= 500 kept entries.
    expect(settings.codeVocabLastScan!.whisperCount).toBe(96);
  });

  it('clamps whisperCount to the number of ranked terms kept', () => {
    localStorage.setItem('dictation-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      codeVocabLastScan: {
        files: 1,
        skipped: 0,
        terms: 2,
        bytes: 1,
        capped: false,
        ms: 1,
        sampleTerms: ['a'],
        rankedTerms: [{ term: 'a', freq: 2 }],
        whisperCount: 96, // more than the single kept term
      },
    }));
    const settings = loadSettings();
    expect(settings.codeVocabLastScan!.whisperCount).toBe(1);
  });
});

describe('durable settings store', () => {
  const STORAGE_KEY = 'dictation-settings';

  beforeEach(() => {
    mocks.isTauri.mockReturnValue(true);
  });

  it('hydrates the authoritative onboarding gate before startup can continue', async () => {
    let release!: (blob: string) => void;
    mocks.invoke.mockImplementation(() => new Promise<string>((resolve) => { release = resolve; }));
    localStorage.setItem(ONBOARDING_KEY, 'true');
    let rendered = false;
    const startup = hydrateSettingsFromDisk().then(() => { rendered = true; });
    expect(rendered).toBe(false);
    release(JSON.stringify({ ...DEFAULT_SETTINGS, settingsVersion: 7, launchOnboardingComplete: false }));
    await startup;
    expect(rendered).toBe(true);
    expect(localStorage.getItem(ONBOARDING_KEY)).toBeNull();
    expect(loadSettings()).not.toHaveProperty('launchOnboardingComplete');
  });

  it('restores a completed onboarding gate after cache eviction and keeps companions read-only', async () => {
    mocks.invoke.mockResolvedValue(JSON.stringify({ ...DEFAULT_SETTINGS, settingsVersion: 7, launchOnboardingComplete: true }));
    await hydrateSettingsFromDisk();
    expect(localStorage.getItem(ONBOARDING_KEY)).toBe('true');
    ownSettingsMigrations(false);
    mocks.invoke.mockResolvedValue(JSON.stringify({ ...DEFAULT_SETTINGS, settingsVersion: 7, launchOnboardingComplete: false }));
    await hydrateSettingsFromDisk();
    expect(localStorage.getItem(ONBOARDING_KEY)).toBe('true');
  });

  it('mirrors completion and reset without replacing capture settings with defaults', () => {
    const original = { ...DEFAULT_SETTINGS, language: 'ja', settingsVersion: 7 };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(original));
    persistOnboardingComplete(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ ...original, launchOnboardingComplete: true });
    persistOnboardingComplete(true);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    persistOnboardingComplete(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ ...original, launchOnboardingComplete: false });
    expect(mocks.invoke).toHaveBeenLastCalledWith('save_settings_blob', {
      blob: JSON.stringify({ ...original, launchOnboardingComplete: false }),
    });
  });

  it('seeds localStorage from the blob the backend returns', async () => {
    const blob = JSON.stringify({ ...DEFAULT_SETTINGS, language: 'es', settingsVersion: 1 });
    mocks.invoke.mockResolvedValue(blob);

    await hydrateSettingsFromDisk();

    expect(mocks.invoke).toHaveBeenCalledWith('load_settings_blob');
    expect(localStorage.getItem(STORAGE_KEY)).toBe(blob);
    expect(loadSettings().language).toBe('es');
  });

  it('overwrites a stale localStorage cache — disk is authoritative', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, language: 'fr' }));
    mocks.invoke.mockResolvedValue(JSON.stringify({ ...DEFAULT_SETTINGS, language: 'de' }));

    await hydrateSettingsFromDisk();

    expect(loadSettings().language).toBe('de');
  });

  it('migrates an existing localStorage blob to disk when nothing is stored yet', async () => {
    const cached = JSON.stringify({ ...DEFAULT_SETTINGS, language: 'it', settingsVersion: 1 });
    localStorage.setItem(STORAGE_KEY, cached);
    mocks.invoke.mockImplementation(async (command: string) =>
      command === 'load_settings_blob' ? null : undefined);

    await hydrateSettingsFromDisk();

    expect(mocks.invoke).toHaveBeenCalledWith('save_settings_blob', { blob: cached });
    expect(localStorage.getItem(STORAGE_KEY)).toBe(cached);
  });

  it('lets only the main window seed the defaults on a first run', async () => {
    mocks.invoke.mockResolvedValue(null);
    ownSettingsMigrations(false);

    await hydrateSettingsFromDisk();

    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    ownSettingsMigrations();
    await hydrateSettingsFromDisk();

    const seeded = localStorage.getItem(STORAGE_KEY)!;
    expect(mocks.invoke).toHaveBeenCalledWith('save_settings_blob', { blob: seeded });
    expect(JSON.parse(seeded)).toMatchObject({ settingsVersion: 7, overlayLiveWords: true });
  });

  it('leaves localStorage untouched when the backend rejects', async () => {
    const cached = JSON.stringify({ ...DEFAULT_SETTINGS, language: 'ja' });
    localStorage.setItem(STORAGE_KEY, cached);
    mocks.invoke.mockRejectedValue(new Error('store unavailable'));

    await expect(hydrateSettingsFromDisk()).resolves.toBeUndefined();

    expect(localStorage.getItem(STORAGE_KEY)).toBe(cached);
  });

  it('does not touch the backend outside Tauri', async () => {
    mocks.isTauri.mockReturnValue(false);

    await hydrateSettingsFromDisk();
    saveSettings(DEFAULT_SETTINGS);

    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
  });

  it('writes localStorage synchronously and mirrors the same blob to disk', () => {
    saveSettings({ ...DEFAULT_SETTINGS, language: 'ko' });

    const written = localStorage.getItem(STORAGE_KEY);
    expect(written).not.toBeNull();
    expect(JSON.parse(written ?? '{}')).toMatchObject({ language: 'ko', settingsVersion: 7 });
    expect(mocks.invoke).toHaveBeenCalledWith('save_settings_blob', { blob: written });
  });

  it('still persists to localStorage when the disk mirror fails', () => {
    mocks.invoke.mockRejectedValue(new Error('disk full'));

    saveSettings({ ...DEFAULT_SETTINGS, language: 'ru' });

    expect(loadSettings().language).toBe('ru');
  });
});

describe('microphoneDeviceNameArg', () => {
  it('drops the system-default sentinel so Rust picks the default input device', () => {
    // `DEFAULT_SETTINGS.microphone` is a sentinel, not a CoreAudio UID.
    // Forwarding it verbatim fails the device lookup with NoInputDevice.
    expect(DEFAULT_SETTINGS.microphone).toBe('system_default');
    expect(microphoneDeviceNameArg(DEFAULT_SETTINGS.microphone)).toBeNull();
    expect(microphoneDeviceNameArg('system_default')).toBeNull();
  });

  it('drops empty and absent values', () => {
    expect(microphoneDeviceNameArg('')).toBeNull();
    expect(microphoneDeviceNameArg(null)).toBeNull();
    expect(microphoneDeviceNameArg(undefined)).toBeNull();
  });

  it('passes an explicitly chosen device identifier through unchanged', () => {
    expect(microphoneDeviceNameArg('AppleUSBAudioEngine:Shure:MV7:1234:1'))
      .toBe('AppleUSBAudioEngine:Shure:MV7:1234:1');
  });
});

describe('warm microphone standby consent', () => {
  it('keeps upgrades and malformed consent off and bounds the visible controls', () => {
    expect(DEFAULT_SETTINGS.captureStandbyEnabled).toBe(false);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ captureStandbyEnabled: 'true', captureStandbySeconds: 999999, capturePreRollMs: -1 }));
    expect(loadSettings()).toMatchObject({ captureStandbyEnabled: false, captureStandbySeconds: 300, capturePreRollMs: 450 });
  });

  it('round-trips explicit consent and bounded standby choices', () => {
    saveSettings({ ...DEFAULT_SETTINGS, captureStandbyEnabled: true, captureStandbySeconds: 60, capturePreRollMs: 300 });
    expect(loadSettings()).toMatchObject({ captureStandbyEnabled: true, captureStandbySeconds: 60, capturePreRollMs: 300 });
  });
});

describe('read-only durable settings snapshots', () => {
  it('validates a legacy snapshot without overwriting cache, disk or migration keys', () => {
    mocks.isTauri.mockReturnValue(true);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, overlayLiveWords: false }));
    localStorage.setItem(LEGACY_OVERLAY_OFFSET_KEY, '48');
    const cached = localStorage.getItem(STORAGE_KEY);
    const parsed = parseSettingsBlob(JSON.stringify({ ...DEFAULT_SETTINGS, settingsVersion: 1,
      overlayVerticalOffset: 48, overlayPlacement: 'below_menu_bar', overlayProcessingStyle: 'pulse', overlayLiveWords: true }));
    expect(parsed.overlayVerticalOffset).toBe(0);
    expect(parsed.overlayPlacement).toBe('floating_pill');
    expect('overlayProcessingStyle' in parsed).toBe(false);
    expect(parsed.overlayLiveWords).toBe(true);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(cached);
    expect(localStorage.getItem(LEGACY_OVERLAY_OFFSET_KEY)).toBe('48');
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe('removed feature upgrade compatibility', () => {
  it('ignores obsolete rewrite fields without resetting dictation', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...DEFAULT_SETTINGS, language: 'fr', autoPaste: false,
      transformHoldKey: 'alt_r', correctionShortcutEnabled: true,
      queryHotkey: 'alt_r', queryExecutable: '/usr/bin/true', queryArguments: { obsolete: true },
      assistantConnection: { obsolete: true }, meetingRetainAudio: true,
    }));
    const settings = loadSettings();
    expect(settings.language).toBe('fr');
    expect(settings.autoPaste).toBe(false);
    expect(settings.meetingRetainAudio).toBe(true);
    expect(settings).not.toHaveProperty('queryHotkey');
    expect(settings).not.toHaveProperty('queryArguments');
    expect(settings).not.toHaveProperty('assistantConnection');
  });
});

describe('Modes retirement migration', () => {
  const LEGACY_KEYS = ['modes', 'activeModeId', 'siteModeLookupEnabled', 'browserSiteRules'];
  const profile = (patch: Record<string, unknown> = {}) => ({
    bundleId: 'com.apple.mail', label: 'Mail', autoPasteOverride: null, cleanupOverride: null,
    smartFormattingOverride: null, cliFormattingOverride: null, writingStyle: null,
    ideContextEnabled: false, ideProjectRoots: [], ...patch,
  });
  const focusMode = (patch: Record<string, unknown> = {}) => ({
    id: 'mode.focus', name: 'Focus', builtIn: false, enabled: true,
    writingStyle: 'notes', cleanupEnabled: null, smartFormattingEnabled: null,
    cliFormattingEnabled: null, vocabularyPolicy: 'inherit', contextPolicy: 'none',
    modelId: null, language: null, autoPaste: null, ...patch,
  });
  const legacyDocument = (patch: Record<string, unknown> = {}) => ({
    ...DEFAULT_SETTINGS, settingsVersion: 7, activeModeId: 'builtin.everyday', modes: [],
    siteModeLookupEnabled: false, browserSiteRules: [], ...patch,
  });
  const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY)!) as Record<string, unknown>;

  it('folds a bound built-in Mode into the profile and removes every legacy key from storage', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(legacyDocument({
      appProfiles: [profile({ modeId: 'builtin.email' })],
    })));

    const settings = loadSettings();

    expect(settings.appProfiles).toEqual([expect.objectContaining({ bundleId: 'com.apple.mail', writingStyle: 'polished' })]);
    expect('modeId' in settings.appProfiles[0]).toBe(false);
    const persisted = stored();
    for (const key of LEGACY_KEYS) expect(persisted).not.toHaveProperty(key);
    expect(persisted.appProfiles).toEqual([expect.objectContaining({ writingStyle: 'polished' })]);
    expect('modeId' in (persisted.appProfiles as object[])[0]).toBe(false);
  });

  it('is idempotent: the migrated document reloads unchanged and writes nothing more', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(legacyDocument({
      activeModeId: 'mode.focus',
      modes: [focusMode({ autoPaste: false })],
      appProfiles: [profile()],
    })));

    const writes = vi.spyOn(localStorage, 'setItem');
    let first;
    let blob;
    try {
      first = loadSettings();
      expect(writes).toHaveBeenCalledTimes(1);
      blob = localStorage.getItem(STORAGE_KEY);
      writes.mockClear();
      expect(loadSettings()).toEqual(first);
      expect(writes).not.toHaveBeenCalled();
    } finally { writes.mockRestore(); }
    expect(localStorage.getItem(STORAGE_KEY)).toBe(blob);
    expect(first.autoPaste).toBe(false);
  });

  it('keeps the legacy keys when the migrated save fails and derives the same result next load', () => {
    const document = legacyDocument({
      appProfiles: [profile({ modeId: 'builtin.messages' })],
    });
    const original = JSON.stringify(document);
    localStorage.setItem(STORAGE_KEY, original);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    let afterFailure;
    try {
      afterFailure = loadSettings();
      expect(afterFailure.appProfiles[0].writingStyle).toBe('conversational');
    } finally { failing.mockRestore(); errors.mockRestore(); }

    expect(localStorage.getItem(STORAGE_KEY)).toBe(original);
    expect(loadSettings()).toEqual(afterFailure);
    for (const key of LEGACY_KEYS) expect(stored()).not.toHaveProperty(key);
  });

  it('migrates in memory without rewriting storage when the window does not own migrations', () => {
    ownSettingsMigrations(false);
    const original = JSON.stringify(legacyDocument({
      appProfiles: [profile({ modeId: 'builtin.technical' })],
    }));
    localStorage.setItem(STORAGE_KEY, original);

    const settings = loadSettings();

    expect(settings.appProfiles[0].writingStyle).toBe('code_technical');
    expect('modeId' in settings.appProfiles[0]).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(original);
  });

  it('does not write when a blob is only parsed', () => {
    const writes = vi.spyOn(localStorage, 'setItem');
    try {
      const parsed = parseSettingsBlob(JSON.stringify(legacyDocument({
        appProfiles: [profile({ modeId: 'builtin.notes' })],
      })));
      expect(parsed.appProfiles[0].writingStyle).toBe('notes');
      expect(writes).not.toHaveBeenCalled();
    } finally { writes.mockRestore(); }
  });

  it('moves a custom global Mode into the global settings and pins the old global onto Everyday-bound profiles', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(legacyDocument({
      activeModeId: 'mode.focus',
      language: 'en',
      autoPaste: true,
      modes: [focusMode({ autoPaste: false, language: 'fr' })],
      appProfiles: [profile({ bundleId: 'com.example.Everyday', modeId: 'builtin.everyday' })],
    })));

    const settings = loadSettings();

    expect(settings.autoPaste).toBe(false);
    expect(settings.language).toBe('fr');
    // The profile bound to Everyday kept auto-paste on before; it must keep it on now.
    expect(settings.appProfiles[0].autoPasteOverride).toBe(true);
  });

  it('adopts a global Mode model only when the model is installed', async () => {
    mocks.isTauri.mockReturnValue(true);
    const blob = JSON.stringify(legacyDocument({
      activeModeId: 'mode.focus',
      modes: [focusMode({ modelId: 'small.en' })],
    }));
    const hydrate = async (installState: string) => {
      localStorage.clear();
      mocks.invoke.mockImplementation(async (command: string) => {
        if (command === 'load_settings_blob') return blob;
        if (command === 'get_model_runtime_catalog') return [{ modelName: 'small.en', installState }];
        return undefined;
      });
      await hydrateSettingsFromDisk();
      return loadSettings();
    };

    expect((await hydrate('installed')).model).toBe('small.en');
    expect((await hydrate('not_installed')).model).toBe(DEFAULT_SETTINGS.model);
  });

  it('leaves the model alone when the installed-model catalog is unavailable', async () => {
    mocks.isTauri.mockReturnValue(true);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'load_settings_blob') {
        return JSON.stringify(legacyDocument({
          activeModeId: 'mode.focus',
          modes: [focusMode({ modelId: 'small.en' })],
        }));
      }
      if (command === 'get_model_runtime_catalog') throw new Error('catalog unavailable');
      return undefined;
    });
    try {
      await hydrateSettingsFromDisk();
      expect(loadSettings().model).toBe(DEFAULT_SETTINGS.model);
    } finally { errors.mockRestore(); }
  });

  it('drops a binding to a missing Mode without falling back to the global Mode', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(legacyDocument({
      activeModeId: 'mode.focus',
      modes: [focusMode({ autoPaste: false })],
      appProfiles: [profile({ modeId: 'missing.mode' })],
    })));

    const settings = loadSettings();

    expect(settings.appProfiles[0].writingStyle).toBeNull();
    expect('modeId' in settings.appProfiles[0]).toBe(false);
  });

  it('does nothing for a document without Mode data', () => {
    const document = { ...DEFAULT_SETTINGS, settingsVersion: 7 };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(document));
    const writes = vi.spyOn(localStorage, 'setItem');
    try {
      expect(loadSettings().appProfiles).toEqual(DEFAULT_SETTINGS.appProfiles);
      expect(writes).not.toHaveBeenCalled();
    } finally { writes.mockRestore(); }
  });
});

describe('meeting session limit loading', () => {
  it.each([
    [0, 100],
    [-5, 100],
    [0.5, 100],
    [1, 1],
    [50.9, 50],
    [20_000, 10_000],
  ])('loads a saved limit of %s as %s', (saved, expected) => {
    const parsed = parseSettingsBlob(JSON.stringify({ ...DEFAULT_SETTINGS, meetingMaxSessions: saved }));
    expect(parsed.meetingMaxSessions).toBe(expected);
  });
});
