import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DictationStatus } from '../types';

type EventListener = (event: { payload: unknown }) => void;

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, EventListener>(),
  unlistens: new Map<string, ReturnType<typeof vi.fn>>(),
  listenFailures: new Set<string>(),
  deferredListeners: new Set<string>(),
  deferredResolves: new Map<string, () => void>(),
  retryLastDelivery: vi.fn(),
  selectedModel: 'parakeet-tdt-0.6b-v3-coreml',
  getModelRuntimeStatus: vi.fn(),
  listen: vi.fn((event: string, handler: EventListener) => {
    if (mocks.listenFailures.has(event)) {
      return Promise.reject(new Error(`${event} unavailable`));
    }
    const unlisten = vi.fn();
    mocks.handlers.set(event, handler);
    mocks.unlistens.set(event, unlisten);
    if (mocks.deferredListeners.has(event)) {
      return new Promise<() => void>((resolve) => {
        mocks.deferredResolves.set(event, () => resolve(unlisten));
      });
    }
    return Promise.resolve(unlisten);
  }),
}));

vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));
vi.mock('../settings', () => ({
  loadSettings: () => ({ hotkeyMissFeedback: false, model: mocks.selectedModel }),
}));
vi.mock('../modelRuntime', () => ({ getModelRuntimeStatus: mocks.getModelRuntimeStatus }));
vi.mock('../deliveryRecovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../deliveryRecovery')>()),
  retryLastDelivery: mocks.retryLastDelivery,
}));

import { MODEL_UNAVAILABLE_FLASH_MS } from '../modelUnavailable';
import {
  canRetryOverlayDelivery,
  CLIPBOARD_ONLY_FLASH_MS,
  COPIED_ONLY_MESSAGE,
  COPIED_RETRY_MESSAGE,
  MICROPHONE_FAILURE_FLASH_MS,
  type OverlayRuntime,
  useOverlayRuntime,
} from './useOverlayRuntime';

function Harness({ status = 'idle' }: { status?: DictationStatus }) {
  const statusRef = useRef<DictationStatus>(status);
  statusRef.current = status;
  const hotkeyMissFeedbackRef = useRef(false);
  current = useOverlayRuntime({
    status,
    statusRef,
    disabled: false,
    setDisabled: vi.fn(),
    showHotkeyMiss: false,
    setShowHotkeyMiss: vi.fn(),
    hotkeyMissFeedbackRef,
  });
  return null;
}

let current: OverlayRuntime | null = null;

