import { dictationKeyLabel, vocabularyPrompt, type VocabularyEntry } from './lib/settings';
import { addSpelling, type SaveTranscriptEdit } from './lib/transcriptEdit';
import { AppSurface } from './components/ui/AppSurface';
import { useState, useEffect, useCallback, useLayoutEffect, useMemo, useRef, type ComponentProps } from 'react';
import { defaultButtonKeyDown } from './lib/defaultButton';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { onOwnerYield, ownerStart, rememberMainView, resumedMainView, useReportListening } from './lib/dictationOwner';
import { usePageJobRunning } from './lib/pageWork';
import { SettingsSurfaceActiveContext } from './components/settings/SettingsSurfaceContext';
import type { MeetingsPanel as MeetingsPanelComponent } from './components/history/MeetingsPanel';
import { deferredModule, useDeferredModule } from './lib/deferredModule';
import {
  SETTINGS_CATEGORIES,
  SETTINGS_TOOLS,
  isMacOSSettingsPlatform,
  settingsLatencyView,
  type SettingsPageRequest,
} from './components/settings/settingsPages';
import { CommandPalette } from './components/CommandPalette';
import { transcriptPaletteCommands } from './lib/paletteTranscripts';
import { settingsPaletteCommands } from './lib/paletteSettings';
import { useNotchPillInstalled } from './lib/hooks/useNotchPillInstalled';
import type { PaletteCommand } from './lib/commandPalette';
import { isEditableTarget, mainWindowShortcut } from './lib/keyboardShortcuts';
import { saveHistoryExport } from './lib/historyExport';
import { useMicrophonePermission } from './lib/hooks/useMicrophonePermission';
import { PermissionsBanner } from './components/PermissionsBanner';
import type { AboutModal as AboutModalComponent } from './components/AboutModal';
import { MainHeader } from './components/MainHeader';
import { HomeDashboard } from './components/home/HomeDashboard';
import type { InsightsView as InsightsViewComponent } from './components/home/InsightsView';
import type { MainDestination } from './lib/homeDashboard';
import { FileTranscriptionToasts } from './components/FileTranscriptionToasts';
import { MainErrorBanner } from './components/MainErrorBanner';
import { useInitialization } from './lib/hooks/useInitialization';
import { useSettings } from './lib/hooks/useSettings';
import type { TrashView as TrashViewComponent } from './components/history/TrashView';
import { useTrashManagement } from './lib/hooks/useTrashManagement';
import { useHistoryManagement } from './lib/hooks/useHistoryManagement';
import { useLocalStats } from './lib/hooks/useLocalStats';
import { useMeetings } from './lib/hooks/useMeetings';
import { useMeetingSuggestionAcceptance } from './lib/hooks/useMeetingSuggestionAcceptance';
import { useFileTranscription } from './lib/hooks/useFileTranscription';
import { useRecordingState } from './lib/hooks/useRecordingState';
import { useHoldDownToggle } from './lib/hooks/useHoldDownToggle';
import { useDoubleTapToggle } from './lib/hooks/useDoubleTapToggle';
import { useCombinedToggle } from './lib/hooks/useCombinedToggle';
import { useShowAboutListener } from './lib/hooks/useShowAboutListener';
import { useOverlaySettingsSync } from './lib/hooks/useOverlaySettingsSync';
import { useOpenSettingsListener } from './lib/hooks/useOpenSettingsListener';
import { useEscapeCancel } from './lib/hooks/useEscapeCancel';
import { useSettingsEscape } from './lib/hooks/useSettingsEscape';
import { useSilenceAutoStop } from './lib/hooks/useSilenceAutoStop';
import { useSoundCues } from './lib/hooks/useSoundCues';
import { useAutoUpdater } from './lib/hooks/useAutoUpdater';
import { useDevUpdaterMock } from './lib/hooks/useDevUpdaterMock';
import {
  useDeliveryRecoveryListeners,
  useDeliveryRecoveryNotice,
} from './lib/hooks/useDeliveryRecoveryListeners';
import type { UpdateModal as UpdateModalComponent } from './components/UpdateModal';
import type { WhatsNewModal as WhatsNewModalComponent } from './components/WhatsNewModal';
import { UpdateIndicator } from './components/UpdateIndicator';
import { setTrayUpdateAvailable } from './lib/updater';
import { resetStats } from './lib/stats';
import type { ModelDownloader as ModelDownloaderComponent } from './components/ModelDownloader';
import type { OnboardingFlow as OnboardingFlowComponent } from './components/onboarding/OnboardingFlow';
import { isOnboardingComplete, markOnboardingComplete, resetOnboarding } from './lib/onboarding';
import {
  hintDestination,
  initializeDiscoveryAfterSetup,
  initializeGrandfatheredDiscovery,
  type DiscoveryHintId,
} from './lib/discovery';
import { useDiscovery } from './lib/hooks/useDiscovery';
import { DiscoveryHintToast } from './components/DiscoveryHintToast';
import {
  checkAccessibilityPermission,
  checkMicrophonePermissionStatus,
  checkModelExists,
} from './lib/dictation';
import { getModelRuntimeCatalog } from './lib/modelRuntime';
import { open } from '@tauri-apps/plugin-dialog';
import { INTERNAL_BENCHMARK_BUILD } from './lib/buildFlavor';
import { cancelMicrophonePreview } from './lib/microphonePreview';
import { getMeetingAudioCaptureBusy } from './lib/meetingAudio';
import {
  canRetryDelivery,
  retryLastDelivery,
  setPasteLastShortcut,
} from './lib/deliveryRecovery';
import {
  effectivePasteLastShortcut,
  effectiveTriggerKey,
  pasteLastShortcutLabel,
  smartAutoMicrophoneRequest,
  type PasteLastSlot,
} from './lib/settings';
import { useLidState } from './lib/hooks/useLidState';
import { useHeldWhileBusy } from './lib/hooks/useHeldWhileBusy';
import { useLearnedSpellings } from './lib/hooks/useLearnedSpellings';
import {
  beginCurrentUiTransition,
  useUiLatencyDestination,
  type UiLatencyTrigger,
} from './lib/uiLatency';

const PERFORMANCE_BUILD_BADGE = import.meta.env.VITE_MURMUR_BUILD_ID?.startsWith('settings-phase2-')
  ? 'Use this · Phase 2 Perf'
  : undefined;

