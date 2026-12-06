import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { loadSettings } from '../settings';
import { getModelRuntimeStatus, type ModelRuntimeSnapshot } from '../modelRuntime';
import type { DictationStatus } from '../types';
import {
  HOTKEY_MISS_FLASH_MS,
  isHotkeyTapRejectedPayload,
  shouldShowHotkeyMissFeedback,
} from '../hotkeyFeedback';
import {
  initializationPresentationFromPayload,
  interruptedPresentationFromPayload,
  type DictationPresentationActionCode,
} from '../dictationPresentation';
import {
  canRetryDelivery,
  retryLastDelivery,
  type DeliveryRetryResult,
} from '../deliveryRecovery';
import {
  recordingIdFromPayload as smartDestinationRecordingIdFromPayload,
  smartDestinationSelectionFromPayload,
  type SmartDestinationSelection,
} from '../smartDestination';

import {
  MODEL_UNAVAILABLE_EVENT,
  MODEL_UNAVAILABLE_FLASH_MS,
  modelCueRepaired,
  modelUnavailableFromPayload,
  type ModelUnavailableCue,
  type ModelUnavailableReason,
} from '../modelUnavailable';

const CANCELLED_FLASH_MS = 800;
/** How long the secure-field refusal flash shows (issue #312 PR-C2). */
/** How long the transform-busy refusal flash shows (issue #329). */
export const MICROPHONE_FAILURE_FLASH_MS = 5000;
export const CLIPBOARD_ONLY_FLASH_MS = 5000;

export type MicrophoneFailureCue =
  | 'retry'
  | 'openMicrophoneSettings'
  | 'chooseMicrophone'
  | 'waitForPartialTranscription';

export type OverlayDeliveryCue =
  | DeliveryRetryResult
  /** `retryable` is false when a retry could never paste (the target app was not identified). */
  | { kind: 'confirmed_clipboard'; message: string; retryable: boolean }
  | { kind: 'retrying'; message: string };

export function canRetryOverlayDelivery(cue: OverlayDeliveryCue): boolean {
  if (cue.kind === 'confirmed_clipboard') return cue.retryable;
  return cue.kind !== 'retrying' && canRetryDelivery(cue);
}

/** Retry-safe copied text; the target app is known. */
export const COPIED_RETRY_MESSAGE = 'Text copied to clipboard. Paste manually or try again.';
/** Copied text whose target app was not identified: only a manual paste can deliver it. */
export const COPIED_ONLY_MESSAGE =
  'Text copied to clipboard. Murmur could not identify the app to paste into; press Cmd+V to paste.';

/** The latest recording's delivery outcome: null when it delivered nothing,
 * `unknown` when the outcome listener could not be installed. */
export type FinishedDelivery = DictationDeliveryOutcome | 'unknown' | null;

export type DictationDeliveryOutcome =
  | 'clipboardOnly'
  | 'autoPastePosted'
  | 'clipboardWriteFailed'
  | 'unconfirmed';

interface DictationDeliveryOutcomePayload {
  recordingId: number;
  outcome: DictationDeliveryOutcome;
  /** False when an explicit retry could never paste this delivery. */
  retryable?: boolean;
}

function recordingIdFromPayload(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;
  const recordingId = (value as Record<string, unknown>).recordingId;
  return Number.isSafeInteger(recordingId) && (recordingId as number) > 0
    ? recordingId as number
    : null;
}

function isDictationDeliveryOutcomePayload(
  value: unknown,
): value is DictationDeliveryOutcomePayload {
  const recordingId = recordingIdFromPayload(value);
  if (recordingId == null) return false;
  const payload = value as Record<string, unknown>;
  return [
      'clipboardOnly',
      'autoPastePosted',
      'clipboardWriteFailed',
      'unconfirmed',
    ].includes(payload.outcome as string);
}

