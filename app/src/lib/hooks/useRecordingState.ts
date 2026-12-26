import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { cancelRecording, startRecording, stopRecording, syncFnCaptureInput, type DictationStopTrigger } from '../dictation';
import { noteCompletedRecording, ownerStart } from '../dictationOwner';
import type { SmartAutoMicrophoneRequest } from '../settings';
import { isDictationStatus } from '../types';
import type { DictationStatus } from '../types';
import { updateStats } from '../stats';
import type { HistoryInterruption, HistoryRecordingContext } from '../history';
import {
  cleanupStalledPresentationFromPayload,
  initializationPresentationFromPayload,
  interruptedPresentationFromPayload,
} from '../dictationPresentation';
import {
  recordingIdFromPayload,
  smartDestinationSelectionFromPayload,
  type SmartDestinationSelection,
} from '../smartDestination';

interface UseRecordingStateProps {
  addEntry: (text: string, duration: number, source?: 'recording' | 'file', sourceName?: string, interruption?: HistoryInterruption, details?: { rawText: string; recording: HistoryRecordingContext }) => void;
  microphone: string;
  smartAuto?: SmartAutoMicrophoneRequest | null;
  /** Synchronous admission check, including for already queued hotkey callbacks. */
  canStart?: () => boolean;
  /** True while a meeting capture owns audio so a meeting-conflict error can clear when it ends. */
  meetingBusy?: boolean;
  /** Keep React `audioLevel` state updated on every `audio-level` event (47 Hz).
   * Set to `false` when consumers read `audioLevelRef` inside rAF loops so the
   * whole `<App />` tree does not re-render 47 times/sec during dictation. */
  emitAudioLevelState?: boolean;
}

type RecordingErrorKind = 'cleanup' | 'delivery' | 'busy_meeting' | 'other';

interface RecordingErrorPresentation {
  id: number;
  message: string;
  kind: RecordingErrorKind;
  recordingId?: number;
}

interface PresentErrorOptions {
  kind?: RecordingErrorKind;
  recordingId?: number;
  producerEpoch?: number;
}

/** How long the "cleanup is still in progress" notice for a refused start stays. */
const REFUSAL_NOTICE_MS = 5000;

const AUDIO_LOST_MESSAGE =
  'Microphone capture was interrupted and the recording could not be transcribed. The audio was discarded.';

/** A stall notice names its recording; the plain "in progress" refusal notice names none. */
function isStallNotice(error: RecordingErrorPresentation | null): boolean {
  return error?.kind === 'cleanup' && error.recordingId !== undefined;
}