// Settings and Meetings are not on the first screen, so their code loads on
// demand when first opened rather than eagerly parsing and mounting hundreds of
// KB of Settings, Diagnostics, and theme-library code at launch. Once loaded,
// the module stays cached so subsequent opens render synchronously.
const settingsPanelModule = deferredModule(() => import('./components/settings/SettingsPanel'));
const meetingsPanelModule = deferredModule(() => import('./components/history/MeetingsPanel'));
const insightsViewModule = deferredModule(() => import('./components/home/InsightsView'));
const trashViewModule = deferredModule(() => import('./components/history/TrashView'));
const aboutModalModule = deferredModule(() => import('./components/AboutModal'));
const updateModalModule = deferredModule(() => import('./components/UpdateModal'));
const whatsNewModalModule = deferredModule(() => import('./components/WhatsNewModal'));
const onboardingFlowModule = deferredModule(() => import('./components/onboarding/OnboardingFlow'));
const modelDownloaderModule = deferredModule(() => import('./components/ModelDownloader'));

function MeetingsPanel(props: ComponentProps<typeof MeetingsPanelComponent>) {
  const loaded = useDeferredModule(meetingsPanelModule);
  return loaded ? <loaded.MeetingsPanel {...props} /> : null;
}

function InsightsView(props: ComponentProps<typeof InsightsViewComponent>) {
  const loaded = useDeferredModule(insightsViewModule);
  return loaded ? <loaded.InsightsView {...props} /> : null;
}

function TrashView(props: ComponentProps<typeof TrashViewComponent>) {
  const loaded = useDeferredModule(trashViewModule);
  return loaded ? <loaded.TrashView {...props} /> : null;
}

function AboutModal(props: ComponentProps<typeof AboutModalComponent>) {
  const loaded = useDeferredModule(aboutModalModule, props.isOpen, props.isOpen);
  return loaded ? <loaded.AboutModal {...props} /> : null;
}

function UpdateModal(props: ComponentProps<typeof UpdateModalComponent>) {
  const open = props.status.phase !== 'idle';
  const loaded = useDeferredModule(updateModalModule, open, open);
  return loaded ? <loaded.UpdateModal {...props} /> : null;
}

function WhatsNewModal(props: ComponentProps<typeof WhatsNewModalComponent>) {
  const open = props.update !== null;
  const loaded = useDeferredModule(whatsNewModalModule, open, open);
  return loaded ? <loaded.WhatsNewModal {...props} /> : null;
}

function OnboardingFlow(props: ComponentProps<typeof OnboardingFlowComponent>) {
  const loaded = useDeferredModule(onboardingFlowModule);
  return loaded ? <loaded.OnboardingFlow {...props} /> : null;
}

function ModelDownloader(props: ComponentProps<typeof ModelDownloaderComponent>) {
  const loaded = useDeferredModule(modelDownloaderModule);
  return loaded ? <loaded.ModelDownloader {...props} /> : null;
}

