import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { setPasteLastShortcut } from '../lib/deliveryRecovery';
import { checkAccessibilityPermission } from '../lib/dictation';
import { useReportListening } from '../lib/dictationOwner';
import { useCombinedToggle } from '../lib/hooks/useCombinedToggle';
import { useDoubleTapToggle } from '../lib/hooks/useDoubleTapToggle';
import { useEscapeCancel } from '../lib/hooks/useEscapeCancel';
import { useHeldWhileBusy } from '../lib/hooks/useHeldWhileBusy';
import { useHistoryManagement } from '../lib/hooks/useHistoryManagement';
import { useHoldDownToggle } from '../lib/hooks/useHoldDownToggle';
import { useLidState } from '../lib/hooks/useLidState';
import { useLocalStats } from '../lib/hooks/useLocalStats';
import { useRecordingState } from '../lib/hooks/useRecordingState';
import { useSilenceAutoStop } from '../lib/hooks/useSilenceAutoStop';
import { useSoundCues } from '../lib/hooks/useSoundCues';
import {
  effectivePasteLastShortcut,
  effectiveTriggerKey,
  loadSettings,
  parseSettingsBlob,
  smartAutoMicrophoneRequest,
  type Settings,
} from '../lib/settings';
import { CHECK_TIMER_TICK_MS, isDueForCheck } from '../lib/updater';
import { INTERNAL_BENCHMARK_BUILD } from '../lib/buildFlavor';

/** Shortest time between two page loads for an update check that keeps failing. */
const UPDATE_WAKE_GAP_MS = 60 * 60 * 1000;

/** The committed settings, read-only. The main page is their only full writer. */
function useCommittedSettings(): Settings {
  const [settings, setSettings] = useState(loadSettings);
  useEffect(() => {
    let cancelled = false;
    let revision = 0;
    let unlisten: (() => void) | undefined;
    const refresh = async () => {
      const request = ++revision;
      try {
        const blob = await invoke<string | null>('load_settings_blob');
        // A failed or missing read keeps the last known settings: defaults
        // would switch history and the hotkeys to values nobody chose.
        if (!cancelled && request === revision && typeof blob === 'string') setSettings(parseSettingsBlob(blob));
      } catch { /* keep the last known settings */ }
    };
    void listen('overlay-settings-persisted', () => { void refresh(); }).then((fn) => {
      if (cancelled) fn(); else unlisten = fn;
    }).catch(() => {});
    return () => { cancelled = true; revision += 1; unlisten?.(); };
  }, []);
  return settings;
}

/**
 * Dictation while the main window is released: the same hooks the main page
 * runs, mounted in the overlay page. It renders nothing.
 */
export function BackgroundDictation() {
  const settings = useCommittedSettings();
  // No meeting can run without the main page, which owns meeting capture.
  useSoundCues(settings, 'idle');
  const lidState = useLidState();

  const pasteLast = effectivePasteLastShortcut(settings, lidState).shortcut;
  useEffect(() => {
    void setPasteLastShortcut(pasteLast).catch(() => {
      console.error('Failed to register the Paste Last shortcut');
    });
  }, [pasteLast]);

  // The menu bar item switches native state only; keep the saved value in step.
  const disabledRef = useRef(settings.disabled);
  disabledRef.current = settings.disabled;
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen<unknown>('app-disabled-changed', ({ payload }) => {
      if (typeof payload !== 'boolean' || payload === disabledRef.current) return;
      void invoke('patch_overlay_setting', { field: 'disabled', value: payload }).catch(() => {
        console.error('Failed to save the disabled state');
      });
    }).then((fn) => { if (cancelled) fn(); else unlisten = fn; }).catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  const [accessibilityGranted, setAccessibilityGranted] = useState<boolean | null>(null);
  useEffect(() => {
    checkAccessibilityPermission().then(setAccessibilityGranted).catch(() => setAccessibilityGranted(false));
  }, []);

  const { addEntry } = useHistoryManagement(settings.retainHistory, settings.historyRetentionDays);
  const { status, handleHoldStart, handleStop, toggleRecording } = useRecordingState({
    addEntry,
    microphone: settings.microphone,
    smartAuto: smartAutoMicrophoneRequest(settings),
    emitAudioLevelState: false,
  });
  useLocalStats();

  const triggerKey = useHeldWhileBusy(effectiveTriggerKey(settings, lidState), status === 'idle');
  const handleHoldStop = useCallback(() => handleStop('hold_release'), [handleStop]);
  const armed = { initialized: true, accessibilityGranted };
  useHoldDownToggle({ ...armed, enabled: settings.recordingMode === 'hold_down', holdDownKey: triggerKey, onStart: handleHoldStart, onStop: handleHoldStop });
  useDoubleTapToggle({ ...armed, enabled: settings.recordingMode === 'double_tap', doubleTapKey: triggerKey, status, onToggle: toggleRecording });
  useCombinedToggle({ ...armed, enabled: settings.recordingMode === 'both', triggerKey, status, onStart: handleHoldStart, onStop: handleHoldStop, onToggle: toggleRecording });
  useEscapeCancel({ status, enabled: accessibilityGranted === true });
  useSilenceAutoStop({
    enabled: true,
    status,
    silenceMs: settings.autoStopSilenceMs,
    smartEnabled: settings.smartAutoStopEnabled,
    onAutoStop: () => handleStop('auto_stop'),
  });
  useReportListening(accessibilityGranted !== null, accessibilityGranted === true);

  // The updater lives in the main page. Load it, hidden, when a check is due.
  useEffect(() => {
    if (INTERNAL_BENCHMARK_BUILD) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let lastWakeMs = 0;
    const wakeIfDue = () => {
      // A failed check stays due; do not reload the page every quarter hour.
      if (!isDueForCheck() || Date.now() - lastWakeMs < UPDATE_WAKE_GAP_MS) return;
      lastWakeMs = Date.now();
      void invoke('wake_main_window').catch(() => {});
    };
    const timer = setInterval(wakeIfDue, CHECK_TIMER_TICK_MS);
    void listen('updater-background-check-requested', wakeIfDue).then((fn) => {
      if (cancelled) fn(); else unlisten = fn;
    }).catch(() => {});
    return () => { cancelled = true; clearInterval(timer); unlisten?.(); };
  }, []);

  return null;
}