describe('useOverlayRuntime transient cues', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.unlistens.clear();
    mocks.listenFailures.clear();
    mocks.deferredListeners.clear();
    mocks.deferredResolves.clear();
    mocks.retryLastDelivery.mockReset();
    mocks.selectedModel = 'parakeet-tdt-0.6b-v3-coreml';
    mocks.getModelRuntimeStatus.mockReset();
    mocks.getModelRuntimeStatus.mockResolvedValue({ installState: 'notInstalled' });
    mocks.retryLastDelivery.mockResolvedValue({
      kind: 'auto_pasted',
      message: 'Last delivery pasted securely.',
    });
    current = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  async function emitDelivery(recordingId: number, outcome = 'clipboardOnly', retryable?: boolean) {
    await act(async () => {
      mocks.handlers.get('dictation-delivery-outcome')?.({
        payload: { recordingId, outcome, ...(retryable === undefined ? {} : { retryable }) },
      });
    });
  }

  async function emitGeneration(recordingId: number) {
    await act(async () => {
      mocks.handlers.get('dictation-generation-started')?.({
        payload: { recordingId },
      });
    });
  }

  async function emitSmartDestination(
    recordingId: number,
    status: unknown,
    appName?: unknown,
  ) {
    await act(async () => {
      mocks.handlers.get('smart-destination-selected')?.({
        payload: { recordingId, status, appName },
      });
    });
  }

  async function emitInitializationFailure(errorKind: unknown, recordingId = 1) {
    const actionCode = errorKind === 'permission_denied'
      ? 'open_microphone_settings'
      : errorKind === 'device_unavailable'
        ? 'choose_microphone'
        : 'retry';
    await act(async () => {
      mocks.handlers.get('recording-initialization-failed')?.({
        payload: {
          recordingId,
          errorKind,
          statusCode: 'microphone_initialization_failed',
          actionCode,
        },
      });
    });
  }

  async function emitInterruption(recordingId: number, autoTranscribe: boolean) {
    await act(async () => {
      mocks.handlers.get('recording-interrupted')?.({
        payload: {
          recordingId,
          autoTranscribe,
          statusCode: 'microphone_interrupted',
          actionCode: autoTranscribe ? 'wait_for_partial_transcription' : 'retry',
        },
      });
    });
  }

  it('does not re-flash the microphone-failure cue for the audio-lost re-emit', async () => {
    await act(async () => {
      mocks.handlers.get('recording-interrupted')?.({
        payload: {
          recordingId: 4, autoTranscribe: false, audioLost: true,
          statusCode: 'microphone_interrupted', actionCode: 'retry',
        },
      });
    });
    expect(current?.showMicrophoneFailure).toBeNull();
  });

  it('shows a typed device-unavailable cue for a bounded five seconds', async () => {
    expect(current?.showMicrophoneFailure).toBeNull();

    await emitInitializationFailure('device_unavailable');
    expect(current?.showMicrophoneFailure).toBe('chooseMicrophone');

    await act(async () => vi.advanceTimersByTime(MICROPHONE_FAILURE_FLASH_MS - 1));
    expect(current?.showMicrophoneFailure).toBe('chooseMicrophone');

    await act(async () => vi.advanceTimersByTime(1));
    expect(current?.showMicrophoneFailure).toBeNull();
  });

  it('uses exact permission and interruption actions and ignores malformed payloads', async () => {
    await emitInitializationFailure('permission_denied');
    expect(current?.showMicrophoneFailure).toBe('openMicrophoneSettings');

    await emitGeneration(2);
    await act(async () => {
      mocks.handlers.get('recording-initialization-failed')?.({ payload: null });
    });
    expect(current?.showMicrophoneFailure).toBeNull();

    await act(async () => {
      mocks.handlers.get('recording-interrupted')?.({ payload: { recordingId: 2 } });
    });
    expect(current?.showMicrophoneFailure).toBeNull();

    await emitInterruption(2, false);
    expect(current?.showMicrophoneFailure).toBe('retry');

    await emitInterruption(2, true);
    expect(current?.showMicrophoneFailure).toBe('waitForPartialTranscription');
  });

  it('restarts the full failure timeout and adopts the latest typed cue', async () => {
    await emitInitializationFailure('device_unavailable');
    await act(async () => vi.advanceTimersByTime(MICROPHONE_FAILURE_FLASH_MS - 1000));

    await emitInitializationFailure('backend_error');
    expect(current?.showMicrophoneFailure).toBe('retry');

    await act(async () => vi.advanceTimersByTime(1000));
    expect(current?.showMicrophoneFailure).toBe('retry');

    await act(async () => vi.advanceTimersByTime(MICROPHONE_FAILURE_FLASH_MS - 1000));
    expect(current?.showMicrophoneFailure).toBeNull();
  });

  it('clears an older failure cue when a newer recording generation starts', async () => {
    await emitInitializationFailure('device_unavailable');
    expect(current?.showMicrophoneFailure).toBe('chooseMicrophone');

    await emitGeneration(2);
    expect(current?.showMicrophoneFailure).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the smart destination scoped to the active overlay generation', async () => {
    await act(async () => root.unmount());
    mocks.handlers.clear();
    mocks.unlistens.clear();
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness status="recording" />);
      await Promise.resolve();
    });

    await emitGeneration(20);
    await emitSmartDestination(20, 'current', 'T3 Code');
    expect(current?.smartDestinationStatus).toBe('current');
    expect(current?.smartDestinationAppName).toBe('T3 Code');

    await emitSmartDestination(19, 'recent', 'Old App');
    await emitSmartDestination(20, 'invalid');
    expect(current?.smartDestinationStatus).toBe('current');
    expect(current?.smartDestinationAppName).toBe('T3 Code');

    await emitGeneration(21);
    expect(current?.smartDestinationStatus).toBeNull();
    expect(current?.smartDestinationAppName).toBeNull();
    await emitSmartDestination(21, 'recent', 'Notes');
    expect(current?.smartDestinationStatus).toBe('recent');
    expect(current?.smartDestinationAppName).toBe('Notes');

    await act(async () => {
      mocks.handlers.get('recording-cancelled')?.({ payload: { recordingId: 21 } });
    });
    expect(current?.smartDestinationStatus).toBeNull();
    expect(current?.smartDestinationAppName).toBeNull();
    await emitSmartDestination(21, 'unavailable');
    expect(current?.smartDestinationStatus).toBeNull();

    await emitGeneration(22);
    await emitSmartDestination(22, 'unavailable');
    expect(current?.smartDestinationStatus).toBe('unavailable');
    await act(async () => root.render(<Harness status="idle" />));
    expect(current?.smartDestinationStatus).toBeNull();
    expect(current?.smartDestinationAppName).toBeNull();
    await emitSmartDestination(22, 'current');
    expect(current?.smartDestinationStatus).toBeNull();
  });

  it('cleans up a smart destination listener that resolves after unmount', async () => {
    await act(async () => root.unmount());
    mocks.handlers.clear();
    mocks.unlistens.clear();
    mocks.deferredListeners.add('smart-destination-selected');
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness status="recording" />);
      await Promise.resolve();
    });
    const delayedHandler = mocks.handlers.get('smart-destination-selected');

    await act(async () => root.unmount());
    await act(async () => delayedHandler?.({
      payload: { recordingId: 30, status: 'current' },
    }));
    expect(current?.smartDestinationStatus).toBeNull();
    await act(async () => {
      mocks.deferredResolves.get('smart-destination-selected')?.();
      await Promise.resolve();
    });
    expect(mocks.unlistens.get('smart-destination-selected')).toHaveBeenCalledOnce();
    root = createRoot(container);
  });

  it('rejects delayed initialization and interruption failures from an older generation', async () => {
    await emitGeneration(3);
    await emitInitializationFailure('device_unavailable', 2);
    await act(async () => {
      mocks.handlers.get('recording-interrupted')?.({
        payload: {
          recordingId: 2,
          autoTranscribe: false,
          statusCode: 'microphone_interrupted',
          actionCode: 'retry',
        },
      });
    });
    expect(current?.showMicrophoneFailure).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses a newer delivery as an ownership floor for delayed microphone failures', async () => {
    await emitDelivery(4);
    await emitInitializationFailure('device_unavailable', 3);
    expect(current?.showMicrophoneFailure).toBeNull();
    expect(current?.showClipboardOnly).toBe(true);
  });

  it('clears an older microphone failure when a newer delivery arrives first', async () => {
    await emitInitializationFailure('device_unavailable', 8);
    expect(current?.showMicrophoneFailure).toBe('chooseMicrophone');

    await emitDelivery(9);
    await emitGeneration(9);
    expect(current?.showMicrophoneFailure).toBeNull();
    expect(current?.showClipboardOnly).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('clears microphone failure even when the clipboard delivery listener is unavailable', async () => {
    await act(async () => root.unmount());
    mocks.handlers.clear();
    mocks.unlistens.clear();
    mocks.listenFailures.add('dictation-delivery-outcome');
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
      await Promise.resolve();
    });

    await emitInitializationFailure('device_unavailable', 5);
    expect(current?.showMicrophoneFailure).toBe('chooseMicrophone');
    await emitGeneration(6);
    expect(current?.showMicrophoneFailure).toBeNull();
    // Without outcomes the finish cue cannot tell success from nothing.
    expect(current?.finishedDelivery).toBe('unknown');
  });

  it('clears microphone failure on active status when generation listeners are unavailable', async () => {
    await act(async () => root.unmount());
    mocks.handlers.clear();
    mocks.unlistens.clear();
    mocks.listenFailures.add('dictation-generation-started');
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
      await Promise.resolve();
    });

    await emitInitializationFailure('device_unavailable', 10);
    expect(current?.showMicrophoneFailure).toBe('chooseMicrophone');
    await act(async () => root.render(<Harness status="starting" />));
    expect(current?.showMicrophoneFailure).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores a failure callback after cleanup while listener registration is pending', async () => {
    await act(async () => root.unmount());
    mocks.handlers.clear();
    mocks.unlistens.clear();
    mocks.deferredListeners.add('recording-initialization-failed');
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
    });
    const delayedHandler = mocks.handlers.get('recording-initialization-failed');

    await act(async () => root.unmount());
    await act(async () => {
      delayedHandler?.({
        payload: {
          recordingId: 7,
          errorKind: 'device_unavailable',
          statusCode: 'microphone_initialization_failed',
          actionCode: 'choose_microphone',
        },
      });
    });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      mocks.deferredResolves.get('recording-initialization-failed')?.();
      await Promise.resolve();
    });
    expect(mocks.unlistens.get('recording-initialization-failed')).toHaveBeenCalledOnce();
    root = createRoot(container);
  });

  it('clears the failure timer and both listeners on unmount', async () => {
    await emitInitializationFailure('device_unavailable');
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => root.unmount());
    expect(mocks.unlistens.get('recording-initialization-failed')).toHaveBeenCalledOnce();
    expect(mocks.unlistens.get('recording-interrupted')).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    root = createRoot(container);
  });

  it('cleans up the surviving listener when one failure listener is unavailable', async () => {
    await act(async () => root.unmount());
    mocks.handlers.clear();
    mocks.unlistens.clear();
    mocks.listenFailures.add('recording-initialization-failed');
    root = createRoot(container);

    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(current?.showMicrophoneFailure).toBeNull();

    await act(async () => root.unmount());
    expect(mocks.unlistens.get('recording-interrupted')).toHaveBeenCalledOnce();
    root = createRoot(container);
  });

  it('shows the cue for a bounded five seconds', async () => {
    expect(current?.showClipboardOnly).toBe(false);

    await emitDelivery(1);
    expect(current?.showClipboardOnly).toBe(true);

    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS - 1));
    expect(current?.showClipboardOnly).toBe(true);

    await act(async () => vi.advanceTimersByTime(1));
    expect(current?.showClipboardOnly).toBe(false);
  });

  it('cancels the expiring cue while retrying and uses the returned result', async () => {
    await emitDelivery(1);
    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS - 1));
    await act(async () => current?.pauseDeliveryTimer());
    await act(async () => vi.advanceTimersByTime(1));
    expect(current?.deliveryCue?.kind).toBe('confirmed_clipboard');

    await act(async () => {
      current?.retryDelivery();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.retryLastDelivery).toHaveBeenCalledOnce();
    expect(current?.deliveryCue).toEqual({
      kind: 'auto_pasted',
      message: 'Last delivery pasted securely.',
    });
    await act(async () => vi.advanceTimersByTime(1));
    expect(current?.deliveryCue?.kind).toBe('auto_pasted');
  });

  it('restarts the full timeout when a pressed retry interaction is cancelled', async () => {
    await emitDelivery(1);
    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS - 1));
    await act(async () => current?.pauseDeliveryTimer());
    await act(async () => vi.advanceTimersByTime(1000));
    expect(current?.deliveryCue?.kind).toBe('confirmed_clipboard');

    await act(async () => current?.resumeDeliveryTimer());
    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS - 1));
    expect(current?.deliveryCue?.kind).toBe('confirmed_clipboard');
    await act(async () => vi.advanceTimersByTime(1));
    expect(current?.deliveryCue).toBeNull();
  });

  it.each([
    ['auto_pasted', 'Last delivery pasted securely.'],
    ['clipboard_only', 'Text copied to the clipboard.'],
    ['empty', 'Nothing to paste yet.'],
    ['busy', 'Paste Last is already running.'],
    ['failed', 'Paste Last did not finish.'],
  ] as const)('presents the returned %s retry result for a bounded interval', async (kind, message) => {
    mocks.retryLastDelivery.mockResolvedValueOnce({ kind, message });
    await emitDelivery(1);
    await act(async () => {
      current?.retryDelivery();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(current?.deliveryCue).toEqual({ kind, message });
    expect(current?.showClipboardOnly).toBe(true);

    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS));
    expect(current?.deliveryCue).toBeNull();
  });

  it('does not subscribe to uncorrelated retry broadcasts', () => {
    expect(mocks.handlers.has('delivery-retry-feedback')).toBe(false);
  });

  it('does not restore a late retry result after newer work starts', async () => {
    let resolveRetry!: (result: { kind: 'auto_pasted'; message: string }) => void;
    mocks.retryLastDelivery.mockReturnValueOnce(new Promise((resolve) => {
      resolveRetry = resolve;
    }));
    await emitDelivery(1);
    await act(async () => current?.retryDelivery());
    expect(current?.deliveryCue?.kind).toBe('retrying');

    await act(async () => root.render(<Harness status="starting" />));
    expect(current?.deliveryCue).toBeNull();
    await act(async () => {
      resolveRetry({ kind: 'auto_pasted', message: 'Late result.' });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(current?.deliveryCue).toBeNull();
  });

  it('restarts the full timeout for a newer clipboard-only delivery', async () => {
    await emitDelivery(1);
    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS - 1000));

    await emitDelivery(2);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(current?.showClipboardOnly).toBe(true);

    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS - 1000));
    expect(current?.showClipboardOnly).toBe(false);
  });

  it('does not extend the cue for a duplicate delivery event', async () => {
    await emitDelivery(4);
    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS - 1000));

    await emitDelivery(4);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(current?.showClipboardOnly).toBe(false);
  });

  it('ignores stale and malformed delivery events', async () => {
    await emitDelivery(8);
    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS));

    await emitDelivery(7);
    expect(current?.showClipboardOnly).toBe(false);

    await act(async () => {
      mocks.handlers.get('dictation-delivery-outcome')?.({ payload: { recordingId: 9 } });
    });
    expect(current?.showClipboardOnly).toBe(false);
  });

  it.each(['autoPastePosted', 'clipboardWriteFailed', 'unconfirmed'])(
    'does not claim clipboard readiness for %s',
    async (outcome) => {
      await emitDelivery(10, outcome);
      expect(current?.showClipboardOnly).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('offers no retry for a copied delivery whose target app was never identified', async () => {
    await emitDelivery(1, 'clipboardOnly', false);
    expect(current?.deliveryCue).toEqual({
      kind: 'confirmed_clipboard', message: COPIED_ONLY_MESSAGE, retryable: false,
    });
    expect(canRetryOverlayDelivery(current!.deliveryCue!)).toBe(false);
    // Pressing the pill cannot keep a non-retryable cue alive.
    await act(async () => current?.pauseDeliveryTimer());
    await act(async () => vi.advanceTimersByTime(CLIPBOARD_ONLY_FLASH_MS));
    expect(current?.deliveryCue).toBeNull();

    await emitDelivery(2, 'clipboardOnly', true);
    expect(current?.deliveryCue).toEqual({
      kind: 'confirmed_clipboard', message: COPIED_RETRY_MESSAGE, retryable: true,
    });
  });

  it('keeps the non-retryable refusal a retry returns', async () => {
    mocks.retryLastDelivery.mockResolvedValueOnce({ kind: 'clipboard_only', message: 'Press Cmd+V.', retryable: false });
    await emitDelivery(1);
    await act(async () => {
      current?.retryDelivery();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(current?.deliveryCue).toEqual({ kind: 'clipboard_only', message: 'Press Cmd+V.', retryable: false });
    expect(canRetryOverlayDelivery(current!.deliveryCue!)).toBe(false);
  });

  it('reports how the latest recording delivered for the finish cue', async () => {
    expect(current?.finishedDelivery).toBeNull();
    await act(async () => root.render(<Harness status="starting" />));
    await emitGeneration(40);
    await act(async () => root.render(<Harness status="processing" />));
    await emitDelivery(40, 'autoPastePosted');
    await act(async () => root.render(<Harness status="idle" />));
    expect(current?.finishedDelivery).toBe('autoPastePosted');

    // The next recording delivers nothing (no speech): its finish must not
    // inherit the previous paste.
    await act(async () => root.render(<Harness status="starting" />));
    await emitGeneration(41);
    await act(async () => root.render(<Harness status="recording" />));
    await act(async () => root.render(<Harness status="processing" />));
    await act(async () => root.render(<Harness status="idle" />));
    expect(current?.finishedDelivery).toBeNull();

    await act(async () => root.render(<Harness status="starting" />));
    await emitGeneration(42);
    await act(async () => root.render(<Harness status="processing" />));
    await emitDelivery(42, 'clipboardWriteFailed');
    expect(current?.finishedDelivery).toBe('clipboardWriteFailed');
    // A stale outcome from an older recording cannot change it.
    await emitDelivery(41, 'autoPastePosted');
    expect(current?.finishedDelivery).toBe('clipboardWriteFailed');
  });

  it('clears an older cue when a newer automatic paste completes', async () => {
    await emitDelivery(11);
    expect(current?.showClipboardOnly).toBe(true);

    await emitDelivery(12, 'autoPastePosted');
    expect(current?.showClipboardOnly).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the cue when a newer recording lifecycle starts', async () => {
    await emitDelivery(15);
    expect(current?.showClipboardOnly).toBe(true);

    await act(async () => root.render(<Harness status="starting" />));
    expect(current?.showClipboardOnly).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects an older outcome that arrives after a newer generation starts', async () => {
    await emitGeneration(31);
    await emitDelivery(30);
    expect(current?.showClipboardOnly).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    await emitDelivery(31);
    expect(current?.showClipboardOnly).toBe(true);
  });

  it('keeps a newer delivery cue when an older generation event arrives late', async () => {
    await emitDelivery(41);
    await emitGeneration(40);
    expect(current?.showClipboardOnly).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('keeps a delivery cue when its generation event arrives late', async () => {
    await emitDelivery(42);
    await emitGeneration(42);
    expect(current?.showClipboardOnly).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  it.each([
    'dictation-delivery-outcome',
    'dictation-generation-started',
  ])('fails closed when the %s listener is unavailable', async (eventName) => {
    await act(async () => root.unmount());
    mocks.handlers.clear();
    mocks.unlistens.clear();
    mocks.listenFailures.add(eventName);
    root = createRoot(container);

    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await emitDelivery(50);

    expect(current?.showClipboardOnly).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unsubscribes and clears the pending timeout on unmount', async () => {
    await emitDelivery(20);
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => root.unmount());
    expect(mocks.unlistens.get('dictation-delivery-outcome')).toHaveBeenCalledOnce();
    expect(mocks.unlistens.get('dictation-generation-started')).toHaveBeenCalledOnce();
    expect(mocks.unlistens.get('smart-destination-selected')).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    root = createRoot(container);
  });

  async function emitModelUnavailable(payload: unknown) {
    await act(async () => {
      mocks.handlers.get('dictation-model-unavailable')?.({ payload });
    });
  }

  it('shows a typed model cue for a bounded time and ignores malformed payloads', async () => {
    expect(current?.modelUnavailable).toBeNull();
    await emitModelUnavailable({ reason: 'bogus' });
    await emitModelUnavailable(null);
    expect(current?.modelUnavailable).toBeNull();

    await emitModelUnavailable({ reason: 'incomplete', phase: 'start', model: 'parakeet-tdt-0.6b-v3-coreml' });
    expect(current?.modelUnavailable).toBe('incomplete');
    await act(async () => vi.advanceTimersByTime(MODEL_UNAVAILABLE_FLASH_MS - 1));
    expect(current?.modelUnavailable).toBe('incomplete');
    await act(async () => vi.advanceTimersByTime(1));
    expect(current?.modelUnavailable).toBeNull();
  });

  it('a new active lifecycle supersedes the cue, but a transcribe-time cue survives processing', async () => {
    await emitModelUnavailable({ reason: 'notInstalled', phase: 'start' });
    await act(async () => root.render(<Harness status="starting" />));
    expect(current?.modelUnavailable).toBeNull();

    await act(async () => root.render(<Harness status="processing" />));
    await emitModelUnavailable({ reason: 'loadFailed', phase: 'transcribe' });
    expect(current?.modelUnavailable).toBe('loadFailed');
    await act(async () => root.render(<Harness status="idle" />));
    expect(current?.modelUnavailable).toBe('loadFailed');
  });

  const CUE_MODEL = 'parakeet-tdt-0.6b-v3-coreml';

  async function emitSnapshot(modelName: string, installState: string, lifecycleState = 'unloaded') {
    await act(async () => {
      mocks.handlers.get('model-runtime-status-changed')?.({
        payload: { modelName, installState, lifecycleState, generation: 1 },
      });
    });
  }

  it('clears the cue when its model is repaired, not when another model changes', async () => {
    await emitModelUnavailable({ reason: 'incomplete', phase: 'start', model: CUE_MODEL });
    await emitSnapshot(CUE_MODEL, 'installing');
    expect(current?.modelUnavailable).toBe('incomplete');
    await emitSnapshot('tiny.en', 'installed');
    expect(current?.modelUnavailable).toBe('incomplete');
    await emitSnapshot(CUE_MODEL, 'installed');
    expect(current?.modelUnavailable).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the cue when another model is selected', async () => {
    await emitModelUnavailable({ reason: 'notInstalled', phase: 'start', model: CUE_MODEL });
    await act(async () => { mocks.handlers.get('settings-changed')?.({ payload: null }); });
    expect(current?.modelUnavailable).toBe('notInstalled');

    mocks.selectedModel = 'tiny.en';
    await act(async () => { mocks.handlers.get('settings-changed')?.({ payload: null }); });
    expect(current?.modelUnavailable).toBeNull();

    // The newly selected model reporting its own state also ends it.
    mocks.selectedModel = CUE_MODEL;
    await emitModelUnavailable({ reason: 'notInstalled', phase: 'start', model: CUE_MODEL });
    mocks.selectedModel = 'base.en';
    await emitSnapshot('base.en', 'installed');
    expect(current?.modelUnavailable).toBeNull();
  });

  it('re-checks the live runtime on click: still broken opens Settings, repaired falls through', async () => {
    await emitModelUnavailable({ reason: 'incomplete', phase: 'start', model: CUE_MODEL });
    let blocked: boolean | undefined;
    await act(async () => { blocked = await current?.confirmModelUnavailable(); });
    expect(blocked).toBe(true);
    expect(mocks.getModelRuntimeStatus).toHaveBeenCalledWith(CUE_MODEL);
    expect(current?.modelUnavailable).toBe('incomplete');

    mocks.getModelRuntimeStatus.mockResolvedValue({ installState: 'installed' });
    await act(async () => { blocked = await current?.confirmModelUnavailable(); });
    expect(blocked).toBe(false);
    expect(current?.modelUnavailable).toBeNull();

    // A model switched without any event: the settings read is the backstop.
    await emitModelUnavailable({ reason: 'incomplete', phase: 'start', model: CUE_MODEL });
    mocks.getModelRuntimeStatus.mockResolvedValue({ installState: 'notInstalled' });
    mocks.selectedModel = 'tiny.en';
    await act(async () => { blocked = await current?.confirmModelUnavailable(); });
    expect(blocked).toBe(false);
    expect(current?.modelUnavailable).toBeNull();
  });

  it('keeps a loadFailed cue through installed snapshots: the model is installed when it fails to load', async () => {
    await emitModelUnavailable({ reason: 'loadFailed', phase: 'transcribe', model: CUE_MODEL });
    await emitSnapshot(CUE_MODEL, 'installed', 'loading');
    await emitSnapshot(CUE_MODEL, 'installed', 'failed');
    await emitSnapshot(CUE_MODEL, 'installed', 'unloaded');
    expect(current?.modelUnavailable).toBe('loadFailed');
    // A successful load is the repair.
    await emitSnapshot(CUE_MODEL, 'installed', 'ready');
    expect(current?.modelUnavailable).toBeNull();
  });

  it('a loadFailed cue still ends on a model switch and on the timeout', async () => {
    await emitModelUnavailable({ reason: 'loadFailed', phase: 'transcribe', model: CUE_MODEL });
    mocks.selectedModel = 'tiny.en';
    await act(async () => { mocks.handlers.get('settings-changed')?.({ payload: null }); });
    expect(current?.modelUnavailable).toBeNull();

    mocks.selectedModel = CUE_MODEL;
    await emitModelUnavailable({ reason: 'loadFailed', phase: 'transcribe', model: CUE_MODEL });
    await act(async () => vi.advanceTimersByTime(MODEL_UNAVAILABLE_FLASH_MS));
    expect(current?.modelUnavailable).toBeNull();
  });

  it('a click on a loadFailed cue re-checks the runtime but stays blocked while the model is installed', async () => {
    await emitModelUnavailable({ reason: 'loadFailed', phase: 'transcribe', model: CUE_MODEL });
    mocks.getModelRuntimeStatus.mockResolvedValue({ installState: 'installed', lifecycleState: 'failed' });
    let blocked: boolean | undefined;
    await act(async () => { blocked = await current?.confirmModelUnavailable(); });
    // true: the widget opens Settings instead of falling through to the recording click.
    expect(blocked).toBe(true);
    expect(current?.modelUnavailable).toBe('loadFailed');

    mocks.getModelRuntimeStatus.mockResolvedValue({ installState: 'installed', lifecycleState: 'ready' });
    await act(async () => { blocked = await current?.confirmModelUnavailable(); });
    expect(blocked).toBe(false);
    expect(current?.modelUnavailable).toBeNull();
  });
});