export function useRecordingState({ addEntry, microphone, smartAuto = null, canStart, meetingBusy = false, emitAudioLevelState = true }: UseRecordingStateProps) {
  const [status, setStatus] = useState<DictationStatus>(() => ownerStart().status);
  const [transcription, setTranscription] = useState('');
  const [errorPresentation, setErrorPresentation] = useState<RecordingErrorPresentation | null>(null);
  const [recordingStartTime, setRecordingStartTime] = useState<number | null>(
    () => (ownerStart().status === 'recording' ? Date.now() : null),
  );
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const audioLevelRef = useRef(0);
  const [lockedMode, setLockedMode] = useState(false);
  const [statsVersion, setStatsVersion] = useState(0);
  const [smartDestinationSelection, setSmartDestinationSelection] =
    useState<SmartDestinationSelection | null>(null);

  // Refs for stable callbacks (hotkey toggle reads current state)
  const statusRef = useRef(status);
  const microphoneRef = useRef(microphone);
  const smartAutoRef = useRef(smartAuto);
  const recordingStartTimeRef = useRef(recordingStartTime);
  const latestRecordingGenerationRef = useRef(0);
  // Highest generation whose lifecycle already left Starting/Recording. A
  // start response for it arriving later is stale and must not restore it.
  const endedRecordingGenerationRef = useRef(0);
  const cancelledDestinationGenerationRef = useRef(0);
  const completedRecordingIds = useRef(new Set<number>());
  const currentErrorRef = useRef<RecordingErrorPresentation | null>(null);
  const nextErrorIdRef = useRef(0);
  const errorProducerEpochRef = useRef(0);
  const dismissedErrorRef = useRef<{ message: string; recordingId?: number } | null>(null);
  const pendingAutoPasteErrorIdRef = useRef<number | null>(null);
  const refusalNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (refusalNoticeTimerRef.current) clearTimeout(refusalNoticeTimerRef.current);
  }, []);
  useEffect(() => {
    statusRef.current = status;
    if (status !== 'recording') audioLevelRef.current = 0;
  }, [status]);
  useEffect(() => { microphoneRef.current = microphone; }, [microphone]);
  useEffect(() => { smartAutoRef.current = smartAuto; }, [smartAuto]);
  // Smart Auto requests are rebuilt every render; sync only real changes.
  const fnCaptureInputKey = JSON.stringify([microphone ?? null, smartAuto ?? null]);
  useEffect(() => {
    syncFnCaptureInput(microphoneRef.current, smartAutoRef.current).catch(() => {});
  }, [fnCaptureInputKey]);
  const isStartingRef = useRef(false);
  const startOperationRef = useRef<Promise<void> | null>(null);
  const isStoppingRef = useRef(false);
  // A stop (hold release) that arrived while the start IPC was still pending
  // and no lifecycle event had claimed ownership yet. The start operation
  // consumes it and cancels exactly the generation it created.
  const stopRequestedDuringStartRef = useRef(false);

  const presentError = useCallback((message: string, options: PresentErrorOptions = {}) => {
    if (!message) return null;
    if (
      options.producerEpoch !== undefined
      && options.producerEpoch !== errorProducerEpochRef.current
    ) {
      return null;
    }
    if (
      options.recordingId !== undefined
      && options.recordingId < latestRecordingGenerationRef.current
    ) {
      return null;
    }
    const dismissed = dismissedErrorRef.current;
    if (
      dismissed?.message === message
      && dismissed.recordingId === options.recordingId
    ) {
      return null;
    }

    errorProducerEpochRef.current += 1;
    const presentation: RecordingErrorPresentation = {
      id: ++nextErrorIdRef.current,
      message,
      kind: options.kind ?? 'other',
      recordingId: options.recordingId,
    };
    currentErrorRef.current = presentation;
    setErrorPresentation(presentation);
    return presentation.id;
  }, []);

  const clearError = useCallback((expectedId?: number) => {
    if (expectedId !== undefined && currentErrorRef.current?.id !== expectedId) return;
    errorProducerEpochRef.current += 1;
    currentErrorRef.current = null;
    setErrorPresentation(null);
  }, []);

  useEffect(() => {
    if (!meetingBusy && currentErrorRef.current?.kind === 'busy_meeting') {
      clearError(currentErrorRef.current.id);
    }
  }, [meetingBusy, clearError]);

  // The "cleanup is still in progress" notice for a refused start or stop. The
  // refusal leaves the app Idle, so no status event follows it, and the
  // supervisor clearing its owner (the end of that cleanup) notifies nothing
  // after an interruption. `recording-cleanup-finished` ends the notice when it
  // does arrive; the expiry covers the paths where it does not, so an idle app
  // never keeps a stale "in progress" notice. A stall notice names its
  // recording and carries the "Restarting Murmur" guidance: it outranks this
  // one, so a refusal leaves it in place (and arms no timer that could drop
  // it); only `recording-cleanup-finished` ends it.
  const presentCleanupRefusal = useCallback((producerEpoch?: number) => {
    const current = currentErrorRef.current;
    if (isStallNotice(current)) return;
    const noticeId = presentError('Microphone cleanup is still in progress. Try again when Murmur is ready.', {
      kind: 'cleanup',
      producerEpoch,
    });
    if (refusalNoticeTimerRef.current) clearTimeout(refusalNoticeTimerRef.current);
    refusalNoticeTimerRef.current = null;
    if (noticeId !== null) {
      refusalNoticeTimerRef.current = setTimeout(() => clearError(noticeId), REFUSAL_NOTICE_MS);
    }
  }, [presentError, clearError]);

  const dismissError = useCallback(() => {
    const current = currentErrorRef.current;
    if (current) {
      dismissedErrorRef.current = {
        message: current.message,
        recordingId: current.recordingId,
      };
    }
    clearError();
  }, [clearError]);

  const beginErrorProducer = useCallback(() => {
    dismissedErrorRef.current = null;
    // A new start clears the previous attempt's error, but not a stall notice:
    // its "Restarting Murmur" guidance is the only explanation for the refusal
    // this start is about to get, and only recording-cleanup-finished ends it.
    if (!isStallNotice(currentErrorRef.current)) clearError();
    return errorProducerEpochRef.current;
  }, [clearError]);

  // Recording duration timer
  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;
    if (status === 'recording' && recordingStartTime) {
      interval = setInterval(() => {
        setRecordingDuration(Math.floor((Date.now() - recordingStartTime) / 1000));
      }, 1000);
    } else {
      setRecordingDuration(0);
    }
    return () => clearInterval(interval);
  }, [status, recordingStartTime]);

  // Sync status from Rust events — keeps main window in sync when overlay controls recording
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    let heard = false;
    const apply = (event: { payload: string }) => {
      if (isDictationStatus(event.payload)) {
        const previousStatus = statusRef.current;
        // Update the ref synchronously. Hotkey events can arrive before React
        // commits the state update, and transition decisions read this ref.
        statusRef.current = event.payload;
        setStatus(event.payload);
        if (
          event.payload === 'recovering'
          || event.payload === 'idle'
          || event.payload === 'processing'
        ) {
          endedRecordingGenerationRef.current = Math.max(
            endedRecordingGenerationRef.current,
            latestRecordingGenerationRef.current,
          );
        }
        // When recording starts from the overlay, handleStart doesn't run in this window.
        // Seed recordingStartTime so the duration timer ticks.
        if (event.payload === 'recording' && !recordingStartTimeRef.current) {
          const now = Date.now();
          recordingStartTimeRef.current = now;
          setRecordingStartTime(now);
        }
        // When recording stops, clear recordingStartTime.
        if (
          event.payload === 'idle'
          || event.payload === 'starting'
          || event.payload === 'recovering'
          || event.payload === 'processing'
        ) {
          recordingStartTimeRef.current = null;
          setRecordingStartTime(null);
        }
        // If idle arrived externally (e.g. Escape cancel), unblock handleStop
        // so the next recording cycle can stop normally.
        if (event.payload === 'idle') {
          isStoppingRef.current = false;
          setSmartDestinationSelection(null);
          if (previousStatus === 'recovering') {
            // Recovery reaching Idle is authoritative. Invalidate any invoke
            // response that was produced before this transition and clear only
            // the cleanup notice associated with that lifecycle. A distinct,
            // newer error remains visible.
            errorProducerEpochRef.current += 1;
            if (currentErrorRef.current?.kind === 'cleanup') {
              currentErrorRef.current = null;
              setErrorPresentation(null);
            }
          }
        }
      }
    };
    listen<string>('recording-status-changed', (event) => {
      heard = true;
      apply(event);
    }).then(async (fn) => {
      if (cancelled) { fn(); return; }
      unlisten = fn;
      if (!ownerStart().resumed) return;
      // The recording this page took over may have moved on before the
      // listener registered. Any event heard since is newer than this read.
      const snapshot = await invoke<{ state?: unknown } | null>('get_status');
      if (!cancelled && !heard && isDictationStatus(snapshot?.state) && snapshot.state !== statusRef.current) {
        apply({ payload: snapshot.state });
      }
    }).catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  // Audio initialization failures are terminal for the attempt. Cancellation
  // briefly reports Recovering before Idle while detached Core Audio cleanup
  // continues asynchronously, so keep the error visible across that transition.
  useEffect(() => {
    let cancelled = false;
    const unlistens: (() => void)[] = [];
    const acceptPresentationGeneration = (recordingId: number) => {
      if (recordingId < latestRecordingGenerationRef.current) return false;
      if (recordingId > latestRecordingGenerationRef.current) {
        latestRecordingGenerationRef.current = recordingId;
        dismissedErrorRef.current = null;
        clearError();
      }
      return true;
    };
    listen<unknown>('dictation-generation-started', (event) => {
      if (cancelled) return;
      const payload = event.payload as Record<string, unknown> | null;
      const recordingId = payload?.recordingId;
      if (
        typeof recordingId === 'number'
        && Number.isSafeInteger(recordingId)
        && recordingId > latestRecordingGenerationRef.current
      ) {
        latestRecordingGenerationRef.current = recordingId;
        dismissedErrorRef.current = null;
        clearError();
        setSmartDestinationSelection(null);
      }
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    });
    listen<unknown>('smart-destination-selected', (event) => {
      if (cancelled) return;
      const selection = smartDestinationSelectionFromPayload(event.payload);
      if (
        !selection
        || statusRef.current === 'idle'
        || selection.recordingId < latestRecordingGenerationRef.current
        || selection.recordingId <= cancelledDestinationGenerationRef.current
      ) return;
      if (selection.recordingId > latestRecordingGenerationRef.current) {
        latestRecordingGenerationRef.current = selection.recordingId;
        dismissedErrorRef.current = null;
        clearError();
      }
      setSmartDestinationSelection(selection);
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    });
    listen<unknown>('recording-cancelled', (event) => {
      if (cancelled) return;
      const recordingId = recordingIdFromPayload(event.payload);
      if (recordingId !== null) {
        cancelledDestinationGenerationRef.current = Math.max(
          cancelledDestinationGenerationRef.current,
          recordingId,
        );
      }
      setSmartDestinationSelection(null);
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    });
    listen<unknown>('recording-initialization-failed', (event) => {
      if (cancelled) return;
      const presentation = initializationPresentationFromPayload(event.payload);
      if (!presentation || !acceptPresentationGeneration(presentation.recordingId)) return;
      const payload = event.payload as Record<string, unknown>;
      const message = typeof payload.error === 'string'
        ? payload.error
        : 'Microphone initialization failed.';
      presentError(message, { recordingId: presentation.recordingId });
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    });
    listen<unknown>('recording-recovery-stalled', (event) => {
      if (cancelled) return;
      const presentation = cleanupStalledPresentationFromPayload(event.payload);
      if (!presentation || !acceptPresentationGeneration(presentation.recordingId)) return;
      presentError(
        'Murmur is still waiting for macOS audio to finish stopping the microphone. '
        + 'Restarting Murmur clears this stop, but macOS audio may still need time to recover.',
        { kind: 'cleanup', recordingId: presentation.recordingId },
      );
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    });
    listen<unknown>('recording-cleanup-finished', (event) => {
      if (cancelled) return;
      const recordingId = recordingIdFromPayload(event.payload);
      const current = currentErrorRef.current;
      if (recordingId === null || current?.kind !== 'cleanup') return;
      // A stall notice names its recording. The "cleanup is still in progress"
      // notice for a refused start or stop names none: that refusal leaves the
      // app Idle, so no status event follows it, and the retiring capture's
      // own cleanup-finished is what ends it. Core publishes that event only
      // for the current recording, so any one that arrives is the right one.
      if (current.recordingId === undefined || current.recordingId === recordingId) {
        clearError(current.id);
      }
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    });
    listen<unknown>('recording-interrupted', (event) => {
      if (cancelled) return;
      const presentation = interruptedPresentationFromPayload(event.payload);
      if (!presentation) return;
      const payload = event.payload as Record<string, unknown>;
      // A lost recording is always reported, even when a newer one has started
      // since. The notice then carries no recording id (so the staleness guard
      // admits it) and shows only when no notice is active: one that belongs to
      // the current or a newer recording is never replaced.
      if (payload.audioLost === true && presentation.recordingId < latestRecordingGenerationRef.current) {
        if (!currentErrorRef.current) presentError(AUDIO_LOST_MESSAGE);
        return;
      }
      if (!acceptPresentationGeneration(presentation.recordingId)) return;
      // `audioLost` is the re-emit after a refused auto-stop purged the retained
      // capture: it replaces the earlier "transcribing" notice, because nothing
      // is left to transcribe.
      presentError(payload.audioLost === true
        ? AUDIO_LOST_MESSAGE
        : payload.autoTranscribe === true
          ? 'Microphone capture was interrupted. Murmur is transcribing the audio received so far.'
          : 'Microphone capture was interrupted before enough audio was received.', {
        recordingId: presentation.recordingId,
      });
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    });
    return () => {
      cancelled = true;
      unlistens.forEach((fn) => fn());
    };
  }, [clearError, presentError]);

  // Subscribe to live audio level for waveform visualisation
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<number>('audio-level', (event) => {
      audioLevelRef.current = event.payload;
      // The level only moves the main window's recording bar. While that
      // window is hidden (or when callers read `audioLevelRef` directly from
      // rAF) each sample would re-render all of App ~47 times a second for
      // nothing. Stop on Silence has its own listener and is unaffected.
      if (!emitAudioLevelState || document.visibilityState === 'hidden') return;
      setAudioLevel(event.payload);
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    });
    return () => { cancelled = true; unlisten?.(); };
  }, [emitAudioLevelState]);

  // Listen for auto-paste failures and surface a hint to the user
  const pasteErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    let cancelled = false;
    const unlistens: (() => void)[] = [];
    listen<string>('auto-paste-failed', (event) => {
      const errorId = presentError(event.payload);
      pendingAutoPasteErrorIdRef.current = errorId;
      if (pasteErrorTimerRef.current) clearTimeout(pasteErrorTimerRef.current);
      if (errorId !== null) {
        pasteErrorTimerRef.current = setTimeout(() => clearError(errorId), 5000);
      }
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    });
    listen<unknown>('dictation-delivery-outcome', (event) => {
      const payload = event.payload as Record<string, unknown> | null;
      const recordingId = payload?.recordingId;
      const outcome = payload?.outcome;
      if (
        typeof recordingId !== 'number'
        || !Number.isSafeInteger(recordingId)
        || recordingId <= 0
        || typeof outcome !== 'string'
      ) return;
      const pendingErrorId = pendingAutoPasteErrorIdRef.current;
      pendingAutoPasteErrorIdRef.current = null;
      const current = currentErrorRef.current;
      if (
        outcome !== 'clipboardOnly'
        // A retry could never paste into an unidentified app: keep the plain hint.
        || payload?.retryable === false
        || pendingErrorId === null
        || current?.id !== pendingErrorId
      ) return;
      const retryable: RecordingErrorPresentation = {
        ...current,
        kind: 'delivery',
        recordingId,
      };
      currentErrorRef.current = retryable;
      setErrorPresentation(retryable);
    }).then((fn) => {
      if (cancelled) fn(); else unlistens.push(fn);
    });
    return () => {
      cancelled = true;
      unlistens.forEach((fn) => fn());
      pendingAutoPasteErrorIdRef.current = null;
      if (pasteErrorTimerRef.current) clearTimeout(pasteErrorTimerRef.current);
    };
  }, [clearError, presentError]);

  // Listen for file-output (save transcript/audio) failures and surface a hint.
  // Reuses the same auto-clearing error banner as auto-paste failures.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<string>('file-output-failed', (event) => {
      pendingAutoPasteErrorIdRef.current = null;
      const errorId = presentError(event.payload);
      if (pasteErrorTimerRef.current) clearTimeout(pasteErrorTimerRef.current);
      if (errorId !== null) {
        pasteErrorTimerRef.current = setTimeout(() => clearError(errorId), 5000);
      }
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    });
    return () => { cancelled = true; unlisten?.(); };
  }, [clearError, presentError]);

  // Sync transcription results from Rust — picks up text when recording was
  // initiated from the overlay (where handleStop doesn't run in this window).
  // Skip if isStoppingRef is true — handleStop is active and will handle it.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<{ text: string; rawText?: string; duration: number; interrupted?: HistoryInterruption; recording?: HistoryRecordingContext }>('transcription-complete', (event) => {
      // Single source of truth for history entries — always handle here,
      // never in handleStop, to avoid race-condition duplicates.
      const { text, rawText, duration, interrupted, recording } = event.payload;
      if (text) {
        if (recording) {
          if (completedRecordingIds.current.has(recording.recordingId)) return;
          completedRecordingIds.current.add(recording.recordingId);
          noteCompletedRecording(recording.recordingId);
        }
        setTranscription(text);
        const details = typeof rawText === 'string' && recording
          ? { rawText, recording }
          : undefined;
        if (details) {
          addEntry(text, duration, 'recording', undefined, interrupted, details);
        } else {
          addEntry(text, duration, 'recording', undefined, interrupted);
        }
        updateStats(text, duration);
        setStatsVersion(v => v + 1);
      }
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    });
    return () => { cancelled = true; unlisten?.(); };
  }, [addEntry]);

  const beginRecording = useCallback(async (origin: 'toggle' | 'hold', gestureToken?: string) => {
    if (canStart && !canStart()) return;
    if (startOperationRef.current) {
      await startOperationRef.current;
      return;
    }
    isStartingRef.current = true;
    stopRequestedDuringStartRef.current = false;
    const operation = (async () => {
      const producerEpoch = beginErrorProducer();
      try {
        const res = await startRecording(microphoneRef.current, origin, smartAutoRef.current, gestureToken);
        const stopRequested = stopRequestedDuringStartRef.current;
        stopRequestedDuringStartRef.current = false;
        // These two responses may describe a transform-owned supervisor
        // attempt while dictation itself is Idle. Lifecycle events remain the
        // authority; never let a later invoke response overwrite them.
        const responseOwnsDictationState = res.type !== 'audio_recovering'
          && res.type !== 'already_starting';
        // Lifecycle events for this generation may already have ended it
        // (starting → recovering → idle) before this response arrived.
        const generationEnded = typeof res.recordingId === 'number'
          && res.recordingId <= endedRecordingGenerationRef.current;
        if (responseOwnsDictationState && isDictationStatus(res.state)) {
          // A fast device can emit Recording before the invoke promise resolves.
          // Never let the older `recording_starting` response move that newer
          // lifecycle event backwards.
          const staleStartingResponse = res.state === 'starting'
            && (generationEnded
              || (statusRef.current !== 'idle' && statusRef.current !== 'starting'));
          if (!staleStartingResponse) {
            statusRef.current = res.state;
            setStatus(res.state);
          }
        }
        if (res.type !== 'recording_starting') {
          if (res.type === 'error') presentError(res.error || 'Unknown error', { producerEpoch });
          else if (res.type === 'model_unavailable') presentError('The speech model is not ready. Open Settings → AI & models → Speech-to-text to repair it.', { producerEpoch });
          else if (res.type === 'busy_benchmarking') presentError('Wait for the benchmark to finish.', { producerEpoch });
          else if (res.type === 'busy_transcribing_file') presentError('Wait for the file transcription to finish.', { producerEpoch });
          else if (res.type === 'busy_meeting') presentError('Stop the meeting capture before starting dictation.', { kind: 'busy_meeting', producerEpoch });
          else if (res.type === 'busy_restarting') presentError('Murmur is restarting to finish a permission reset. Try again in a moment.', { producerEpoch });
          // Without these three the press is a silent no-op: Rust refuses the
          // start but nothing tells the user why.
          else if (res.type === 'busy_transforming') presentError('Wait for the transform to finish.', { producerEpoch });
          else if (res.type === 'busy_recording_corpus') presentError('Finish the corpus recording before starting dictation.', { producerEpoch });
          else if (res.type === 'audio_recovering') {
            presentCleanupRefusal(producerEpoch);
          }
        }
        if (stopRequested && res.type === 'recording_starting' && !generationEnded) {
          // The hold was released before this start was accepted. Cancel the
          // generation it created; a newer recording is never touched.
          try {
            await cancelRecording(res.recordingId);
          } catch {
            // The generation ended on its own; nothing is left to cancel.
          }
        }
      } catch (err) {
        stopRequestedDuringStartRef.current = false;
        statusRef.current = 'idle';
        setStatus('idle');
        presentError(String(err), { producerEpoch });
        setRecordingStartTime(null);
        recordingStartTimeRef.current = null;
      } finally {
        isStartingRef.current = false;
      }
    })();
    startOperationRef.current = operation;
    try {
      await operation;
    } finally {
      if (startOperationRef.current === operation) {
        startOperationRef.current = null;
      }
    }
  }, [beginErrorProducer, presentError, presentCleanupRefusal, clearError, canStart]);

  // Admission checks must see dispatched starts before native confirmation or
  // a lifecycle event updates status. Read the synchronous refs, not a render.
  const isCaptureBusy = useCallback(() => isStartingRef.current || statusRef.current !== 'idle', []);

  const handleStart = useCallback(() => beginRecording('toggle'), [beginRecording]);
  const handleHoldStart = useCallback((gestureToken?: string) => beginRecording('hold', gestureToken), [beginRecording]);

  const handleStop = useCallback(async (stopTrigger: DictationStopTrigger = 'other') => {
    if (isStoppingRef.current) return;
    if (startOperationRef.current && statusRef.current === 'idle') {
      // The start IPC has not claimed ownership yet, so there is nothing to
      // stop now. Dropping this would let the start begin capture after the
      // key was already released.
      stopRequestedDuringStartRef.current = true;
      return;
    }
    isStoppingRef.current = true;
    const producerEpoch = errorProducerEpochRef.current;
    try {
      if (statusRef.current === 'starting') {
        await cancelRecording();
        return;
      }
      if (statusRef.current === 'recovering') {
        presentCleanupRefusal();
        return;
      }
      if (statusRef.current !== 'recording') {
        return;
      }
      statusRef.current = 'processing';
      setStatus('processing');
      const res = await stopRecording(stopTrigger);
      if (res.text) {
        setTranscription(res.text);
        // addEntry/updateStats handled by transcription-complete event listener
        // to avoid race-condition duplicates.
      }
      if (res.type === 'error') presentError(res.error || 'Unknown error', { producerEpoch });
      // Only update status from the return value if we're still in
      // processing. If cancel already set us to idle (or a new recording
      // started), don't clobber the current state with a stale result.
      // Event handlers update statusRef synchronously, so this check cannot
      // lag behind React rendering.
      const newStatus = isDictationStatus(res.state) ? res.state : 'idle';
      if (statusRef.current === 'processing') {
        statusRef.current = newStatus;
        setStatus(newStatus);
      }
    } catch (err) {
      presentError(String(err), { producerEpoch });
      statusRef.current = 'idle';
      setStatus('idle');
    } finally {
      isStoppingRef.current = false;
    }
  }, [presentError, presentCleanupRefusal]);

  // Stable toggle for hotkey use — reads status from ref
  const toggleRecording = useCallback(async (gestureToken?: string) => {
    if (statusRef.current === 'recovering') {
      // A double-tap during microphone cleanup sends no IPC (a stop in
      // Recovering is not a user step), but it must not be a silent no-op:
      // show the same notice a refused hold press or window stop shows.
      presentCleanupRefusal();
      return;
    }
    if (statusRef.current === 'processing') return;
    if (statusRef.current === 'recording' || statusRef.current === 'starting') {
      await handleStop('toggle');
    } else {
      await beginRecording('toggle', gestureToken);
    }
  }, [beginRecording, handleStop, presentCleanupRefusal]);

  // Side effects must live outside the setLockedMode updater to avoid double-firing in StrictMode
  const toggleLockedMode = useCallback(async () => {
    const next = !lockedMode;
    setLockedMode(next);
    if (next && statusRef.current !== 'recording') {
      await handleStart();
    } else if (!next && statusRef.current === 'recording') {
      await handleStop();
    }
  }, [lockedMode, handleStart, handleStop]);

  return {
    status,
    isCaptureBusy,
    transcription,
    recordingDuration,
    error: errorPresentation?.message ?? '',
    canRetryDelivery: errorPresentation?.kind === 'delivery',
    dismissError,
    handleStart,
    handleHoldStart,
    handleStop,
    toggleRecording,
    audioLevel,
    audioLevelRef,
    smartDestinationStatus: smartDestinationSelection?.status ?? null,
    smartDestinationAppName: smartDestinationSelection?.appName ?? null,
    lockedMode,
    toggleLockedMode,
    statsVersion,
  };
}
