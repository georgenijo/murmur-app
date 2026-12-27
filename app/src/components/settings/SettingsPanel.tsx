import { NO_TEXT_ASSIST } from '../../lib/textAssist';
import { ChevronLeft, Download, Search, TriangleAlert, X } from 'lucide-react';
import { useSettingsAdvanced } from '../../lib/hooks/useSettingsAdvanced';
import { ADVANCED_TARGETS, visibleSettingsTarget } from './settingsDisclosureRouting';
import { SettingsChevron } from './SettingsChevron';
import { SettingsDisclosureContext } from './SettingsLayout';
import { SettingsRow } from './SettingsRow';
import { Button } from '../ui/FormControls';
import { NumberField } from '../ui/NumberField';
import { MiddleTruncate } from "../ui/middle-truncate";
import { defaultButtonKeyDown } from '../../lib/defaultButton';
import { isEditableTarget } from '../../lib/keyboardShortcuts';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useId } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import {
  selectedDeviceExists,
} from '../../lib/audioDevices';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  AUTO_STOP_SILENCE_OPTIONS,
  AVAILABLE_MODEL_OPTIONS,
  DEFAULT_SETTINGS,
  IDLE_TIMEOUT_OPTIONS,
  LANGUAGE_OPTIONS,
  RECORDING_MODE_OPTIONS,
  dictationKeyLabel,
  effectivePasteLastShortcut,
  effectiveTriggerKey,
  isFunctionDictationKey,
  GLOBE_DICTATION_KEY,
  pasteLastShortcutConflict,
  pasteLastShortcutLabel,
  type DictationKey,
  type LidState,
  type PasteLastShortcut,
  type PasteLastSlot,
  type RecordingMode,
  type Settings,
} from '../../lib/settings';
import { KeyRecorder } from '../ui/KeyRecorder';
import { isModifierKeyId } from '../../lib/keys';
import { setPasteLastShortcut } from '../../lib/deliveryRecovery';
import { useVocabScan } from '../../lib/hooks/useVocabScan';
import { useAudioInputInventory } from '../../lib/hooks/useAudioInputInventory';
import { modelInstallInProgress, modelNeedsRepair, modelStatusLabel, useModelRuntimeCatalog } from '../../lib/modelRuntime';
import {
  modelGuidanceSummary,
  modelMemoryWarning,
  useModelHardwareGuidance,
} from '../../lib/modelHardwareGuidance';
import {
  correlatedModelDownloadAttempt,
  modelDownloadLabel,
  modelDownloadPercent,
  type ModelDownloadProgress,
} from '../../lib/modelDownload';
import { TranscriptionModelStorage } from './TranscriptionModelStorage';
import type { DictationStatus } from '../../lib/types';
import { UpdateIndicator } from '../UpdateIndicator';
import type { UpdateStatus } from '../../lib/updater';
import {
  downloadModel as downloadModelCommand,
  requestAccessibilityPermission,
} from '../../lib/dictation';
import { useNotchPillInstalled } from '../../lib/hooks/useNotchPillInstalled';
import { accessibilityOutcomeMessage, permissionErrorMessage } from '../../lib/permissionOutcome';
import { beginCurrentUiTransition, useUiLatencyDestination } from '../../lib/uiLatency';
import { Select } from '../ui/Select';
import { goalOptions } from '../home/DailyGoalCard';
import { sanitizeDailyWordGoal } from '../../lib/dailyGoal';
import { HistoryRetentionSetting } from './HistoryRetentionSetting';
import { KeepRecordingsSetting } from './KeepRecordingsSetting';
import type { HistoryRetentionDays } from '../../lib/history';
import { INTERNAL_BENCHMARK_BUILD } from '../../lib/buildFlavor';
import { playSoundCue, type SoundCue } from '../../lib/soundCues';
import { AppearanceSettings } from './AppearanceSettings';
import { PerformanceLab } from './PerformanceLab';
import { MicrophoneInputTest } from './MicrophoneInputTest';
import { MeetingDiarizationSettings } from './MeetingDiarizationSettings';
import { SmartAutoStopSettings } from './SmartAutoStopSettings';
import { StreamingVadSettings } from './StreamingVadSettings';
import { OverlayCalibrationControl } from './OverlayCalibrationControl';
import { SettingsSection } from './SettingsSection';
import { SettingsBranch } from './SettingsBranch';
import { SettingsEditorsWindow, type SettingsEditorTab } from './SettingsEditorsWindow';
import { useSettingsSurfaceActive } from './SettingsSurfaceContext';
import {
  AI_DETAIL_PAGES,
  SETTINGS_CATEGORIES,
  SETTINGS_TOOLS,
  isMacOSSettingsPlatform,
  resolvePage,
  searchPageIcon,
  searchPageLabel,
  searchSettingsItems,
  settingsSearchTokens,
  settingsLatencyView,
  type SettingsPageRequest,
} from './settingsPages';
import { SettingsCallout, SettingsDisclosure, SettingsGroup } from './SettingsLayout';
import {
  DiagnosticsWorkspace,
  type DiagnosticsTab,
} from '../log-viewer/DiagnosticsWorkspace';
import { SettingToggle } from './SettingToggle';
import { openCalendarPreferences } from '../../lib/calendar';
import {
  KeyboardShortcutsSettings,
  type GlobalShortcutId,
  type ShortcutOwnerDestination,
} from './KeyboardShortcutsSettings';
import { InlineNotice } from '../ui/Notice';

function PasteDelaySlider({ value, onCommit }: { value: number; onCommit: (value: number) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const dragRef = useRef<{ pointerId: number; value: number } | null>(null);
  const committedRef = useRef(value);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  useEffect(() => {
    committedRef.current = value;
    if (!dragRef.current) setDraft(value);
  }, [value]);

  const commit = (next: number) => {
    if (next === committedRef.current) return;
    committedRef.current = next;
    commitRef.current(next);
  };
  const flushDrag = () => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    commit(drag.value);
  };

  useEffect(() => {
    const finishPointer = (event: PointerEvent) => {
      if (dragRef.current?.pointerId === event.pointerId
        && (event.type === 'pointercancel' || event.button === 0)) flushDrag();
    };
    window.addEventListener('pointerup', finishPointer);
    window.addEventListener('pointercancel', finishPointer);
    window.addEventListener('blur', flushDrag);
    return () => {
      window.removeEventListener('pointerup', finishPointer);
      window.removeEventListener('pointercancel', finishPointer);
      window.removeEventListener('blur', flushDrag);
      // Navigation/cancellation saves the last visible draft once as well.
      flushDrag();
    };
  }, []);

  return (
    <div className="settings-field">
      <div className="flex items-center justify-between">
        <label htmlFor={id} className="text-xs text-on-surface-variant">Paste delay</label>
        <span className="text-xs font-medium text-on-surface">{draft}ms</span>
      </div>
      <input
        type="range"
        min={0}
        max={500}
        step={10}
        id={id}
        value={draft}
        aria-valuetext={`${draft} milliseconds`}
        onPointerDown={(event) => {
          if (event.button === 0 && event.isPrimary && !dragRef.current) {
            dragRef.current = { pointerId: event.pointerId, value: Number(event.currentTarget.value) };
          }
        }}
        onLostPointerCapture={(event) => {
          if (dragRef.current?.pointerId === event.pointerId) flushDrag();
        }}
        onBlur={flushDrag}
        onChange={(event) => {
          const next = Number(event.target.value);
          setDraft(next);
          if (dragRef.current) dragRef.current.value = next;
          else commit(next);
        }}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-surface-container-highest accent-primary"
      />
      <p className="text-xs text-on-surface-variant">Raise if text lands in the wrong window.</p>
    </div>
  );
}