function microphoneFailureCueFromAction(
  actionCode: DictationPresentationActionCode,
): MicrophoneFailureCue | null {
  switch (actionCode) {
    case 'retry': return 'retry';
    case 'open_microphone_settings': return 'openMicrophoneSettings';
    case 'choose_microphone': return 'chooseMicrophone';
    case 'wait_for_partial_transcription': return 'waitForPartialTranscription';
    default: return null;
  }
}

export interface UseOverlayRuntimeArgs {
  /** Current dictation status (reactive value, not just a ref). */
  status: DictationStatus;
  /** Ref mirror of `status`, read from the hotkey-tap-rejected listener. */
  statusRef: React.MutableRefObject<DictationStatus>;
  disabled: boolean;
  setDisabled: (value: boolean) => void;
  showHotkeyMiss: boolean;
  setShowHotkeyMiss: (value: boolean) => void;
  /**
   * Shared with useOverlaySettingsMirror, which writes into it whenever a
   * settings snapshot is applied. Created in the composition shell (not
   * inside this hook or the settings-mirror hook) because both hooks need to
   * read/write it synchronously and neither can be constructed from the
   * other's return value without an artificial call-order dependency.
   */
  hotkeyMissFeedbackRef: React.MutableRefObject<boolean>;
}

export interface OverlayRuntime {
  showCancelled: boolean;
  showHotkeyMiss: boolean;
  /** Brief flash when a secure/password field was refused (issue #312). */
  /**
   * Brief flash when a transform keypress was refused because dictation /
   * benchmark / file transcription / a mid-flight transform owns the pipeline
   * (issue #329).
   */
  /** Bounded, content-free microphone-initialization failure cue. */
  showMicrophoneFailure: MicrophoneFailureCue | null;
  /** The selected speech model cannot serve a dictation (content-free). */
  modelUnavailable: ModelUnavailableReason | null;
  /**
   * Re-checks the cue against the live runtime when the pill is clicked: true
   * when the model is still unusable (open Settings), false when it was repaired
   * or switched in the meantime (the cue is cleared and the click falls through).
   */
  confirmModelUnavailable: () => Promise<boolean>;
  /** A bounded inline delivery cue is visible. */
  showClipboardOnly: boolean;
  /** Current inline delivery result, kept content-free. */
  deliveryCue: OverlayDeliveryCue | null;
  /** How the latest recording's delivery ended, for the finish cue. */
  finishedDelivery: FinishedDelivery;
  /** Content-free target selected for the active recording generation. */
  smartDestinationStatus: SmartDestinationSelection['status'] | null;
  /** Validated, localized app name for the selected target, when available. */
  smartDestinationAppName: string | null;
  /** Re-runs secure delivery without activating or focusing Murmur. */
  retryDelivery: () => void;
  /** Pauses auto-hide as soon as a pointer interaction starts. */
  pauseDeliveryTimer: () => void;
  /** Restarts auto-hide if the pointer interaction is cancelled. */
  resumeDeliveryTimer: () => void;
  disabled: boolean;
  setDisabled: (value: boolean) => void;
  /** Ref mirror of `disabled`, read synchronously by useRecordingControls. */
  disabledRef: React.MutableRefObject<boolean>;
}

/**
 * Owns the overlay's Rust-driven runtime signals that sit outside the
 * expansion lifecycle: the cancelled/hotkey-miss transient flashes and the
 * global-disable mirror (`app-disabled-changed`). `disabled`/`setDisabled`/
 * `showHotkeyMiss`/`setShowHotkeyMiss`/`hotkeyMissFeedbackRef` are created by
 * the composition shell and passed in (see the module doc on
 * `hotkeyMissFeedbackRef` above) — this hook attaches behavior to them and
 * re-exposes them so callers can consume the runtime as one object.
 */