function App() {
  const [modelReady, setModelReady] = useState<boolean | null>(null);
  const [onboardingState, setOnboardingState] = useState<'unknown' | 'needed' | 'done'>('unknown');
  const [mainWindowVisible, setMainWindowVisible] = useState(() => ownerStart().visible);
  const mainAppReady = onboardingState === 'done' && modelReady === true;
  const mainAppReadyRef = useRef(mainAppReady);
  mainAppReadyRef.current = mainAppReady;
  const setupAdmittedRef = useRef(false);
  const canStartRecording = useCallback(() => mainAppReadyRef.current && !setupAdmittedRef.current, []);
  const [isSettingsOpen, setIsSettingsOpen] = useState(() => resumedMainView().settingsOpen);
  // Keep Settings unmounted until the user actually opens it, and shed it
  // again whenever the main window hides so a backgrounded window never holds
  // a second full-window compositor surface.
  const [settingsMounted, setSettingsMounted] = useState(false);
  useEffect(() => {
    if (isSettingsOpen) setSettingsMounted(true);
  }, [isSettingsOpen]);
  useEffect(() => {
    if (!mainWindowVisible) setSettingsMounted(false);
  }, [mainWindowVisible]);
  // Load Settings only when opened; retries a chunk that failed to load.
  const settingsPanel = useDeferredModule(settingsPanelModule, isSettingsOpen, isSettingsOpen || settingsMounted);
  // Shed the main window's visual DOM and GPU compositor layers while hidden
  // (closed to menu bar/tray). All headless dictation, hotkey, settings,
  // meeting, and history hooks stay active above the early return below.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    const onFocus = () => setMainWindowVisible(true);
    window.addEventListener('focus', onFocus);
    listen<boolean>('main-window-visibility', (event) => {
      if (!cancelled) setMainWindowVisible(Boolean(event.payload));
    }).then((fn) => {
      if (cancelled) { fn(); return; }
      unlisten = fn;
      if (!ownerStart().resumed) return;
      // The window may have been opened while this page was still loading.
      void invoke<{ visible?: unknown }>('main_page_boot').then((boot) => {
        if (!cancelled && boot?.visible === true) setMainWindowVisible(true);
      }).catch(() => {});
    }).catch(() => {});
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      unlisten?.();
    };
  }, []);
  const [historyTools, setHistoryTools] = useState<HTMLDivElement | null>(null);

  const { settings, getCurrentSettings, getConfirmedSettings, updateSettings, configureOnboarding, applyExternalSettings, configureError } = useSettings();
  const {
    notice: deliveryRecoveryNotice,
    presentNotice: presentDeliveryRecoveryNotice,
    clearNotice: clearDeliveryRecoveryNotice,
  } = useDeliveryRecoveryNotice();
  const pasteLastShortcutGenerationRef = useRef(0);
  const lastWorkingPasteLastShortcutRef = useRef<Record<PasteLastSlot, typeof settings.pasteLastShortcut>>({ open: null, closed: null });
  const meetings = useMeetings(settings);
  useMeetingSuggestionAcceptance(meetings.start, (message) => {
    presentDeliveryRecoveryNotice({ message, retryable: false });
  });
  useSoundCues(settings, meetings.status.phase);
  const markModelReady = useCallback((downloadedModel: typeof settings.model) => {
    if (downloadedModel !== settings.model) {
      updateSettings({ model: downloadedModel });
    }
    setModelReady(true);
  }, [settings.model, updateSettings]);
  const { initialized, error: initError } = useInitialization(getConfirmedSettings, getCurrentSettings);
  const [mainDestination, setMainDestination] = useState<MainDestination>(() => resumedMainView().destination);
  // First-launch gate: is the currently-selected model present? Checked once on
  // mount (not reactively) so changing models in Settings uses the inline
  // download flow there rather than re-showing this full-screen downloader.
  useEffect(() => {
    checkModelExists(settings.model)
      .then(setModelReady)
      .catch(() => setModelReady(true)); // fail open so main UI still loads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Setup-assistant gate. Runs when the completion flag is absent, but
  // grandfathers existing installs: if both permissions and *any* model are
  // already in place, set the flag silently so upgrades never see the wizard.
  // Checking every model (not just the settings default) keeps a fresh webview
  // data store (e.g. tauri dev vs installed app) from re-running the wizard
  // when models are already on disk (#240).
  useEffect(() => {
    if (isOnboardingComplete()) {
      markOnboardingComplete(); // Upgrade the durable native launch gate.
      initializeGrandfatheredDiscovery();
      setOnboardingState('done');
      return;
    }
    (async () => {
      const [micStatus, axGranted, modelCatalog] = await Promise.all([
        checkMicrophonePermissionStatus().catch(() => 'unknown' as const),
        checkAccessibilityPermission().catch(() => false),
        getModelRuntimeCatalog().catch(() => []),
      ]);
      const anyModelExists = modelCatalog.some((model) => model.installState === 'installed');
      if (micStatus === 'granted' && axGranted && anyModelExists) {
        markOnboardingComplete();
        initializeGrandfatheredDiscovery();
        setOnboardingState('done');
      } else {
        setOnboardingState('needed');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const completeOnboarding = useCallback(async (
    model: typeof settings.model,
    recordingMode: typeof settings.recordingMode,
    doubleTapKey: typeof settings.doubleTapKey,
  ) => {
    await configureOnboarding({ model, recordingMode, doubleTapKey });
    setupAdmittedRef.current = false;
    markOnboardingComplete();
    initializeDiscoveryAfterSetup();
    setModelReady(true);
    setOnboardingState('done');
  }, [configureOnboarding]);

  // Keep settings in sync when the overlay's quick controls change them.
  useOverlaySettingsSync(applyExternalSettings);

  // The lid decides which of the configured keys the native listeners use.
  const lidState = useLidState();
  const livePasteLast = effectivePasteLastShortcut(settings, lidState);
  useEffect(() => {
    const { slot, shortcut: requested } = livePasteLast;
    const generation = ++pasteLastShortcutGenerationRef.current;
    void setPasteLastShortcut(requested)
      .then(() => {
        if (pasteLastShortcutGenerationRef.current === generation) {
          lastWorkingPasteLastShortcutRef.current[slot] = requested;
        }
      })
      .catch((error: unknown) => {
        if (pasteLastShortcutGenerationRef.current !== generation) return;
        presentDeliveryRecoveryNotice({ message: String(error), retryable: false });
        const fallback = lastWorkingPasteLastShortcutRef.current[slot];
        if (requested !== fallback) {
          updateSettings(slot === 'open' ? { pasteLastShortcut: fallback } : { pasteLastShortcutLidClosed: fallback });
        }
      });
    // The slot and shortcut are the whole input; the object is rebuilt each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presentDeliveryRecoveryNotice, livePasteLast.slot, livePasteLast.shortcut, updateSettings]);

  useDeliveryRecoveryListeners(presentDeliveryRecoveryNotice);

  // Track accessibility permission — when it transitions false→true the
  // double-tap listener restarts automatically (rdev silently does nothing
  // if started without permission).
  const [accessibilityGranted, setAccessibilityGranted] = useState<boolean | null>(null);
  useEffect(() => {
    const check = () => {
      checkAccessibilityPermission()
        .then(setAccessibilityGranted)
        .catch(() => {});
    };
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  const notifyHistoryError = useCallback((message: string) => {
    presentDeliveryRecoveryNotice({ message, retryable: false });
  }, [presentDeliveryRecoveryNotice]);
  const notifyHistoryPersistenceError = useCallback(() => {
    notifyHistoryError('Could not save dictation history and Trash to disk.');
  }, [notifyHistoryError]);
  const history = useHistoryManagement(settings.retainHistory, settings.historyRetentionDays, notifyHistoryPersistenceError);
  const { historyEntries, addEntry, togglePinned, countExpired: countExpiredTranscripts } = history;
  const {
    status, isCaptureBusy, recordingDuration, error: recordingError,
    canRetryDelivery: recordingCanRetryDelivery,
    dismissError: dismissRecordingError,
    handleStart, handleHoldStart, handleStop, toggleRecording, audioLevelRef,
    smartDestinationStatus, smartDestinationAppName,
  } = useRecordingState({
    addEntry,
    microphone: settings.microphone,
    smartAuto: smartAutoMicrophoneRequest(settings),
    canStart: canStartRecording,
    meetingBusy: !['idle', 'failed'].includes(meetings.status.phase),
    emitAudioLevelState: false,
  });
  const microphonePermission = useMicrophonePermission();
  const combinedStatsVersion = useLocalStats();
  const discovery = useDiscovery({
    enabled: onboardingState === 'done' && modelReady === true,
    hotkeyMissFeedbackEnabled: settings.hotkeyMissFeedback,
  });
  const handleResetStats = useCallback(() => {
    resetStats();
  }, []);
  // Keep the global hotkeys disarmed until onboarding and model setup complete — accessibility
  // can be granted mid-wizard, and a hold/double-tap must not start a recording
  // behind the OnboardingFlow screen.
  const hotkeysArmed = mainAppReady;
  // A lid change while dictating waits until the recording is done, so it
  // finishes on the key that started it.
  const liveTriggerKey = useHeldWhileBusy(effectiveTriggerKey(settings, lidState), status === 'idle');
  const handleHoldStop = useCallback(() => handleStop('hold_release'), [handleStop]);
  useHoldDownToggle({ enabled: hotkeysArmed && settings.recordingMode === 'hold_down', initialized, accessibilityGranted, holdDownKey: liveTriggerKey, onStart: handleHoldStart, onStop: handleHoldStop });
  useDoubleTapToggle({ enabled: hotkeysArmed && settings.recordingMode === 'double_tap', initialized, accessibilityGranted, doubleTapKey: liveTriggerKey, status, onToggle: toggleRecording });
  useCombinedToggle({ enabled: hotkeysArmed && settings.recordingMode === 'both', initialized, accessibilityGranted, triggerKey: liveTriggerKey, status, onStart: handleHoldStart, onStop: handleHoldStop, onToggle: toggleRecording });
  useEscapeCancel({ status, enabled: hotkeysArmed && initialized && accessibilityGranted === true });
  // Hands-free finish for any recording not started by holding the trigger
  // key (double-tap, button, overlay, locked mode). The hook tracks the
  // origin itself and ignores hold-started recordings, where the key release
  // owns the stop.
  useSilenceAutoStop({
    enabled: hotkeysArmed,
    status,
    silenceMs: settings.autoStopSilenceMs,
    smartEnabled: settings.smartAutoStopEnabled,
    onAutoStop: () => handleStop('auto_stop'),
  });
  const { showAbout, setShowAbout } = useShowAboutListener();
  const updater = useAutoUpdater({
    automaticChecksEnabled: !INTERNAL_BENCHMARK_BUILD,
    setupComplete: onboardingState === 'done' && modelReady === true,
  });

  const {
    checkForUpdate,
    updateStatus,
    isUpdateDialogOpen,
    showAvailableUpdate,
    dismissUpdate,
    restartUpdate,
    startDownload,
    completedUpdate,
    dismissCompletedUpdate,
  } = useDevUpdaterMock(updater);

  // The native menu-bar item brings the main window forward and asks the same
  // updater used by Settings and the command palette to perform a manual check.
  useEffect(() => {
    let disposed = false;
    let unlistenCheck: (() => void) | undefined;
    listen<unknown>('check-for-updates-requested', () => {
      if (updateStatus.phase === 'idle' || updateStatus.phase === 'up-to-date' ||
          (updateStatus.phase === 'error' && updateStatus.stage === 'check')) {
        void checkForUpdate();
      } else {
        showAvailableUpdate();
      }
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenCheck = unlisten;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlistenCheck?.();
    };
  }, [checkForUpdate, showAvailableUpdate, updateStatus]);

  // Keep the native menu label in sync with the passive in-app indicator.
  useEffect(() => {
    const version = 'version' in updateStatus ? updateStatus.version : null;
    setTrayUpdateAvailable(version).catch(() => {});
  }, [updateStatus]);

  const [settingsPageRequest, setSettingsPageRequest] = useState<SettingsPageRequest | null>(null);
  const settingsViewRef = useRef('settings.general');
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const restoreSettingsButtonFocus = useRef(false);
  const settingsActiveRef = useRef(isSettingsOpen);
  settingsActiveRef.current = isSettingsOpen;
  useEffect(() => {
    if (isSettingsOpen) return;
    // Settings is warm-mounted behind the main surface. Explicitly cancel its
    // capture-only preview whenever that surface is hidden.
    void cancelMicrophonePreview().catch(() => {});
  }, [isSettingsOpen]);
  const trackSettingsView = useCallback((view: string) => {
    settingsViewRef.current = view;
  }, []);
  useUiLatencyDestination(
    onboardingState === 'done' && modelReady === true && !isSettingsOpen
      ? `main.${mainDestination}`
      : null,
  );
  useUiLatencyDestination(isSettingsOpen ? settingsViewRef.current : null);

  const closeSettings = useCallback((trigger: UiLatencyTrigger = 'programmatic') => {
    if (!isSettingsOpen) return;
    beginCurrentUiTransition(`main.${mainDestination}`, trigger);
    restoreSettingsButtonFocus.current = trigger !== 'programmatic';
    setIsSettingsOpen(false);
  }, [isSettingsOpen, mainDestination]);

  useLayoutEffect(() => {
    if (isSettingsOpen || !restoreSettingsButtonFocus.current) return;
    restoreSettingsButtonFocus.current = false;
    settingsButtonRef.current?.focus({ preventScroll: true });
  }, [isSettingsOpen]);

  const openSettings = useCallback((trigger: UiLatencyTrigger = 'programmatic') => {
    if (!mainAppReady || isSettingsOpen) return;
    beginCurrentUiTransition('settings.general', trigger);
    setSettingsPageRequest((previous) => ({
      page: 'general',
      token: (previous?.token ?? 0) + 1,
    }));
    setIsSettingsOpen(true);
  }, [mainAppReady, isSettingsOpen]);

  const navigateMain = useCallback((destination: MainDestination, trigger: UiLatencyTrigger = 'programmatic') => {
    closeSettings(trigger);
    beginCurrentUiTransition(`main.${destination}`, trigger);
    setMainDestination(destination);
  }, [closeSettings]);

  // Bumped to move focus into the history search box (command palette action).
  const [historySearchToken, setHistorySearchToken] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (mainDestination !== 'home') setHistorySearchToken(undefined);
  }, [mainDestination]);
  const focusHistorySearch = useCallback((trigger: UiLatencyTrigger = 'programmatic') => {
    closeSettings(trigger);
    setMainDestination('home');
    setHistorySearchToken((token) => (token ?? 0) + 1);
  }, [closeSettings]);

  const fileTranscription = useFileTranscription({ addEntry });
  const pickMediaFiles = useCallback(async () => {
    try {
      const selected = await open({
        multiple: true,
        filters: [{ name: 'Audio and video', extensions: ['wav', 'mp3', 'm4a', 'mp4', 'mov'] }],
      });
      const paths = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (paths.length > 0) fileTranscription.enqueue(paths);
    } catch {
      // The dialog failing leaves nothing to enqueue.
    }
  }, [fileTranscription.enqueue]);

  // A closed window is released once this page has nothing left to do; the
  // overlay page then runs dictation. Anything whose state lives only here
  // (an update in progress, queued files, a meeting, setup) keeps the page.
  const pageJobRunning = usePageJobRunning();
  const updateHoldsPage = !(updateStatus.phase === 'idle' || updateStatus.phase === 'up-to-date'
    || (updateStatus.phase === 'error' && updateStatus.stage === 'check'));
  const releasable = mainAppReady && initialized && accessibilityGranted !== null
    && status === 'idle' && ['idle', 'failed'].includes(meetings.status.phase)
    && !fileTranscription.isRunning && !pageJobRunning && !updateHoldsPage;
  useEffect(() => {
    void invoke('set_main_window_releasable', { releasable })?.catch(() => {});
  }, [releasable]);
  useEffect(() => { rememberMainView({ destination: mainDestination, settingsOpen: isSettingsOpen }); }, [mainDestination, isSettingsOpen]);
  useEffect(() => onOwnerYield('main', () => {}), []);
  useReportListening(mainAppReady && initialized && accessibilityGranted !== null, hotkeysArmed && accessibilityGranted === true);

  // Overlay gear button asks the main window to open the Settings panel.

  const captureBusyRef = useRef(false);
  captureBusyRef.current = status !== 'idle' || !['idle', 'failed'].includes(meetings.status.phase);
  const setupRequestPendingRef = useRef(false);
  const rerunSetup = useCallback(async () => {
    if (setupRequestPendingRef.current) return;
    setupRequestPendingRef.current = true;
    try {
      // This native ownership check covers all active capture
      // and startup before the main window receives its lifecycle event.
      const nativeBusy = await getMeetingAudioCaptureBusy();
      if (nativeBusy || captureBusyRef.current || isCaptureBusy()) {
        presentDeliveryRecoveryNotice({ message: 'Stop recording first before running setup.', retryable: false });
        return;
      }
    } catch {
      presentDeliveryRecoveryNotice({ message: 'Could not check recording state. Try running setup again.', retryable: false });
      return;
    } finally {
      setupRequestPendingRef.current = false;
    }
    // Close admission synchronously, before React commits setup and removes
    // the hotkey listeners: an already queued callback must not start capture.
    setupAdmittedRef.current = true;
    setIsSettingsOpen(false);
    setIsPaletteOpen(false);
    resetOnboarding();
    setOnboardingState('needed');
  }, [presentDeliveryRecoveryNotice, isCaptureBusy]);

  // ---- Command palette (⌘K) ----------------------------------------------
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const closeSettingsFromKeyboard = useCallback(() => closeSettings('keyboard'), [closeSettings]);
  useSettingsEscape(isSettingsOpen && !isPaletteOpen, closeSettingsFromKeyboard);
  const openSettingsTarget = useCallback((target: Omit<SettingsPageRequest, 'token'>) => {
    if (!mainAppReady) return;
    beginCurrentUiTransition(settingsLatencyView(target.page), 'programmatic');
    setSettingsPageRequest((previous) => ({
      ...target,
      token: (previous?.token ?? 0) + 1,
    }));
    setIsSettingsOpen(true);
  }, [mainAppReady]);
  // A model cue names its page; the gear sends no payload and opens General.
  const openSettingsFromOverlay = useCallback((destination?: { page: string; target?: string }) => {
    if (destination) {
      openSettingsTarget(destination);
      return;
    }
    openSettings('programmatic');
  }, [openSettings, openSettingsTarget]);
  useOpenSettingsListener(openSettingsFromOverlay);

  const saveTranscriptEdit = useCallback<SaveTranscriptEdit>((entry, text, spelling) => {
    const vocabularyEntries = spelling ? addSpelling(settings.vocabularyEntries, spelling) : null;
    if (typeof vocabularyEntries === 'string') return vocabularyEntries;
    if (!history.editEntry(entry, text)) return 'This transcript is no longer available. Close the editor and try again.';
    if (vocabularyEntries && vocabularyEntries !== settings.vocabularyEntries) {
      updateSettings({ vocabularyEntries, customVocabulary: vocabularyPrompt(vocabularyEntries) }, reason => {
        notifyHistoryError(reason === 'storage'
          ? 'The spelling could not be saved to disk. Check available space and retry in Text & vocabulary → Aliases.'
          : 'Transcript edited, but the spelling could not be applied. Check Text & vocabulary → Aliases.');
      });
    }
    return null;
  }, [history.editEntry, settings.vocabularyEntries, updateSettings, notifyHistoryError]);

  const saveLearnedSpellings = useCallback((vocabularyEntries: VocabularyEntry[]) => {
    updateSettings({ vocabularyEntries, customVocabulary: vocabularyPrompt(vocabularyEntries) });
  }, [updateSettings]);
  useLearnedSpellings(mainAppReady, settings.vocabularyEntries, saveLearnedSpellings);

  const openSettingsPage = useCallback((page: string) => {
    openSettingsTarget({ page });
  }, [openSettingsTarget]);

  const runDiscoveryHintAction = useCallback((id: DiscoveryHintId) => {
    discovery.dismissHint(id);
    openSettingsTarget(hintDestination(id));
  }, [discovery.dismissHint, openSettingsTarget]);

  useEffect(() => {
    if (!mainAppReady) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = mainWindowShortcut(event, isEditableTarget(event.target));
      if (!shortcut) return;
      event.preventDefault();
      if (shortcut === 'palette') setIsPaletteOpen((open) => !open);
      else if (shortcut === 'search') { setIsPaletteOpen(false); focusHistorySearch('keyboard'); }
      else if (shortcut === 'settings') { setIsPaletteOpen(false); openSettings('keyboard'); }
      else openSettingsPage('performance');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mainAppReady, focusHistorySearch, openSettings, openSettingsPage]);

  const commands = useMemo<PaletteCommand[]>(() => {
    if (!isPaletteOpen) return [];
    const isRecording = status === 'recording' || status === 'starting';
    const meetingBusy = !['idle', 'failed'].includes(meetings.status.phase);
    const meetingCanStop = ['starting', 'recording'].includes(meetings.status.phase);
    const lastEntry = historyEntries[historyEntries.length - 1];
    // Combined mode does not expose whether this recording began with a hold or
    // double-tap. Do not promise a stop gesture without that ownership state.
    const recordingGesture = status === 'starting' ? undefined
      : status === 'recording'
        ? settings.recordingMode === 'double_tap' ? 'Tap'
          : settings.recordingMode === 'hold_down' ? 'Release' : undefined
        : settings.recordingMode === 'double_tap' ? 'Double-tap' : 'Hold';
    // Like a Mac menu, actions read as short verb phrases ("Paste last") and
    // places as bare names ("Insights") whose Enter verb is Open.
    const items: PaletteCommand[] = [
      ...(!meetingBusy ? [{
        id: 'recording-toggle',
        title: status === 'starting'
          ? 'Cancel dictation'
          : isRecording
            ? 'Stop recording'
            : 'Start dictation',
        hintPrefix: recordingGesture,
        hint: recordingGesture ? dictationKeyLabel(liveTriggerKey) : undefined,
        section: 'Recording',
        icon: 'mic',
        keywords: ['dictate', 'microphone', 'transcribe'],
        run: () => { void (isRecording ? handleStop() : handleStart()); },
      }] : []),
      {
        id: 'meeting-toggle',
        title: meetings.status.phase === 'processing' || meetings.status.phase === 'stopping'
          ? 'Show meeting progress'
          : meetingCanStop
            ? 'Stop meeting'
            : 'Start meeting',
        section: 'Meeting',
        icon: 'meeting',
        keywords: ['system audio', 'call', 'me', 'them', 'record'],
        run: () => {
          closeSettings('programmatic');
          setMainDestination('meetings');
          if (meetings.status.phase === 'processing' || meetings.status.phase === 'stopping') return;
          void (meetingCanStop ? meetings.stop() : meetings.start());
        },
      },
      {
        id: 'app-disable-toggle',
        title: settings.disabled ? 'Enable Murmur' : 'Disable Murmur',
        section: 'Recording',
        icon: 'power',
        keywords: ['pause', 'mute', 'hotkey'],
        run: () => updateSettings({ disabled: !settings.disabled }),
      },
      {
        id: 'transcribe-file',
        title: 'Transcribe file…',
        section: 'Recording',
        icon: 'file',
        keywords: ['file', 'import', 'audio', 'video', 'wav', 'mp3', 'm4a', 'mp4', 'mov'],
        run: () => { void pickMediaFiles(); },
      },
      {
        id: 'paste-last',
        title: 'Paste last',
        section: 'History',
        icon: 'paste',
        keywords: ['clipboard', 'again', 'recover', 'retry', 'delivery'],
        hint: pasteLastShortcutLabel(livePasteLast.shortcut),
        run: () => { void retryLastDelivery(); },
      },
      {
        id: 'history-search',
        title: 'Search transcripts',
        section: 'History',
        icon: 'search',
        keywords: ['find', 'filter', 'history'],
        run: focusHistorySearch,
      },
      // Offered only when there is something to act on, so no row is a dead end.
      ...(lastEntry ? [{
        id: 'history-copy-last',
        title: 'Copy last',
        section: 'History',
        icon: 'copy',
        keywords: ['clipboard', 'again', 'transcript'],
        run: async () => {
          await navigator.clipboard.writeText(lastEntry.text).catch(() => {});
        },
      }, {
        id: 'history-export',
        title: 'Export history…',
        section: 'History',
        icon: 'export',
        keywords: ['save', 'download', 'markdown'],
        run: async () => {
          await saveHistoryExport(historyEntries, 'markdown').catch(() => {});
        },
      }] : []),
      // Keep the former navigation names searchable.
      {
        id: 'show-history',
        title: 'Dictations',
        section: 'Navigation',
        actionVerb: 'Open',
        icon: 'home',
        keywords: ['home', 'record', 'main', 'history', 'dictations', 'transcription history'],
        run: () => { closeSettings('programmatic'); setMainDestination('home'); },
      },
      {
        id: 'show-meetings',
        title: 'Meetings',
        section: 'Navigation',
        actionVerb: 'Open',
        icon: 'meeting',
        keywords: ['notetaker', 'meeting transcripts', 'system audio', 'calls', 'me', 'them'],
        run: () => { closeSettings('programmatic'); setMainDestination('meetings'); },
      },
      {
        id: 'show-insights',
        title: 'Insights',
        section: 'Navigation',
        actionVerb: 'Open',
        icon: 'insights',
        keywords: ['stats', 'statistics', 'usage', 'words', 'streak', 'pace'],
        run: () => { closeSettings('programmatic'); setMainDestination('insights'); },
      },
      {
        id: 'settings-shortcuts',
        // The Settings heading names the place, so titles carry the page alone.
        title: 'Keyboard shortcuts',
        section: 'Settings',
        actionVerb: 'Open',
        icon: 'keyboard',
        keywords: ['settings', 'hotkeys', 'bindings', 'keys'],
        run: () => openSettingsPage('shortcuts'),
      },
      ...SETTINGS_CATEGORIES.map((category) => ({
        id: `settings-${category.id}`,
        title: category.label,
        section: 'Settings',
        actionVerb: 'Open',
        icon: category.icon,
        keywords: ['settings', 'preferences', 'options'],
        run: () => openSettingsPage(category.id),
      })),
      ...SETTINGS_TOOLS.map((tool) => ({
        id: `settings-${tool.id}`,
        title: tool.label,
        section: 'Tools',
        actionVerb: 'Open',
        icon: tool.icon,
        keywords: tool.id === 'diagnostics'
          ? ['events', 'debug', 'log', 'logs', 'runs', 'performance']
          : ['benchmark', 'models', 'speed', 'accuracy'],
        run: () => openSettingsPage(tool.id),
      })),
      {
        id: 'check-updates',
        title: 'Check for updates',
        section: 'App',
        icon: 'update',
        keywords: ['version', 'upgrade'],
        run: () => { void checkForUpdate(); },
      },
      {
        id: 'about',
        title: 'About Murmur',
        section: 'App',
        icon: 'info',
        keywords: ['version', 'credits'],
        run: () => setShowAbout(true),
      },
      {
        id: 'rerun-setup',
        title: 'Run setup again',
        section: 'App',
        icon: 'setup',
        keywords: ['onboarding', 'permissions', 'wizard', 'assistant', 're-run'],
        run: rerunSetup,
      },
    ];
    return items;
  }, [
    isPaletteOpen, status, historyEntries, settings.disabled, livePasteLast.shortcut, settings.microphone,
    settings.recordingMode, liveTriggerKey,
    settings.smartAutoMicrophoneEnabled, settings.smartAutoApprovedDeviceIds,
    settings.smartAutoPreferredDeviceIds, settings.smartAutoAllowContinuity,
    updateSettings, handleStart, handleStop,
    focusHistorySearch, openSettingsPage, closeSettings, checkForUpdate, setShowAbout, pickMediaFiles,
    meetings, presentDeliveryRecoveryNotice, rerunSetup,
  ]);

  // Matching settings always follow the commands. Saved transcripts are opt-in
  // and come last, so with the setting off those rows are exactly as before.
  const paletteNotchPillInstalled = useNotchPillInstalled(isPaletteOpen);
  const paletteExtraResults = useMemo(() => (query: string) => [
    ...settingsPaletteCommands(query, isMacOSSettingsPlatform(), openSettingsTarget, paletteNotchPillInstalled),
    ...(settings.paletteTranscriptSearch
      ? transcriptPaletteCommands(historyEntries, query, async (text) => {
        await navigator.clipboard.writeText(text).catch(() => {});
      })
      : []),
  ], [settings.paletteTranscriptSearch, historyEntries, openSettingsTarget, paletteNotchPillInstalled]);

  const trash = useTrashManagement(history, meetings, !isSettingsOpen && !isPaletteOpen, notifyHistoryError);

  const dockSuspended = isSettingsOpen || isPaletteOpen || !!trash.returnFocus
    || showAbout || isUpdateDialogOpen || !!completedUpdate;

  const [dismissedExternalErrorKey, setDismissedExternalErrorKey] = useState('');
  const errorPresentation = [
    initError ? {
      key: `initialization:${initError}`,
      message: initError,
      source: 'initialization' as const,
      retryable: false,
    } : null,
    recordingError ? {
      key: `recording:${recordingError}`,
      message: recordingError,
      source: 'recording' as const,
      retryable: recordingCanRetryDelivery,
    } : null,
    deliveryRecoveryNotice ? {
      key: `delivery:${deliveryRecoveryNotice.message}`,
      message: deliveryRecoveryNotice.message,
      source: 'delivery' as const,
      retryable: deliveryRecoveryNotice.retryable,
    } : null,
  ].find((candidate) => candidate !== null && candidate.key !== dismissedExternalErrorKey) ?? null;
  const [deliveryRetryBusy, setDeliveryRetryBusy] = useState(false);

  const dismissMainError = useCallback(() => {
    if (!errorPresentation) return;
    if (errorPresentation.source === 'recording') {
      dismissRecordingError();
      return;
    }
    if (errorPresentation.source === 'delivery') {
      clearDeliveryRecoveryNotice();
      return;
    }
    setDismissedExternalErrorKey(errorPresentation.key);
  }, [clearDeliveryRecoveryNotice, dismissRecordingError, errorPresentation]);

  const retryDeliveryFromBanner = useCallback(() => {
    if (deliveryRetryBusy) return;
    if (errorPresentation?.source === 'recording') dismissRecordingError();
    setDeliveryRetryBusy(true);
    presentDeliveryRecoveryNotice({ message: 'Trying delivery again…', retryable: true });
    void retryLastDelivery()
      .then((result) => presentDeliveryRecoveryNotice({
        message: result.message,
        retryable: canRetryDelivery(result),
      }, 5000))
      .catch(() => presentDeliveryRecoveryNotice({
        message: 'Paste Last did not finish. Try again.',
        retryable: true,
      }, 5000))
      .finally(() => setDeliveryRetryBusy(false));
  }, [
    deliveryRetryBusy,
    dismissRecordingError,
    errorPresentation,
    presentDeliveryRecoveryNotice,
  ]);

  if (onboardingState === 'unknown' || modelReady === null) {
    return <div className="h-full min-h-0 bg-background" />;
  }
  if (onboardingState === 'needed') {
    return (
      <main className="main-first-run main-first-run-onboarding">
        <OnboardingFlow
          initialModel={settings.model}
          recordingMode={settings.recordingMode}
          triggerKey={settings.doubleTapKey}
          onComplete={completeOnboarding}
        />
      </main>
    );
  }
  if (modelReady === false) {
    return (
      <main className="main-first-run main-first-run-model">
        <ModelDownloader
          initialModel={settings.model}
          onComplete={markModelReady}
        />
      </main>
    );
  }
  if (!mainWindowVisible) {
    return <div className="h-full min-h-0 bg-background" />;
  }

  return (
    <AppSurface onKeyDown={defaultButtonKeyDown} surface="main" className="main-app-shell relative flex h-full min-h-0 flex-col overflow-hidden bg-background text-on-surface">
      <MainHeader
        navigation={{
          active: mainDestination,
          onNavigate: (destination) => navigateMain(destination, 'pointer'),
          toolsRef: setHistoryTools,
          suspended: !!trash.returnFocus,
        }}
        status={status}
        initialized={initialized}
        recordingDuration={recordingDuration}
        audioLevelRef={audioLevelRef}
        triggerKey={liveTriggerKey}
        recordingMode={settings.recordingMode}
        onRecord={handleStart}
        onStop={handleStop}
        onOpenSettings={() => {
          if (isSettingsOpen) closeSettings('pointer');
          else openSettings('pointer');
        }}
        settingsButtonRef={settingsButtonRef}
        settingsOpen={isSettingsOpen}
        mode={isSettingsOpen ? 'settings' : 'main'}
        buildBadge={PERFORMANCE_BUILD_BADGE}
        meetingPhase={meetings.status.phase}
        meetingElapsedMs={meetings.status.elapsedMs}
        showRecordControls={false}
        showStatusChip={mainDestination !== 'home' && (mainDestination !== 'meetings' || !['starting', 'recording', 'stopping', 'processing'].includes(meetings.status.phase))}
        updateIndicator={!INTERNAL_BENCHMARK_BUILD ? (
          <UpdateIndicator
            status={updateStatus}
            onDownload={startDownload}
            onRestart={restartUpdate}
            onOpen={showAvailableUpdate}
            onRetryCheck={() => void checkForUpdate()}
          />
        ) : undefined}
      />

      <PermissionsBanner microphoneInHome={mainDestination === 'home' && !isSettingsOpen} />

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <main
          aria-hidden={isSettingsOpen}
          {...(isSettingsOpen ? { inert: '' } : {})}
          className={`${isSettingsOpen || settingsMounted ? 'ui-persistent-surface ' : ''}absolute inset-0 flex min-h-0 flex-col overflow-hidden ${isSettingsOpen ? 'pointer-events-none opacity-0' : 'opacity-100'}`}
        >
          <div className="flex min-h-0 flex-1 overflow-hidden" {...(trash.returnFocus ? { inert: '' } : {})}>
            <div className="main-dashboard-workspace flex flex-col">
              <div className="min-h-0 flex-1">
              {mainDestination === 'home' ? (
                <HomeDashboard
                  historyTools={historyTools}
                  historyEntries={historyEntries}
                  onClearHistory={trash.clearDictations}
                  onDeleteHistoryEntries={trash.moveDictations}
                  trashCount={trash.items.length}
                  dictationTrashCount={trash.dictationCount}
                  onOpenTrash={trash.openFromHistory}
                  onSaveEdit={saveTranscriptEdit}
                  onToggleHistoryPinned={togglePinned}
                  focusSearchToken={historySearchToken}
                  onTranscribeFile={pickMediaFiles}
                  inputSuspended={dockSuspended}
                  onSelectInput={input => {
                    if (dockSuspended || captureBusyRef.current || isCaptureBusy()) return;
                    // Native standby also reports busy. Save the next input without
                    // cancelling a startup that hasn't reached this window yet.
                    updateSettings(input, undefined, { nextRecordingOnly: true });
                  }}
                  onInputSettings={() => openSettingsTarget({ page: 'recording', target: 'microphone' })}
                  status={status}
                  microphonePermission={microphonePermission}
                  initialized={initialized}
                  recordingDuration={recordingDuration}
                  audioLevelRef={audioLevelRef}
                  smartDestinationStatus={smartDestinationStatus}
                  smartDestinationAppName={smartDestinationAppName}
                  settings={settings}
                  triggerKey={liveTriggerKey}
                  meetings={meetings}
                  onRecord={handleStart}
                  onStop={handleStop}
                />
              ) : mainDestination === 'meetings' ? (
                <section className="main-secondary-view" aria-labelledby="meetings-view-title">
                  <MeetingsPanel meetings={meetings} historyTools={historyTools} windowedTranscript={settings.meetingWindowedTranscript}
                    onInputSettings={() => openSettingsTarget({ page: 'recording', target: 'microphone' })}
                    playbackBusy={status !== 'idle'}
                    trashCount={trash.items.length} meetingTrashCount={trash.meetingCount}
                    onOpenTrash={trash.openFromMeetings}
                    onTrashMeeting={trash.moveMeeting} onClearMeetings={trash.clearMeetings} />
                </section>
              ) : (
                <InsightsView
                  statsVersion={combinedStatsVersion}
                  dailyWordGoal={settings.dailyWordGoal}
                  onDailyWordGoalChange={(dailyWordGoal) => updateSettings({ dailyWordGoal })}
                  showPersonalBests={settings.showPersonalBests}
                  onShowPersonalBestsChange={(showPersonalBests) => updateSettings({ showPersonalBests })}
                  historyEntries={historyEntries}
                  showDictationHours={settings.showDictationHours}
                  onShowDictationHoursChange={(showDictationHours) => updateSettings({ showDictationHours })}
                  showPaceTrend={settings.showPaceTrend}
                  onShowPaceTrendChange={(showPaceTrend) => updateSettings({ showPaceTrend })}
                />
              )}
              </div>
              {trash.undo.action && (
                <MainErrorBanner tone="notice"
                  message={trash.undo.action.kind === 'dictation' ? 'Dictation moved to Trash' : 'Meeting moved to Trash'}
                  actionLabel="Undo" onAction={trash.undo.undo}
                  interaction={{
                    onPointerEnter: () => trash.undo.setPaused('pointer', true),
                    onPointerLeave: () => trash.undo.setPaused('pointer', false),
                    onFocus: () => trash.undo.setPaused('focus', true),
                    onBlur: (event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) trash.undo.setPaused('focus', false);
                    },
                  }} />
              )}
            </div>
          </div>

          {errorPresentation && (
            <MainErrorBanner
              message={errorPresentation.message}
              onDismiss={dismissMainError}
              actionLabel={errorPresentation.retryable ? 'Try again' : undefined}
              actionBusy={deliveryRetryBusy}
              onAction={errorPresentation.retryable ? retryDeliveryFromBanner : undefined}
            />
          )}

          {trash.returnFocus && (
            <TrashView items={trash.items} loading={trash.loading} error={trash.error}
              onRestore={trash.restore} onDelete={trash.deleteNow} onEmpty={trash.empty}
              onClose={trash.close} returnFocus={trash.returnFocus} />
          )}

          {fileTranscription.isDragging && (
            <div className="pointer-events-none absolute inset-3 z-40 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/90 backdrop-blur-sm">
              <div className="text-center">
                <span className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-primary/10 text-2xl text-on-surface">↓</span>
                <p className="text-base font-semibold text-on-surface">Drop to transcribe</p>
                <p className="mt-1 text-xs text-on-surface-variant">WAV, MP3, M4A, MP4, and MOV files</p>
              </div>
            </div>
          )}

          <FileTranscriptionToasts
            queue={fileTranscription.queue}
            error={fileTranscription.error}
            onCancel={fileTranscription.cancel}
            onDismiss={fileTranscription.dismiss}
          />
        </main>

        {(isSettingsOpen || settingsMounted) && (
          <section
            aria-hidden={!isSettingsOpen}
            {...(!isSettingsOpen ? { inert: '' } : {})}
            className={`ui-persistent-surface absolute inset-0 flex min-h-0 overflow-hidden ${isSettingsOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
          >
            <SettingsSurfaceActiveContext.Provider value={isSettingsOpen}>
              {/* Same size and background as the panel, so nothing shows through or jumps. */}
              {settingsPanel ? (
              <settingsPanel.SettingsPanel
                settings={settings}
                onUpdateSettings={updateSettings}
                initialized={initialized}
                status={status}
                onResetStats={handleResetStats}
                countExpiredTranscripts={countExpiredTranscripts}
                onRerunSetup={rerunSetup}
                accessibilityGranted={accessibilityGranted}
                lidState={lidState}
                onCheckForUpdate={checkForUpdate}
                onDownloadUpdate={startDownload}
                onRestartUpdate={restartUpdate}
                onOpenUpdate={showAvailableUpdate}
                updateStatus={updateStatus}
                configureError={configureError}
                pageRequest={settingsPageRequest}
                onLatencyViewChange={trackSettingsView}
                activeRef={settingsActiveRef}
              />
              ) : (
                <div className="min-h-0 flex-1 bg-background" aria-hidden="true" />
              )}
            </SettingsSurfaceActiveContext.Provider>
          </section>
        )}
      </div>

      <CommandPalette
        isOpen={isPaletteOpen}
        onClose={() => setIsPaletteOpen(false)}
        commands={commands}
        extraResults={paletteExtraResults}
        searchesTranscripts={settings.paletteTranscriptSearch}
      />

      {discovery.activeHint
        && !errorPresentation
        && !trash.undo.action
        && fileTranscription.queue.length === 0
        && !fileTranscription.error && (
        <DiscoveryHintToast
          hint={discovery.activeHint}
          onAction={runDiscoveryHintAction}
          onDismiss={discovery.dismissHint}
        />
      )}

      <AboutModal
        isOpen={showAbout}
        onClose={() => setShowAbout(false)}
      />
      {!completedUpdate && (
        <UpdateModal
          status={isUpdateDialogOpen ? updateStatus : { phase: 'idle' }}
          onDownload={startDownload}
          onRetryCheck={() => void checkForUpdate()}
          onRestart={restartUpdate}
          onDismiss={dismissUpdate}
        />
      )}
      <WhatsNewModal
        update={completedUpdate}
        onDismiss={dismissCompletedUpdate}
      />
    </AppSurface>
  );
}

export default App;