function VadSensitivitySlider({
  value,
  onPreview,
  onCommit,
}: {
  value: number;
  onPreview: (value: number) => void;
  onCommit: (value: number) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (next: number) => { if (next !== value) onCommit(next); };
  return (
    <>
      <label htmlFor={id} className="sr-only">Sensitivity</label>
      <input
        type="range"
        min="0"
        max="100"
        step="5"
        id={id}
        value={draft}
        aria-valuetext={draft === 0 ? 'Off' : `${draft} percent`}
        onChange={(event) => {
          const next = Number(event.target.value);
          setDraft(next);
          onPreview(next);
        }}
        onPointerUp={(event) => commit(Number(event.currentTarget.value))}
        onKeyUp={(event) => commit(Number(event.currentTarget.value))}
        onBlur={(event) => commit(Number(event.currentTarget.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-surface-container-highest accent-primary"
      />
    </>
  );
}

// Page registry lives in settingsPages.ts; re-exported for existing importers.
export { SETTINGS_CATEGORIES, SETTINGS_TOOLS, resolvePage, settingsLatencyView };
export type { SettingsPageRequest };

interface SettingsPanelProps {
  settings: Settings;
  onUpdateSettings: (updates: Partial<Settings>) => void;
  initialized: boolean;
  status: DictationStatus;
  onResetStats: () => void;
  /** Transcripts an automatic-deletion window would remove now (for its confirmation). */
  countExpiredTranscripts?: (days: HistoryRetentionDays) => number;
  onRerunSetup: () => void;
  accessibilityGranted: boolean | null;
  onCheckForUpdate: () => Promise<void>;
  onDownloadUpdate: () => void;
  onRestartUpdate: () => void;
  onOpenUpdate: () => void;
  updateStatus: UpdateStatus;
  configureError: string | null;
  /** External navigation request. The token makes a repeat request for the
   *  page you are already on still register. */
  pageRequest?: SettingsPageRequest | null;
  onLatencyViewChange?: (view: string) => void;
  /** Stable ref avoids re-rendering the warm Settings tree when its surface is hidden. */
  activeRef?: React.RefObject<boolean>;
  /** The MacBook lid, for the lid-closed keys. `unknown` on Macs without one. */
  lidState?: LidState;
}

interface SettingTargetRequest {
  id: string;
}

function settingTargetRequest(id: string | undefined): SettingTargetRequest | null {
  return id === undefined ? null : { id };
}

export { isMacOSSettingsPlatform };

/** Marks the key that works right now, when lid-closed keys are on. */
function KeyModeInUse({ active }: { active: boolean }) {
  if (!active) return null;
  return <span className="key-mode-in-use"><span className="key-mode-in-use-dot" aria-hidden="true" />In use</span>;
}

function TriggerKeyNotes({ triggerKey, lidClosed = false }: { triggerKey: DictationKey; lidClosed?: boolean }) {
  if (triggerKey === GLOBE_DICTATION_KEY) {
    return lidClosed
      ? <p className="settings-row-description">Most external keyboards have no 🌐 key. Apple’s Magic Keyboard does.</p>
      : (
        <p className="settings-row-description" data-testid="globe-key-hint">
          The mic opens while Fn is held so the first word isn't lost; audio from presses that don't start a dictation is discarded. If Fn also opens the emoji picker or switches input source, set System Settings › Keyboard › “Press 🌐 key to” to “Do Nothing”.
        </p>
      );
  }
  if (isFunctionDictationKey(triggerKey)) {
    return <p className="text-[length:var(--ui-font-caption)] text-on-surface-variant">May need Fn on Apple keyboards. The key keeps its normal action.</p>;
  }
  if (!isModifierKeyId(triggerKey)) {
    return <p className="text-[length:var(--ui-font-caption)] text-on-surface-variant">The key keeps its normal action.</p>;
  }
  return null;
}

function SettingsNavIcon({ icon }: { icon: string }) {
  const paths: Record<string, React.ReactNode> = {
    general: <><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z" /></>,
    recording: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" /></>,
    delivery: <><rect x="5" y="4" width="14" height="16" rx="2" /><path d="m9 12 2 2 4-5" /></>,
    meetings: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /></>,
    text: <><path d="M5 5h14M8 5v14M5 19h6M15 10h4M15 14h4" /></>,
    ai: <><circle cx="12" cy="12" r="3" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l3 3M16 16l3 3M19 5l-3 3M8 16l-3 3" /></>,
    appearance: <><path d="M12 3a9 9 0 1 0 9 9c0-1.1-.9-2-2-2h-1.5A2.5 2.5 0 0 1 15 7.5V5c0-1.1-.9-2-2-2Z" /><circle cx="8" cy="12" r="1" /><circle cx="10" cy="7" r="1" /></>,
    performance: <><path d="M4 18V9M10 18V5M16 18v-7M22 18V3" /></>,
    diagnostics: <><path d="M4 4h16v16H4zM8 9h8M8 13h5M8 17h3" /></>,
  };
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden="true">
      {paths[icon]}
    </svg>
  );
}

export function effectiveAutoPaste(settings: Pick<Settings, 'autoPaste' | 'saveTranscript' | 'saveAudio'>): boolean {
  return settings.autoPaste && !settings.saveTranscript && !settings.saveAudio;
}

export function autoPasteDeliveryDescription(settings: Pick<Settings, 'autoPaste' | 'saveTranscript' | 'saveAudio'>): string {
  if (!settings.saveTranscript && !settings.saveAudio) {
    return 'Always copied to clipboard. Also paste into active app.';
  }
  return settings.autoPaste
    ? 'Always copied to clipboard. Auto-paste is paused.'
    : 'Always copied to clipboard. Auto-paste is off.';
}

export function fileOutputDeliveryDescription(settings: Pick<Settings, 'autoPaste'>): string {
  return settings.autoPaste
    ? 'Auto-paste is paused.'
    : 'Auto-paste stays off.';
}

/** Marks each query word, since search matches words in any order. */
function highlightSettingsMatch(text: string, query: string) {
  const tokens = settingsSearchTokens(query);
  if (tokens.length === 0) return text;
  const lower = text.toLocaleLowerCase();
  const marked = new Array<boolean>(text.length).fill(false);
  for (const token of tokens) {
    for (let next = lower.indexOf(token); next >= 0; next = lower.indexOf(token, next + token.length)) {
      marked.fill(true, next, next + token.length);
    }
  }
  const parts = [];
  let offset = 0;
  while (offset < text.length) {
    let end = offset;
    while (end < text.length && marked[end] === marked[offset]) end++;
    const chunk = text.slice(offset, end);
    parts.push(marked[offset] ? <mark key={offset} className="settings-search-match">{chunk}</mark> : chunk);
    offset = end;
  }
  return parts;
}

export const SettingsPanel = memo(function SettingsPanel({
  settings,
  onUpdateSettings,
  initialized,
  status,
  onResetStats,
  countExpiredTranscripts,
  onRerunSetup,
  accessibilityGranted,
  onCheckForUpdate,
  onDownloadUpdate,
  onRestartUpdate,
  onOpenUpdate,
  updateStatus,
  configureError,
  pageRequest = null,
  onLatencyViewChange,
  activeRef,
  lidState = 'unknown',
}: SettingsPanelProps) {
  const { models: runtimeModels, byName: runtimeByName } = useModelRuntimeCatalog();
  const settingsSurfaceActive = useSettingsSurfaceActive();
  const macOSSettingsPlatform = isMacOSSettingsPlatform();
  const [activeCat, setActiveCat] = useState<string>(() => resolvePage(pageRequest?.page));
  const [advancedOpen, setAdvancedOpen] = useSettingsAdvanced(activeCat);
  const backgroundRef = useRef<HTMLDivElement>(null);
  const editorOpenerRef = useRef<HTMLElement | null>(null);
  const [appliedRequestToken, setAppliedRequestToken] = useState(pageRequest?.token);
  const [diagnosticsWindowError, setDiagnosticsWindowError] = useState<string | null>(null);
  const [calendarSettingsError, setCalendarSettingsError] = useState<string | null>(null);
  const [calendarDetailsOpen, setCalendarDetailsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [editorTab, setEditorTab] = useState<SettingsEditorTab | null>(pageRequest?.editorTab ?? null);
  const revealedTargetRef = useRef<SettingTargetRequest | null>(null);
  const [targetRequest, setTargetRequest] = useState<SettingTargetRequest | null>(() => (
    settingTargetRequest(pageRequest?.target)
  ));
  const [shortcutReturnFocus, setShortcutReturnFocus] = useState<GlobalShortcutId | null>(null);
  const latencyView = editorTab
    ? `settings.${activeCat}.editor.${editorTab}`
    : `settings.${activeCat}`;
  useUiLatencyDestination(activeRef?.current === false ? null : latencyView);
  useLayoutEffect(() => {
    onLatencyViewChange?.(latencyView);
  }, [latencyView, onLatencyViewChange]);
  const notchPillInstalled = useNotchPillInstalled(true, activeRef);
  const searchResults = useMemo(
    () => searchSettingsItems(searchQuery, macOSSettingsPlatform, notchPillInstalled),
    [macOSSettingsPlatform, notchPillInstalled, searchQuery],
  );
  const searchSpansPages = new Set(searchResults.map((result) => searchPageLabel(result.page))).size > 1;
  useEffect(() => {
    if (!pageRequest || pageRequest.token === appliedRequestToken) return;
    setAppliedRequestToken(pageRequest.token);
    setActiveCat(resolvePage(pageRequest.page));
    setEditorTab(pageRequest.editorTab ?? null);
    setSearchQuery('');
    setTargetRequest(settingTargetRequest(pageRequest.target));
    setShortcutReturnFocus(null);
  }, [pageRequest, appliedRequestToken]);
  const [version, setVersion] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [compactSearchOpen, setCompactSearchOpen] = useState(false);
  const searchId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const railSearchRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const generalShortcutsButtonRef = useRef<HTMLButtonElement>(null);
  const aiTranscriptionButtonRef = useRef<HTMLButtonElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const restoreAiFocusRef = useRef(false);
  const detailBackRef = useRef<{ label: string; onBack: () => void } | null>(null);
  const restoreGeneralShortcutsFocusRef = useRef(false);
  const confirmResetTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    backgroundRef.current?.toggleAttribute('inert', editorTab !== null);
  }, [editorTab]);
  useEffect(() => { void getVersion().then(setVersion); }, []);
  const visibleTargetId = targetRequest ? visibleSettingsTarget(targetRequest.id, settings) : null;
  // Reset for navigation only; disclosure changes must preserve the reader's place.
  useLayoutEffect(() => {
    if (editorTab || targetRequest) return;
    revealedTargetRef.current = null;
    contentRef.current?.scrollTo({ top: 0 });
  }, [activeCat, editorTab, targetRequest]);
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    if (editorTab) return;
    if (!targetRequest) return;
    if (revealedTargetRef.current === targetRequest) return;
    const id = visibleTargetId!;
    if (id === 'meeting-calendar' && settings.meetingSuggestionsEnabled && !calendarDetailsOpen) {
      setCalendarDetailsOpen(true);
      return;
    }
    if (ADVANCED_TARGETS[activeCat]?.includes(id) && !advancedOpen) {
      setAdvancedOpen(true);
      return;
    }
    revealedTargetRef.current = targetRequest;
    // Wait for the folding clip to finish before centering the destination.
    let flashed: HTMLElement | null = null;
    const flash = () => {
      const target = Array.from(content.querySelectorAll<HTMLElement>('[data-setting-target]'))
        .find(element => element.dataset.settingTarget === id);
      // Wait for the disclosure's visible layout before starting its pulse.
      if (!target || getComputedStyle(target).visibility === 'hidden') return;
      flashed = target;
      target.scrollIntoView({ block: 'center' });
      target.classList.remove('settings-target-flash');
      void target.offsetWidth;
      target.classList.add('settings-target-flash');
    };
    flash();
    // Folding children apply visibility in their own frame/layout update.
    // Land after that commit even with Reduce Motion (no transition timer).
    const layoutDeadline = performance.now() + 500;
    const landAfterLayout = () => {
      if (!flashed) flash();
      if (!flashed && performance.now() < layoutDeadline) {
        layoutFrame = requestAnimationFrame(landAfterLayout);
        return;
      }
      flashed?.scrollIntoView({ block: 'center' });
    };
    let layoutFrame = requestAnimationFrame(() => {
      layoutFrame = requestAnimationFrame(landAfterLayout);
    });
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    // Recenter after layout settles without restarting #848's two pulses.
    const reveal = reducedMotion ? null : window.setTimeout(() => flashed?.scrollIntoView({ block: 'center' }), 320);
    const timeout = window.setTimeout(() => flashed?.classList.remove('settings-target-flash'), 1300);
    return () => {
      cancelAnimationFrame(layoutFrame);
      if (reveal !== null) window.clearTimeout(reveal);
      window.clearTimeout(timeout);
      flashed?.classList.remove('settings-target-flash');
    };
  }, [activeCat, editorTab, targetRequest, visibleTargetId, advancedOpen, setAdvancedOpen, calendarDetailsOpen, settings.meetingSuggestionsEnabled]);
  useLayoutEffect(() => {
    if (activeCat !== 'shortcuts' || shortcutReturnFocus === null) return;
    contentRef.current
      ?.querySelector<HTMLButtonElement>(`[data-shortcut-id="${shortcutReturnFocus}"] button`)
      ?.focus();
  }, [activeCat, shortcutReturnFocus]);
  useLayoutEffect(() => {
    if (activeCat !== 'general' || !restoreGeneralShortcutsFocusRef.current) return;
    restoreGeneralShortcutsFocusRef.current = false;
    generalShortcutsButtonRef.current?.focus();
  }, [activeCat]);
  // ⌘[ goes back from a detail page, as in System Settings and Finder. Focus
  // often sits on <body> after a pointer navigation, so listen on the window.
  useEffect(() => {
    if (!settingsSurfaceActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const back = detailBackRef.current;
      if (!back || event.defaultPrevented || event.key !== '[' || !event.metaKey
        || event.shiftKey || event.altKey || event.ctrlKey || isEditableTarget(event.target)) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return;
      event.preventDefault();
      back.onBack();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsSurfaceActive]);
  useEffect(() => {
    if (activeCat !== 'ai' || !restoreAiFocusRef.current) return;
    restoreAiFocusRef.current = false;
    aiTranscriptionButtonRef.current?.focus();
  }, [activeCat]);
  useEffect(() => () => {
    if (confirmResetTimeoutRef.current) clearTimeout(confirmResetTimeoutRef.current);
  }, []);

  const [accessibilityNote, setAccessibilityNote] = useState<string | null>(null);
  const requestAccessibility = () => {
    setAccessibilityNote(null);
    requestAccessibilityPermission()
      .then((outcome) => setAccessibilityNote(accessibilityOutcomeMessage(outcome)))
      .catch((error) => setAccessibilityNote(permissionErrorMessage(error, "Couldn't open the Accessibility request.")));
  };
  const accessibilityNoteRow = accessibilityNote && (
    <p role="status" className="text-[length:var(--ui-font-caption)] text-on-surface-variant">{accessibilityNote}</p>
  );
  const chooseOutputFolder = async () => {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected === 'string') onUpdateSettings({ outputDir: selected });
    } catch {
      // Cancellation leaves the stored folder untouched.
    }
  };

  const vocabScan = useVocabScan(settings.codeVocabLastScan);
  const { scan: doScan } = vocabScan;
  const runVocabScan = useCallback(async (folder: string) => {
    if (!folder) return;
    const summary = await doScan(folder);
    if (summary?.adopted) onUpdateSettings({ codeVocabLastScan: summary });
    else if (summary) onUpdateSettings({ codeVocabLastScan: null });
  }, [doScan, onUpdateSettings]);
  const chooseCodeFolder = async () => {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected !== 'string') return;
      onUpdateSettings({ codeVocabFolder: selected, codeVocabLastScan: null });
      void runVocabScan(selected);
    } catch {
      // Cancellation leaves the stored folder untouched.
    }
  };
  const clearCodeFolder = () => {
    vocabScan.cancel();
    onUpdateSettings({ codeVocabFolder: '', codeVocabLastScan: null });
  };
  const openEditor = useCallback((tab: SettingsEditorTab, opener: HTMLElement) => {
    beginCurrentUiTransition(`settings.${activeCat}.editor.${tab}`, 'pointer');
    editorOpenerRef.current = opener;
    setSearchQuery('');
    setTargetRequest(null);
    setEditorTab(tab);
  }, [activeCat]);
  const closeEditor = useCallback(() => {
    beginCurrentUiTransition(`settings.${activeCat}`, 'programmatic');
    setTargetRequest(null);
    setEditorTab(null);
  }, [activeCat]);

  const popOutDiagnostics = useCallback(async (tab: DiagnosticsTab) => {
    setDiagnosticsWindowError(null);
    try {
      await invoke('show_diagnostics_window', { tab });
    } catch {
      setDiagnosticsWindowError('Diagnostics could not be opened in a separate window.');
    }
  }, []);

  const selectedRuntime = runtimeByName.get(settings.model);
  const modelHardwareGuidance = useModelHardwareGuidance();
  const selectedModelMemoryWarning = modelHardwareGuidance
    ? modelMemoryWarning(modelHardwareGuidance, settings.model)
    : null;
  const modelAvailable = selectedRuntime ? selectedRuntime.installState === 'installed' : null;
  const needsRepair = selectedRuntime ? modelNeedsRepair(selectedRuntime) : false;
  const installRunningElsewhere = selectedRuntime ? modelInstallInProgress(selectedRuntime) : false;
  const [modelDownload, setModelDownload] = useState<
    | { phase: 'idle' }
    | { phase: 'downloading'; progress: ModelDownloadProgress }
    | { phase: 'error'; message: string }
  >({ phase: 'idle' });
  const downloadUnlistenRef = useRef<(() => void) | null>(null);
  const downloadModelRef = useRef<string | null>(null);
  const downloadAttemptRef = useRef<number | null>(null);

  useEffect(() => {
    setModelDownload({ phase: 'idle' });
    downloadModelRef.current = null;
    downloadAttemptRef.current = null;
  }, [settings.model]);
  useEffect(() => () => {
    downloadUnlistenRef.current?.();
    downloadUnlistenRef.current = null;
  }, []);

  const downloadModel = useCallback(async () => {
    const modelName = settings.model;
    downloadModelRef.current = modelName;
    downloadAttemptRef.current = null;
    setModelDownload({ phase: 'downloading', progress: { modelName, received: 0, total: 0, phase: 'downloading' } });
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<ModelDownloadProgress>('download-progress', (event) => {
        const progress = event.payload;
        if (downloadModelRef.current !== modelName) return;
        const attemptId = correlatedModelDownloadAttempt(
          progress,
          modelName,
          downloadAttemptRef.current,
        );
        if (attemptId === undefined) return;
        downloadAttemptRef.current = attemptId;
        setModelDownload({ phase: 'downloading', progress });
      });
      downloadUnlistenRef.current = unlisten;
      await downloadModelCommand(modelName);
      unlisten();
      downloadUnlistenRef.current = null;
      if (downloadModelRef.current === modelName) setModelDownload({ phase: 'idle' });
    } catch (error) {
      unlisten?.();
      downloadUnlistenRef.current = null;
      if (downloadModelRef.current === modelName) setModelDownload({ phase: 'error', message: String(error) });
    } finally {
      if (downloadModelRef.current === modelName) {
        downloadModelRef.current = null;
        downloadAttemptRef.current = null;
      }
    }
  }, [settings.model]);

  const audioInventoryState = useAudioInputInventory(settingsSurfaceActive);
  const audioInventory = audioInventoryState.inventory;
  const audioDevices = audioInventory?.status === 'available' ? audioInventory.devices : [];
  const [previewVadSensitivity, setPreviewVadSensitivity] = useState(settings.vadSensitivity);
  useEffect(() => setPreviewVadSensitivity(settings.vadSensitivity), [settings.vadSensitivity]);


  const [pasteLastShortcutBusy, setPasteLastShortcutBusy] = useState(false);
  const lid = lidState;

  /** Throws a sentence the key field shows when the shortcut can't be used. */
  const updatePasteLastShortcut = async (slot: PasteLastSlot, next: PasteLastShortcut | null) => {
    const conflict = pasteLastShortcutConflict(next);
    if (conflict) throw new Error(conflict);
    const field = slot === 'open' ? 'pasteLastShortcut' : 'pasteLastShortcutLidClosed';
    const before = effectivePasteLastShortcut(settings, lid).shortcut;
    const after = effectivePasteLastShortcut({ ...settings, [field]: next }, lid).shortcut;
    if (before === after) {
      onUpdateSettings({ [field]: next });
      return;
    }
    setPasteLastShortcutBusy(true);
    try {
      // The native command changes the active chord atomically. Persist only
      // after it succeeds, so a registration/permission failure leaves both
      // the listener and the key field on the last working value.
      await setPasteLastShortcut(after);
      onUpdateSettings({ [field]: next });
    } catch (error) {
      throw new Error(String(error).replace(/^Error: /, ''));
    } finally {
      setPasteLastShortcutBusy(false);
    }
  };
  const liveSlot: PasteLastSlot | null = lid === 'unknown'
    ? null
    : settings.lidClosedKeyEnabled && lid === 'closed' ? 'closed' : 'open';
  const liveShortcut = effectivePasteLastShortcut(settings, lid).shortcut;

  const isRecording = status !== 'idle';
  const isDoubleTap = settings.recordingMode === 'double_tap';
  const isBoth = settings.recordingMode === 'both';
  const keyLabel = isBoth ? 'Trigger key' : isDoubleTap ? 'Double-tap key' : 'Hold key';
  const keyHelp = isBoth
    ? 'Hold to record, or double-tap to start and single-tap to stop.'
    : isDoubleTap ? 'Double-tap to start and single-tap to stop.' : 'Hold to start and release to stop.';

  const missingDevice = !settings.smartAutoMicrophoneEnabled
    && settings.microphone !== DEFAULT_SETTINGS.microphone
    && audioInventory?.status === 'available'
    && !selectedDeviceExists(settings.microphone, audioDevices);
  const englishOnly = selectedRuntime ? !selectedRuntime.capabilities.multilingual : true;
  const downloadProgress = modelDownload.phase === 'downloading'
    ? modelDownloadPercent(modelDownload.progress)
    : null;
  const saveToFile = settings.saveTranscript || settings.saveAudio;
  const autoPasteOn = effectiveAutoPaste(settings);

  const resetStats = () => {
    if (confirmReset) {
      if (confirmResetTimeoutRef.current) clearTimeout(confirmResetTimeoutRef.current);
      confirmResetTimeoutRef.current = null;
      setConfirmReset(false);
      onResetStats();
      return;
    }
    setConfirmReset(true);
    confirmResetTimeoutRef.current = setTimeout(() => {
      setConfirmReset(false);
      confirmResetTimeoutRef.current = null;
    }, 3000);
  };

  const openPage = (page: string, trigger: 'pointer' | 'programmatic' = 'pointer') => {
    setCompactSearchOpen(false);
    beginCurrentUiTransition(`settings.${page}`, trigger);
    setActiveCat(page);
    setEditorTab(null);
    setSearchQuery('');
    setTargetRequest(null);
    setShortcutReturnFocus(null);
  };

  const openShortcutOwner = (destination: ShortcutOwnerDestination) => {
    beginCurrentUiTransition(`settings.${destination.page}`, 'pointer');
    setActiveCat(destination.page);
    setEditorTab(null);
    setSearchQuery('');
    setTargetRequest(settingTargetRequest(destination.target));
    setShortcutReturnFocus(destination.shortcutId);
  };

  const returnToShortcuts = () => {
    beginCurrentUiTransition('settings.shortcuts', 'programmatic');
    setActiveCat('shortcuts');
    setEditorTab(null);
    setSearchQuery('');
    setTargetRequest(null);
  };

  const returnToGeneral = () => {
    restoreGeneralShortcutsFocusRef.current = true;
    openPage('general', 'programmatic');
  };

  const returnToAi = () => {
    restoreAiFocusRef.current = true;
    openPage('ai', 'programmatic');
  };

  const openSearchResult = (result: (typeof searchResults)[number], trigger: 'pointer' | 'keyboard') => {
    beginCurrentUiTransition(`settings.${result.page}`, trigger);
    setActiveCat(result.page);
    editorOpenerRef.current = searchRef.current;
    setEditorTab('editorTab' in result ? result.editorTab : null);
    setTargetRequest(settingTargetRequest(result.target));
    setSearchQuery('');
    setCompactSearchOpen(false);
    setShortcutReturnFocus(null);
  };

  // While searching, no page is current: the results own the content pane.
  const navPageIsActive = (page: string) => !searchQuery && (
    page === 'ai'
      ? activeCat === 'ai' || (activeCat.startsWith('ai-'))
      : page === 'general' ? activeCat === 'general' || activeCat === 'shortcuts' : activeCat === page
  );

  const pageTitle = searchQuery ? 'Search' : ({ 'ai-transcription': 'Speech-to-text',
      shortcuts: 'Keyboard shortcuts' } as Record<string, string>)[activeCat]
      ?? searchPageLabel(activeCat);
  // A detail page names its parent with one chevron beside the title, the way
  // System Settings does. The order matches the old stacked buttons' guards.
  const detailBack: { label: string; onBack: () => void } | null = searchQuery ? null
    : activeCat === 'shortcuts' ? { label: 'General', onBack: returnToGeneral }
    : shortcutReturnFocus !== null ? { label: 'Keyboard shortcuts', onBack: returnToShortcuts }
    : (AI_DETAIL_PAGES as readonly string[]).includes(activeCat) ? { label: 'AI & models', onBack: returnToAi }
    : null;
  useLayoutEffect(() => { detailBackRef.current = editorTab ? null : detailBack; });
  return (
    <SettingsDisclosureContext.Provider value={{ open: advancedOpen, setOpen: setAdvancedOpen }}>
    <div onKeyDown={defaultButtonKeyDown} className="settings-workspace flex min-h-0 flex-1 overflow-hidden bg-background text-on-surface">
      <div ref={backgroundRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden" aria-hidden={editorTab ? true : undefined}>
      <aside data-search-open={compactSearchOpen || undefined} className="settings-sidebar flex min-h-0 shrink-0 flex-col overflow-hidden px-3 pb-3 pt-2">
        <button ref={railSearchRef} type="button" className="settings-rail-search" aria-label="Search settings" onClick={() => { setCompactSearchOpen(true); requestAnimationFrame(() => searchRef.current?.focus()); }}><Search aria-hidden="true" /></button>
        <div className="settings-search relative mb-3 block w-full min-w-0 shrink-0">
          <label htmlFor={searchId} className="sr-only">Search all settings</label>
          <Search className="settings-search-icon" aria-hidden="true" />
          <input
            ref={searchRef}
            id={searchId}
            type="search"
            {...NO_TEXT_ASSIST}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setSearchQuery('');
                setCompactSearchOpen(false);
                requestAnimationFrame(() => railSearchRef.current?.focus());
              } else if (event.key === 'Enter' && !event.nativeEvent.isComposing && searchResults.length === 1) {
                event.preventDefault();
                openSearchResult(searchResults[0], 'keyboard');
              }
            }}
            value={searchQuery}
            onChange={(event) => {
              setEditorTab(null);
              setSearchQuery(event.target.value);
            }}
            placeholder="Search"
            className="w-full text-on-surface outline-none placeholder:text-on-surface-variant"
          />
          {searchQuery && (
            <button type="button" onClick={() => { setSearchQuery(''); searchRef.current?.focus(); }} aria-label="Clear settings search" className="settings-search-clear"><X aria-hidden="true" /></button>
          )}
        </div>
        <nav aria-label="Settings pages" className="min-h-0 space-y-0.5 overflow-y-auto">
          {SETTINGS_CATEGORIES.map((category) => {
            const selected = navPageIsActive(category.id);
            return (
              <button
                key={category.id}
                aria-label={category.label}
                title={category.label}
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => openPage(category.id)}
                className={`settings-nav-item flex min-h-8 w-full items-center gap-2.5 px-3 text-left text-[13px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${selected ? 'text-on-surface' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'}`}
              >
                <SettingsNavIcon icon={category.icon} />
                <span className="min-w-0 truncate">{category.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="settings-nav-tools">
          <p className="settings-tools-eyebrow mb-1 px-3">Tools</p>
          {SETTINGS_TOOLS.map((tool) => {
            const selected = !searchQuery && activeCat === tool.id;
            return (
              <button
                key={tool.id}
                aria-label={tool.label}
                title={tool.label}
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => openPage(tool.id)}
                className={`settings-nav-item flex min-h-8 w-full items-center gap-2.5 px-3 text-left text-[13px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${selected ? 'text-on-surface' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'}`}
              >
                <SettingsNavIcon icon={tool.icon} />
                <span className="truncate">{tool.label}</span>
              </button>
            );
          })}
        </div>
      </aside>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="settings-content-topbar" data-detail={detailBack ? 'true' : undefined}>
          {detailBack && (
            <button
              ref={backButtonRef}
              type="button"
              onClick={detailBack.onBack}
              aria-label={`Back to ${detailBack.label}`}
              title={`Back to ${detailBack.label} (⌘[)`}
              className="settings-back-btn"
            >
              <ChevronLeft aria-hidden="true" />
            </button>
          )}
          <h1 className="settings-page-title">{pageTitle}</h1>
        </header>
        <div
          ref={contentRef}
          data-testid="settings-content"
          className="min-h-0 min-w-0 flex-1 overflow-y-auto"
        >
          <div className="settings-content-container">
          {configureError && <InlineNotice tone="error" className="mb-4">{configureError}</InlineNotice>}
          {searchQuery ? (
            <section aria-label="Settings search results" className="settings-search-results">
              {searchResults.length === 0 ? (
                <p className="settings-search-empty">No results</p>
              ) : (
                <>
                  <h2 className="settings-group-heading">
                    {searchResults.length} {searchResults.length === 1 ? 'result' : 'results'}
                  </h2>
                  <div className="settings-search-list">
                    {searchResults.map((result) => {
                      const pageLabel = searchPageLabel(result.page);
                      // A page name earns its place only when results span pages and the title doesn't already say it.
                      const showPage = searchSpansPages && result.title !== pageLabel;
                      const detailId = `${searchId}-${result.page}-${result.target}`;
                      return (
                        <button
                          key={`${result.page}-${result.title}`}
                          type="button"
                          title={result.detail}
                          aria-label={result.title === pageLabel ? result.title : `${result.title}, ${pageLabel}`}
                          aria-describedby={detailId}
                          onClick={(event) => openSearchResult(result, event.detail === 0 ? 'keyboard' : 'pointer')}
                          className="settings-search-result"
                        >
                          <SettingsNavIcon icon={searchPageIcon(result.page)} />
                          <span className="settings-search-result-title">{highlightSettingsMatch(result.title, searchQuery)}</span>
                          {showPage && <span className="settings-search-result-page">{pageLabel}</span>}
                          <span id={detailId} hidden>{result.detail}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </section>
          ) : (
          <div className="settings-page">
          <KeyboardShortcutsSettings
            settings={settings}
            activePage={activeCat}
            onOpenOwner={openShortcutOwner}
            lidState={lid}
          />
          <SettingsSection hideHeading card={false} pageId="recording" activePage={activeCat} title="Recording">
            <div className="settings-groups">
            <SettingsGroup title="Input">
            <div data-setting-target="microphone" className="settings-stack rounded-lg transition-shadow [&.settings-target-flash]:ring-2 [&.settings-target-flash]:ring-primary/40">
              <MicrophoneInputTest
                microphone={settings.microphone}
                devices={audioDevices}
                defaultInputId={audioInventory?.defaultInputId ?? null}
                active={activeCat === 'recording'}
                ready={initialized}
                vadSensitivity={previewVadSensitivity}
                dictationBusy={isRecording}
                missingDevice={missingDevice}
                inventoryAvailable={audioInventory?.status === 'available'}
                inventoryLoading={audioInventoryState.loading}
                onChange={(microphone) => onUpdateSettings({ microphone })}
                smartAuto={settings}
                lidState={audioInventory?.lidState ?? 'unknown'}
                onSmartAutoChange={onUpdateSettings}
              />
              {audioInventoryState.error && (
                <p role="alert" className="text-[length:var(--ui-font-caption)] text-primary">{audioInventoryState.error} Close and reopen Settings if it does not refresh.</p>
              )}
            </div>
            <SettingsRow
              title={<>Voice detection</>}
              targetId="voice-detection"
              description={previewVadSensitivity === 0 ? 'Off · Responds fastest' : `${previewVadSensitivity}% sensitivity · Higher keeps more audio`}
              disabled={isRecording}
              onReset={settings.vadSensitivity !== DEFAULT_SETTINGS.vadSensitivity ? () => onUpdateSettings({ vadSensitivity: DEFAULT_SETTINGS.vadSensitivity }) : undefined}
              control={<VadSensitivitySlider
                value={settings.vadSensitivity}
                onPreview={setPreviewVadSensitivity}
                onCommit={(vadSensitivity) => onUpdateSettings({ vadSensitivity })}
              />}
            />
            <SettingToggle
              targetId="mute-speakers" title="Mute speakers while dictating"
              description="Skipped for Bluetooth and the headphone jack"
              hint="Keeps playback out of transcripts and quiets calls too; skipped for Bluetooth and the headphone jack"
              checked={settings.muteSpeakersWhileDictating} defaultChecked={DEFAULT_SETTINGS.muteSpeakersWhileDictating}
              onChange={() => onUpdateSettings({ muteSpeakersWhileDictating: !settings.muteSpeakersWhileDictating })}
            />
            </SettingsGroup>
            <SettingsGroup title="Controls">
            <SettingsRow
              title={<>Recording trigger</>}
              targetId="recording-trigger"
              disabled={isRecording}
              onReset={settings.recordingMode !== DEFAULT_SETTINGS.recordingMode ? () => onUpdateSettings({ recordingMode: DEFAULT_SETTINGS.recordingMode }) : undefined}
              control={<div className="settings-segmented" role="group" aria-label="Recording trigger">
                {RECORDING_MODE_OPTIONS.map((option) => (
                  <button key={option.value} type="button" disabled={isRecording} aria-pressed={settings.recordingMode === option.value} data-selected={settings.recordingMode === option.value} onClick={() => onUpdateSettings({ recordingMode: option.value as RecordingMode })} className="settings-segmented-btn">{option.label}</button>
                ))}
              </div>}
            >
              {isRecording && <p className="text-[length:var(--ui-font-caption)] text-primary">Stop recording before changing mode.</p>}
            </SettingsRow>
            {accessibilityGranted === false && (
              <div>
                <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-[length:var(--ui-font-caption)] text-on-surface">
                  <span>Accessibility permission is required for keyboard detection.</span>
                  <Button type="button" variant="ghost" size="xs" onClick={requestAccessibility} className="ml-auto">Grant</Button>
                </div>
                {accessibilityNoteRow}
              </div>
            )}
            <SettingToggle
              targetId="lid-closed-key"
              title="Different key when the lid is closed"
              hint="For a MacBook in clamshell mode, where its keyboard is out of reach"
              checked={settings.lidClosedKeyEnabled} defaultChecked={DEFAULT_SETTINGS.lidClosedKeyEnabled}
              disabled={isRecording}
              onChange={() => onUpdateSettings({ lidClosedKeyEnabled: !settings.lidClosedKeyEnabled })}
            />
            <SettingsRow
              title={settings.lidClosedKeyEnabled ? 'Lid open' : keyLabel}
              badge={settings.lidClosedKeyEnabled && <KeyModeInUse active={liveSlot === 'open'} />}
              targetId="trigger-key"
              hint={keyHelp}
              disabled={isRecording}
              onReset={settings.doubleTapKey !== DEFAULT_SETTINGS.doubleTapKey ? () => onUpdateSettings({ doubleTapKey: DEFAULT_SETTINGS.doubleTapKey }) : undefined}
              control={<KeyRecorder
                kind="trigger"
                value={settings.doubleTapKey}
                onChange={(doubleTapKey) => { if (doubleTapKey) onUpdateSettings({ doubleTapKey }); }}
                disabled={isRecording}
                aria-label={settings.lidClosedKeyEnabled ? `${keyLabel} with the lid open` : keyLabel}
              />}
            >
              {settings.lidClosedKeyEnabled && <p className="text-[length:var(--ui-font-caption)] text-on-surface-variant">MacBook keyboard</p>}
              <TriggerKeyNotes triggerKey={settings.doubleTapKey} />
            </SettingsRow>
            <SettingsBranch open={settings.lidClosedKeyEnabled}>
              <SettingsRow
                title="Lid closed"
                badge={<KeyModeInUse active={liveSlot === 'closed'} />}
                targetId="lid-closed-trigger-key"
                disabled={isRecording}
                onReset={settings.lidClosedKey !== DEFAULT_SETTINGS.lidClosedKey ? () => onUpdateSettings({ lidClosedKey: DEFAULT_SETTINGS.lidClosedKey }) : undefined}
                control={<KeyRecorder
                  kind="trigger"
                  value={settings.lidClosedKey}
                  onChange={(lidClosedKey) => { if (lidClosedKey) onUpdateSettings({ lidClosedKey }); }}
                  disabled={isRecording}
                  aria-label={`${keyLabel} with the lid closed`}
                />}
              >
                <p className="text-[length:var(--ui-font-caption)] text-on-surface-variant">Clamshell, with an external keyboard</p>
                <TriggerKeyNotes triggerKey={settings.lidClosedKey} lidClosed />
              </SettingsRow>
              {lid !== 'unknown' && (
                <p role="status" data-tone="accent" className="settings-callout text-[length:var(--ui-font-caption)] leading-relaxed text-on-surface" data-testid="lid-key-status">
                  The lid is {lid}, so {dictationKeyLabel(effectiveTriggerKey(settings, lid))} starts recording. Murmur switches keys when you open or close the lid; a recording already in progress finishes on the key that started it.
                </p>
              )}
            </SettingsBranch>
            <SettingsBranch open={isDoubleTap || isBoth}><SettingToggle targetId="hotkey-feedback" title="Hotkey timing feedback" hint="Flash the overlay when a tap misses the double-tap window" checked={settings.hotkeyMissFeedback} defaultChecked={DEFAULT_SETTINGS.hotkeyMissFeedback} onChange={() => onUpdateSettings({ hotkeyMissFeedback: !settings.hotkeyMissFeedback })} /></SettingsBranch>
            <SettingsRow
              title="Stop on silence"
              hint="End hands-free recordings after a pause"
              targetId="stop-on-silence"
              disabled={isRecording}
              onReset={settings.autoStopSilenceMs !== DEFAULT_SETTINGS.autoStopSilenceMs ? () => onUpdateSettings({ autoStopSilenceMs: DEFAULT_SETTINGS.autoStopSilenceMs }) : undefined}
              control={<div className="settings-segmented" role="group" aria-label="Stop on silence">
                {AUTO_STOP_SILENCE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    // Locked mid-recording like the sibling trigger controls:
                    // the detector reads this value live, so a change now
                    // would retune the recording already in flight.
                    disabled={isRecording}
                    aria-pressed={settings.autoStopSilenceMs === option.value}
                    data-selected={settings.autoStopSilenceMs === option.value}
                    onClick={() => onUpdateSettings({ autoStopSilenceMs: option.value })}
                    className="settings-segmented-btn"
                  >
                    {option.label}
                  </button>
                ))}
              </div>}
            />
            </SettingsGroup>
            <SettingsGroup>
            <SettingsDisclosure title="Advanced" layout="rows">
            <SettingToggle
              targetId="standby" title="Warm microphone standby"
              description="The mic indicator stays on between dictations"
              hint="Keep the mic ready between dictations; its indicator stays on. Only pre-roll joins the next recording."
              checked={settings.captureStandbyEnabled} defaultChecked={DEFAULT_SETTINGS.captureStandbyEnabled}
              onChange={() => onUpdateSettings({ captureStandbyEnabled: !settings.captureStandbyEnabled })}
              disabled={isRecording}
            />
            <SettingsBranch open={settings.captureStandbyEnabled}>
                <SettingsRow targetId="standby-window" title="Microphone standby window" disabled={isRecording}
                  onReset={settings.captureStandbySeconds !== DEFAULT_SETTINGS.captureStandbySeconds ? () => onUpdateSettings({ captureStandbySeconds: DEFAULT_SETTINGS.captureStandbySeconds }) : undefined}
                  control={<Select value={String(settings.captureStandbySeconds)} onChange={(value) => onUpdateSettings({ captureStandbySeconds: Number(value) })} disabled={isRecording} items={[{ value: '60', label: '1 minute' }, { value: '300', label: '5 minutes' }, { value: '900', label: '15 minutes' }]} />} />
                <SettingsRow targetId="pre-roll" title="Pre-roll" disabled={isRecording}
                  onReset={settings.capturePreRollMs !== DEFAULT_SETTINGS.capturePreRollMs ? () => onUpdateSettings({ capturePreRollMs: DEFAULT_SETTINGS.capturePreRollMs }) : undefined}
                  control={<Select value={String(settings.capturePreRollMs)} onChange={(value) => onUpdateSettings({ capturePreRollMs: Number(value) })} disabled={isRecording} items={[{ value: '300', label: '300 ms' }, { value: '450', label: '450 ms' }]} />} />
            </SettingsBranch>
            <>
              <SettingToggle
                targetId="sound-cues" title="Sound cues"
                hint="Play a sound when recording starts and stops"
                checked={settings.soundCuesEnabled} defaultChecked={DEFAULT_SETTINGS.soundCuesEnabled}
                onChange={() => onUpdateSettings({ soundCuesEnabled: !settings.soundCuesEnabled })}
              />
              <SettingsBranch open={settings.soundCuesEnabled}>
                <SettingsRow
                  targetId="sound-volume"
                  title="Volume"
                  description={`${settings.soundCueVolume}%`}
                  control={<input
                    className="w-full accent-primary"
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    value={settings.soundCueVolume}
                    aria-label="Sound cue volume"
                    onChange={(event) => onUpdateSettings({ soundCueVolume: Number(event.target.value) })}
                  />}
                />
                <SettingsRow targetId="sound-preview" title="Preview" hint="Play each local cue">
                  <div className="mt-2 flex flex-wrap gap-2" aria-label="Preview sound cues">
                    {(['start', 'stop', 'success', 'failure'] as const).map((cue: SoundCue) => (
                      <Button
                        key={cue}
                        type="button"
                        onClick={() => playSoundCue(cue, settings.soundCueVolume)}
                        size="sm"
                        aria-label={`Preview ${cue} sound`}
                        className="capitalize"
                      >
                        {cue}
                      </Button>
                    ))}
                  </div>
                </SettingsRow>
                <SettingToggle
                  targetId="meeting-cues" title="Meeting cues"
                  hint="Also play cues during meeting capture"
                  checked={settings.meetingSoundCuesEnabled} defaultChecked={DEFAULT_SETTINGS.meetingSoundCuesEnabled}
                  onChange={() => onUpdateSettings({ meetingSoundCuesEnabled: !settings.meetingSoundCuesEnabled })}
                />
              </SettingsBranch>
            </>
            <SmartAutoStopSettings
              enabled={settings.smartAutoStopEnabled}
              silenceAutoStopOn={settings.autoStopSilenceMs > 0}
              isRecording={isRecording}
              onEnabledChange={(smartAutoStopEnabled) => onUpdateSettings({ smartAutoStopEnabled })}
            />
            <SettingToggle
              targetId="incremental-vad"
              title="Detect speech while recording"
              description="Shortens the wait after long dictations"
              hint="Runs the usual speech detection as you talk instead of all at once when you stop. The result is the same, and short dictations barely change. Streaming speech detection replaces this when both are on. Applies to the next recording."
              checked={settings.incrementalVadEnabled} defaultChecked={DEFAULT_SETTINGS.incrementalVadEnabled}
              onChange={() => onUpdateSettings({ incrementalVadEnabled: !settings.incrementalVadEnabled })}
            />
            <SettingToggle
              targetId="decode-during-speech"
              title="Transcribe while recording"
              description="Shortens the wait after dictations over 15 seconds"
              hint="Transcribes finished parts of a long dictation as you talk, so only the last part is left when you stop. The text is the same, and shorter dictations do not change. Works with the default Core ML model and includes detecting speech while recording. Streaming speech detection replaces this when both are on. Applies to the next recording."
              checked={settings.decodeDuringSpeechEnabled} defaultChecked={DEFAULT_SETTINGS.decodeDuringSpeechEnabled}
              onChange={() => onUpdateSettings({ decodeDuringSpeechEnabled: !settings.decodeDuringSpeechEnabled })}
            />
            <StreamingVadSettings
              enabled={settings.streamingPipelineEnabled}
              isRecording={isRecording}
              onEnabledChange={(streamingPipelineEnabled) => onUpdateSettings({ streamingPipelineEnabled })}
            />
            </SettingsDisclosure>
            </SettingsGroup>
            </div>
          </SettingsSection>

          <SettingsSection hideHeading card={false} pageId="ai" activePage={activeCat} title="AI & models">
            <div className="settings-groups">
            <SettingsGroup>
              <button
                type="button"
                ref={aiTranscriptionButtonRef}
                onClick={() => openPage('ai-transcription')}
                className="settings-setting-row flex w-full items-center justify-between gap-6 rounded-lg text-left transition-colors hover:bg-surface-container-low focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <span className="settings-title-description">
                  <span className="block text-[length:var(--ui-font-label)] font-medium text-on-surface">Speech-to-text</span>
                  <span className="mt-0.5 block text-[length:var(--ui-font-caption)] leading-relaxed text-on-surface-variant">{selectedRuntime?.label ?? AVAILABLE_MODEL_OPTIONS.find((option) => option.value === settings.model)?.label ?? settings.model} · {selectedRuntime ? modelStatusLabel(selectedRuntime) : 'Local model'}</span>
                </span>
                <SettingsChevron direction="right" />
              </button>
            </SettingsGroup>
            </div>
          </SettingsSection>

          <SettingsSection hideHeading pageId="ai-transcription" activePage={activeCat} title="Speech-to-text">
            <SettingsRow title={<>Transcription model</>} targetId="transcription-model" disabled={isRecording} onReset={settings.model !== DEFAULT_SETTINGS.model ? () => onUpdateSettings({ model: DEFAULT_SETTINGS.model }) : undefined} control={<Select
                value={settings.model}
                onChange={(model) => onUpdateSettings({ model })}
                disabled={isRecording}
                items={AVAILABLE_MODEL_OPTIONS.map((model) => ({
                  value: model.value,
                  label: model.label,
                  badge: modelHardwareGuidance?.warnedModels.includes(model.value)
                    ? 'Higher memory'
                    : modelHardwareGuidance?.recommendedModel === model.value
                      ? 'Recommended'
                      : undefined,
                  badgeTone: modelHardwareGuidance?.warnedModels.includes(model.value)
                    ? 'warning' as const
                    : 'accent' as const,
                }))}
              />} description={modelHardwareGuidance
                ? modelGuidanceSummary(modelHardwareGuidance)
                : 'Larger models may improve accuracy but use more memory'}>
{selectedModelMemoryWarning && (
                <InlineNotice tone="warning">{selectedModelMemoryWarning}</InlineNotice>
              )}
{isRecording && <p className="text-[length:var(--ui-font-caption)] text-primary">Stop recording before changing model.</p>}
</SettingsRow>
{modelAvailable === false && !installRunningElsewhere && modelDownload.phase === 'idle' && (
              <div className="settings-notice" data-tone={needsRepair ? 'warning' : 'neutral'} data-testid="model-notice" role={needsRepair ? 'alert' : 'status'}>
                {needsRepair ? <TriangleAlert aria-hidden="true" /> : <Download aria-hidden="true" />}
                <p data-testid="model-repair-message">
                  {needsRepair
                    ? <>{selectedRuntime?.label} is incomplete, so dictation can’t run. <span className="whitespace-nowrap">Re-download</span> to fix it.</>
                    : <>{selectedRuntime?.label ?? 'This model'} isn’t downloaded yet.</>}
                </p>
                <Button type="button" variant="primary" size="sm" onClick={() => void downloadModel()} className="shrink-0 whitespace-nowrap">{needsRepair ? 'Re-download' : 'Download'}</Button>
              </div>
            )}
            {modelDownload.phase === 'downloading' && (
              <div className="settings-notice" data-tone="neutral" data-testid="model-notice">
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex justify-between text-[length:var(--ui-font-caption)] text-on-surface-variant"><span>{modelDownloadLabel(modelDownload.progress)}</span><span>{downloadProgress === null ? 'Working…' : `${downloadProgress}%`}</span></div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-surface-container-highest"><div role="progressbar" aria-valuenow={downloadProgress ?? undefined} aria-valuemin={0} aria-valuemax={100} aria-valuetext={downloadProgress === null ? 'Model installation in progress' : `Download progress: ${downloadProgress} percent`} className={`h-full rounded-full bg-primary ${downloadProgress === null ? 'model-download-indeterminate' : 'transition-all duration-200'}`} style={downloadProgress === null ? undefined : { width: `${downloadProgress}%` }} /></div>
                </div>
              </div>
            )}
            {modelDownload.phase === 'error' && (
              <div className="settings-notice" data-tone="danger" data-testid="model-notice" role="alert">
                <TriangleAlert aria-hidden="true" />
                <p>{modelDownload.message}</p>
                <Button type="button" variant="primary" size="sm" onClick={() => void downloadModel()} className="shrink-0 whitespace-nowrap">Retry</Button>
              </div>
            )}
            <TranscriptionModelStorage models={runtimeModels} selectedModel={settings.model} busy={isRecording} />
            <SettingsRow title={<>Language</>} targetId="language" disabled={isRecording || englishOnly} onReset={settings.language !== DEFAULT_SETTINGS.language ? () => onUpdateSettings({ language: DEFAULT_SETTINGS.language }) : undefined} control={<Select value={settings.language} onChange={(language) => onUpdateSettings({ language })} disabled={isRecording || englishOnly} items={LANGUAGE_OPTIONS} />}><p className="text-xs text-on-surface-variant">{englishOnly ? 'English only — use Whisper Large Turbo for others' : 'Auto-detect picks the language each time'}</p></SettingsRow>
            <SettingsDisclosure title="Advanced" layout="rows">
            <SettingsRow targetId="model-idle-timeout" title={<>Release model after inactivity</>} disabled={isRecording} onReset={settings.idleTimeoutMinutes !== DEFAULT_SETTINGS.idleTimeoutMinutes ? () => onUpdateSettings({ idleTimeoutMinutes: DEFAULT_SETTINGS.idleTimeoutMinutes }) : undefined} control={<Select value={String(settings.idleTimeoutMinutes)} onChange={(value) => onUpdateSettings({ idleTimeoutMinutes: Number(value) })} disabled={isRecording} items={IDLE_TIMEOUT_OPTIONS.map((option) => ({ value: String(option.value), label: option.label }))} />}><p className="text-xs text-on-surface-variant">Unload an idle model to free memory</p></SettingsRow>
            <SettingToggle targetId="resumable-coreml-install" title="Resumable Core ML download (experimental)" description="Keep finished parts if the download stops" hint="Applies the next time Parakeet (Core ML) is downloaded. A dropped connection, Cancel or quitting Murmur continues where it stopped." checked={settings.resumableCoremlInstall} defaultChecked={DEFAULT_SETTINGS.resumableCoremlInstall} onChange={() => onUpdateSettings({ resumableCoremlInstall: !settings.resumableCoremlInstall })} />
            <SettingToggle targetId="disk-backed-import" title="Low-memory file import (experimental)" description="Use temporary files for long recordings" hint="For imported files over 5 minutes. The decoded audio goes to private temporary files instead of memory and is deleted when the import ends. Needs 4 GB of free disk space." checked={settings.diskBackedImport} defaultChecked={DEFAULT_SETTINGS.diskBackedImport} onChange={() => onUpdateSettings({ diskBackedImport: !settings.diskBackedImport })} />
            </SettingsDisclosure>
          </SettingsSection>

          <SettingsSection hideHeading pageId="text" activePage={activeCat} title="Text & vocabulary">
            <SettingToggle targetId="punctuation" title="Automatic punctuation" label="Smart punctuation" hint="Add periods, commas, and capitalization to transcriptions" checked={settings.smartPunctuation} defaultChecked={DEFAULT_SETTINGS.smartPunctuation} onChange={() => onUpdateSettings({ smartPunctuation: !settings.smartPunctuation })} />
            <SettingToggle targetId="cleanup" title="Transcript cleanup" hint="Remove filler and tidy spacing before delivery" checked={settings.cleanupEnabled} defaultChecked={DEFAULT_SETTINGS.cleanupEnabled} onChange={() => onUpdateSettings({ cleanupEnabled: !settings.cleanupEnabled })} />
            <SettingsBranch open={settings.cleanupEnabled}>
              <SettingToggle targetId="cleanup-filler" title="Remove filler words" hint="Remove filler tokens such as um and uh" checked={settings.cleanupRemoveFiller} defaultChecked={DEFAULT_SETTINGS.cleanupRemoveFiller} onChange={() => onUpdateSettings({ cleanupRemoveFiller: !settings.cleanupRemoveFiller })} />
              <SettingToggle targetId="cleanup-capitalize" title="Capitalize sentences" hint="Capitalize detected sentence starts" checked={settings.cleanupCapitalize} defaultChecked={DEFAULT_SETTINGS.cleanupCapitalize} onChange={() => onUpdateSettings({ cleanupCapitalize: !settings.cleanupCapitalize })} />
            </SettingsBranch>
            {([
              ['vocabulary', 'Vocabulary', 'Review identifiers retained from project scans'],
              ['aliases', 'Aliases', 'Map spoken variants to canonical spellings'],
            ] as const).map(([tab, title, detail]) => (
              <button
                key={tab}
                type="button"
                data-setting-target={tab}
                onClick={(event) => openEditor(tab, event.currentTarget)}
                className="settings-setting-row flex w-full items-center justify-between gap-6 rounded-lg text-left transition-colors hover:bg-surface-container-low focus:outline-none focus-visible:ring-2 focus-visible:ring-primary [&.settings-target-flash]:ring-2 [&.settings-target-flash]:ring-primary/40"
              >
                <span className="settings-title-description">
                  <span className="block text-[length:var(--ui-font-label)] font-medium text-on-surface">{title}</span>
                  <span className="sr-only">{detail}</span>
                </span>
                <SettingsChevron direction="right" />
              </button>
            ))}
            <SettingToggle targetId="learn-from-edits" title="Learn from my edits" description="Save a spelling after you fix it three times" hint="For a minute after a paste, Murmur checks that text field for words you correct. It never records keys, skips password fields, and keeps only the corrected words on this Mac. Remove a saved spelling in Aliases. Turning this off deletes what is still being counted." checked={settings.learnFromEdits} defaultChecked={DEFAULT_SETTINGS.learnFromEdits} onChange={() => onUpdateSettings({ learnFromEdits: !settings.learnFromEdits })} />
            <SettingsDisclosure title="Advanced" layout="rows">
              <SettingToggle targetId="developer-terms" title="Developer terms" hint="Use developer vocabulary in code and technical apps and IDE contexts" checked={settings.codeVocabEnabled} defaultChecked={DEFAULT_SETTINGS.codeVocabEnabled} onChange={() => onUpdateSettings({ codeVocabEnabled: !settings.codeVocabEnabled })} />
              <SettingsBranch open={settings.codeVocabEnabled}>
                <div data-setting-target="project-scan" className="settings-field">
                  <p className="flex min-w-0 rounded-lg border border-outline-variant/30 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface">{settings.codeVocabFolder ? <MiddleTruncate value={settings.codeVocabFolder} /> : 'No folder — built-in developer terms only'}</p>
                  <Button type="button" size="sm" onClick={(event) => openEditor('scan', event.currentTarget)}>Manage project scan</Button>
                  <p className="text-xs text-on-surface-variant">Scanned locally. Build and dependency folders are skipped.</p>
                </div>
              </SettingsBranch>
              <SettingToggle targetId="smart-correction" title="Apply preferred spellings" label="Smart correction" hint="Fix words using your aliases and vocabulary" checked={settings.correctionEnabled} defaultChecked={DEFAULT_SETTINGS.correctionEnabled} onChange={() => onUpdateSettings({ correctionEnabled: !settings.correctionEnabled })} />
              <SettingsBranch open={settings.correctionEnabled}>
                <SettingToggle targetId="fuzzy-correction" title="Correct close mishearings" label="Sounds-like matching" hint="Fix near-misses of your vocabulary words" checked={settings.correctionFuzzy} defaultChecked={DEFAULT_SETTINGS.correctionFuzzy} onChange={() => onUpdateSettings({ correctionFuzzy: !settings.correctionFuzzy })} />
                <SettingToggle targetId="homophone-context" title="Resolve homophones" label="On-device context (experimental)" description="Currently unavailable" hint="On-device responses exceed the dictation time budget. Your preference is saved; deterministic spelling is used." checked={settings.homophoneContextEnabled} defaultChecked={DEFAULT_SETTINGS.homophoneContextEnabled} onChange={() => onUpdateSettings({ homophoneContextEnabled: !settings.homophoneContextEnabled })} />
              </SettingsBranch>
              <SettingToggle targetId="smart-formatting" title="Structured writing" label="Smart formatting" hint="Format spoken lists, symbols, and corrections" checked={settings.smartFormattingEnabled} defaultChecked={DEFAULT_SETTINGS.smartFormattingEnabled} onChange={() => onUpdateSettings({ smartFormattingEnabled: !settings.smartFormattingEnabled })} />
              <SettingToggle targetId="voice-commands" title="Spoken formatting" label="Spoken formatting" description="Say “new line,” “period,” or “scratch that”" checked={settings.voiceCommandsEnabled} defaultChecked={DEFAULT_SETTINGS.voiceCommandsEnabled} onChange={() => onUpdateSettings({ voiceCommandsEnabled: !settings.voiceCommandsEnabled })} />
            </SettingsDisclosure>
          </SettingsSection>

          <SettingsSection hideHeading card={false} pageId="delivery" activePage={activeCat} title="Delivery">
            <div className="settings-groups">
            <SettingsGroup title="Pasting">
            <SettingToggle targetId="auto-paste" title="Auto-paste" label="Auto paste" description={saveToFile ? autoPasteDeliveryDescription(settings) : undefined} hint={saveToFile ? undefined : autoPasteDeliveryDescription(settings)} checked={autoPasteOn} defaultChecked={DEFAULT_SETTINGS.autoPaste} disabled={saveToFile} onChange={() => onUpdateSettings({ autoPaste: !settings.autoPaste })} />
            <SettingsBranch open={settings.autoPaste}>
              {saveToFile && <p role="status" data-tone="accent" className="settings-callout text-[length:var(--ui-font-caption)] text-on-surface">Auto-paste is paused; the stored preference remains on.</p>}
              {!saveToFile && accessibilityGranted === false && (
                <>
                  <div className="flex items-center gap-2 text-[length:var(--ui-font-caption)] text-primary">
                    <span>Accessibility permission is required to paste into the active app.</span>
                    <Button type="button" variant="ghost" size="xs" onClick={requestAccessibility} className="ml-auto">Grant</Button>
                  </div>
                  {accessibilityNoteRow}
                </>
              )}
              <div
                aria-hidden={settings.autoPaste && !autoPasteOn}
                className={settings.autoPaste && !autoPasteOn ? 'hidden' : undefined}
              >
                <div data-setting-target="paste-delay"><PasteDelaySlider value={settings.autoPasteDelayMs} onCommit={(autoPasteDelayMs) => onUpdateSettings({ autoPasteDelayMs })} /></div>
              </div>
              {macOSSettingsPlatform && (
                <SettingToggle
                  targetId="smart-destination"
                  title="Smart destination"
                  hint="Keep your recent text field after media controls or switching to an app without one"
                  checked={settings.smartDestinationEnabled} defaultChecked={DEFAULT_SETTINGS.smartDestinationEnabled}
                  disabled={!autoPasteOn}
                  onChange={() => onUpdateSettings({ smartDestinationEnabled: !settings.smartDestinationEnabled })}
                />
              )}
            </SettingsBranch>
            <SettingsRow
              title="Paste last shortcut"
              badge={settings.lidClosedKeyEnabled && <KeyModeInUse active={liveSlot === 'open' || (liveSlot === 'closed' && settings.pasteLastShortcutLidClosed === null)} />}
              targetId="paste-last-shortcut"
              hint={liveShortcut === null
                ? 'Paste your latest dictation again from anywhere'
                : `Press ${pasteLastShortcutLabel(liveShortcut)} to paste your latest dictation again`}
              disabled={pasteLastShortcutBusy}
              onReset={settings.pasteLastShortcut !== DEFAULT_SETTINGS.pasteLastShortcut ? () => { void updatePasteLastShortcut('open', DEFAULT_SETTINGS.pasteLastShortcut).catch(() => {}); } : undefined}
              control={<KeyRecorder
                kind="shortcut"
                value={settings.pasteLastShortcut}
                onChange={(next) => updatePasteLastShortcut('open', next)}
                disabled={pasteLastShortcutBusy}
                emptyLabel="Off"
                clearLabel="Turn off the Paste last shortcut"
                aria-label={settings.lidClosedKeyEnabled ? 'Paste last shortcut with the lid open' : 'Paste last shortcut'}
              />}
            >
{accessibilityGranted === false && settings.pasteLastShortcut !== null && (
                <>
                  <div className="flex items-center gap-2 text-[length:var(--ui-font-caption)] text-primary">
                    <span>Accessibility permission is required for the global Paste Last shortcut</span>
                    <Button type="button" variant="ghost" size="xs" onClick={requestAccessibility}>Grant</Button>
                  </div>
                  {accessibilityNoteRow}
                </>
              )}</SettingsRow>
            <SettingsBranch open={settings.lidClosedKeyEnabled}>
              <SettingsRow
                title="Paste last with the lid closed"
                badge={<KeyModeInUse active={liveSlot === 'closed' && settings.pasteLastShortcutLidClosed !== null} />}
                targetId="paste-last-lid-closed"
                disabled={pasteLastShortcutBusy}
                control={<KeyRecorder
                  kind="shortcut"
                  value={settings.pasteLastShortcutLidClosed}
                  onChange={(next) => updatePasteLastShortcut('closed', next)}
                  disabled={pasteLastShortcutBusy}
                  emptyLabel={settings.pasteLastShortcut === null ? 'Same as lid open' : `Same as lid open · ${pasteLastShortcutLabel(settings.pasteLastShortcut)}`}
                  clearLabel="Use the lid-open Paste last shortcut"
                  aria-label="Paste last shortcut with the lid closed"
                />}
              >
                <p className="text-[length:var(--ui-font-caption)] leading-relaxed text-on-surface-variant">
                  {settings.pasteLastShortcutLidClosed === null ? 'Follows the lid-open shortcut unless you record one' : 'Used instead of the lid-open shortcut while the lid is closed'}
                </p>
              </SettingsRow>
            </SettingsBranch>
            </SettingsGroup>
            <SettingsGroup title="Files">
              <SettingToggle targetId="file-output" title="Save transcript to file" hint="Save live dictation text as a .txt file" checked={settings.saveTranscript} defaultChecked={DEFAULT_SETTINGS.saveTranscript} onChange={() => onUpdateSettings({ saveTranscript: !settings.saveTranscript })} />
              <SettingToggle targetId="save-audio" title="Save audio to file" hint="Save live dictation audio as a .wav file" checked={settings.saveAudio} defaultChecked={DEFAULT_SETTINGS.saveAudio} onChange={() => onUpdateSettings({ saveAudio: !settings.saveAudio })} />
              <SettingsBranch open={saveToFile}>
                <div className="settings-field">
                  <p className="text-[length:var(--ui-font-caption)] text-on-surface-variant">Shared output folder</p>
                  <p className="flex min-w-0 rounded-lg border border-outline-variant/30 bg-surface-container-lowest px-3 py-2 text-[length:var(--ui-font-caption)] text-on-surface">{settings.outputDir ? <MiddleTruncate value={settings.outputDir} /> : 'Documents/Murmur (default)'}</p>
                  <div className="flex gap-2"><Button type="button" size="sm" onClick={() => void chooseOutputFolder()}>Choose folder…</Button>{settings.outputDir && <Button type="button" size="sm" onClick={() => onUpdateSettings({ outputDir: '' })}>Reset to default</Button>}</div>
                  <p className="text-[length:var(--ui-font-caption)] text-on-surface-variant">{fileOutputDeliveryDescription(settings)}</p>
                </div>
              </SettingsBranch>
            </SettingsGroup>
            <SettingsGroup title="History">
            <SettingToggle
              targetId="history"
              title="Save transcription history"
              description={settings.retainHistory ? undefined : 'Existing history is kept. Dictation Trash is emptied.'}
              hint="Save new transcripts on this Mac. Turning off keeps existing history. Dictation Trash is emptied."
              checked={settings.retainHistory} defaultChecked={DEFAULT_SETTINGS.retainHistory}
              onChange={() => onUpdateSettings({ retainHistory: !settings.retainHistory })}
            />
            <HistoryRetentionSetting
              value={settings.historyRetentionDays}
              onChange={(historyRetentionDays) => onUpdateSettings({ historyRetentionDays })}
              countExpired={countExpiredTranscripts}
              retainHistory={settings.retainHistory}
            />
            <KeepRecordingsSetting
              checked={settings.keepRecordings} defaultChecked={DEFAULT_SETTINGS.keepRecordings}
              onChange={() => onUpdateSettings({ keepRecordings: !settings.keepRecordings })}
            />
            <SettingToggle
              targetId="history-changes"
              title="Show what Murmur changed"
              hint="Add a History action that compares what was heard with what was delivered"
              checked={settings.historyShowRecognition} defaultChecked={DEFAULT_SETTINGS.historyShowRecognition}
              onChange={() => onUpdateSettings({ historyShowRecognition: !settings.historyShowRecognition })}
            />
            <SettingToggle
              targetId="history-profile"
              title="Show app profile in History"
              hint="Tag each dictation with the app profile it used and add an App filter"
              checked={settings.historyShowProfile} defaultChecked={DEFAULT_SETTINGS.historyShowProfile}
              onChange={() => onUpdateSettings({ historyShowProfile: !settings.historyShowProfile })}
            />
            <SettingToggle
              targetId="history-palette"
              title="Find transcripts in the command palette"
              hint="Typing in ⌘K also lists matching saved transcripts; Enter copies one"
              checked={settings.paletteTranscriptSearch} defaultChecked={DEFAULT_SETTINGS.paletteTranscriptSearch}
              onChange={() => onUpdateSettings({ paletteTranscriptSearch: !settings.paletteTranscriptSearch })}
            />
            {notchPillInstalled && <SettingToggle targetId="notchpill-mirror" title="Mirror captions to NotchPill" hint="Show your latest dictation in NotchPill" checked={settings.mirrorToNotchPill} defaultChecked={DEFAULT_SETTINGS.mirrorToNotchPill} onChange={() => onUpdateSettings({ mirrorToNotchPill: !settings.mirrorToNotchPill })} />}
            </SettingsGroup>
            <SettingsGroup>
            <SettingsDisclosure title="Advanced" description="Per-app delivery and writing" layout="rows" targetId="app-overrides">
              <button type="button" aria-label="Manage app overrides" data-setting-target="app-overrides" onClick={(event) => openEditor('app-overrides', event.currentTarget)} className="settings-setting-row flex w-full items-center justify-between gap-6 rounded-lg text-left transition-colors hover:bg-surface-container-low focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                <span className="settings-title-description">
                  <span className="block text-[length:var(--ui-font-label)] font-medium text-on-surface">Manage app overrides</span>
                  <span className="sr-only">Set delivery and writing preferences for specific apps</span>
                </span>
                <SettingsChevron direction="right" />
              </button>
            </SettingsDisclosure>
            </SettingsGroup>
            </div>
          </SettingsSection>

          <SettingsSection hideHeading card={false} pageId="meetings" activePage={activeCat} title="Meetings">
            <div className="settings-groups">
              <SettingsGroup title="Meeting capture">
              <SettingToggle
                targetId="meeting-suggestions"
                title="Suggest Notetaker for Calendar meetings"
                hint="Use your Calendar to offer a prompt for supported calls"
                checked={settings.meetingSuggestionsEnabled} defaultChecked={DEFAULT_SETTINGS.meetingSuggestionsEnabled}
                onChange={() => onUpdateSettings({ meetingSuggestionsEnabled: !settings.meetingSuggestionsEnabled })}
              />
              <SettingsBranch open={settings.meetingSuggestionsEnabled}>
                <SettingsDisclosure title="Calendar details" layout="stack" targetId="meeting-calendar" open={calendarDetailsOpen} onOpenChange={setCalendarDetailsOpen}>
                  <p className="text-[length:var(--ui-font-caption)] leading-relaxed text-on-surface-variant">
                    Supports Zoom, Teams, Slack, Webex, FaceTime, and browsers without reading URLs or window titles
                  </p>
                  <p className="text-[length:var(--ui-font-caption)] leading-relaxed text-on-surface-variant">
                    Record only after you accept a meeting suggestion
                  </p>
                  <button
                    type="button"
                    className="settings-quiet-btn"
                    onClick={() => {
                      setCalendarSettingsError(null);
                      void openCalendarPreferences().catch(() => {
                        setCalendarSettingsError('Calendar settings could not be opened. Open Privacy & Security → Calendars in System Settings.');
                      });
                    }}
                  >
                    Open Calendar settings…
                  </button>
                </SettingsDisclosure>
              </SettingsBranch>
              {calendarSettingsError && (
                <p role="alert" className="text-[length:var(--ui-font-caption)] text-error">{calendarSettingsError}</p>
              )}
              <SettingToggle
                targetId="meeting-audio"
                title="Keep meeting audio"
                checked={settings.meetingRetainAudio} defaultChecked={DEFAULT_SETTINGS.meetingRetainAudio}
                onChange={() => onUpdateSettings({ meetingRetainAudio: !settings.meetingRetainAudio })}
              />
              <SettingsDisclosure title="Advanced" description="Echo and retention" layout="rows">
                <SettingToggle
                  targetId="meeting-echo-cancellation"
                  title="Reduce speaker echo"
                  description="Experimental"
                  checked={settings.meetingEchoCancellationEnabled} defaultChecked={DEFAULT_SETTINGS.meetingEchoCancellationEnabled}
                  onChange={() => onUpdateSettings({ meetingEchoCancellationEnabled: !settings.meetingEchoCancellationEnabled })}
                />
                <SettingToggle
                  targetId="meeting-windowed-transcript"
                  title="Faster long transcripts"
                  description="Experimental"
                  hint="Opens meetings of 1,000 lines or more faster by loading only the lines near the ones on screen."
                  checked={settings.meetingWindowedTranscript} defaultChecked={DEFAULT_SETTINGS.meetingWindowedTranscript}
                  onChange={() => onUpdateSettings({ meetingWindowedTranscript: !settings.meetingWindowedTranscript })}
                />
                <SettingsRow
                  targetId="meeting-retention"
                  title="Keep transcripts by age"
                  description="Older meetings move to Trash for 30 days."
                  control={<Select aria-label="Keep transcripts by age" value={String(settings.meetingRetentionDays)} onChange={(value) => onUpdateSettings({ meetingRetentionDays: Number(value) })} items={[
                    { value: '0', label: 'No age limit' },
                    { value: '30', label: '30 days' },
                    { value: '90', label: '90 days' },
                    { value: '365', label: '1 year' },
                  ]} />}
                />
                <SettingsRow
                  targetId="meeting-session-limit"
                  title="Session limit"
                  description="Meetings over the limit move to Trash for 30 days."
                  control={<NumberField aria-label="Session limit" min={1} max={10000} value={settings.meetingMaxSessions} onCommit={(meetingMaxSessions) => onUpdateSettings({ meetingMaxSessions })} />}
                />
                <SettingToggle
                  targetId="meeting-fast-open"
                  title="Open meetings faster"
                  description="Experimental"
                  hint="Checks the meeting database for damage in the background, at most every 10 minutes, instead of before every open, rename and move to Trash. Damage that appears while Murmur is running can be noticed later."
                  checked={settings.meetingFastOpenEnabled} defaultChecked={DEFAULT_SETTINGS.meetingFastOpenEnabled}
                  onChange={() => onUpdateSettings({ meetingFastOpenEnabled: !settings.meetingFastOpenEnabled })}
                />
                <SettingToggle
                  targetId="skip-unchanged-meeting-backup"
                  title="Skip unchanged meeting backups (experimental)"
                  description="Faster launch with many meetings"
                  hint="Murmur backs up meetings at launch. With this on, it makes a new backup only when something changed. Applies at the next launch."
                  checked={settings.skipUnchangedMeetingBackup} defaultChecked={DEFAULT_SETTINGS.skipUnchangedMeetingBackup}
                  onChange={() => onUpdateSettings({ skipUnchangedMeetingBackup: !settings.skipUnchangedMeetingBackup })}
                />
              </SettingsDisclosure>
              </SettingsGroup>
              <SettingsGroup title="Speaker labels">
                <MeetingDiarizationSettings
                  enabled={settings.meetingDiarization}
                  onEnabledChange={(meetingDiarization) => onUpdateSettings({ meetingDiarization })}
                />
              </SettingsGroup>
            </div>
          </SettingsSection>

          <SettingsSection hideHeading card={false} pageId="performance" activePage={activeCat} title="Performance Lab">
            <div data-setting-target="performance">
              <PerformanceLab status={status} settings={settings} onUpdateSettings={onUpdateSettings} audioInventory={audioInventory} />
            </div>
          </SettingsSection>

          <SettingsSection hideHeading card={false} pageId="diagnostics" activePage={activeCat} title="Diagnostics">
            <div data-setting-target="diagnostics" className="settings-card h-[520px] min-h-0 overflow-hidden">
              <DiagnosticsWorkspace
                active={activeCat === 'diagnostics'}
                storeHealthEnabled
                onPopOut={(tab) => { void popOutDiagnostics(tab); }}
              />
            </div>
            {diagnosticsWindowError && (
              <p role="alert" className="text-xs text-error">
                {diagnosticsWindowError}
              </p>
            )}
          </SettingsSection>

          <SettingsSection hideHeading plain pageId="appearance" activePage={activeCat} title="Appearance">
            <div data-setting-target="appearance"><AppearanceSettings /></div>
          </SettingsSection>

          <SettingsSection hideHeading card={false} pageId="general" activePage={activeCat} title="General">
            <div className="settings-groups">
              <SettingsGroup title="Startup">
                {!INTERNAL_BENCHMARK_BUILD && <SettingToggle targetId="launch-login" title="Launch at login" hint="Start Murmur automatically when you log in" checked={settings.launchAtLogin} defaultChecked={DEFAULT_SETTINGS.launchAtLogin} onChange={() => onUpdateSettings({ launchAtLogin: !settings.launchAtLogin })} />}
                <button
                  ref={generalShortcutsButtonRef}
                  type="button"
                  data-setting-target="shortcuts"
                  onClick={() => openPage('shortcuts')}
                  className="settings-setting-row flex w-full items-center justify-between gap-6 rounded-lg text-left transition-colors hover:bg-surface-container-low focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span className="settings-title-description">
                    <span className="block text-[length:var(--ui-font-label)] font-medium text-on-surface">Keyboard shortcuts</span>
                    <span className="sr-only">See global and main-window shortcuts in one place</span>
                  </span>
                  <SettingsChevron direction="right" />
                </button>
              </SettingsGroup>
              <SettingsGroup title="Dictation">
                <SettingsRow targetId="overlay-placement" title="Recording overlay" hint="The floating pill hides when idle"
                  onReset={settings.overlayPlacement !== DEFAULT_SETTINGS.overlayPlacement ? () => onUpdateSettings({ overlayPlacement: DEFAULT_SETTINGS.overlayPlacement }) : undefined}
                  control={<Select aria-label="Recording overlay placement" value={settings.overlayPlacement}
                    onChange={(overlayPlacement) => onUpdateSettings({ overlayPlacement })}
                    items={[{ value: 'notch', label: 'Notch island' }, { value: 'floating_pill', label: 'Floating pill' }]} />} />
                <SettingToggle targetId="overlay-live-words" title="Live words" hint="Preview words as you speak on supported models" checked={settings.overlayLiveWords} defaultChecked={DEFAULT_SETTINGS.overlayLiveWords} onChange={() => onUpdateSettings({ overlayLiveWords: !settings.overlayLiveWords })} />
              </SettingsGroup>
              <SettingsGroup title="Insights">
                <SettingsRow targetId="daily-goal" title="Daily goal" hint="Words to dictate each day, shown as a ring on Insights"
                  onReset={settings.dailyWordGoal !== DEFAULT_SETTINGS.dailyWordGoal ? () => onUpdateSettings({ dailyWordGoal: DEFAULT_SETTINGS.dailyWordGoal }) : undefined}
                  control={<Select aria-label="Daily word goal" value={String(sanitizeDailyWordGoal(settings.dailyWordGoal))}
                    onChange={(value) => onUpdateSettings({ dailyWordGoal: sanitizeDailyWordGoal(Number(value)) })}
                    items={goalOptions(sanitizeDailyWordGoal(settings.dailyWordGoal))} />} />
                <SettingToggle targetId="insights-personal-bests" title="Personal bests" hint="Your best day, week and streak on Insights" checked={settings.showPersonalBests} defaultChecked={DEFAULT_SETTINGS.showPersonalBests} onChange={() => onUpdateSettings({ showPersonalBests: !settings.showPersonalBests })} />
                <SettingToggle targetId="insights-dictation-hours" title="When you dictate" hint="Your dictations by hour of day, from History" checked={settings.showDictationHours} defaultChecked={DEFAULT_SETTINGS.showDictationHours} onChange={() => onUpdateSettings({ showDictationHours: !settings.showDictationHours })} />
                <SettingToggle targetId="insights-pace-trend" title="Pace trend" hint="Your speaking pace week by week" checked={settings.showPaceTrend} defaultChecked={DEFAULT_SETTINGS.showPaceTrend} onChange={() => onUpdateSettings({ showPaceTrend: !settings.showPaceTrend })} />
              </SettingsGroup>
              <SettingsGroup title="Maintenance">
                <SettingsRow targetId="setup" title="Setup assistant" hint="Re-check permissions and models"
                  control={<Button size="sm" aria-label="Open setup assistant" onClick={onRerunSetup}>Open…</Button>} />
                {!INTERNAL_BENCHMARK_BUILD && <SettingsRow targetId="updates" title="Updates" description={version ? `Murmur v${version}` : undefined}
                  control={<UpdateIndicator variant="settings" status={updateStatus}
                    onRetryCheck={() => void onCheckForUpdate()} onDownload={onDownloadUpdate}
                    onRestart={onRestartUpdate} onOpen={onOpenUpdate} />} />}
                <SettingsDisclosure title="Advanced" description="Overlay calibration and statistics reset" layout="stack">
                  <OverlayCalibrationControl
                    targetId="overlay-calibration"
                    offset={settings.overlayVerticalOffset}
                    onCommit={(overlayVerticalOffset) => onUpdateSettings({ overlayVerticalOffset })}
                  />
                  <button type="button" data-setting-target="reset-statistics" aria-label={confirmReset ? 'Confirm reset statistics' : 'Reset statistics'} onClick={resetStats} className={`w-full rounded-lg border px-3 py-2 text-[length:var(--ui-font-caption)] font-medium transition-colors ${confirmReset ? 'border-error/40 bg-error/10 text-error' : 'ui-secondary-button'}`}>{confirmReset ? 'Confirm reset…' : 'Reset statistics…'}</button>
                </SettingsDisclosure>
                {INTERNAL_BENCHMARK_BUILD && (
                  <SettingsCallout tone="accent" title="Internal benchmark build">
                    Automatic updates, launch at login, and diagnostic log shipping are disabled.
                  </SettingsCallout>
                )}
              </SettingsGroup>
            </div>
          </SettingsSection>
        </div>
        )}
      </div>
      </div>
      </main>
      </div>
      {editorTab && (
            <SettingsEditorsWindow
              initialTab={editorTab}
              target={targetRequest}
              settings={settings}
              onUpdateSettings={onUpdateSettings}
              scanStatus={vocabScan.status}
              scanWalker={vocabScan.walker}
              scanStats={vocabScan.stats}
              onChooseCodeFolder={() => void chooseCodeFolder()}
              onClearCodeFolder={clearCodeFolder}
              onScan={() => void runVocabScan(settings.codeVocabFolder)}
              onCancelScan={vocabScan.cancel}
              onBack={closeEditor}
              restoreFocus={() => editorOpenerRef.current?.isConnected ? editorOpenerRef.current : contentRef.current?.querySelector<HTMLElement>('[data-setting-target="vocabulary"], [data-setting-target="aliases"], [data-setting-target="app-overrides"] button') ?? backButtonRef.current ?? searchRef.current}
            />
      )}
    </div>
    </SettingsDisclosureContext.Provider>
  );
});