export function useOverlayRuntime({
  status,
  statusRef,
  disabled,
  setDisabled,
  showHotkeyMiss,
  setShowHotkeyMiss,
  hotkeyMissFeedbackRef,
}: UseOverlayRuntimeArgs): OverlayRuntime {
  const [showCancelled, setShowCancelled] = useState(false);
  const [showMicrophoneFailure, setShowMicrophoneFailure] =
    useState<MicrophoneFailureCue | null>(null);
  const [modelCue, setModelCue] = useState<ModelUnavailableCue | null>(null);
  const modelCueRef = useRef<ModelUnavailableCue | null>(null);
  const modelUnavailable = modelCue?.reason ?? null;
  const modelUnavailableTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [deliveryCue, setDeliveryCue] = useState<OverlayDeliveryCue | null>(null);
  const [finishedDelivery, setFinishedDelivery] = useState<FinishedDelivery>(null);
  const [smartDestinationSelection, setSmartDestinationSelection] =
    useState<SmartDestinationSelection | null>(null);
  const disabledRef = useRef(disabled);
  const hotkeyMissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clipboardOnlyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const microphoneFailureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const microphoneFailureRecordingIdRef = useRef(0);
  const lastDeliveryRecordingIdRef = useRef(0);
  const latestRecordingGenerationRef = useRef(0);
  const cancelledDestinationGenerationRef = useRef(0);
  const clipboardListenerFailedRef = useRef(false);
  const deliveryRetryInFlightRef = useRef(false);
  const deliveryRetryAttemptRef = useRef(0);
  const deliveryCueRef = useRef<OverlayDeliveryCue | null>(null);
  const mountedRef = useRef(true);

  const showDeliveryCueForTimeout = useCallback((cue: OverlayDeliveryCue) => {
    if (clipboardOnlyTimerRef.current) clearTimeout(clipboardOnlyTimerRef.current);
    deliveryCueRef.current = cue;
    setDeliveryCue(cue);
    clipboardOnlyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) {
        deliveryCueRef.current = null;
        setDeliveryCue(null);
      }
      clipboardOnlyTimerRef.current = null;
    }, CLIPBOARD_ONLY_FLASH_MS);
  }, []);

  const retryDelivery = useCallback(() => {
    if (deliveryRetryInFlightRef.current) return;
    deliveryRetryInFlightRef.current = true;
    if (clipboardOnlyTimerRef.current) clearTimeout(clipboardOnlyTimerRef.current);
    clipboardOnlyTimerRef.current = null;
    const retrying = { kind: 'retrying', message: 'Trying delivery again.' } as const;
    deliveryCueRef.current = retrying;
    setDeliveryCue(retrying);
    const attempt = ++deliveryRetryAttemptRef.current;
    void retryLastDelivery()
      .then((result) => {
        if (!mountedRef.current || deliveryRetryAttemptRef.current !== attempt) return;
        showDeliveryCueForTimeout(result);
      })
      .catch(() => {
        if (!mountedRef.current || deliveryRetryAttemptRef.current !== attempt) return;
        showDeliveryCueForTimeout({
          kind: 'failed',
          message: 'Paste Last did not finish. Try again.',
        });
      })
      .finally(() => {
        if (deliveryRetryAttemptRef.current === attempt) {
          deliveryRetryInFlightRef.current = false;
        }
      });
  }, [showDeliveryCueForTimeout]);

  const pauseDeliveryTimer = useCallback(() => {
    if (!deliveryCueRef.current || !canRetryOverlayDelivery(deliveryCueRef.current)) return;
    if (clipboardOnlyTimerRef.current) clearTimeout(clipboardOnlyTimerRef.current);
    clipboardOnlyTimerRef.current = null;
  }, []);

  const resumeDeliveryTimer = useCallback(() => {
    const cue = deliveryCueRef.current;
    if (
      statusRef.current !== 'idle'
      || clipboardOnlyTimerRef.current
      || !cue
      || !canRetryOverlayDelivery(cue)
    ) return;
    showDeliveryCueForTimeout(cue);
  }, [showDeliveryCueForTimeout, statusRef]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      deliveryRetryAttemptRef.current += 1;
      deliveryRetryInFlightRef.current = false;
      deliveryCueRef.current = null;
    };
  }, []);

  useEffect(() => { disabledRef.current = disabled; }, [disabled]);

  // Mirrors the non-idle branch of the original combined "status changed"
  // effect: any non-idle status clears a pending hotkey-miss flash. (The idle
  // branch — resetting locked mode — lives in useRecordingControls, the hook
  // that owns locked mode.)
  useEffect(() => {
    if (status === 'idle') return;
    setShowHotkeyMiss(false);
    if (hotkeyMissTimerRef.current) {
      clearTimeout(hotkeyMissTimerRef.current);
      hotkeyMissTimerRef.current = null;
    }
  }, [status, setShowHotkeyMiss]);

  // A rejected-tap event is emitted only when the double-tap window expires.
  // The setting gate lives here because the overlay is a separate webview with
  // its own React context and reads the shared localStorage settings snapshot.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<unknown>('hotkey-tap-rejected', (event) => {
      if (!isHotkeyTapRejectedPayload(event.payload)) return;
      let feedbackEnabled = hotkeyMissFeedbackRef.current;
      try {
        feedbackEnabled = loadSettings().hotkeyMissFeedback;
        hotkeyMissFeedbackRef.current = feedbackEnabled;
      } catch { /* use the latest settings snapshot */ }
      if (!shouldShowHotkeyMissFeedback(
        feedbackEnabled,
        statusRef.current,
        event.payload,
      )) return;

      if (hotkeyMissTimerRef.current) clearTimeout(hotkeyMissTimerRef.current);
      setShowHotkeyMiss(true);
      hotkeyMissTimerRef.current = setTimeout(() => {
        if (!cancelled) setShowHotkeyMiss(false);
        hotkeyMissTimerRef.current = null;
      }, HOTKEY_MISS_FLASH_MS);
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    });
    return () => {
      cancelled = true;
      if (hotkeyMissTimerRef.current) clearTimeout(hotkeyMissTimerRef.current);
      unlisten?.();
    };
  }, [statusRef, hotkeyMissFeedbackRef, setShowHotkeyMiss]);

  // Subscribe to recording-cancelled for brief red X flash
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    listen<unknown>('recording-cancelled', (event) => {
      if (cancelled) return;
      const recordingId = smartDestinationRecordingIdFromPayload(event.payload);
      if (recordingId !== null) {
        cancelledDestinationGenerationRef.current = Math.max(
          cancelledDestinationGenerationRef.current,
          recordingId,
        );
      }
      setSmartDestinationSelection(null);
      if (timeoutId) clearTimeout(timeoutId);
      setShowCancelled(true);
      timeoutId = setTimeout(() => {
        if (!cancelled) setShowCancelled(false);
        timeoutId = null;
      }, CANCELLED_FLASH_MS);
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    });
    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (status === 'idle') setSmartDestinationSelection(null);
  }, [status]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<unknown>('smart-destination-selected', (event) => {
      if (cancelled || statusRef.current === 'idle') return;
      const selection = smartDestinationSelectionFromPayload(event.payload);
      if (
        !selection
        || selection.recordingId < latestRecordingGenerationRef.current
        || selection.recordingId <= cancelledDestinationGenerationRef.current
      ) return;
      latestRecordingGenerationRef.current = Math.max(
        latestRecordingGenerationRef.current,
        selection.recordingId,
      );
      setSmartDestinationSelection(selection);
    }).then((fn) => {
      if (cancelled) fn(); else unlisten = fn;
    }).catch(() => {
      if (!cancelled) {
        setSmartDestinationSelection(null);
      }
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [statusRef]);

  // Every terminal delivery outcome carries a monotonic recording ID. A newer
  // non-clipboard outcome clears any older cue, while duplicate/stale events
  // cannot extend or resurrect it.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<unknown>('dictation-delivery-outcome', (event) => {
      if (cancelled) return;
      if (clipboardListenerFailedRef.current) return;
      if (!isDictationDeliveryOutcomePayload(event.payload)) return;
      if (event.payload.recordingId < latestRecordingGenerationRef.current) return;
      if (event.payload.recordingId <= lastDeliveryRecordingIdRef.current) return;
      if (event.payload.recordingId > microphoneFailureRecordingIdRef.current) {
        if (microphoneFailureTimerRef.current) clearTimeout(microphoneFailureTimerRef.current);
        microphoneFailureTimerRef.current = null;
        microphoneFailureRecordingIdRef.current = 0;
        setShowMicrophoneFailure(null);
      }
      latestRecordingGenerationRef.current = Math.max(
        latestRecordingGenerationRef.current,
        event.payload.recordingId,
      );
      lastDeliveryRecordingIdRef.current = event.payload.recordingId;
      setFinishedDelivery(event.payload.outcome);

      deliveryRetryAttemptRef.current += 1;
      deliveryRetryInFlightRef.current = false;
      deliveryCueRef.current = null;
      if (clipboardOnlyTimerRef.current) clearTimeout(clipboardOnlyTimerRef.current);
      clipboardOnlyTimerRef.current = null;
      const clipboardOnly = event.payload.outcome === 'clipboardOnly';
      const retryable = event.payload.retryable !== false;
      const nextCue: OverlayDeliveryCue | null = clipboardOnly ? {
        kind: 'confirmed_clipboard',
        message: retryable ? COPIED_RETRY_MESSAGE : COPIED_ONLY_MESSAGE,
        retryable,
      } : null;
      deliveryCueRef.current = nextCue;
      setDeliveryCue(nextCue);
      if (!clipboardOnly) return;

      clipboardOnlyTimerRef.current = setTimeout(() => {
        if (!cancelled) {
          deliveryCueRef.current = null;
          setDeliveryCue(null);
        }
        clipboardOnlyTimerRef.current = null;
      }, CLIPBOARD_ONLY_FLASH_MS);
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    }).catch(() => {
      if (cancelled) return;
      clipboardListenerFailedRef.current = true;
      if (clipboardOnlyTimerRef.current) clearTimeout(clipboardOnlyTimerRef.current);
      clipboardOnlyTimerRef.current = null;
      deliveryCueRef.current = null;
      setDeliveryCue(null);
      setFinishedDelivery('unknown');
    });
    return () => {
      cancelled = true;
      if (clipboardOnlyTimerRef.current) clearTimeout(clipboardOnlyTimerRef.current);
      clipboardOnlyTimerRef.current = null;
      unlisten?.();
    };
  }, []);

  // Track recording ownership independently from the string-only status event.
  // If webview delivery is delayed or reordered, an outcome from an older
  // generation cannot install a cue over newer work.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<unknown>('dictation-generation-started', (event) => {
      if (cancelled) return;
      const recordingId = recordingIdFromPayload(event.payload);
      if (recordingId == null || recordingId <= latestRecordingGenerationRef.current) return;
      latestRecordingGenerationRef.current = recordingId;
      setSmartDestinationSelection(null);
      if (recordingId > microphoneFailureRecordingIdRef.current) {
        if (microphoneFailureTimerRef.current) clearTimeout(microphoneFailureTimerRef.current);
        microphoneFailureTimerRef.current = null;
        microphoneFailureRecordingIdRef.current = 0;
        setShowMicrophoneFailure(null);
      }

      // Microphone ownership is independent of clipboard listener health.
      // Clipboard correlation still fails closed if either of its listeners
      // could not be installed.
      if (clipboardListenerFailedRef.current) return;
      if (recordingId <= lastDeliveryRecordingIdRef.current) return;
      setFinishedDelivery(null);
      deliveryRetryAttemptRef.current += 1;
      deliveryRetryInFlightRef.current = false;
      deliveryCueRef.current = null;
      if (clipboardOnlyTimerRef.current) clearTimeout(clipboardOnlyTimerRef.current);
      clipboardOnlyTimerRef.current = null;
      setDeliveryCue(null);
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    }).catch(() => {
      if (cancelled) return;
      clipboardListenerFailedRef.current = true;
      setFinishedDelivery('unknown');
      if (clipboardOnlyTimerRef.current) clearTimeout(clipboardOnlyTimerRef.current);
      clipboardOnlyTimerRef.current = null;
      deliveryRetryAttemptRef.current += 1;
      deliveryRetryInFlightRef.current = false;
      deliveryCueRef.current = null;
      setDeliveryCue(null);
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // A new active lifecycle supersedes an idle cue immediately. This prevents a
  // prior recording's timer from resurfacing after newer work returns to idle.
  useEffect(() => {
    if (status === 'idle') return;
    // The outcome of the run now processing arrives during `processing`.
    if (status !== 'processing') {
      setFinishedDelivery((current) => (current === 'unknown' ? current : null));
    }
    if (clipboardOnlyTimerRef.current) clearTimeout(clipboardOnlyTimerRef.current);
    clipboardOnlyTimerRef.current = null;
    deliveryRetryAttemptRef.current += 1;
    deliveryRetryInFlightRef.current = false;
    deliveryCueRef.current = null;
    setDeliveryCue(null);
    if (microphoneFailureTimerRef.current) clearTimeout(microphoneFailureTimerRef.current);
    microphoneFailureTimerRef.current = null;
    microphoneFailureRecordingIdRef.current = 0;
    setShowMicrophoneFailure(null);
    // A model refusal leaves the app idle; any new active lifecycle (a start
    // that got past the model gate) supersedes it. A transcribe-time signal
    // arrives after `processing` began, so it is set after this runs.
    if (status !== 'processing') {
      if (modelUnavailableTimerRef.current) clearTimeout(modelUnavailableTimerRef.current);
      modelUnavailableTimerRef.current = null;
      modelCueRef.current = null;
      setModelCue(null);
    }
  }, [status]);

  const clearModelCue = useCallback(() => {
    if (modelUnavailableTimerRef.current) clearTimeout(modelUnavailableTimerRef.current);
    modelUnavailableTimerRef.current = null;
    modelCueRef.current = null;
    setModelCue(null);
  }, []);

  // The cue ends when its model is repaired (a runtime snapshot says installed)
  // or another model is selected (the settings change, or the newly selected
  // model reports its own state), not only when the 8 s timer runs out.
  useEffect(() => {
    let cancelled = false;
    const unlistens: (() => void)[] = [];
    const selectedModel = (): string | null => {
      try {
        const model = loadSettings().model;
        return typeof model === 'string' ? model : null;
      } catch {
        return null;
      }
    };
    listen<ModelRuntimeSnapshot>('model-runtime-status-changed', (event) => {
      const cue = modelCueRef.current;
      const snapshot = event.payload;
      if (cancelled || !cue || !snapshot || typeof snapshot.modelName !== 'string') return;
      if (cue.model === null || snapshot.modelName === cue.model) {
        if (modelCueRepaired(cue, snapshot)) clearModelCue();
        return;
      }
      // A snapshot for another model: it matters only if that model is now the
      // selected one.
      if (snapshot.modelName === selectedModel()) clearModelCue();
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    }).catch(() => {});
    listen<unknown>('settings-changed', () => {
      const cue = modelCueRef.current;
      const selected = selectedModel();
      if (!cancelled && cue && cue.model !== null && selected !== null && selected !== cue.model) {
        clearModelCue();
      }
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    }).catch(() => {});
    return () => {
      cancelled = true;
      unlistens.forEach((fn) => fn());
    };
  }, [clearModelCue]);

  const confirmModelUnavailable = useCallback(async (): Promise<boolean> => {
    const cue = modelCueRef.current;
    if (!cue) return false;
    if (cue.model === null) return true;
    try {
      const live = await getModelRuntimeStatus(cue.model);
      if (modelCueRef.current !== cue) return false;
      if (modelCueRepaired(cue, live)) {
        clearModelCue();
        return false;
      }
    } catch {
      // The runtime is unreachable: keep the cue and open Settings.
    }
    const selected = (() => {
      try {
        const model = loadSettings().model;
        return typeof model === 'string' ? model : null;
      } catch {
        return null;
      }
    })();
    if (selected !== null && selected !== cue.model) {
      clearModelCue();
      return false;
    }
    return modelCueRef.current === cue;
  }, [clearModelCue]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<unknown>(MODEL_UNAVAILABLE_EVENT, (event) => {
      if (cancelled) return;
      const cue = modelUnavailableFromPayload(event.payload);
      if (!cue) return;
      if (modelUnavailableTimerRef.current) clearTimeout(modelUnavailableTimerRef.current);
      modelCueRef.current = cue;
      setModelCue(cue);
      modelUnavailableTimerRef.current = setTimeout(() => {
        if (!cancelled) {
          modelCueRef.current = null;
          setModelCue(null);
        }
        modelUnavailableTimerRef.current = null;
      }, MODEL_UNAVAILABLE_FLASH_MS);
    }).then((fn) => {
      if (cancelled) fn(); else unlisten = fn;
    }).catch(() => {
      // Non-Tauri previews do not expose the native event bridge.
    });
    return () => {
      cancelled = true;
      if (modelUnavailableTimerRef.current) clearTimeout(modelUnavailableTimerRef.current);
      modelUnavailableTimerRef.current = null;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const flashFailure = (recordingId: number, cue: MicrophoneFailureCue) => {
      if (cancelled || recordingId < latestRecordingGenerationRef.current) return;
      latestRecordingGenerationRef.current = Math.max(
        latestRecordingGenerationRef.current,
        recordingId,
      );
      microphoneFailureRecordingIdRef.current = recordingId;
      if (microphoneFailureTimerRef.current) {
        clearTimeout(microphoneFailureTimerRef.current);
      }
      setShowMicrophoneFailure(cue);
      microphoneFailureTimerRef.current = setTimeout(() => {
        if (!cancelled) {
          microphoneFailureRecordingIdRef.current = 0;
          setShowMicrophoneFailure(null);
        }
        microphoneFailureTimerRef.current = null;
      }, MICROPHONE_FAILURE_FLASH_MS);
    };
    const unlistens: (() => void)[] = [];
    listen<unknown>('recording-initialization-failed', (event) => {
      const presentation = initializationPresentationFromPayload(event.payload);
      const cue = presentation
        ? microphoneFailureCueFromAction(presentation.actionCode)
        : null;
      if (presentation && cue) flashFailure(presentation.recordingId, cue);
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    }).catch(() => {});
    listen<unknown>('recording-interrupted', (event) => {
      const presentation = interruptedPresentationFromPayload(event.payload);
      // The audio-lost re-emit repeats an interruption already flashed.
      if ((event.payload as { audioLost?: unknown } | null)?.audioLost === true) return;
      const cue = presentation
        ? microphoneFailureCueFromAction(presentation.actionCode)
        : null;
      if (presentation && cue) flashFailure(presentation.recordingId, cue);
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    }).catch(() => {});
    return () => {
      cancelled = true;
      if (microphoneFailureTimerRef.current) {
        clearTimeout(microphoneFailureTimerRef.current);
      }
      microphoneFailureTimerRef.current = null;
      microphoneFailureRecordingIdRef.current = 0;
      unlistens.forEach((fn) => fn());
    };
  }, []);

  // Subscribe to app-disabled-changed events from Rust
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<boolean>('app-disabled-changed', (event) => {
      setDisabled(event.payload);
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    });
    return () => { cancelled = true; unlisten?.(); };
  }, [setDisabled]);

  return {
    showCancelled,
    showMicrophoneFailure,
    modelUnavailable,
    confirmModelUnavailable,
    showClipboardOnly: deliveryCue !== null,
    deliveryCue,
    finishedDelivery,
    smartDestinationStatus: smartDestinationSelection?.status ?? null,
    smartDestinationAppName: smartDestinationSelection?.appName ?? null,
    retryDelivery,
    pauseDeliveryTimer,
    resumeDeliveryTimer,
    showHotkeyMiss,
    disabled,
    setDisabled,
    disabledRef,
  };
}
